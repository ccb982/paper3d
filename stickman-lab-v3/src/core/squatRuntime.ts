import type { World } from './world';
import type { ControlModule } from './control';
import { captureSquatCourt, type CourtState } from './court';
import { squatFrame } from './servo/squat';
import { supportClean } from './servo/supportClean';
import { freezeUpperStep } from './servo/rescue';
import { setHandoffTorque } from './squatHandoffContext';
import { setBaseState } from './servo/baseTable';


export interface SquatStepResult {
  court: CourtState | null;
  handoff: boolean;
  handoffT: number;
}

export class SquatRuntime {
  court: CourtState | null = null;
  handoffT = -1;
  private standHipY = 0;
  private standSpine = { spine1: 0, spine2: 0, spine3: 0 };
  private standNeck = 0;
  private pending = false;
  private armed = false;
  private readonly ctx: { sensors: ControlModule['sensors']; bal: ControlModule['warner']; body: World['body']; world: World };

  constructor(
    readonly world: World,
    readonly control: ControlModule,
  ) {
    this.ctx = { sensors: control.sensors, bal: control.warner, body: world.body, world };
  }

  start(): void {
    const { world: w, control: ctl } = this;
    this.court = null;
    this.handoffT = -1;
    this.pending = true;
    this.armed = false;
    ctl.actions.abort();
    ctl.actions.idleEnabled = false;
    ctl.manual.clear();
    w.controller = ctl;
    w.driveEnabled = true;
    w.reset();
    w.switchPoseState('stand');
    {
      const li = w.body.dofByName('hip_l', 2);
      const ri = w.body.dofByName('hip_r', 2);
      this.standHipY = 0.5 * ((li >= 0 ? w.body.dofs[li]!.anchorWorld[1]! : 0) + (ri >= 0 ? w.body.dofs[ri]!.anchorWorld[1]! : 0));
    }
    {
      const spine = (n: string): number => { const i = w.body.dofByName(n, 2); return i >= 0 ? w.body.dofs[i]!.angle : 0; };
      this.standSpine = { spine1: spine('spine1'), spine2: spine('spine2'), spine3: spine('spine3') };
      this.standNeck = spine('neck');
    }

    ctl.resetCourt();
    ctl.actions.play('squatDown');
  }

  step(): SquatStepResult {
    const { world: w, control: ctl } = this;
    const handoffBefore = this.handoffT;
    if (!this.court && ctl.actions.status.id === 'squatDown' && ctl.actions.status.active) {
      const up = (n: string): number => { const i = w.body.dofByName(n, 2); return i >= 0 ? w.body.dofs[i]!.angle : 0; };
      const g = globalThis as { __SQC_DESCENT_UPPER?: Array<{ spine1: number; spine2: number; spine3: number; neck: number }> };
      g.__SQC_DESCENT_UPPER = g.__SQC_DESCENT_UPPER ?? [];
      g.__SQC_DESCENT_UPPER.push({ spine1: up('spine1'), spine2: up('spine2'), spine3: up('spine3'), neck: up('neck') });
    }
    const squatCmd = (globalThis as { __SQC_SQUAT_CMD?: { upperFreeze?: boolean } }).__SQC_SQUAT_CMD;
    if (!squatCmd || squatCmd.upperFreeze !== false) {
      freezeUpperStep(w.body as never, ctl.warner.manual as never);
    }
    supportClean(this.ctx, 'r');
    supportClean(this.ctx, 'l');
    w.advance(1);
    this.maybeHandoff();
    if (this.court) squatFrame(w, ctl, this.court);
    if (this.court?.phase === 'done') {
      this.court = null;
      ctl.resetCourt();
      w.switchPoseState('stand');
      setBaseState('stand');
      (globalThis as { __SQC_USE_STAGE1?: unknown }).__SQC_USE_STAGE1 = {
        use: 0, valid: 0, targetFeasible: 0, hipL: 0, hipR: 0, kneeL: 0, kneeR: 0, t: w.clock,
      };
      (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = null;
      (globalThis as { __SQC_SQUAT_CMD?: unknown }).__SQC_SQUAT_CMD = null;
    }
    (globalThis as { __SQC_COURT_STATE?: { exists: boolean; released: boolean } }).__SQC_COURT_STATE = {
      exists: !!this.court,
      released: !!this.court?.released,
    };
    return { court: this.court, handoff: this.handoffT >= 0 && handoffBefore < 0, handoffT: this.handoffT };
  }

  private maybeHandoff(): void {
    if (!this.pending) return;
    const { world: w, control: ctl } = this;
    if (ctl.actions.status.id === 'squatDown' && ctl.actions.status.active) this.armed = true;
    if (!this.armed) return;
    const body = w.body;
    const ang = (n: string, ax: number): number => {
      const i = body.dofByName(n, ax);
      return i >= 0 ? body.dofs[i]!.angle : Number.NaN;
    };
    const jt = 5 / 57.29578;
    const tgtHip = 103.1 / 57.29578;
    const tgtKnee = -102.1 / 57.29578;
    const fzL = body.footNormalForce('l', w.dt);
    const fzR = body.footNormalForce('r', w.dt);
    const minFz = Math.max(5, Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_HANDOFF_MIN_FZ ?? 20));
    const poseOk = Number.isFinite(ang('hip_l', 2)) && Number.isFinite(ang('knee_l', 2))
      && Math.abs(ang('hip_l', 2) - tgtHip) < jt
      && Math.abs(ang('knee_l', 2) - tgtKnee) < jt
      && fzL > 50 && fzR > 50;
    const forced = ctl.actions.status.phase === '交接' && ang('knee_l', 2) < -60 / 57.29578
      && fzL > minFz && fzR > minFz;
    if (!poseOk && !forced) return;
    this.pending = false;
    this.armed = false;
    ctl.actions.abort();
    const holdTorques: Record<string, number> = {};
    for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r']) {
      const i = body.dofByName(n, 2);
      holdTorques[n] = i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
    }
    setHandoffTorque(w, holdTorques);
    ctl.manual.clear();
    this.court = captureSquatCourt(w, ctl);
    this.court.standHipY = this.standHipY;
    this.court.standSpine = this.standSpine;
    this.court.standNeck = this.standNeck;
    {
      const sp = (n: string): number => { const i = w.body.dofByName(n, 2); return i >= 0 ? w.body.dofs[i]!.angle : 0; };
      this.court.squatSpine = { spine1: sp('spine1'), spine2: sp('spine2'), spine3: sp('spine3') };
      this.court.squatNeck = sp('neck');
    }
    this.handoffT = w.clock;
  }
}
