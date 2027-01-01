import type { RouteTerrain } from '../movement/routePlanner';
import { DEFAULT_CHASE_CONFIG, type ChaseAction, type ChaseConfig, type ChaseDecision, type ChaseInput,
  type ChaseOrder, type Intercept, type TargetSnapshot } from './chaseTypes';
import { chooseIntercept, inReach, TargetTracker } from './chasePredictor';
import { dashInRange } from './skills';
import { jumpArc, planChaseRoute } from './chasePlanner';
import { distance, heading, needsJump, wrapYaw } from './groundSupport';

function lock(action: ChaseAction): ChaseAction {
  Object.freeze(action.from);
  if (action.kind !== 'dash') Object.freeze(action.to);
  return Object.freeze(action);
}

/** 只有队尾能被取出。重规划可以替换整个待执行队列，不能写 active。
 * 动作编号跨复位保持递增，迟到的完成回报不会解除新动作的锁。
 */
export class ChaseDirector {
  readonly cfg: ChaseConfig;
  private readonly tracker = new TargetTracker();
  private pending: ChaseOrder[] = [];
  private active: ChaseDecision | null = null;
  private decision: ChaseDecision | null = null;
  private target: TargetSnapshot | null = null;
  private goal: Intercept | null = null;
  private actionId = 0;
  private version = 0;
  private elapsed = 0;
  private age = Infinity;
  private completed = 0;
  private failures = 0;

  constructor(private terrain: RouteTerrain, cfg: Partial<ChaseConfig> = {}) {
    this.cfg = { ...DEFAULT_CHASE_CONFIG, ...cfg };
  }

  setTerrain(terrain: RouteTerrain): void { this.terrain = terrain; this.reset(); }

  reset(): void {
    this.tracker.reset();
    this.pending = [];
    this.active = this.decision = this.goal = this.target = null;
    this.age = Infinity;
    this.elapsed = this.version = this.completed = this.failures = 0;
  }

  /** 仅确认本次动作，发下一招由 update 单独完成。 */
  completeAction(id: number, success = true): boolean {
    if (this.active?.actionId !== id) return false;
    if (success) this.completed++;
    else {
      this.failures++;
      this.pending = [];
      this.age = Infinity;
    }
    this.active = this.decision = null;
    this.elapsed = 0;
    if (!this.pending.length) this.age = Infinity;
    return true;
  }

  private plan(input: ChaseInput, target: TargetSnapshot): void {
    const a = this.active?.action;
    const origin = a && a.kind !== 'dash' ? { ...(a.kind === 'attack' ? a.from : a.to), yaw: a.endYaw } : input.robot;
    const wait = a ? Math.max(0, a.duration - this.elapsed) : 0;
    // 第一步只选位置。第二步才生成行动顺序。每次刷新覆盖旧候选，不累积历史指令。
    const goal = chooseIntercept(this.terrain, origin, target, this.cfg, input.caps, wait);
    this.goal = goal && Object.freeze(goal);
    const version = ++this.version;
    this.pending = goal ? planChaseRoute(this.terrain, origin, goal, this.cfg, input.caps, target)
      .reverse().map(action => Object.freeze({ version, goal, action: lock(action) })) : [];
    this.age = Number.isFinite(this.age) ? Math.max(0, this.age - this.cfg.replanInterval) % this.cfg.replanInterval : 0;
  }

  private usable(action: ChaseAction, { robot, caps }: ChaseInput, target: TargetSnapshot): boolean {
    if (action.kind === 'dash') return dashInRange(distance(robot, target), this.cfg, caps)
      && !needsJump(this.terrain, robot, { x: target.x, z: target.z, y: target.groundY });
    if (distance(robot, action.from) > 0.24 || Math.abs(robot.y - action.from.y) > this.terrain.stepHeight + 1e-6) return false;
    switch (action.kind) {
      case 'attack':
        return inReach(this.terrain, robot, target, caps)
          && (distance(robot, target) < 0.25 || Math.abs(wrapYaw(heading(robot, action.to) - robot.yaw)) <= this.cfg.faceTol)
          && distance(action.to, target) <= Math.max(0.5, target.speed * (caps.attackLead ?? this.cfg.attackLead) + 0.3);
      case 'turn':
        return caps.canTurn && Math.abs(wrapYaw(action.endYaw - action.turnDelta - robot.yaw)) < 0.32;
      case 'walk':
        return Math.abs(wrapYaw(action.endYaw - action.stepYaw - robot.yaw)) < 0.4 && !needsJump(this.terrain, robot, action.to);
      case 'hop':
      case 'jump': {
        const d = distance(robot, action.to);
        if (action.kind === 'hop' ? !caps.canHop || d > this.cfg.hopMax + 1e-6 : !caps.canJump || d <= this.cfg.hopMax) return false;
        return jumpArc(this.terrain, robot, action.to, action.kind) <= action.arcHeight + 0.05;
      }
    }
  }

  /** dt 是仿真时间。ready=false 只刷新队列，给手动动作或收脚留出时间。 */
  update(dt: number, input: ChaseInput, ready: boolean | 'walk' = true): ChaseDecision {
    const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    const target = this.target = this.tracker.update(input.target, step);
    const { robot } = input;
    this.age += step;
    if (this.active) this.elapsed += step;
    if (!target || robot.notReadyReason) {
      this.pending = [];
      this.goal = null;
      this.age = Infinity;
    } else if (this.age + 1e-8 >= this.cfg.replanInterval) {
      this.plan(input, target);
    }

    if (this.active) return this.active;
    const base = { targetDistance: target ? distance(robot, target) : 0, deltaH: target ? target.groundY - robot.y : 0 };
    if (target && !robot.notReadyReason && ready) {
      const tail = this.pending[this.pending.length - 1];
      // 物理落点偏差、动作能力变化、过期攻击等只会让待执行项作废。
      if (tail && !this.usable(tail.action, input, target)) this.plan(input, target);
      const next = this.pending[this.pending.length - 1];
      if (next && (ready !== 'walk' || next.action.kind === 'walk') && this.usable(next.action, input, target) && !(next.action.kind === 'attack' && robot.canStartAttack === false)) {
        const { goal, action, version } = this.pending.pop()!;
        this.elapsed = 0;
        return this.decision = this.active = Object.freeze({
          ...base, type: action.kind, reason: action.reason, action, committed: true, actionId: ++this.actionId,
          predicted: goal, replanCount: version, aim: action.kind === 'attack' ? action.to : undefined,
        });
      }
    }
    return this.decision = {
      ...base, type: robot.notReadyReason ? 'recover' : 'hold', reason: robot.notReadyReason ? 'RECOVER' : 'HOLD',
      committed: false, actionId: this.actionId, predicted: this.goal, replanCount: this.version,
    };
  }

  getSnapshot() {
    return {
      decision: this.decision, active: this.active, pending: this.pending.slice(), target: this.target,
      predicted: this.goal, replanCount: this.version, completed: this.completed, failures: this.failures,
      committed: !!this.active,
    };
  }
}
