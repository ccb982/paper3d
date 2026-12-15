import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
import { baseTq, baseAng } from '../servo/baseTable';
import { standLegTorque } from './standLegSupport';
import { beginSupportCapture, endSupportCapture } from '../servo/supportClean';

export class StandCommand implements LowerBodyCommand {
  readonly id = 'stand' as const;
  private readonly qRef: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private output: LowerBodyOutput | null = null;
  private lastClock = -1;
  private handoffActive = false;
  private handoffT = 0;
  private readonly qHandoff: Float64Array;

  constructor(n: number) {
    this.qRef = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.kp = new Float64Array(n).fill(Number.NaN);
    this.kd = new Float64Array(n).fill(Number.NaN);
    this.qHandoff = new Float64Array(n);
  }

  reset(): void {
    this.qRef.fill(0);
    this.tauGravity.fill(0);
    this.ff.fill(0);
    this.kp.fill(Number.NaN);
    this.kd.fill(Number.NaN);
    this.output = null;
    this.lastClock = -1;
    this.handoffActive = false;
    this.handoffT = 0;
    this.qHandoff.fill(0);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const body = ctx.world.body;
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const clock = Number.isFinite(ctx.world.clock) ? ctx.world.clock : 0;
    const dt = Math.max(0, ctx.world.dt ?? 0);
    const gap = this.lastClock < 0 || clock - this.lastClock > Math.max(0.02, dt * 4);
    if (gap) {
      this.handoffActive = clock > 0.5;
      this.handoffT = 0;
      if (this.handoffActive) {
        for (let i = 0; i < body.dofs.length; i++) this.qHandoff[i] = body.dofs[i]!.angle;
      }
    }
    this.lastClock = clock;
    const holdDur = Math.max(0, Number(env.SQC_STAND_HANDOFF_HOLD_T ?? 0.20));
    const recenterDur = Math.max(0.05, Number(env.SQC_STAND_HANDOFF_RECENTER_T ?? 0.70));
    if (this.handoffActive) this.handoffT += dt;
    const holdActive = this.handoffActive && this.handoffT < holdDur + recenterDur;
    const recenterU = this.handoffActive ? Math.max(0, Math.min(1, (this.handoffT - holdDur) / recenterDur)) : 1;
    const recenterRamp = recenterU * recenterU * (3 - 2 * recenterU);
    if (this.handoffActive && !holdActive) this.handoffActive = false;
    for (let i = 0; i < body.dofs.length; i++) {
      this.qRef[i] = body.dofs[i]!.angle;
      this.ff[i] = 0;
      this.kp[i] = Number.NaN;
      this.kd[i] = Number.NaN;
    }
    body.gravityComp(this.tauGravity, -9.81);
    for (let i = 0; i < body.dofs.length; i++) {
      const d = body.dofs[i]!;
      if (!/^(spine|neck)_/.test(d.name)) continue;
      this.qRef[i] = ctx.upperOnly ? d.angle : (baseAng(d.name, d.axis) ?? 0);
      this.tauGravity[i] = ctx.upperOnly ? 0 : baseTq(d.name, d.axis);
      // Use the stand table's natural S-curve target and enough damping; a
      // qRef=0 PD after a deep squat overshoots and looks like a stiff zombie.
      this.kp[i] = ctx.upperOnly ? 0 : Math.abs(Number(env.SQC_STAND_UPPER_KP ?? 120));
      this.kd[i] = ctx.upperOnly ? 0 : Math.abs(Number(env.SQC_STAND_UPPER_KD ?? 60));
    }
    const li = body.indexByKey.get('foot_l') ?? -1;
    const ri = body.indexByKey.get('foot_r') ?? -1;
    const lp = li >= 0 ? body.bodies[li]!.translation() : { x: 0, z: 0 };
    const rp = ri >= 0 ? body.bodies[ri]!.translation() : { x: 0, z: 0 };
    const midX = (lp.x + rp.x) / 2;
    const midZ = (lp.z + rp.z) / 2;
    const comX = ctx.sensors.com[0] ?? 0;
    const comZ = ctx.sensors.com[2] ?? 0;
    const waistK = Number(env.V3_LOWER_WAIST_DIR ?? 0);
    for (let i = 0; i < body.dofs.length; i++) {
      const d = body.dofs[i]!;
      if (/^(spine|neck)_/.test(d.name)) {
        if (!ctx.upperOnly && waistK !== 0) {
          if (d.axis === 0) this.ff[i] += 0.30 * waistK * (midZ - comZ);
          if (d.axis === 2) this.ff[i] += 0.30 * waistK * (midX - comX);
        }
      }
    }
    const legTau = new Float64Array(body.dofs.length);
    const supportCap = beginSupportCapture();
    ctx.supportClean?.('r');
    ctx.supportClean?.('l');
    endSupportCapture();
    for (const [i, t] of supportCap) legTau[i] = t;
    if (supportCap.size === 0) standLegTorque(ctx, legTau);
    const sagDamp = Number(env.V3_LOWER_SAG_DAMP ?? 50);
    if (sagDamp !== 0) {
      const vX = ctx.sensors.comVel[0] ?? 0;
      for (let i = 0; i < body.dofs.length; i++) {
        const d = body.dofs[i]!;
        if (d.axis === 2 && /^(hip|knee|foot)_/.test(d.name)) legTau[i] = legTau[i]! - sagDamp * vX;
      }
    }
    for (let i = 0; i < body.dofs.length; i++) {
      const d = body.dofs[i]!;
      if (!/^(hip|knee|foot|ankle)_/.test(d.name)) continue;
      // Stand servo: hip/knee (all axes) hold the standard standing target
      // with real PD + preserved leg gravityComp; no rise residual torque.
      if (/^(hip|knee)_/.test(d.name)) {
        this.qRef[i] = holdActive ? this.qHandoff[i]! * (1 - recenterRamp) : 0;
        this.kp[i] = Math.abs(Number(env.SQC_STAND_LEG_KP ?? 300));
        const kdWanted = Math.abs(Number(env.SQC_STAND_LEG_KD ?? 12));
        const dtPD = Math.max(1e-4, ctx.world.dt || 1 / 480);
        const inertia = Math.max(1e-6, Number((d as unknown as { inertiaLow?: number }).inertiaLow ?? d.inertia ?? 0.05));
        this.kd[i] = Math.min(kdWanted, Math.max(2, 0.6 * inertia / dtPD));
      } else {
        this.qRef[i] = d.angle;
        this.kp[i] = Number.NaN;
        this.kd[i] = Number.NaN;
      }
      this.ff[i] = legTau[i]!;
    }
    this.output = {
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      kp: this.kp,
      kd: this.kd,
      support: ctx.world.perception.support,
      mode: this.id,
    };
    return this.output;
  }
}
