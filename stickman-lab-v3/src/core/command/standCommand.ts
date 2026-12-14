import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
import { baseTq, baseAng } from '../servo/baseTable';
import { standLegTorque } from './standLegSupport';
import { beginSupportCapture, endSupportCapture } from '../servo/supportClean';
import { stepStandHandoff } from '../riseServo/standHandoff';

export class StandCommand implements LowerBodyCommand {
  readonly id = 'stand' as const;
  private readonly qRef: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private output: LowerBodyOutput | null = null;

  constructor(n: number) {
    this.qRef = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.kp = new Float64Array(n).fill(Number.NaN);
    this.kd = new Float64Array(n).fill(Number.NaN);
  }

  reset(): void {
    this.qRef.fill(0);
    this.tauGravity.fill(0);
    this.ff.fill(0);
    this.kp.fill(Number.NaN);
    this.kd.fill(Number.NaN);
    this.output = null;
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const body = ctx.world.body;
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const handoff = stepStandHandoff(ctx.world, ctx.dt);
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
      if (/^(spine\d*|neck)$/.test(d.name)) {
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
      if (handoff) {
        // Dedicated handoff layer: hip/knee PD follows the blended reference
        // (captured handoff pose -> standard stand), with leg gravityComp
        // kept and rise torque ff faded out through handoff.ff.
        if (/^(hip|knee)_/.test(d.name)) {
          this.qRef[i] = handoff.qRef[i]!;
          this.kp[i] = Math.abs(Number(env.SQC_STAND_LEG_KP ?? 300));
          this.kd[i] = Math.abs(Number(env.SQC_STAND_LEG_KD ?? 30));
        } else {
          this.qRef[i] = d.angle;
          this.kp[i] = Number.NaN;
          this.kd[i] = Number.NaN;
        }
        this.ff[i] = legTau[i]! + handoff.ff[i]!;
      } else {
        // Ordinary stand / pre-rise path: keep the original behavior unchanged.
        this.qRef[i] = d.angle;
        this.tauGravity[i] = 0;
        this.kp[i] = Number.NaN;
        this.kd[i] = Number.NaN;
        this.ff[i] = legTau[i]!;
      }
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
