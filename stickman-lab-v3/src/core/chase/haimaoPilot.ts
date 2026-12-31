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
  /** 当前行走动作已完成步数（用于单步后立即请求停步）。 */
  stepsDone(): number;
  startAirMove(kind: 'jump' | 'dash', to: { x: number; z: number }, arcHeight: number, duration: number): boolean;
  startJumpAction(to: { x: number; z: number }, arcHeight: number): boolean;
  /** 弧线行走一步：边走边转（每步转向 ≤ 单步上限，由底层 arc turn 周期完成）。 */
  startWalkArc(deltaYaw: number): boolean;
  stopWalk(): void;
}
export type PilotMode = 'idle' | 'wait_ready' | 'turn' | 'walk' | 'walk_fallback' | 'wait_stop' | 'attack_wait' | 'blocked_manual' | 'air_jump' | 'air_dash';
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
  private walkBaseSteps = 0;
  private walkStopRequested = false;
  private airMove = false;
  private airKind: 'jump' | 'dash' = 'jump';
  private jumpAction = false;

  getState(): PilotState {
    return {
      mode: this.mode, detail: this.detail, startedTurn: this.turnStarted, startedWalk: this.walkStarted,
      moveStartedId: this.walkActionId, startedWalkId: this.walkActionId, turns: this.turns, walks: this.walks,
    };
  }

  cancel(host: PilotHost): void {
    if (this.turnStarted || (this.walkStarted && !this.jumpAction)) host.stopWalk();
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
      this.walks++; this.walkStarted = false; this.fallbackWalk = false; this.arcWalking = false; this.walkStopRequested = false; this.airMove = false; const wasJump = this.jumpAction; this.jumpAction = false;
      if (dec && dec.actionId === this.walkActionId) dir.completeAction();
      this.walkActionId = -1;
    }

    if (this.turnStarted) { this.mode = 'turn'; this.detail = '物理原地转向中'; return this.getState(); }
    if (this.walkStarted) {
      if (this.jumpAction) {
        this.mode = 'air_jump'; this.detail = '完整跳跃：起跳蹲起→腾空→落地蹲起→起立';
        return this.getState();
      }
      if (this.airMove) {
        this.mode = this.airKind === 'jump' ? 'air_jump' : 'air_dash';
        this.detail = this.airKind === 'jump' ? '真实刚体跳跃位移中（直线逼近）' : '真实刚体冲刺位移中';
        return this.getState();
      }
      // 走的过程中若追不上/方向偏差大 → 先停步，下一拍重新对齐
      if (!dec || dec.type === 'attack' || dec.type === 'hold' || dec.type === 'recover' || dec.type === 'turn') {
        host.stopWalk(); this.walkStarted = false; this.mode = 'wait_stop'; this.detail = `停止行走→${dec?.type ?? 'none'}`;
        return this.getState();
      }
      // 连续行走中：弧线动作（2 周期）走完再接着下一段；直走时若目标偏到侧面则停步转弧线。
      const goal = dec.action?.to;
      if (goal) {
        const dx = goal.x - robot.x, dz = goal.z - robot.z;
        const distGoal = Math.hypot(dx, dz);
        const yawErr = wrapPi(Math.atan2(-dz, dx) - robot.yaw);
        this.lastYawErr = yawErr;
        if (!this.arcWalking && Math.abs(yawErr) > 0.30 && distGoal > Math.max(0.5, host.cell * 0.5)) {
          host.stopWalk(); this.walkStarted = false;
          this.mode = 'wait_stop'; this.detail = `直走偏航(${yawErr.toFixed(2)})→停步转弧线`;
          return this.getState();
        }
        if (distGoal < Math.max(0.35, host.cell * 0.4)) {
          host.stopWalk(); this.walkStarted = false;
          if (dec.actionId === this.walkActionId) dir.completeAction();
          this.mode = 'wait_stop'; this.detail = '到达目标点，停步';
          return this.getState();
        }
      }
      this.mode = this.fallbackWalk ? 'walk_fallback' : 'walk';
      const prio = dec.type === 'jump' ? '①跳·直线逼近' : dec.type === 'dash' ? '②冲刺·可拐弯' : '③行走';
      this.detail = `${prio}：${this.arcWalking ? '弧线转弯行走中（连续周期）' : '直走中'}`
        + (this.fallbackWalk ? '（真实跳/冲待接）' : '');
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
    // 一次弧线动作最多转 0.5rad（底层拆成 2 个连续转向周期，步与步之间不停下）；
    // 完成后立即按新目标方位再算下一次弧线，实现“每一步继续转弯”的连续弯行。
    // 探针：半径 0.85 / 速度 0.25 时 ±0.4~0.6rad 左右都稳定，右转 >0.8rad 会失稳，故上限取 0.5。
    // 弧线一次最多转 0.5rad（底层 2 个连续转向周期，不停顿）；完成后按新方位接着转下一段。
    const ONE_STEP_ARC = 0.5;
    let ok: boolean;
    const distGoal = Math.hypot(goal.x - robot.x, goal.z - robot.z);
    // 跳之前先转身面向目标（单周期站立转身，最多转 ±0.45rad；不够下一拍继续转）。
    if (dec.type === 'jump') {
      const jyawErr = wrapPi(Math.atan2(-(goal.z - robot.z), goal.x - robot.x) - robot.yaw);
      if (Math.abs(jyawErr) > 0.18) {
        const okTurn = host.startTurn(jyawErr);
        if (okTurn) {
          this.turnStarted = true; this.turnActionId = dec.actionId;
          this.mode = 'turn'; this.detail = `跳跃前先转身 Δ=${jyawErr.toFixed(2)}rad`;
        } else { this.mode = 'wait_ready'; this.detail = '跳跃前转向启动被拒'; }
        return this.getState();
      }
    }
    if ((dec.type === 'jump' || dec.type === 'dash') && distGoal > 0.12) {
      // 冲刺不落在玩家身上：停在攻击距离前一点（约 1.35m），落地后步行靠近再打。
      let airTo: { x: number; y: number; z: number } = goal;
      if (dec.type === 'dash' && distGoal > 2.2) {
        const stopShort = 1.35;
        const k = (distGoal - stopShort) / distGoal;
        airTo = { x: robot.x + (goal.x - robot.x) * k, y: goal.y, z: robot.z + (goal.z - robot.z) * k };
      }
      const dur = Math.max(0.22, Math.min(0.70, distGoal / 10 + 0.18));
      const arc = 0.22;
      // 跳跃必须走角色已有的完整跳跃动作（下蹲→腾空→落地→起立）；不再用平移冒充跳跃。
      ok = dec.type === 'jump' ? host.startJumpAction(action.to, Math.max(1.4, action.arcHeight ?? 1.4)) : host.startAirMove('dash', airTo, arc, dur);
      if (ok) {
        this.walkStarted = true; this.walkActionId = dec.actionId;
        if (dec.type === 'jump') {
          this.jumpAction = true; this.airMove = false;
          this.mode = 'air_jump'; this.detail = '完整跳跃动作（真实下蹲-腾空-落地-起立）';
        } else {
          this.jumpAction = false; this.airMove = true; this.airKind = 'dash';
          this.mode = 'air_dash'; this.detail = `冲刺→(${airTo.x.toFixed(1)},${airTo.z.toFixed(1)})`;
        }
        this.arcWalking = false; this.fallbackWalk = false;
        return this.getState();
      }
    }
    if (dec.type === 'jump' || dec.type === 'dash') {
      // 严格优先级：执行器拒绝时回报等待，禁止私自改成行走/别的动作。
      this.mode = 'wait_ready'; this.detail = `${dec.type} 执行器未就绪，等待下一拍`;
      return this.getState();
    } else if (Math.abs(yawErr) > 0.06) {
      // 优先级③：行走 = 直线之间穿插弧线转弯。
      const delta = Math.max(-ONE_STEP_ARC, Math.min(ONE_STEP_ARC, yawErr));
      ok = host.startWalkArc(delta);
      this.arcWalking = ok;
    } else {
      ok = host.startWalkForward();
      this.arcWalking = false;
    }
    if (ok) {
      this.walkStarted = true; this.walkActionId = dec.actionId;
      this.walkBaseSteps = host.stepsDone(); this.walkStopRequested = false;
      this.fallbackWalk = false;
      this.mode = 'walk';
      this.detail = this.arcWalking
        ? `③行走·弧线转弯中(Δ→${Math.max(-ONE_STEP_ARC, Math.min(ONE_STEP_ARC, yawErr)).toFixed(2)}rad)`
        : '③行走·直走（已对准）';
    } else {
      this.mode = 'wait_ready'; this.detail = 'walk 启动被拒';
    }
    return this.getState();
  }
}
