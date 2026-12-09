import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
import { samplePPath, axialBaselines, foot1AxialTarget, footMidZ } from './squatCommon';
import { riseStage0 } from './squatRiseStage0';
import { riseStage1 } from './squatRiseStage1';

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
  private pathT = 0;
  private startClock = -1;
  private runId = 0;
  private done = false;

  constructor(n: number) {
    this.qRef = new Float64Array(n); this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n); this.kp = new Float64Array(n);
    this.kd = new Float64Array(n); this.q0 = new Float64Array(n);
  }

  reset(): void {
    const rg = globalThis as unknown as { __SQC_RISE_RUN?: number };
    this.runId = (rg.__SQC_RISE_RUN ?? 0) + 1; rg.__SQC_RISE_RUN = this.runId;
    this.t = 0; this.pathT = 0; this.startClock = -1; this.done = false; this.q0Valid = false;
    this.qRef.fill(0); this.tauGravity.fill(0); this.ff.fill(0);
    this.kp.fill(0); this.kd.fill(0); this.q0.fill(0);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const w = ctx.world; const body = w.body; const n = body.dofs.length;
    // 相位跟随共享交接时钟；物理状态不重置，只把起立相位从交接瞬间开始。
    const handoff = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF;
    if (!handoff) {
      // 交接前 rise 命令不得接管；保持蹲下侧现有控制。
      return {
        qRef: this.qRef, noPd: new Set<number>(), tauGravity: this.tauGravity, ff: this.ff,
        support: w.perception.support, mode: this.id, kp: this.kp, kd: this.kd, latLocked: false, delegate: true,
      };
    }
    if (this.startClock < 0) this.startClock = w.clock;
    const phase = Math.max(0, w.clock - this.startClock);
    this.t = phase;
    if (!this.q0Valid) { for (let i = 0; i < n; i++) this.q0[i] = body.dofs[i]!.angle; this.q0Valid = true; }

    const st0 = riseStage0(w);
    const st1 = riseStage1(w, st0);
    // 无状态机，但 command 必须消费 stage0/1：抓地和支撑可行时才推进路径。
    const pathOk = st0.gripBoth && st1.feasible;
    if (pathOk && !this.done) this.pathT = Math.min(100, this.pathT + Math.max(0, Math.min(0.02, ctx.dt)));

    const riseT = Math.max(0.3, num('SQR_T', 1.5));
    const pdHoldT = Math.max(0, num('SQR_RISE_PD_HOLD_T', 0.10));
    const tPath = Math.max(0, this.pathT - pdHoldT);
    const entry = smooth(tPath / 0.35);
    const holdT = clamp(num('SQR_HOLD_T', 0.4), 0.05, riseT * 0.7);
    const upU = smooth(tPath / riseT);
    const legU = smooth((tPath - holdT) / Math.max(1e-3, riseT - holdT));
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
      const grip = sd === 'l' ? st0.gripL : st0.gripR;
      if (f0 >= 0) this.qRef[f0] = this.qRef[f0]! + grip.footTarget[0] * grip.targetWeight;
      const f2 = body.dofByName(`foot_${sd}`, 2);
      if (f2 >= 0) this.qRef[f2] = this.qRef[f2]! + grip.footTarget[2] * grip.targetWeight;
    }
    setAng('spine1', 2, kUp.sp1, 300, 40); setAng('spine2', 2, kUp.sp2, 300, 40);
    setAng('spine3', 2, kUp.sp3, 300, 40); setAng('neck', 2, kUp.neck, 60, 8);
    const fcl = st0.l; const fcr = st0.r;
    {
      const g = globalThis as { __SQC_RISE_TRAIL?: Array<Record<string, number | string>> };
      const trail = g.__SQC_RISE_TRAIL ?? (g.__SQC_RISE_TRAIL = []);
      trail.push({ t: +this.pathT.toFixed(3), p: +legU.toFixed(3), fzL: +fcl.fzFiltered.toFixed(1), fzR: +fcr.fzFiltered.toFixed(1), footYL: +fcl.footY.toFixed(3), footYR: +fcr.footY.toFixed(3), stL: fcl.state, stR: fcr.state, copL: +fcl.copMarginNorm.toFixed(3), copR: +fcr.copMarginNorm.toFixed(3) });
      if (trail.length > 400) trail.shift();
    }
    const suppRise = st1;
    const copMargin = suppRise.minMargin;
    const feetOk = pathOk;
    const copAuth = feetOk
      ? clamp((copMargin - Math.abs(num('SQR_COP_MIN', 0.02))) / Math.max(1e-6, Math.abs(num('SQR_COP_SPAN', 0.10))), 0, 1)
      : 0;
    const ext = clamp(legU, 0, 1) * (0.5 + 0.5 * copAuth);
    const mass = Math.max(1, w.sk.massTotal);
    const ffHip = -Math.abs(num('SQR_HIP_FF_NM_KG', 0.58)) * mass * ext;
    const ffKnee = Math.abs(num('SQR_KNEE_FF_NM_KG', 0.95)) * mass * ext;
    const ffAnkle = Math.abs(num('SQR_ANKLE_FF_NM_KG', 0.30)) * mass * ext;
    for (const sd of ['l', 'r'] as const) { addFf(`hip_${sd}`, 2, ffHip); addFf(`knee_${sd}`, 2, ffKnee); addFf(`foot_${sd}`, 2, ffAnkle); }
    const supportScale = suppRise.supportScale;
    if (supportScale > 0 && (suppRise.contactL || suppRise.contactR)) {
      addFf('hip_l', 2, suppRise.hipL * supportScale); addFf('hip_r', 2, suppRise.hipR * supportScale);
      addFf('hip_l', 0, suppRise.hip0L * supportScale); addFf('hip_r', 0, suppRise.hip0R * supportScale);
      addFf('knee_l', 2, suppRise.kneeL * supportScale); addFf('knee_r', 2, suppRise.kneeR * supportScale);
      addFf('foot_l', 2, suppRise.ankleL * supportScale); addFf('foot_r', 2, suppRise.ankleR * supportScale);
    }

    // support-only 首段：只保留 stage1 支撑 FF 和当前 qRef，不跑 rise PD 力学。
    if (this.pathT < Math.max(0, num('SQR_RISE_PD_HOLD_T', 0.10))) {
      for (const sd of ['l', 'r'] as const) {
        for (const jn of ['hip', 'knee', 'foot'] as const) {
          for (const ax of [0, 1, 2] as const) {
            const i = body.dofByName(`${jn}_${sd}`, ax);
            if (i >= 0) { this.kp[i] = 0; this.kd[i] = 0; }
          }
        }
      }
    }

    // 交接力连续：前 0.25s 从 court 的 applied 力矩平滑过渡到起立命令的力。
    const hand = (globalThis as { __SQC_RISE_HANDOFF?: { torques?: Record<string, number> } }).__SQC_RISE_HANDOFF;
    const handT = Math.abs(num('SQR_HANDOFF_T', 0.25));
    const hu = hand && handT > 1e-6 ? smooth(this.t / handT) : 1;
    const supportOnlyNow = this.pathT < Math.max(0, num('SQR_RISE_PD_HOLD_T', 0.10));
    if (hand?.torques && hu < 1 && !supportOnlyNow) {
      // support FF 是基底；captured court torque 作为残余 ramp 掉，slip 时一起撤掉。
      const handoffSafe = suppRise.supportScale;
      for (const sd of ['l', 'r'] as const) {
        for (const [jn, ax] of [['hip', 2], ['knee', 2], ['foot', 2]] as const) {
          const i = body.dofByName(`${jn}_${sd}`, ax);
          const src = hand.torques[`${jn}_${sd}`] ?? 0;
          if (i >= 0) this.ff[i] = this.ff[i]! + (1 - hu) * src * handoffSafe;
        }
      }
    }
    ctx.setComTarget?.(k.comX, footMidZ(body));

    if (this.pathT >= riseT + pdHoldT && feetOk && !this.done) { this.done = true; w.switchPoseState('stand'); }
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
      t: +this.pathT.toFixed(3), p: +legU.toFixed(3), pUp: +upU.toFixed(3), done: this.done ? 1 : 0,
      feetOk: feetOk ? 1 : 0, copMargin: +copMargin.toFixed(3), copAuth: +copAuth.toFixed(3),
      ffHip: +ffHip.toFixed(1), ffKnee: +ffKnee.toFixed(1), tSim: +w.clock.toFixed(3),
    };
    return {
      qRef: this.qRef, noPd: new Set<number>(), tauGravity: this.tauGravity, ff: this.ff,
      support: w.perception.support, mode: this.id, kp: this.kp, kd: this.kd, latLocked: false,
    };
  }
}
