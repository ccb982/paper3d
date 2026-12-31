// 海猫执行层：把 ChaseDirector 的决策接到【真实物理机器人】的转向/行走/攻击。
// 当前真实可执行：原地转向（step-turn）、前进（app walk）、攻击（由 main 调 CombatDirector）；
// 水平跳/冲刺执行器尚未接入时，对 JUMP/DASH 决策先以真实步行替代，避免机器人原地不动。
import type { ChaseDecision } from './chaseTypes';
import type { ChaseDirector } from './chaseDirector';

export interface PilotHost {
  cell: number;
  robot(): { x: number; z: number; yaw: number };
  target(): { x: number; z: number } | null;
  safetyReason(): string | null;
  isWalkActive(): boolean;
  startTurn(deltaYaw: number): boolean;
  startWalkForward(): boolean;
  /** 弧线行走一步：边走边转（每步转向 ≤ 单步上限，由底层 arc turn 周期完成）。 */
  startWalkArc(deltaYaw: number): boolean;
  stopWalk(): void;
}
export type PilotMode = 'idle' | 'wait_ready' | 'turn' | 'walk' | 'walk_fallback' | 'wait_stop' | 'attack_wait' | 'blocked_manual';
export interface PilotState {
  mode: PilotMode; detail: string; startedTurn: boolean; startedWalk: boolean;
  moveStartedId: number; startedWalkId: number; turns: number; walks: number;
}

const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class HaimaoPilot {
  private turnStarted = false; private turnActionId = -1;
  private walkStarted = false; private walkActionId = -1; private fallbackWalk = false;
  private turns = 0; private walks = 0;
  private mode: PilotMode = 'idle'; private detail = '';
  private lastYawErr = 0;
  private arcWalking = false;

  getState(): PilotState {
    return {
      mode: this.mode, detail: this.detail, startedTurn: this.turnStarted, startedWalk: this.walkStarted,
      moveStartedId: this.walkActionId, startedWalkId: this.walkActionId, turns: this.turns, walks: this.walks,
    };
  }

  cancel(host: PilotHost): void {
    if (this.turnStarted || this.walkStarted) host.stopWalk();
    this.turnStarted = false; this.walkStarted = false; this.fallbackWalk = false;
    this.turnActionId = -1; this.walkActionId = -1; this.mode = 'idle'; this.detail = 'cancel';
  }

  update(dt: number, dec: ChaseDecision | null, dir: ChaseDirector, host: PilotHost): PilotState {
    void dt;
    const robot = host.robot();
    const target = host.target();
    const busy = host.isWalkActive();
    const safe = host.safetyReason();

    // 物理动作收尾检测
    if (this.turnStarted && !busy) {
      this.turns++; this.turnStarted = false;
      if (dec?.type === 'turn' && dec.actionId === this.turnActionId) dir.completeAction();
      this.turnActionId = -1;
    }
    if (this.walkStarted && !busy) {
      this.walks++; this.walkStarted = false; this.fallbackWalk = false; this.arcWalking = false;
      if (dec && dec.actionId === this.walkActionId) dir.completeAction();
      this.walkActionId = -1;
    }

    if (this.turnStarted) { this.mode = 'turn'; this.detail = '物理原地转向中'; return this.getState(); }
    if (this.walkStarted) {
      // 走的过程中若追不上/方向偏差大 → 先停步，下一拍重新对齐
      if (!dec || dec.type === 'attack' || dec.type === 'hold' || dec.type === 'recover' || dec.type === 'turn') {
        host.stopWalk(); this.walkStarted = false; this.mode = 'wait_stop'; this.detail = `停止行走→${dec?.type ?? 'none'}`;
        return this.getState();
      }
      // 先走：行走阶段不因航向偏差停步/原地转向；转向/对准留到近身攻击阶段再处理。
      const goal = dec.action?.to;
      if (goal) {
        const dx = goal.x - robot.x, dz = goal.z - robot.z;
        const distGoal = Math.hypot(dx, dz);
        this.lastYawErr = wrapPi(Math.atan2(-dz, dx) - robot.yaw);
        if (distGoal < Math.max(0.35, host.cell * 0.4)) {
          host.stopWalk(); this.walkStarted = false;
          if (dec.actionId === this.walkActionId) dir.completeAction();
          this.mode = 'wait_stop'; this.detail = '到达目标点，停步';
          return this.getState();
        }
      }
      this.mode = this.fallbackWalk ? 'walk_fallback' : 'walk';
      this.detail = (this.arcWalking ? '弧线行走中（每一步继续按目标转弯）' : '直走中')
        + (this.fallbackWalk ? '·跳/冲待接' : '');
      return this.getState();
    }

    // 非本执行层的物理动作（例如用户手动/战斗过渡）：不抢
    if (busy) { this.mode = 'blocked_manual'; this.detail = '下层正在执行其它动作'; return this.getState(); }

    if (!dec) { this.mode = 'idle'; this.detail = '无追击决策'; return this.getState(); }
    if (dec.type === 'hold' || dec.type === 'recover') { this.mode = 'idle'; this.detail = `等待(${dec.reason})`; return this.getState(); }
    if (dec.type === 'attack') { this.mode = 'attack_wait'; this.detail = '等待真实出招'; return this.getState(); }

    if (safe) { this.mode = 'wait_ready'; this.detail = `安全门:${safe}`; return this.getState(); }

    if (dec.type === 'turn') {
      if (!target) { this.mode = 'idle'; this.detail = '无目标'; return this.getState(); }
      // 用当前真实 yaw 与目标方位重新算 delta，避免用过期决策角
      const dx = target.x - robot.x, dz = target.z - robot.z;
      const desiredYaw = Math.atan2(-dz, dx);
      const delta = wrapPi(desiredYaw - robot.yaw);
      if (Math.abs(delta) < 0.05) { dir.completeAction(); this.mode = 'idle'; this.detail = '已对齐'; return this.getState(); }
      const ok = host.startTurn(delta);
      if (ok) {
        this.turnStarted = true; this.turnActionId = dec.actionId; this.arcWalking = false;
        this.mode = 'turn'; this.detail = `真实原地转向 Δ=${delta.toFixed(2)}rad`;
      } else { this.mode = 'wait_ready'; this.detail = '转向启动被拒'; }
      return this.getState();
    }

    // walk 或（暂未接水平执行器的）jump/dash：移动优先，且每一步都按目标方位微转：
    //   偏航大 → 弧线走一步（边走边转，像正常人走路）；已对准 → 直走。
    // 不再停下来原地转身；近身攻击对齐由 turn/ATTACK_ALIGN 单独处理。
    const action = dec.action;
    if (!action) { this.mode = 'idle'; this.detail = '无动作'; return this.getState(); }
    const goal = action.to;
    const dxg = goal.x - robot.x, dzg = goal.z - robot.z;
    const goalYaw = Math.atan2(-dzg, dxg);
    const yawErr = wrapPi(goalYaw - robot.yaw);
    this.lastYawErr = yawErr;
    const ONE_STEP_ARC = 0.25; // 单步弧线转向增量上限（rad），每完成一步下一步继续按新方位修正
    let ok: boolean;
    if (Math.abs(yawErr) > 0.06) {
      const delta = Math.max(-ONE_STEP_ARC, Math.min(ONE_STEP_ARC, yawErr));
      ok = host.startWalkArc(delta);
      this.arcWalking = ok;
    } else {
      ok = host.startWalkForward();
      this.arcWalking = false;
    }
    if (ok) {
      this.walkStarted = true; this.walkActionId = dec.actionId;
      this.fallbackWalk = dec.type === 'jump' || dec.type === 'dash';
      this.mode = this.fallbackWalk ? 'walk_fallback' : 'walk';
      const movingTurn = Math.abs(yawErr) > 0.06;
      this.detail = movingTurn
        ? `弧线走一步(Δ=${yawErr.toFixed(2)}→${Math.max(-ONE_STEP_ARC, Math.min(ONE_STEP_ARC, yawErr)).toFixed(2)}rad)`
        : (this.fallbackWalk ? `${dec.type} 执行器未接，改真实步行` : '直走（已对准）');
    } else {
      this.mode = 'wait_ready'; this.detail = 'walk 启动被拒';
    }
    return this.getState();
  }
}
