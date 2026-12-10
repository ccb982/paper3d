import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
import { samplePPath, axialBaselines, foot1AxialTarget, footMidZ } from './squatCommon';
import { riseStage0 } from './squatRiseStage0';
import { riseStage1 } from './squatRiseStage1';
import { riseStage1V2 } from './squatRiseStage1V2';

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
  private prevRiseU = 0;
  private exit: 'run' | 'success' | 'timeout' = 'run';

  constructor(n: number) {
    this.qRef = new Float64Array(n); this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n); this.kp = new Float64Array(n);
    this.kd = new Float64Array(n); this.q0 = new Float64Array(n);
  }

  reset(): void {
    const rg = globalThis as unknown as { __SQC_RISE_RUN?: number };
    this.runId = (rg.__SQC_RISE_RUN ?? 0) + 1; rg.__SQC_RISE_RUN = this.runId;
    this.t = 0; this.pathT = 0; this.startClock = -1; this.done = false; this.q0Valid = false;
    this.prevRiseU = 0; this.exit = 'run';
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
    const st1 = num('SQR_STAGE1_V2', 0) !== 0
      ? riseStage1V2(w, st0, { riseU: this.prevRiseU, comVel: ctx.sensors.comVel })
      : riseStage1(w, st0, { riseU: this.prevRiseU });
    // 无状态机，但 command 必须消费 stage0/1：抓地和支撑可行时才推进路径。
    const pathOk = st0.gripBoth && st1.feasible;
    if (pathOk && !this.done) this.pathT = Math.min(100, this.pathT + Math.max(0, Math.min(0.02, ctx.dt)));

    const riseT = Math.max(0.3, num('SQR_T', 2.5));
    const pdHoldT = Math.max(0, num('SQR_RISE_PD_HOLD_T', 0.02));
    const tPath = Math.max(0, this.pathT - pdHoldT);
    const entry = smooth(tPath / 0.35);
    const holdT = clamp(num('SQR_HOLD_T', 0.05), 0.0, riseT * 0.7);
    const upU = smooth(tPath / riseT);
    const legU = smooth((tPath - holdT) / Math.max(1e-3, riseT - holdT));
    const k = samplePPath(1 - legU);
    const kUp = samplePPath(1 - upU);
    this.prevRiseU = legU;

    for (let i = 0; i < n; i++) {
      const d = body.dofs[i]!; const lim = Math.max(Math.abs(d.min), Math.abs(d.max), 0.3);
      this.qRef[i] = d.angle; this.tauGravity[i] = 0; this.ff[i] = 0;
      this.kp[i] = (0.5 * d.tauMax) / lim; this.kd[i] = 0.02 * Math.max(10, d.tauMax);
    }
    // 保持段用交接快照（q0）做路径起点：路径没启动时不允许 q0 跟随当前角，
    // 否则保持段会一边漂一边改目标，路径推进时从已塌的姿态开始。
    const holding = legU < 0.02;
    // V2 的支撑 FF 是连续的；路径 PD 若一上来就全增益，会在路径刚推进时
    // 和支撑叠加蹬飞。按路径进度缓慢接管。
    const useV2 = num('SQR_STAGE1_V2', 0) !== 0;
    const pdRamp = Math.abs(num('SQR_RISE_PD_RAMP', 0.35));
    const pdGain = useV2 && pdRamp > 1e-6 ? smooth(tPath / pdRamp) : 1;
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
      if (f0 >= 0) { this.qRef[f0] = this.q0[f0]! * (1 - entry); this.kp[f0] = Math.abs(num('SQR_FOOT0_KP', 600)); this.kd[f0] = Math.abs(num('SQR_FOOT0_KD', 60)); }
      const h0 = body.dofByName(`hip_${sd}`, 0);
      if (h0 >= 0) { this.qRef[h0] = this.q0[h0]! * (1 - entry); this.kp[h0] = Math.abs(num('SQR_HIP0_KP', 800)); this.kd[h0] = Math.abs(num('SQR_HIP0_KD', 30)); }
      const k0 = body.dofByName(`knee_${sd}`, 0);
      if (k0 >= 0) { this.qRef[k0] = this.q0[k0]! * (1 - entry); this.kp[k0] = Math.abs(num('SQR_KNEE0_KP', 500)); this.kd[k0] = Math.abs(num('SQR_KNEE0_KD', 20)); }
      const hipTgt = this.q0[body.dofByName(`hip_${sd}`, 2)]! * (1 - entry) + k.hip * entry;
      const kneeTgt = this.q0[body.dofByName(`knee_${sd}`, 2)]! * (1 - entry) + k.knee * entry;
      setAng(`hip_${sd}`, 2, hipTgt, Math.abs(num('SQR_HIP_KP', 300)) * pdGain, Math.abs(num('SQR_HIP_KD', 20)) * pdGain);
      setAng(`knee_${sd}`, 2, kneeTgt, Math.abs(num('SQR_KNEE_KP', 500)) * pdGain, Math.abs(num('SQR_KNEE_KD', 25)) * pdGain);
      setAng(`foot_${sd}`, 2, this.q0[body.dofByName(`foot_${sd}`, 2)]! * (1 - entry) + k.ankle * entry, Math.abs(num('SQR_ANKLE_KP', 300)), Math.abs(num('SQR_ANKLE_KD', 30)));
      setAng(`shoulder_${sd}`, 2, kUp.shoulder, 80, 10);
      const h1 = body.dofByName(`hip_${sd}`, 1); const k1 = body.dofByName(`knee_${sd}`, 1); const f1 = body.dofByName(`foot_${sd}`, 1);
      const axialK = 1 - entry;
      if (h1 >= 0) { this.qRef[h1] = axial.hip1 * axialK; this.kp[h1] = 300; this.kd[h1] = 10; }
      if (k1 >= 0) { this.qRef[k1] = axial.knee1 * axialK; this.kp[k1] = 300; this.kd[k1] = 10; }
      if (f1 >= 0 && h1 >= 0) {
        const hRel = this.qRef[h1]! - axial.hip1 * axialK;
        const kRel = k1 >= 0 ? this.qRef[k1]! - axial.knee1 * axialK : 0;
        this.qRef[f1] = foot1AxialTarget(axial.foot1 * axialK, hRel, kRel);
        this.kp[f1] = 300; this.kd[f1] = 20;
      }
      const grip = sd === 'l' ? st0.gripL : st0.gripR;
      if (grip.targetWeight > 0) {
        // Stage0 抓地：直接消费 FootAnkleModule 的脚绝对目标（世界足姿保持 + CoP 微调）。
        for (const ax of [0, 1, 2] as const) {
          const fi = body.dofByName(`foot_${sd}`, ax);
          if (fi >= 0) {
            this.qRef[fi] = grip.footQRef[ax];
            this.kp[fi] = Math.max(1, grip.footKp[ax]);
            this.kd[fi] = Math.max(0, grip.footKd[ax]);
          }
        }
      }
      if (num('SQR_RISE_FOOT_PD', 1) === 0) {
        for (const ax of [0, 1, 2] as const) {
          const fi = body.dofByName(`foot_${sd}`, ax);
          if (fi >= 0) { this.kp[fi] = 0; this.kd[fi] = 0; }
        }
      }
    }
    setAng('spine1', 2, kUp.sp1, 300, 40); setAng('spine2', 2, kUp.sp2, 300, 40);
    setAng('spine3', 2, kUp.sp3, 300, 40); setAng('neck', 2, kUp.neck, 60, 8);
    const fcl = st0.l; const fcr = st0.r;
    {
      const g = globalThis as { __SQC_RISE_TRAIL?: Array<Record<string, number | string>> };
      const trail = g.__SQC_RISE_TRAIL ?? (g.__SQC_RISE_TRAIL = []);
      trail.push({ t: +this.pathT.toFixed(3), tSim: +w.clock.toFixed(3), p: +legU.toFixed(3), fzL: +fcl.fzFiltered.toFixed(1), fzR: +fcr.fzFiltered.toFixed(1), footYL: +fcl.footY.toFixed(3), footYR: +fcr.footY.toFixed(3), stL: fcl.state, stR: fcr.state, copL: +fcl.copMarginNorm.toFixed(3), copR: +fcr.copMarginNorm.toFixed(3), comVy: +(ctx.sensors.comVel?.[1] ?? 0).toFixed(3), hipYL: +(w.body.dofs[w.body.dofByName('hip_l',0)]?.anchorWorld[1] ?? 0).toFixed(3) });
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
    // 支撑 FF 按脚接触逐侧写入：单脚丢失时只让保留脚托住，绝不给离地脚继续加支撑。
    const supportScale = suppRise.supportScale;
    // court 捕获的是“瞬时 applied”，含交接瞬间的 PD/速度分量；直接回放会过托（实测 fz 118%mg）。
    // 先给一个可标定的比例，避免保持段自己把身体蹬起来。
    const supportFfScale = Math.abs(num('SQR_RISE_SUPPORT_SCALE', 1.0));
    const fzScale = supportFfScale;
    if (supportScale > 0) {
      for (const sd of ['l', 'r'] as const) {
        const contact = sd === 'l' ? suppRise.contactL : suppRise.contactR;
        if (!contact) continue;
        addFf(`hip_${sd}`, 2, (sd === 'l' ? suppRise.hipL : suppRise.hipR) * supportScale * fzScale);
        addFf(`hip_${sd}`, 0, (sd === 'l' ? suppRise.hip0L : suppRise.hip0R) * supportScale);
        addFf(`knee_${sd}`, 2, (sd === 'l' ? suppRise.kneeL : suppRise.kneeR) * supportScale * fzScale);
        addFf(`foot_${sd}`, 2, (sd === 'l' ? suppRise.ankleL : suppRise.ankleR) * supportScale * fzScale);
      }
    }

    // 离地腿不追蹲姿/内收目标，只保留阻尼；双脚都离地时也不再往内拽。
    for (const sd of ['l', 'r'] as const) {
      const contact = sd === 'l' ? st0.contactL : st0.contactR;
      if (contact) continue;
      const flightKd = Math.abs(num('SQR_FLIGHT_KD', 20));
      for (const jn of ['hip', 'knee', 'foot'] as const) {
        for (const ax of [0, 1, 2] as const) {
          const i = body.dofByName(`${jn}_${sd}`, ax);
          if (i >= 0) {
            this.kp[i] = 0;
            this.kd[i] = flightKd;
            this.qRef[i] = body.dofs[i]!.angle;
            this.ff[i] = 0;
          }
        }
      }
    }
    // 保持段 support-only：hip/knee 前馈由 Stage1 出，PD 必须让位，否则 -kd*vel
    // 会在交接后几毫秒内把支撑前馈抵消（实测髋净力矩 6ms 从 -51 变 -2）。
    if (holding && num('SQR_RISE_HOLD_PD', 0) === 0) {
      const holdKd = Math.abs(num('SQR_RISE_HOLD_KD', num('SQR_STAGE1_V2', 0) !== 0 ? 5 : 0));
      for (const sd of ['l', 'r'] as const) {
        if (!(sd === 'l' ? st0.contactL : st0.contactR)) continue; // 离地腿保留 flight damping
        for (const jn of ['hip', 'knee'] as const) {
          const i = body.dofByName(`${jn}_${sd}`, 2);
          if (i >= 0) { this.kp[i] = 0; this.kd[i] = holdKd; }
        }
      }
    }
    // 保持段直接沿用 court 已验证的力矩；路径推进 (legU) 后再交给 Stage1 实时支撑。
    const hand = (globalThis as { __SQC_RISE_HANDOFF?: { torques?: Record<string, number> } }).__SQC_RISE_HANDOFF;
    // court 捕获力矩只做短时力连续；不能按 legU 淡出——legU 会被支撑门卡在 0，导致 Stage1 永远接不上。
    const useCourtFF = num('SQR_USE_COURT_FF', 0) !== 0;
    const handT = Math.max(0.02, Math.abs(num('SQR_HANDOFF_T', 0.15)));
    const handW = useCourtFF ? 1 - smooth(this.t / handT) : 0;
    if (hand?.torques && handW > 1e-6) {
      for (const sd of ['l', 'r'] as const) {
        if (!(sd === 'l' ? suppRise.contactL : suppRise.contactR)) continue;
        const safe = suppRise.supportScale;
        if (safe <= 0) continue;
        for (const [jn, ax] of [['hip', 2], ['knee', 2], ['foot', 2]] as const) {
          const i = body.dofByName(`${jn}_${sd}`, ax);
          const src = hand.torques[`${jn}_${sd}`] ?? 0;
          if (i >= 0) {
            const base = this.ff[i]!;
            this.ff[i] = base * (1 - handW) + src * handW * safe;
          }
        }
      }
    }
    ctx.setComTarget?.(k.comX, footMidZ(body));

    // 失败出口：路径长期无法推进时也要交还 authority，不能永久锁在 rise。
    const success = this.pathT >= riseT + pdHoldT && feetOk;
    const failT = riseT + pdHoldT + Math.max(0.5, Math.abs(num('SQR_RISE_TIMEOUT', 3.0)));
    if (!this.done && (success || this.t >= failT)) {
      this.done = true;
      this.exit = success ? 'success' : 'timeout';
      w.switchPoseState('stand');
    }
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
      t: +this.pathT.toFixed(3), p: +legU.toFixed(3), pUp: +upU.toFixed(3), done: this.done ? 1 : 0,
      feetOk: feetOk ? 1 : 0, copMargin: +copMargin.toFixed(3), copAuth: +copAuth.toFixed(3),
      ffHip: +ffHip.toFixed(1), ffKnee: +ffKnee.toFixed(1), tSim: +w.clock.toFixed(3),
      exit: this.exit, gripBoth: st0.gripBoth ? 1 : 0, feasible: st1.feasible ? 1 : 0,
      contactL: st1.contactL ? 1 : 0, contactR: st1.contactR ? 1 : 0, elapsed: +this.t.toFixed(3),
    };
    return {
      qRef: this.qRef, noPd: new Set<number>(), tauGravity: this.tauGravity, ff: this.ff,
      support: w.perception.support, mode: this.id, kp: this.kp, kd: this.kd, latLocked: false,
    };
  }
}
