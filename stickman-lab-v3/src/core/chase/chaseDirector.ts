import type { RouteTerrain } from '../movement/routePlanner';
import { DEFAULT_CHASE_CONFIG, type AttackAction, type ChaseAction, type ChaseConfig, type ChaseDecision, type ChaseInput,
  type ChaseOrder, type Intercept, type TargetSnapshot } from './chaseTypes';
import { chooseIntercept, inReach, TargetTracker } from './chasePredictor';
import { rangedIntercept } from './ranged';
import { dashInRange } from './skills';
import { planChaseRoute } from './chasePlanner';
import { jumpArc, obstacleAhead } from './jumpRoute';
import { canStand, distance, heading, needsJump, wrapYaw } from './groundSupport';

function lock(action: ChaseAction): ChaseAction {
  if (action.kind === 'walk' && action.wave) lock(action.wave);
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
  private rangedReady = false;
  private hopReady = false;
  private plannedTarget: TargetSnapshot | null = null;
  private movement: 'jump' | 'dash' | null = null;

  constructor(private terrain: RouteTerrain, cfg: Partial<ChaseConfig> = {}) {
    this.cfg = { ...DEFAULT_CHASE_CONFIG, ...cfg };
  }

  setTerrain(terrain: RouteTerrain): void { this.terrain = terrain; this.reset(); }

  /** 切换角色只丢弃尚未领取的旧计划。已取出的动作仍走自己的交接。 */
  changeTarget(): void {
    this.tracker.reset();
    this.pending=[];
    this.target=this.plannedTarget=this.goal=null;
    this.age=Infinity;
  }

  reset(): void {
    this.tracker.reset();
    this.pending = [];
    this.active = this.decision = this.goal = this.target = null;
    this.age = Infinity;
    this.rangedReady = this.hopReady = false;
    this.plannedTarget = null;
    this.movement = null;
    this.elapsed = this.version = this.completed = this.failures = 0;
  }

  /** 仅确认本次动作，发下一招由 update 单独完成。 */
  completeAction(id: number, success = true): boolean {
    if (this.active?.actionId !== id) return false;
    // 取完武器及独立攻击收招时，使用真实持物状态和此刻的玩家观测重新定向。
    if (this.active.type !== 'walk') this.age = Infinity;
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
    // 以当前动作结束时的装备规划后继，不把正在执行的取物再排一遍。
    const caps = a?.kind === 'equip' && input.caps.ranged
      ? { ...input.caps, ranged: { ...input.caps.ranged, weapon: a.weapon } } : input.caps;
    this.plannedTarget = target;
    let goal = chooseIntercept(this.terrain, origin, target, this.cfg, caps, wait);
    let route = goal ? planChaseRoute(this.terrain,origin,goal,this.cfg,caps,target) : [];
    // 玩家在窄台阶、脚下或转身受阻：走不出第一步时仍能向实际目标抛射。
    // 已在手上的炸弹必须先发出去，不能再为接近目标反复取物。
    if (!route.length && caps.canAttack && caps.ranged?.ready && distance(origin,target)<=this.cfg.attackRange) {
      const shot=rangedIntercept(this.terrain,origin,target,'bombThrow',wait,caps.ranged.weapon==='bomb',this.cfg);
      if(shot) {
        goal=shot;
        route=planChaseRoute(this.terrain,origin,shot,this.cfg,{
          ...caps,canHop:false,canDash:false,canJump:false,
          ranged:{...caps.ranged,advanceBeforeEquip:false}
        },target);
      }
    }
    this.goal = goal && Object.freeze(goal);
    const version = ++this.version;
    const planGoal=goal;
    this.pending = planGoal ? route.reverse().map(action=>Object.freeze({version,goal:planGoal,action:lock(action)})) : [];
    this.age = Number.isFinite(this.age) ? Math.max(0, this.age - this.cfg.replanInterval) % this.cfg.replanInterval : 0;
  }

  private canStrike(action: AttackAction, { robot, caps }: ChaseInput, target: TargetSnapshot): boolean {
    if (action.ranged !== 'bombThrow' && distance(robot, target) >= 0.25
      && Math.abs(wrapYaw(heading(robot, action.to) - robot.yaw)) > this.cfg.faceTol) return false;
    if (action.ranged) {
      if (!caps.canAttack || !caps.ranged?.ready ||
        caps.ranged.weapon !== (action.ranged === 'swordWave' ? 'knife' : 'bomb')) return false;
      const aim = rangedIntercept(this.terrain, robot, target, action.ranged, 0, caps.ranged.weapon === 'bomb', this.cfg);
      return !!aim && distance(aim, action.to) <= 0.16 && Math.abs(aim.y - action.to.y) < 0.1;
    }
    return inReach(this.terrain, robot, target, caps)
      && distance(action.to, target) <= Math.max(0.5, target.speed * action.lead + 0.3);
  }

  private usable(action: ChaseAction, { robot, caps }: ChaseInput, target: TargetSnapshot): boolean {
    if (action.kind === 'dash') return dashInRange(distance(robot, target), this.cfg, caps)
      && !needsJump(this.terrain, robot, { x: target.x, z: target.z, y: target.groundY });
    if (distance(robot, action.from) > 0.24 || Math.abs(robot.y - action.from.y) > this.terrain.stepHeight + 1e-6) return false;
    switch (action.kind) {
      case 'equip':
        return !!caps.ranged && caps.ranged.weapon !== action.weapon && caps.canAttack
          && distance(robot, target) <= this.cfg.attackRange + 1e-6;
      case 'attack':
        return this.canStrike(action, { robot, caps, target }, target);
      case 'walk':
        return (caps.canTurn || action.stepYaw === 0) && (!action.wave || this.canStrike(action.wave, { robot, caps, target }, target))
          && Math.abs(wrapYaw(action.endYaw - action.stepYaw - robot.yaw)) < 0.4 && !needsJump(this.terrain, robot, action.to);
      case 'hop':
      case 'jump': {
        const d = distance(robot, action.to);
        if (!canStand(this.terrain, action.to)) return false;
        if (action.kind === 'hop') {
          if (!caps.canHop || d > this.cfg.hopMax + 1e-6 || !needsJump(this.terrain, robot, action.to)) return false;
          if (caps.ranged?.followingWave && !obstacleAhead(this.terrain, robot, { ...target, y: target.groundY },
            this.cfg.hopWhileSwinging)) return false;
          // 玩家在本步收脚期间已换位，或高差改变，必须用最新观测重新选起跳点和落点。
          if (!this.plannedTarget || distance(this.plannedTarget, target) > 0.3
            || Math.abs(this.plannedTarget.groundY - target.groundY) > this.terrain.stepHeight + 1e-6) return false;
        } else if (!caps.canJump || d <= this.cfg.hopMax || distance(robot, target) <= this.cfg.farJumpDist) return false;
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
    // 冷却刚结束时立刻刷新可取队列，不等下一整秒；已取出的步和剑气都不受影响。
    const readyNow = !!input.caps.ranged?.ready;
    const targetDistance = target ? distance(robot, target) : 0;
    // 玩家跨过距离门槛、或技能冷却结束时，下一步就能取到新的优先级。
    const movement = input.caps.canJump && targetDistance > this.cfg.farJumpDist ? 'jump'
      : dashInRange(targetDistance, this.cfg, input.caps) ? 'dash' : null;
    if ((readyNow && !this.rangedReady) || (input.caps.canHop && !this.hopReady) || movement !== this.movement) this.age = Infinity;
    this.hopReady = input.caps.canHop;
    this.rangedReady = readyNow;
    this.movement = movement;
    if (this.active) this.elapsed += step;
    if (!target || robot.notReadyReason) {
      this.pending = [];
      this.goal = null;
      this.age = Infinity;
    } else if (this.age + 1e-8 >= this.cfg.replanInterval) {
      this.plan(input, target);
    }

    if (this.active) return this.active;
    const base = { targetDistance, deltaH: target ? target.groundY - robot.y : 0 };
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
          predicted: goal, replanCount: version, aim: action.kind === 'attack' ? action.to : action.kind === 'walk' ? action.wave?.to : undefined,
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
