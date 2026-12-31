// 海猫追击决策器：优先级仲裁 + 移动目标预测/重规划 + 承诺动作 + 攻击窗口（纯逻辑，不写关节）。
import type { RouteTerrain } from '../movement/routePlanner';
import {
  DEFAULT_CHASE_CONFIG, type ChaseAction, type ChaseConfig, type ChaseDecision, type ChaseInput,
  type ChaseReason, type ChaseCapabilities, type TargetSnapshot,
} from './chaseTypes';
import { TargetTracker, predictTarget } from './chasePredictor';
import { planChaseRoute, type ChaseRoute } from './chasePlanner';

const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const dist2 = (ax: number, az: number, bx: number, bz: number): number => Math.hypot(ax - bx, az - bz);

interface Committed {
  kind: 'attack' | 'turn' | 'route';
  elapsed: number;
  limit: number;
}

export interface ChaseDirectorSnapshot {
  decision: ChaseDecision | null;
  target: TargetSnapshot | null;
  predicted: { x: number; z: number; lead: number } | null;
  route: ChaseRoute | null;
  routeIndex: number;
  committed: boolean;
  attackHold: boolean;
  replanCount: number;
  stuckCount: number;
}

export class ChaseDirector {
  terrain: RouteTerrain;
  readonly cfg: ChaseConfig;
  private readonly tracker = new TargetTracker();
  private route: ChaseRoute | null = null;
  private routeIndex = 0;
  private current: ChaseAction | null = null;
  private currentDecision: ChaseDecision | null = null;
  private committed: Committed | null = null;
  private actionId = 0;
  private replanCount = 0;
  private stuckCount = 0;
  private attackHold = false;
  private replanAge = 0;
  private plannedTargetX = 0; private plannedTargetZ = 0;
  private stuckTimer = 0; private stuckRefX = 0; private stuckRefZ = 0;
  private lastTarget: TargetSnapshot | null = null;
  private lastPredicted: { x: number; z: number; lead: number } | null = null;
  private lastDecision: ChaseDecision | null = null;
  private forceReplan = false;

  constructor(terrain: RouteTerrain, cfg: Partial<ChaseConfig> = {}) {
    this.terrain = terrain;
    this.cfg = { ...DEFAULT_CHASE_CONFIG, ...cfg };
  }

  setTerrain(terrain: RouteTerrain): void {
    this.terrain = terrain;
    this.reset();
  }

  reset(): void {
    this.tracker.reset();
    this.route = null; this.routeIndex = 0; this.current = null; this.currentDecision = null;
    this.committed = null; this.attackHold = false; this.replanAge = 0; this.forceReplan = false;
    this.stuckTimer = 0; this.stuckCount = 0; this.replanCount = 0; this.actionId = 0;
    this.lastTarget = null; this.lastPredicted = null; this.lastDecision = null;
  }

  /** 执行器完成/中断当前动作后调用；下一次 update 会从当前位置重新评估/规划。 */
  completeAction(): void {
    if (!this.current) { this.committed = null; return; }
    if (this.current.kind === 'attack' || this.current.kind === 'turn') {
      // 攻击/转向不属于 route；完成后强制重新仲裁。
    } else if (this.route && this.routeIndex < this.route.actions.length && this.currentDecision?.actionIndex === this.routeIndex) {
      this.routeIndex++;
      if (this.routeIndex >= this.route.actions.length) this.route = null;
    }
    this.current = null; this.currentDecision = null; this.committed = null;
    this.replanAge = this.cfg.replanInterval; // 动作边界/落地后强制重新评估
    this.forceReplan = true;
    this.stuckTimer = 0;
  }

  /** 目标/安全失效时中止当前动作。 */
  abortAction(): void {
    this.current = null; this.currentDecision = null; this.committed = null;
    this.route = null; this.routeIndex = 0; this.forceReplan = true;
  }

  private makeDecision(
    type: ChaseDecision['type'], reason: ChaseReason, action: ChaseAction | undefined,
    extra: { aim?: { x: number; z: number }; committed?: boolean; predicted?: { x: number; z: number; lead: number }; dist?: number; deltaH?: number },
  ): ChaseDecision {
    const dec: ChaseDecision = {
      type, reason, action, aim: extra.aim,
      predicted: extra.predicted ?? this.lastPredicted ?? { x: this.lastTarget?.x ?? 0, z: this.lastTarget?.z ?? 0, lead: 0 },
      targetDistance: extra.dist ?? 0, deltaH: extra.deltaH ?? 0,
      committed: !!extra.committed,
      actionId: action ? ++this.actionId : this.actionId,
      actionIndex: this.route && action && action.kind !== 'attack' && action.kind !== 'turn' ? this.routeIndex : 0,
      actionCount: this.route && action && action.kind !== 'attack' && action.kind !== 'turn' ? this.route.actions.length : (action ? 1 : 0),
      replanCount: this.replanCount, stuckCount: this.stuckCount,
    };
    this.currentDecision = dec; this.lastDecision = dec;
    return dec;
  }

  update(dt: number, input: ChaseInput): ChaseDecision {
    const safeDt = Math.max(0, Math.min(0.25, dt));
    const robot = input.robot;
    const caps = input.caps;
    const cfg = this.cfg;

    // 目标滤波/跟踪（即使安全失败也更新，恢复后立即可用）
    const tracked = this.tracker.update(input.target, safeDt);
    this.lastTarget = tracked;

    // P0 安全门
    if (robot.notReadyReason) {
      this.abortAction(); this.attackHold = false;
      return this.makeDecision('recover', 'RECOVER', undefined, { dist: tracked ? dist2(robot.x, robot.z, tracked.x, tracked.z) : 0 });
    }
    if (!tracked || tracked.alive === false) {
      // 已承诺的移动（跳/冲）允许完成；否则 HOLD。
      if (this.committed && this.committed.kind === 'route' && this.current && this.currentDecision) {
        this.committed.elapsed += safeDt;
        if (this.committed.elapsed <= cfg.maxCommitTime) return this.currentDecision;
      }
      this.abortAction(); this.attackHold = false;
      return this.makeDecision('hold', 'HOLD', undefined, { dist: 0 });
    }

    const dist = dist2(robot.x, robot.z, tracked.x, tracked.z);
    const robotG = this.terrain.heightAt(robot.x, robot.z);
    const targetG = this.terrain.heightAt(tracked.x, tracked.z);
    const deltaH = targetG - robotG;

    // 已承诺动作：蹲起/腾空/冲刺/攻击/转向期间不重规划；按预估时长释放（执行器若更快会主动 completeAction）。
    if (this.committed && this.current && this.currentDecision) {
      this.committed.elapsed += safeDt;
      if (this.committed.elapsed < this.committed.limit) return this.currentDecision;
      if (this.committed.elapsed > cfg.maxCommitTime) this.stuckCount++;
      this.route = null; this.routeIndex = 0;
      this.current = null; this.currentDecision = null; this.committed = null;
      this.forceReplan = true; this.replanAge = cfg.replanInterval;
    }

    // P1 攻击窗口（含进入/离开滞回）
    const reach = Math.max(0.05, caps.weaponReach);
    const inReachNow = dist <= reach;
    const inReach = inReachNow || (this.attackHold && dist <= reach + cfg.attackHysteresis);
    const bandSpeed = dist > cfg.farJumpDist ? cfg.predictJumpSpeed : dist >= cfg.dashMin ? cfg.predictDashSpeed : cfg.predictWalkSpeed;
    const predicted = predictTarget(tracked, dist, bandSpeed, cfg);
    this.lastPredicted = predicted;

    if (inReach && caps.canAttack && input.robot.canStartAttack !== false) {
      const dx = tracked.x - robot.x, dz = tracked.z - robot.z;
      // 世界约定：+X 朝前，绕 Y 正方向把 +X 转向 -Z；desiredYaw = atan2(-dz, dx)
      const desiredYaw = Math.atan2(-dz, dx);
      // 已经贴在一起（距离≈0）不要求朝向，直接攻击，避免 0 向量导致原地转圈。
      const yawErr = dist < 0.25 ? 0 : wrapPi(desiredYaw - robot.yaw);
      // 攻击是移动模块之下的子动作：进入攻击距离后先停下→转身对准→攻击（不再因为目标在移动而跳过）。
      if (Math.abs(yawErr) > cfg.faceTol && caps.canTurn) {
        this.attackHold = true;
        const action: ChaseAction = {
          kind: 'turn', from: { x: robot.x, y: robot.y, z: robot.z }, to: { x: robot.x, y: robot.y, z: robot.z },
          distance: 0, reason: 'ATTACK_ALIGN', turnDelta: yawErr,
        };
        this.route = null; this.routeIndex = 0; this.current = action;
        this.committed = { kind: 'turn', elapsed: 0, limit: Math.max(0.3, Math.abs(yawErr) / Math.max(0.1, cfg.turnRate) + 0.35) };
        const dec = this.makeDecision('turn', 'ATTACK_ALIGN', action, { committed: true, predicted, dist, deltaH });
        dec.type = 'turn';
        return dec;
      }
      if (Math.abs(yawErr) <= cfg.faceTol) {
        this.attackHold = true;
        const aim = { x: tracked.x + tracked.vx * cfg.attackLead, z: tracked.z + tracked.vz * cfg.attackLead };
        const action: ChaseAction = {
          kind: 'attack', from: { x: robot.x, y: robot.y, z: robot.z }, to: { x: aim.x, y: robot.y, z: aim.z },
          distance: dist, reason: 'ATTACK',
        };
        this.route = null; this.routeIndex = 0; this.current = action;
        this.committed = { kind: 'attack', elapsed: 0, limit: Math.max(0.4, (caps.attackDuration ?? cfg.attackDuration) + 0.4) };
        const dec = this.makeDecision('attack', 'ATTACK', action, { aim, committed: true, predicted, dist, deltaH });
        return dec;
      }
    } else if (!inReachNow) {
      this.attackHold = false;
    }


    // 移动分支：策略波次（远距跳 > 中距冲 > 近距走），目标点用预测拦截点
    this.replanAge += safeDt;
    const capsLite = { canJump: caps.canJump, canDash: caps.canDash };
    const shift = dist2(tracked.x, tracked.z, this.plannedTargetX, this.plannedTargetZ);
    const routeHasActions = !!this.route && this.routeIndex < this.route.actions.length;

    if (routeHasActions && this.current && this.current.kind === 'walk' && !this.forceReplan) {
      const due = this.replanAge >= cfg.replanInterval || shift > cfg.targetShift;
      if (!due) {
        const dec = this.currentDecision!;
        dec.predicted = predicted; dec.targetDistance = dist; dec.deltaH = deltaH;
        dec.replanCount = this.replanCount; dec.stuckCount = this.stuckCount;
        this.lastDecision = dec;
        this.updateStuck(safeDt, robot);
        return dec;
      }
    }

    // 重新规划：从当前位置出发，目标是预测拦截点（不是旧路径起点）
    const plan = planChaseRoute(this.terrain, { x: robot.x, z: robot.z }, predicted, tracked, cfg, capsLite);
    this.replanCount++;
    this.replanAge = 0; this.forceReplan = false;
    this.plannedTargetX = tracked.x; this.plannedTargetZ = tracked.z;
    this.route = plan;
    this.routeIndex = 0;
    this.current = null;

    if (plan.actions.length === 0) {
      const dec = this.makeDecision('hold', 'HOLD', undefined, { predicted, dist, deltaH });
      dec.actionCount = 0;
      this.lastDecision = dec;
      return dec;
    }

    const action = plan.actions[0]!;
    // 跳跃前转向由决策层统一产出（Pilot 不再自行决定转向），转完下一拍重新规划跳跃。
    if (action.kind === 'jump' && caps.canTurn) {
      const jyawErr = wrapPi(Math.atan2(-(action.to.z - robot.z), action.to.x - robot.x) - robot.yaw);
      if (Math.abs(jyawErr) > 0.18) {
        const turnAction: ChaseAction = {
          kind: 'turn', from: { x: robot.x, y: robot.y, z: robot.z }, to: { x: robot.x, y: robot.y, z: robot.z },
          distance: 0, reason: 'JUMP_ALIGN', turnDelta: jyawErr,
        };
        this.route = null; this.routeIndex = 0; this.current = turnAction;
        this.committed = { kind: 'turn', elapsed: 0, limit: Math.max(0.3, Math.abs(jyawErr) / Math.max(0.1, cfg.turnRate) + 0.35) };
        const dec = this.makeDecision('turn', 'JUMP_ALIGN', turnAction, { committed: true, predicted, dist, deltaH });
        return dec;
      }
    }
    this.current = action;
    const committed = action.kind !== 'walk';
    if (committed) {
      const limit = action.kind === 'jump'
        ? 1.0 + action.distance / Math.max(1, cfg.predictJumpSpeed) + 0.9
        : 0.5 + action.distance / Math.max(1, cfg.predictDashSpeed) + 0.5;
      this.committed = { kind: 'route', elapsed: 0, limit };
    }
    const dec = this.makeDecision(action.kind, action.reason, action, { committed, predicted, dist, deltaH });
    dec.actionIndex = 0; dec.actionCount = plan.actions.length;
    this.lastDecision = dec;
    if (committed) return dec;
    this.updateStuck(safeDt, robot);
    return dec;
  }

  private updateStuck(dt: number, robot: { x: number; z: number }): void {
    const cfg = this.cfg;
    if (dist2(robot.x, robot.z, this.stuckRefX, this.stuckRefZ) > cfg.stuckDist) {
      this.stuckRefX = robot.x; this.stuckRefZ = robot.z; this.stuckTimer = 0;
      return;
    }
    this.stuckTimer += dt;
    if (this.stuckTimer >= cfg.stuckTime) {
      this.stuckCount++;
      this.stuckTimer = 0; this.stuckRefX = robot.x; this.stuckRefZ = robot.z;
      this.forceReplan = true; this.replanAge = cfg.replanInterval;
    }
  }

  getSnapshot(): ChaseDirectorSnapshot {
    return {
      decision: this.lastDecision,
      target: this.lastTarget,
      predicted: this.lastPredicted,
      route: this.route,
      routeIndex: this.routeIndex,
      committed: !!this.committed,
      attackHold: this.attackHold,
      replanCount: this.replanCount,
      stuckCount: this.stuckCount,
    };
  }
}
