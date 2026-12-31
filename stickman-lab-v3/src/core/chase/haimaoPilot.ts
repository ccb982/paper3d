// 纯执行器：只执行 ActionDirector 下发的唯一命令，不自行选动作/回退/清决策状态。
import type { ChaseDecision } from './chaseTypes';

export interface ChaseControl { completeAction(): void; }
export interface PilotHost {
  cell: number;
  robot(): { x: number; z: number; yaw: number };
  safetyReason(): string | null;
  isWalkActive(): boolean;
  startTurn(deltaYaw: number): boolean;
  startWalk(deltaYaw: number): boolean;
  startJumpAction(to: { x: number; z: number }, arcHeight: number): boolean;
  stepsDone(): number;
  stopWalk(): void;
  cancelWalk(): void;
}
export type PilotMode = 'idle' | 'wait_ready' | 'turn' | 'walk' | 'air_jump' | 'wait_stop' | 'attack_wait' | 'blocked_manual';
export interface PilotState {
  mode: PilotMode; detail: string; startedTurn: boolean; startedWalk: boolean;
  moveStartedId: number; startedWalkId: number; turns: number; walks: number;
}
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const ARC_STEP = 0.5;

export class HaimaoPilot {
  private turnStarted = false; private turnActionId = -1;
  private moveStarted = false; private moveActionId = -1; private jumpAction = false;
  private walkBaseSteps = 0; private stopRequested = false; private walkTurning = false;
  private turns = 0; private walks = 0;
  private mode: PilotMode = 'idle'; private detail = '';

  getState(): PilotState {
    return {
      mode: this.mode, detail: this.detail, startedTurn: this.turnStarted, startedWalk: this.moveStarted,
      moveStartedId: this.moveActionId, startedWalkId: this.moveActionId, turns: this.turns, walks: this.walks,
    };
  }

  forceIdle(): void {
    this.turnStarted = false; this.moveStarted = false; this.jumpAction = false;
    this.stopRequested = false; this.walkTurning = false; this.turnActionId = -1; this.moveActionId = -1;
    this.mode = 'idle'; this.detail = 'clean';
  }

  cancel(host: PilotHost): void {
    if (this.turnStarted || (this.moveStarted && !this.jumpAction)) host.stopWalk();
    host.cancelWalk();
    this.forceIdle(); this.detail = 'cancel';
  }

  update(_dt: number, dec: ChaseDecision | null, dir: ChaseControl, host: PilotHost): PilotState {
    const robot = host.robot();
    const busy = host.isWalkActive();
    const safe = host.safetyReason();

    // 完成检测：只回报完成，不在这里改动作。
    if (this.turnStarted && !busy) {
      this.turns++; this.turnStarted = false;
      if (dec?.type === 'turn' && dec.actionId === this.turnActionId) dir.completeAction();
      this.turnActionId = -1;
    }
    if (this.moveStarted && !busy) {
      const nearGoal = dec?.type === 'walk' && dec.action
        ? Math.hypot(dec.action.to.x - robot.x, dec.action.to.z - robot.z) <= 0.35
        : true;
      const sameWalk = !this.jumpAction && dec?.type === 'walk' && dec.actionId === this.moveActionId;
      this.walks++; this.moveStarted = false; this.jumpAction = false; this.stopRequested = false; this.walkTurning = false;
      if (sameWalk && !nearGoal) {
        // 单步完成但整条 walk 路径未到终点：只清步状态，下一步继续沿同一路径动作走。
      } else {
        if (dec && dec.actionId === this.moveActionId) dir.completeAction();
        this.moveActionId = -1;
      }
    }

    if (this.turnStarted) { this.mode = 'turn'; this.detail = '执行转身周期'; return this.getState(); }
    if (this.moveStarted) {
      if (this.jumpAction) { this.mode = 'air_jump'; this.detail = '执行原生完整跳跃'; return this.getState(); }
      if (!dec || dec.type !== 'walk') {
        host.stopWalk(); this.moveStarted = false; this.mode = 'wait_stop'; this.detail = '停步'; return this.getState();
      }
      const a = dec.action;
      if (a) {
        const goalDist = Math.hypot(a.to.x - robot.x, a.to.z - robot.z);
        const yawErr = wrapPi(Math.atan2(-(a.to.z - robot.z), a.to.x - robot.x) - robot.yaw);
        if (goalDist <= 0.30) {
          host.stopWalk(); this.stopRequested = true; this.mode = 'wait_stop'; this.detail = '到达快照路径点→停步'; return this.getState();
        }
      }
      this.mode = 'walk'; this.detail = '执行真实行走'; return this.getState();
    }
    if (busy) { this.mode = 'blocked_manual'; this.detail = '下层动作中'; return this.getState(); }
    if (!dec) { this.mode = 'idle'; this.detail = '无命令'; return this.getState(); }
    if (dec.type === 'hold' || dec.type === 'recover') { this.mode = 'idle'; this.detail = `等待(${dec.reason})`; return this.getState(); }
    if (dec.type === 'attack') { this.mode = 'attack_wait'; this.detail = '等待真实攻击'; return this.getState(); }
    if (safe) { this.mode = 'wait_ready'; this.detail = `安全门:${safe}`; return this.getState(); }

    if (dec.type === 'turn') {
      const ok = host.startTurn(dec.action?.turnDelta ?? 0);
      if (!ok) { this.mode = 'wait_ready'; this.detail = '转向启动被拒'; return this.getState(); }
      this.turnStarted = true; this.turnActionId = dec.actionId;
      this.mode = 'turn'; this.detail = '执行转向周期'; return this.getState();
    }
    const action = dec.action;
    if (!action) { this.mode = 'idle'; this.detail = '无动作载荷'; return this.getState(); }
    if (dec.type === 'jump') {
      const ok = host.startJumpAction(action.to, Math.max(1.4, action.arcHeight ?? 1.4));
      if (!ok) { this.mode = 'wait_ready'; this.detail = '跳跃执行器未就绪'; return this.getState(); }
      this.moveStarted = true; this.jumpAction = true; this.moveActionId = dec.actionId; this.stopRequested = false;
      this.mode = 'air_jump'; this.detail = '执行原生完整跳跃'; return this.getState();
    }
    if (dec.type === 'dash') { this.mode = 'wait_ready'; this.detail = 'DASH 等待真实 DashRuntime'; return this.getState(); }
    if (dec.type === 'walk') {
      const yawErr = wrapPi(Math.atan2(-(action.to.z - robot.z), action.to.x - robot.x) - robot.yaw);
      // 唯一行走原语：弧线是常态，直线只是 headingDelta=0 的特例；不再分直走/弧走两套调用。
      const turn = Math.max(-ARC_STEP, Math.min(ARC_STEP, yawErr));
      const ok = host.startWalk(Math.abs(turn) > 0.03 ? turn : 0);
      if (!ok) { this.mode = 'wait_ready'; this.detail = '行走启动被拒'; return this.getState(); }
      this.moveStarted = true; this.jumpAction = false; this.moveActionId = dec.actionId;
      this.walkBaseSteps = host.stepsDone(); this.stopRequested = false;
      this.mode = 'walk'; this.detail = '执行弧度行走';
      return this.getState();
    }
    this.mode = 'idle'; this.detail = '未知命令'; return this.getState();
  }
}
