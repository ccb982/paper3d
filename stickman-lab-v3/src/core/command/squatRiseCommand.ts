import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
import { samplePPath } from '../actions';
import { computeSquatSupport } from './squatSupport';
import { sampleFootContact } from '../servo/footContact';

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (key: string, def: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[key]);
  return Number.isFinite(v) ? v : def;
};

/**
 * 独立起立命令层：不读 court/Stage1，不依赖伺服命令。
 * 自己写 qRef/kp/kd/tauGravity/ff，由唯一 PD 执行。
 *
 * 发力顺序：
 *   1) 脚预载 + CoP 余量：CoP 不够就降低伸展前馈，不硬蹬。
 *   2) 髋/膝伸展前馈：峰值合计约 1.5 N·m/kg（Yoshioka 2007）。
 *   3) 上身/髋先挺，腿再伸；站稳 settle 后切 stand。
 */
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
  private output: LowerBodyOutput | null = null;

  constructor(n: number) {
    this.qRef = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
    this.q0 = new Float64Array(n);
  }

  reset(): void {
    this.t = 0;
    this.done = false;
    this.q0Valid = false;
    this.output = null;
    this.qRef.fill(0);
    this.tauGravity.fill(0);
    this.ff.fill(0);
    this.kp.fill(0);
    this.kd.fill(0);
    this.q0.fill(0);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const w = ctx.world;
    const body = w.body;
    const n = body.dofs.length;
    this.t += ctx.dt;

    if (!this.q0Valid) {
      for (let i = 0; i < n; i++) this.q0[i] = body.dofs[i]!.angle;
      this.q0Valid = true;
    }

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
      const d = body.dofs[i]!;
      const lim = Math.max(Math.abs(d.min), Math.abs(d.max), 0.3);
      this.qRef[i] = d.angle;
      this.tauGravity[i] = 0;
      this.ff[i] = 0;
      this.kp[i] = (0.5 * d.tauMax) / lim;
      this.kd[i] = 0.02 * Math.max(10, d.tauMax);
    }

    const setAng = (name: string, axis: number, v: number, kp: number, kd: number): void => {
      const i = body.dofByName(name, axis);
      if (i < 0) return;
      this.qRef[i] = v;
      this.kp[i] = kp;
      this.kd[i] = kd;
    };
    const addFf = (name: string, axis: number, v: number): void => {
      const i = body.dofByName(name, axis);
      if (i >= 0) this.ff[i] = this.ff[i]! + v;
    };

    // 脚/腿/上身目标：上身先直，腿后伸；foot0 也由本命令 PD 写。
    for (const sd of ['l', 'r'] as const) {
      const f0 = body.dofByName(`foot_${sd}`, 0);
      if (f0 >= 0) {
        this.qRef[f0] = this.q0[f0]!;
        this.kp[f0] = Math.abs(num('SQC_SQR_FOOT0_KP', 500));
        this.kd[f0] = Math.abs(num('SQC_SQR_FOOT0_KD', 60));
      }
      const hip0 = body.dofByName(`hip_${sd}`, 0);
      if (hip0 >= 0) { this.qRef[hip0] = this.q0[hip0]!; this.kp[hip0] = 800; this.kd[hip0] = 30; }
      const knee0 = body.dofByName(`knee_${sd}`, 0);
      if (knee0 >= 0) { this.qRef[knee0] = this.q0[knee0]!; this.kp[knee0] = 500; this.kd[knee0] = 20; }
      for (const ax of [1] as const) {
        const i = body.dofByName(`hip_${sd}`, ax);
        if (i >= 0) { this.qRef[i] = this.q0[i]!; this.kp[i] = 300; this.kd[i] = 10; }
        const j = body.dofByName(`knee_${sd}`, ax);
        if (j >= 0) { this.qRef[j] = this.q0[j]!; this.kp[j] = 300; this.kd[j] = 10; }
        const f = body.dofByName(`foot_${sd}`, ax);
        if (f >= 0) { this.qRef[f] = this.q0[f]!; this.kp[f] = 120; this.kd[f] = 10; }
      }
      setAng(`hip_${sd}`, 2, this.q0[body.dofByName(`hip_${sd}`, 2)]! * (1 - entry) + k.hip * entry, 300, 45);
      setAng(`knee_${sd}`, 2, this.q0[body.dofByName(`knee_${sd}`, 2)]! * (1 - entry) + k.knee * entry, 550, 55);
      setAng(`foot_${sd}`, 2, this.q0[body.dofByName(`foot_${sd}`, 2)]! * (1 - entry) + k.ankle * entry, 800, 80);
      setAng(`shoulder_${sd}`, 2, kUp.shoulder, 80, 10);
    }
    setAng('spine1', 2, kUp.sp1, 300, 40);
    setAng('spine2', 2, kUp.sp2, 300, 40);
    setAng('spine3', 2, kUp.sp3, 300, 40);
    setAng('neck', 2, kUp.neck, 60, 8);

    if (!this.gBuf || this.gBuf.length !== n) { this.gBuf = new Float64Array(n); this.sBuf = new Float64Array(n); }
    computeSquatSupport(body, this.gBuf, this.sBuf!, this.tauGravity);

    // CoP 余量授权：脚没抓住就降低伸展前馈，先把支撑保住。
    const fcl = sampleFootContact(w, 'l');
    const fcr = sampleFootContact(w, 'r');
    const copMargin = Math.min(fcl.copMarginNorm, fcr.copMarginNorm);
    const copAuth = fcl.contact && fcr.contact
      ? clamp((copMargin - Math.abs(num('SQR_COP_MIN', 0.03))) / Math.max(1e-6, Math.abs(num('SQR_COP_SPAN', 0.12))), 0, 1)
      : 0;
    const ext = smooth((this.t - holdT) / Math.max(1e-3, legT - holdT)) * (0.35 + 0.65 * copAuth);
    const mass = Math.max(1, w.sk.massTotal);
    // Yoshioka 2007：hip+knee 峰值合计 ≥1.53 N·m/kg；这里按质量给前馈峰值。
    const ffHip = -Math.abs(num('SQR_HIP_FF_NM_KG', 0.58)) * mass * ext;
    const ffKnee = Math.abs(num('SQR_KNEE_FF_NM_KG', 0.95)) * mass * ext;
    const ffAnkle = Math.abs(num('SQR_ANKLE_FF_NM_KG', 0.30)) * mass * ext;
    for (const sd of ['l', 'r'] as const) {
      addFf(`hip_${sd}`, 2, ffHip);
      addFf(`knee_${sd}`, 2, ffKnee);
      addFf(`foot_${sd}`, 2, ffAnkle);
    }
    (globalThis as { __SQC_RISE_FORCE?: unknown }).__SQC_RISE_FORCE = {
      t: +this.t.toFixed(3), legU: +legU.toFixed(3), ext: +ext.toFixed(3),
      copMargin: +copMargin.toFixed(4), copAuth: +copAuth.toFixed(3),
      ffHip: +ffHip.toFixed(1), ffKnee: +ffKnee.toFixed(1), ffAnkle: +ffAnkle.toFixed(1),
      mass: +mass.toFixed(1), tSim: +w.clock.toFixed(3),
    };

    ctx.setComTarget?.(k.comX, 0);
    const noPd = new Set<number>();
    this.output = {
      qRef: this.qRef,
      noPd,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support: w.perception.support,
      mode: this.id,
      kp: this.kp,
      kd: this.kd,
      latLocked: false,
    };

    if (this.t >= riseT && !this.done) {
      this.done = true;
      w.switchPoseState('stand');
    }
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
      t: +this.t.toFixed(3), p: +legU.toFixed(3), pUp: +upU.toFixed(3),
      done: this.done ? 1 : 0, tSim: +w.clock.toFixed(3),
    };
    return this.output;
  }
}
