import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
import { samplePPath, axialBaselines, foot1AxialTarget, footMidZ } from './squatCommon';
import { computeSquatSupport } from './squatSupport';
import { sampleFootContact } from '../servo/footContact';

const smooth = (u: number): number => { const x = Math.max(0, Math.min(1, u)); return x * x * (3 - 2 * x); };
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** 独立起立命令：只复用 squatCommon 纯函数和只读接触检测；不读 squat/court/stage1 状态。 */
export class SquatRiseCommand implements LowerBodyCommand {
  readonly id = 'squatRise' as const;
  private readonly qRef: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private readonly q0: Float64Array;
  private q0Valid = false;
  private t = 0;
  private done = false;
  private gBuf: Float64Array | null = null;
  private sBuf: Float64Array | null = null;

  constructor(n: number) {
    this.qRef = new Float64Array(n); this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n); this.kp = new Float64Array(n);
    this.kd = new Float64Array(n); this.q0 = new Float64Array(n);
  }

  reset(): void {
    this.t = 0; this.done = false; this.q0Valid = false;
    this.qRef.fill(0); this.tauGravity.fill(0); this.ff.fill(0);
    this.kp.fill(0); this.kd.fill(0); this.q0.fill(0);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const w = ctx.world; const body = w.body; const n = body.dofs.length;
    this.t += ctx.dt;
    if (!this.q0Valid) { for (let i = 0; i < n; i++) this.q0[i] = body.dofs[i]!.angle; this.q0Valid = true; }

    const riseT = Math.max(0.3, num('SQR_T', 1.5));
    const holdT = clamp(num('SQR_HOLD_T', 0.4), 0.05, riseT * 0.7);
    const settleT = clamp(num('SQR_SETTLE_T', 0.3), 0, riseT * 0.4);
    const legT = Math.max(holdT + 1e-3, riseT - settleT);
    const entry = smooth(this.t / 0.35);
    const upU = smooth(this.t / holdT);
    const legU = smooth((this.t - holdT) / (legT - holdT));
    const k = samplePPath(1 - legU);
    const kUp = samplePPath(1 - upU);

    for (let i = 0; i < n; i++) {
      const d = body.dofs[i]!; const lim = Math.max(Math.abs(d.min), Math.abs(d.max), 0.3);
      this.qRef[i] = d.angle; this.tauGravity[i] = 0; this.ff[i] = 0;
      this.kp[i] = (0.5 * d.tauMax) / lim; this.kd[i] = 0.02 * Math.max(10, d.tauMax);
    }
    const setAng = (name: string, axis: number, v: number, kp: number, kd: number): void => {
      const i = body.dofByName(name, axis); if (i < 0) return;
      this.qRef[i] = v; this.kp[i] = kp; this.kd[i] = kd;
    };
    const addFf = (name: string, axis: number, v: number): void => {
      const i = body.dofByName(name, axis); if (i >= 0) this.ff[i] = this.ff[i]! + v;
    };

    const axial = axialBaselines(this.q0, body);
    for (const sd of ['l', 'r'] as const) {
      const f0 = body.dofByName(`foot_${sd}`, 0);
      if (f0 >= 0) { this.qRef[f0] = this.q0[f0]!; this.kp[f0] = 600; this.kd[f0] = 60; }
      const h0 = body.dofByName(`hip_${sd}`, 0);
      if (h0 >= 0) { this.qRef[h0] = this.q0[h0]!; this.kp[h0] = 800; this.kd[h0] = 30; }
      const k0 = body.dofByName(`knee_${sd}`, 0);
      if (k0 >= 0) { this.qRef[k0] = this.q0[k0]!; this.kp[k0] = 500; this.kd[k0] = 20; }
      setAng(`hip_${sd}`, 2, this.q0[body.dofByName(`hip_${sd}`, 2)]! * (1 - entry) + k.hip * entry, 300, 45);
      setAng(`knee_${sd}`, 2, this.q0[body.dofByName(`knee_${sd}`, 2)]! * (1 - entry) + k.knee * entry, 550, 55);
      setAng(`foot_${sd}`, 2, this.q0[body.dofByName(`foot_${sd}`, 2)]! * (1 - entry) + k.ankle * entry, 800, 80);
      setAng(`shoulder_${sd}`, 2, kUp.shoulder, 80, 10);
      const h1 = body.dofByName(`hip_${sd}`, 1); const k1 = body.dofByName(`knee_${sd}`, 1); const f1 = body.dofByName(`foot_${sd}`, 1);
      if (h1 >= 0) { this.qRef[h1] = axial.hip1; this.kp[h1] = 300; this.kd[h1] = 10; }
      if (k1 >= 0) { this.qRef[k1] = axial.knee1; this.kp[k1] = 300; this.kd[k1] = 10; }
      if (f1 >= 0 && h1 >= 0) {
        const hRel = this.qRef[h1]! - axial.hip1; const kRel = k1 >= 0 ? this.qRef[k1]! - axial.knee1 : 0;
        this.qRef[f1] = foot1AxialTarget(axial.foot1, hRel, kRel);
        this.kp[f1] = 300; this.kd[f1] = 20;
      }
    }
    setAng('spine1', 2, kUp.sp1, 300, 40); setAng('spine2', 2, kUp.sp2, 300, 40);
    setAng('spine3', 2, kUp.sp3, 300, 40); setAng('neck', 2, kUp.neck, 60, 8);
    if (!this.gBuf || this.gBuf.length !== n) { this.gBuf = new Float64Array(n); this.sBuf = new Float64Array(n); }
    computeSquatSupport(body, this.gBuf, this.sBuf!, this.tauGravity);

    const fcl = sampleFootContact(w, 'l'); const fcr = sampleFootContact(w, 'r');
    const copMargin = Math.min(fcl.copMarginNorm, fcr.copMarginNorm);
    const feetOk = fcl.contact && fcr.contact && copMargin >= Math.abs(num('SQR_FEET_COP_MIN', 0.01));
    const copAuth = feetOk
      ? clamp((copMargin - Math.abs(num('SQR_COP_MIN', 0.02))) / Math.max(1e-6, Math.abs(num('SQR_COP_SPAN', 0.10))), 0, 1)
      : 0;
    const ext = smooth((this.t - holdT) / Math.max(1e-3, legT - holdT)) * (0.5 + 0.5 * copAuth);
    const mass = Math.max(1, w.sk.massTotal);
    const ffHip = -Math.abs(num('SQR_HIP_FF_NM_KG', 0.58)) * mass * ext;
    const ffKnee = Math.abs(num('SQR_KNEE_FF_NM_KG', 0.95)) * mass * ext;
    const ffAnkle = Math.abs(num('SQR_ANKLE_FF_NM_KG', 0.30)) * mass * ext;
    for (const sd of ['l', 'r'] as const) { addFf(`hip_${sd}`, 2, ffHip); addFf(`knee_${sd}`, 2, ffKnee); addFf(`foot_${sd}`, 2, ffAnkle); }
    ctx.setComTarget?.(k.comX, footMidZ(body));

    if (this.t >= riseT && feetOk && !this.done) { this.done = true; w.switchPoseState('stand'); }
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
      t: +this.t.toFixed(3), p: +legU.toFixed(3), pUp: +upU.toFixed(3), done: this.done ? 1 : 0,
      feetOk: feetOk ? 1 : 0, copMargin: +copMargin.toFixed(3), copAuth: +copAuth.toFixed(3),
      ffHip: +ffHip.toFixed(1), ffKnee: +ffKnee.toFixed(1), tSim: +w.clock.toFixed(3),
    };
    return {
      qRef: this.qRef, noPd: new Set<number>(), tauGravity: this.tauGravity, ff: this.ff,
      support: w.perception.support, mode: this.id, kp: this.kp, kd: this.kd, latLocked: false,
    };
  }
}
