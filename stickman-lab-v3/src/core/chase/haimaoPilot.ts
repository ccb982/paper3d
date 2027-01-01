import type { AttackAction, JumpAction, TurnAction, ChaseActionKind, ChaseDecision, ChaseInput } from './chaseTypes';
import type { ChaseDirector } from './chaseDirector';

export interface PilotHost {
  input(): ChaseInput;
  readyReason(): string | null;
  busy(): boolean;
  startTurn(action: TurnAction): boolean;
  startWalk(firstYaw: number, handoff: () => number | null): boolean;
  startJump(action: JumpAction): boolean;
  startDash(): boolean;
  startAttack(action: AttackAction): boolean;
  stopWalk(): void;
}

type Mode = ChaseActionKind | 'idle' | 'wait_ready' | 'wait_stop';

/** 只负责把唯一一招交给物理执行层，在真实完成时带编号回报。 */
export class HaimaoPilot {
  private running: ChaseDecision | null = null;
  private mode: Mode = 'idle';
  private detail = '';
  private turns = 0;
  private walks = 0;

  getState() {
    return { mode: this.mode, detail: this.detail, runningId: this.running?.actionId ?? null,
      turns: this.turns, walks: this.walks };
  }

  forceIdle(): void {
    this.running = null;
    this.mode = 'idle';
    this.detail = '';
  }

  reset(): void {
    this.forceIdle();
    this.walks = this.turns = 0;
  }

  cancel(host: PilotHost): void {
    if (this.running?.type === 'walk') host.stopWalk();
    this.forceIdle();
  }

  private handoff(dir: ChaseDirector, host: PilotHost): number | null {
    // 这里已经通过触地、接重、抓地检查。还在同一个物理拍内，可直接续走。
    if (this.running?.type !== 'walk' || !dir.completeAction(this.running.actionId)) return null;
    this.walks++;
    this.running = null;
    const next = dir.update(0, host.input(), 'walk');
    if (next.action?.kind !== 'walk') {
      this.mode = 'wait_stop';
      this.detail = '双脚收稳后交接';
      return null;
    }
    this.running = next;
    return next.action.stepYaw;
  }

  update(dt: number, dir: ChaseDirector, host: PilotHost): ChaseDecision {
    const input = host.input();
    const busy = host.busy();
    if (this.running && !busy) {
      // 正常的步行只从 handoff 完成。提前退出说明本步未闭合，不记作成功。
      const ok = !input.robot.notReadyReason && this.running.type !== 'walk';
      if (ok && this.running.type === 'turn') this.turns++;
      dir.completeAction(this.running.actionId, ok);
      this.forceIdle();
    }
    const wait = host.readyReason();
    const dec = dir.update(dt, input, !busy && !wait);
    if (this.running) return dec;
    if (busy || wait) {
      this.mode = busy ? 'wait_stop' : 'wait_ready';
      this.detail = wait ?? '等待收招';
      return dec;
    }
    const a = dec.action;
    if (!a) { this.forceIdle(); return dec; }
    let started: boolean;
    switch (a.kind) {
      case 'walk': started = host.startWalk(a.stepYaw, () => this.handoff(dir, host)); break;
      case 'turn': started = host.startTurn(a); break;
      case 'hop':
      case 'jump': started = host.startJump(a); break;
      case 'dash': started = host.startDash(); break;
      case 'attack': started = host.startAttack(a); break;
    }
    if (started) {
      this.running = dec;
      this.mode = a.kind;
      this.detail = a.reason;
    } else {
      dir.completeAction(dec.actionId, false);
      this.mode = 'wait_ready';
      this.detail = '启动未通过';
    }
    return dec;
  }
}
