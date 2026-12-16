import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
// pose helper is used by the command layer; support remains separate.
import { samplePPath, axialBaselines, foot1AxialTarget, footMidZ } from './squatCommon';
import { ankleLocalTarget } from '../riseServo/ankleLocal';
import { squatFrame } from '../riseServo/squat';
import { proposeFootPosture } from './footPosture';
import { poseFrame } from '../riseServo/poseFrame';
import { detectStage2 } from '../riseServo/stage2Detect';
import { updateStage2Gains } from '../riseServo/stage2Gains';
import { authorityStage2 } from '../riseServo/stage2Authority';
import { planStep } from '../riseServo/stepPlanner';
import { updateSquatStep } from '../riseServo/squatStepController';
import { updateStage3Gate } from '../riseServo/stage3Gate';
import { getSquatCourt } from '../squatCourtContext';
import { propose, PRI } from '../proposalBus';
import { getLastPoseRefs } from '../riseServo/poseLayer';
import {
  beginRiseSession, getRiseSession, publishOwner, type RiseSession,
} from '../riseServo/riseSession';
import { getPreviousStepReceipt } from '../riseServo/stepReceipt';


const smooth = (u: number): number => u * u * (3 - 2 * u);
const env = (): Record<string, string | undefined> =>
  ((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {});
const num = (key: string, def: number): number => {
  const v = Number(env()[key]);
  return Number.isFinite(v) ? v : def;
};

export class RiseCommand implements LowerBodyCommand {
  readonly id = 'squatRise' as const;
  private readonly qRef: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private t = 0;
  private output: LowerBodyOutput | null = null;
  private gBuf: Float64Array | null = null;
  private sBuf: Float64Array | null = null;
  private fzLp = 350;
  private fzRp = 350;
  private footMidZ = 0;
  private latLocked = false;
  private readonly q0: Float64Array;
  private q0Valid = false;
  private hipInRandom: number | null = null;
  private handoffSupportT = 0;

  constructor(n: number) {
    this.qRef = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
    this.q0 = new Float64Array(n);
  }

  reset(): void {
    (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = 0;
    (globalThis as { __SQC_HIP_BALANCE?: unknown }).__SQC_HIP_BALANCE = undefined;
    this.t = 0;
    this.qRef.fill(0);
    this.tauGravity.fill(0);
    this.ff.fill(0);
    this.kp.fill(0);
    this.kd.fill(0);
    this.fzLp = 350;
    this.fzRp = 350;
    this.footMidZ = 0;
    this.latLocked = false;
    this.hipInRandom = null;
    this.handoffSupportT = 0;
    this.q0.fill(0);
    this.q0Valid = false;
    this.output = null;
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = 1;
    const body = ctx.world.body;
    // The squat court enables a hard left/right mirror in Body.updateDofState.
    // Keeping it during rise erases the support asymmetry and can drive hip0/1
    // to huge mirrored angles. Rise is a two-leg independent controller.
    if (body.mirrorSymmetric) body.mirrorSymmetric = false;
    const handoffNow = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number; support?: Record<string, number> } }).__SQC_RISE_HANDOFF;
    let session = getRiseSession(ctx.world);
    if (handoffNow && (!session || !session.active || session.startedAt !== handoffNow.t)) {
      // Force generation must lock the hip/knee/ankle axial (lateral) axes at
      // the same time as the sagittal support torque; otherwise the support
      // force has no lateral reaction and the body drifts sideways.
      const owned: number[] = [];
      for (const [name, axis] of [
        ['hip_l', 0], ['hip_l', 1], ['hip_l', 2], ['hip_r', 0], ['hip_r', 1], ['hip_r', 2],
        ['knee_l', 0], ['knee_l', 1], ['knee_l', 2], ['knee_r', 0], ['knee_r', 1], ['knee_r', 2],
        ['foot_l', 0], ['foot_l', 1], ['foot_l', 2], ['foot_r', 0], ['foot_r', 1], ['foot_r', 2],
        ['spine1', 2], ['spine2', 2], ['spine3', 2], ['neck', 2],
      ] as const) {
        const i = body.dofByName(name, axis);
        if (i >= 0) owned.push(i);
      }
      session = beginRiseSession(ctx.world, owned);
      (globalThis as { __SQC_HIP_BALANCE?: unknown }).__SQC_HIP_BALANCE = undefined;
      const rec = getPreviousStepReceipt(ctx.world);
      if (rec) {
        session.hReceiptStep = rec.stamp.stepId;
        session.hReceiptOk = true;
        for (const i of session.owned) {
          session.lastApplied[i] = rec.applied[i] ?? 0;
          session.entryApplied[i] = session.lastApplied[i]!;
          session.lastFinal[i] = session.lastApplied[i]!;
        }
      } else {
        // 没有完整 H 回执：显式报缺，不把 R0 已清零的账本当 0。
        session.failedReason = 'missing-H-receipt';
        const support = handoffNow.support ?? {};
        for (const [name, axis] of [
          ['hip_l', 2], ['hip_r', 2], ['knee_l', 2], ['knee_r', 2], ['foot_l', 2], ['foot_r', 2],
        ] as const) {
          const i = body.dofByName(name, axis);
          if (i >= 0) session.lastApplied[i] = support[name] ?? 0;
        }
      }
      (globalThis as { __SQC_RISE_ENTRY_RECEIPT?: unknown }).__SQC_RISE_ENTRY_RECEIPT = rec
        ? { stepId: rec.stamp.stepId, t: +rec.stamp.t.toFixed(4), ok: session.hReceiptOk ? 1 : 0 }
        : { stepId: null, t: null, ok: 0 };
    }
    if (!session) return (this.output ??= {
      qRef: this.qRef, noPd: new Set<number>(), tauGravity: this.tauGravity, ff: this.ff,
      support: ctx.world.perception.support, mode: this.id, delegate: true,
      kp: this.kp, kd: this.kd, latLocked: false,
    });
    const isEntry = !session.entryCommitted;
    if (session.phase !== 'done' && session.phase !== 'failed') {
      session.phase = isEntry ? 'entry' : 'run';
    }
    // entry-hold is a test mode consumed by the continuity probe: keep the
    // motion reference at q0/p=1 while support/contact/feedback keep running.
    const entryHold = num('SQR_ENTRY_HOLD', 0) !== 0;
    const motionFrozen = isEntry || entryHold || session.phase === 'failed' || !!session.failedReason;
    // 只切命令层时，共享的蹲下更新序列必须继续跑；否则姿态/力链状态停在交接帧。
    const courtCtx = getSquatCourt(ctx.world);
    const court = courtCtx?.court ?? null;
    const ctl = courtCtx?.control ?? null;
    if (court && ctl) {
      const prevPlan = (globalThis as { __SQC_STEP_PLAN?: any }).__SQC_STEP_PLAN;
      // 起立初期保持双支撑：不执行步态，否则 CoP 一出界就抬脚，支撑立刻丢。
      const allowStep = num('SQR_RISE_ALLOW_STEP', 0) !== 0;
      if (allowStep) updateSquatStep(ctx.world, ctl, prevPlan);
      squatFrame(ctx.world, ctl, court);
      const footTargets = ctl.footAnkle.getTargets();
      if (footTargets) proposeFootPosture(ctx.world, footTargets, 'squat.footPosture');
      if (String(env().SQC_POSEREF ?? '1') === '1') poseFrame(ctx.world);
      const st2 = detectStage2(ctx.world, ctl);
      (globalThis as { __SQC_STAGE2_STATE?: unknown }).__SQC_STAGE2_STATE = st2;
      const plan = planStep((globalThis as { __SQC_STAGE0?: any }).__SQC_STAGE0, st2);
      if (!allowStep) plan.request = false;
      const stepReq = (globalThis as { __SQC_STEP_REQUEST?: { request?: boolean; side?: 'l' | 'r'; reason?: string } }).__SQC_STEP_REQUEST;
      if (allowStep && stepReq?.request) {
        plan.request = true;
        plan.side = stepReq.side === 'l' || stepReq.side === 'r' ? stepReq.side : plan.side;
        plan.reason = stepReq.reason ?? 'pre-loss-budget';
        if (Number.isFinite(plan.cpX)) plan.targetX = plan.cpX;
        if (Number.isFinite(plan.cpZ)) plan.targetZ = plan.cpZ;
      }
      (globalThis as { __SQC_STEP_PLAN?: unknown }).__SQC_STEP_PLAN = plan;
      updateStage3Gate(ctx.world, st2);
      updateStage2Gains(st2, ctx.dt, ctx.world);
      (globalThis as { __SQC_STAGE2_AUTHORITY?: unknown }).__SQC_STAGE2_AUTHORITY = authorityStage2(ctx.world);
    }
    // 身高回读：交接后 CoM/hip 抬了多少，掉支撑时记录终点。
    {
      const comY = ctx.sensors.com[1]!;
      const hLi = body.dofByName('hip_l', 2);
      const hRi = body.dofByName('hip_r', 2);
      const hipY = 0.5 * ((hLi >= 0 ? body.dofs[hLi]!.anchorWorld[1]! : comY) + (hRi >= 0 ? body.dofs[hRi]!.anchorWorld[1]! : comY));
      type H = { started: boolean; startComY: number; startHipY: number; maxComY: number; maxHipY: number; endComY: number | null; endHipY: number | null; fallAt: number | null };
      const g = globalThis as { __SQR_RISE_HEIGHT?: H };
      const h = g.__SQR_RISE_HEIGHT ?? (g.__SQR_RISE_HEIGHT = { started: false, startComY: comY, startHipY: hipY, maxComY: comY, maxHipY: hipY, endComY: null, endHipY: null, fallAt: null });
      if (!h.started) { h.started = true; h.startComY = comY; h.startHipY = hipY; h.maxComY = comY; h.maxHipY = hipY; }
      h.maxComY = Math.max(h.maxComY, comY);
      h.maxHipY = Math.max(h.maxHipY, hipY);
      const court = getSquatCourt(ctx.world)?.court ?? null;
      if (court && court.fall >= 0 && h.fallAt == null) { h.fallAt = +court.fall.toFixed(3); h.endComY = comY; h.endHipY = hipY; }
    }
    const fzL = body.footNormalForce('l', ctx.dt);
    const fzR = body.footNormalForce('r', ctx.dt);
    const both = fzL > 5 && fzR > 5;
    const dynGateRaw = Number((globalThis as { __SQC_STAGE1_DYNAMIC?: { gate?: number } }).__SQC_STAGE1_DYNAMIC?.gate);
    const dynGate = Number.isFinite(dynGateRaw) ? Math.max(0, Math.min(1, dynGateRaw)) : 1;
    const mg = Math.max(1, ctx.world.sk.massTotal * 9.81);
    const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ contact: boolean; gripState: string }> } }).__SQC_STAGE0;
    const feet = st0?.feet ?? [];
    const gripOk = feet.length >= 2 && !!feet[0]?.contact && !!feet[1]?.contact
      && feet.every((f) => f.gripState === 'stable' || f.gripState === 'partial');
    const supportGateOn = num('SQR_RISE_SUPPORT_GATE', 1) !== 0;
    const gripStrict = num('SQR_RISE_GRIP_STRICT', 0) !== 0;
    const st1 = (globalThis as { __SQC_STAGE1?: { feasible?: boolean } }).__SQC_STAGE1;
    const stageFeasible = st1?.feasible !== false;
    // 默认只看足载；gripState 噪声大，严格抓地可 env 开；Stage1 不可行也冻结 p。
    const supportOk = !supportGateOn || (stageFeasible && fzL > 0.2 * mg && fzR > 0.2 * mg && (!gripStrict || gripOk));
    const waitSupport = supportGateOn && !supportOk;
    // One motion acceptance for the step. Do not advance the phase from raw
    // foot force alone: require a fresh Stage1 candidate, support/grip quality,
    // and the previous step's execution receipt.
    const stgEarly = (globalThis as { __SQC_STAGE1_CMD?: { t?: number; valid?: number; hipL?: number; hipR?: number } }).__SQC_STAGE1_CMD;
    const stgFreshEarly = !!stgEarly && Number.isFinite(stgEarly.t)
      && Math.abs((stgEarly.t ?? -1) - ctx.world.clock) <= Math.max(1e-9, ctx.dt * 0.25);
    const mgSymEarly = Math.max(1, ctx.world.sk.massTotal * 9.81);
    const hLEarly = stgEarly?.hipL ?? 0, hREarly = stgEarly?.hipR ?? 0;
    const stgSymEarly = hLEarly * hREarly >= 0 && Math.abs(hLEarly - hREarly) <= 0.18 * mgSymEarly;
    const stage1Fresh = stgEarly?.valid === 1 && stgFreshEarly && stgSymEarly;
    const prevRec = getPreviousStepReceipt(ctx.world);
    let execOk = true;
    if (session.entryCommitted && prevRec) {
      for (const i of session.owned) {
        const want = session.lastFinal[i] ?? 0;
        const act = prevRec.applied[i] ?? 0;
        if (prevRec.saturated[i]) continue;
        const tol = 1e-3 + 0.01 * Math.max(1, Math.abs(want));
        if (!Number.isFinite(act) || Math.abs(act - want) > tol) { execOk = false; break; }
      }
    }
    const courtNow = getSquatCourt(ctx.world)?.court ?? null;
    const noFall = !courtNow || courtNow.fall < 0;
    const ss = (globalThis as { __SQC_SUPPORT_SOLVE?: {
      valid?: number; copMargin?: number; frictionMargin?: number; momentMargin?: number;
      anchorErr?: number; anchorTol?: number;
    } }).__SQC_SUPPORT_SOLVE;
    const anchorTol = Math.max(0.02, Number(ss?.anchorTol ?? 0.02));
    const anchorScaleBand = Math.max(0.001, Math.abs(num('SQR_RISE_ANCHOR_SCALE_BAND', 0.015)));
    const marginOk = !ss ? true : (ss.valid === 1
      && (ss.copMargin ?? 0) >= 0.08
      && (ss.frictionMargin ?? 0) >= 0.05
      && (ss.momentMargin ?? 0) >= 0.10
      && (ss.anchorErr ?? 1) <= anchorTol);
    // Contact quality is the SupportSolve margin snapshot (same-step contact,
    // CoP/friction/moment/anchor), not the noisy gripState label. The old
    // gripState gate froze p on stable, loaded feet.
    const feetContact = feet.length >= 2 && !!feet[0]?.contact && !!feet[1]?.contact;
    // De-freeze rise gating (architecture §0.10.7): support/margin quality
    // scales the phase rate continuously instead of freezing p while the
    // support/contact controllers keep pushing (which blew up foot velocity).
    // Only hard command-ownership/safety failures stop the phase.
    const canAdvance = !isEntry && !entryHold && !motionFrozen && !session.failedReason
      && noFall;
    session.motionAllowed = canAdvance;
    // MotionSolve uses the support reserve continuously: phase rate goes to 0
    // at the hard margin thresholds and reaches full rate only with comfort
    // margin. This is not a new controller; it only scales the phase increment.
    let motionScale = 1;
    if (ss) {
      const c01 = (v: number, lo: number, hi: number): number => Math.max(0, Math.min(1, (v - lo) / Math.max(1e-6, hi - lo)));
      const copScale = c01(ss.copMargin ?? 0, 0.08, 0.30);
      const fricScale = c01(ss.frictionMargin ?? 0, 0.05, 0.25);
      const momScale = c01(ss.momentMargin ?? 0, 0.10, 0.35);
      const ancScale = c01(anchorTol + anchorScaleBand - (ss.anchorErr ?? anchorTol), 0, anchorScaleBand);
      motionScale = Math.min(copScale, fricScale, momScale, ancScale);
    }
    const motionFloor = Math.max(0, Math.min(1, Math.abs(num('SQR_RISE_MOTION_MIN', 0.20))));
    const motionScaleOn = num('SQR_RISE_MOTION_SCALE', 1) !== 0;
    const hb = (globalThis as { __SQC_HIP_BALANCE?: {
      valid?: boolean; strategy?: string; hipStrategy?: number; hipBias?: number; authority?: number;
    } }).__SQC_HIP_BALANCE;
    const hipGateOn = num('SQR_RISE_HIP_BALANCE_GATE', 0) !== 0;
    let hipScale = 1;
    if (hipGateOn && hb && hb.valid) {
      const inten = Math.max(0, Math.min(1, Number(hb.hipStrategy) || 0));
      const gateMin = Math.max(0.05, Math.min(1, Math.abs(num('SQR_RISE_HIP_BALANCE_GATE_MIN', 0.15))));
      const gateK = Math.max(0, Math.min(1, Math.abs(num('SQR_RISE_HIP_BALANCE_GATE_K', 0.85))));
      const gateAnkle = Math.max(0.05, Math.min(1, Math.abs(num('SQR_RISE_HIP_BALANCE_GATE_ANKLE', 0.70))));
      const gateFail = Math.max(0.05, Math.min(1, Math.abs(num('SQR_RISE_HIP_BALANCE_GATE_FAIL', 0.15))));
      if (hb.strategy === 'hip') hipScale = Math.max(gateMin, 1 - gateK * inten);
      else if (hb.strategy === 'fail') hipScale = gateFail;
      else if (hb.strategy === 'ankle') hipScale = gateAnkle;
      motionScale = Math.min(motionScale, hipScale);
    }
    if (canAdvance) motionScale = Math.max(motionScale, motionFloor);
    if (canAdvance) this.t += ctx.dt * (motionScaleOn ? motionScale : 1);
    (globalThis as { __SQC_RISE_GATE?: unknown }).__SQC_RISE_GATE = {
      t: +ctx.world.clock.toFixed(3), fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
      gripL: feet[0]?.gripState ?? '-', gripR: feet[1]?.gripState ?? '-',
      gripOk: gripOk ? 1 : 0, supportOk: supportOk ? 1 : 0, stageFeasible: stageFeasible ? 1 : 0, wait: waitSupport ? 1 : 0,
      stage1Fresh: stage1Fresh ? 1 : 0, execOk: execOk ? 1 : 0, marginOk: marginOk ? 1 : 0,
      motionAllowed: canAdvance ? 1 : 0, motionScale: +motionScale.toFixed(3),
      hipScale: +hipScale.toFixed(3), hipStrategy: hb?.strategy ?? '-',
      riseT: +this.t.toFixed(3),
    };
    // 启动和过程走同一条路径：t=0 时 p=1、blend=0，qRef=q0，输出就是交接帧。
    // support gate 只冻结 t，不再走单独 wait-support 分支。
    const riseT = Math.max(0.3, num('SQR_T', 1.4));
    // 起立是蹲下的反向路径：p=1 蹲，p=0 站。
    let p = 1 - smooth(Math.min(1, this.t / riseT));
    p = Math.max(p, num('SQR_P_SUPPORT_MIN', 0.0));
    const k = samplePPath(p);
    const n = body.dofs.length;
    if (!this.q0Valid) {
      for (let i = 0; i < n; i++) this.q0[i] = body.dofs[i]!.angle;
      this.q0Valid = true;
    }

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
    const setTorque = (name: string, axis: number, v: number): void => {
      const i = body.dofByName(name, axis);
      if (i >= 0) this.ff[i] = this.ff[i]! + v;
    };

    const comErr = k.comX - ctx.sensors.com[0]!;
    // 基础支撑和 XCoM 回正共用一个 ankle 目标。
    const ankleTgt = ankleLocalTarget({
      p,
      comX: ctx.sensors.com[0]!,
      comVX: ctx.sensors.comVel[0]!,
      comY: ctx.sensors.com[1]!,
      targetX: k.comX,
    });
    const hipCorr = Math.max(-num('HIP_COM_MAX', 0.15), Math.min(num('HIP_COM_MAX', 0.15), -num('HIP_COM_K', 0) * comErr));
    (globalThis as { __SQC_RISE_HIP_CORR?: unknown }).__SQC_RISE_HIP_CORR = {
      t: +ctx.world.clock.toFixed(3), comX: +ctx.sensors.com[0]!.toFixed(4),
      targetX: +k.comX.toFixed(4), err: +comErr.toFixed(4), corr: +hipCorr.toFixed(4),
      k: num('HIP_COM_K', 0), p: +p.toFixed(3),
    };

    for (const sd of ['l', 'r'] as const) {
      setAng(`hip_${sd}`, 2, k.hip + hipCorr, 300, 0.02 * Math.max(10, body.dofByName(`hip_${sd}`, 2) >= 0 ? body.dofs[body.dofByName(`hip_${sd}`, 2)]!.tauMax : 220));
      setAng(`knee_${sd}`, 2, k.knee, 300, 0.02 * Math.max(10, body.dofByName(`knee_${sd}`, 2) >= 0 ? body.dofs[body.dofByName(`knee_${sd}`, 2)]!.tauMax : 220));
      setAng(`shoulder_${sd}`, 2, k.shoulder, 80, 10);
      setAng(`foot_${sd}`, 2, ankleTgt, 300, 0.02 * Math.max(10, body.dofByName(`foot_${sd}`, 2) >= 0 ? body.dofs[body.dofByName(`foot_${sd}`, 2)]!.tauMax : 220));
    }
    setAng('spine1', 2, k.sp1, 300, 40);
    setAng('spine2', 2, k.sp2, 300, 40);
    setAng('spine3', 2, k.sp3, 300, 40);
    setAng('neck', 2, k.neck, 60, 8);

    // command 层只出姿态 PD；支撑由 squat court/supportClean 共享链负责。
    // 这里不能再叠 computeSquatSupport，否则与支撑链双算（实测 hip 会从 -50 变 -100）。

    const a = 1 - Math.exp(-ctx.dt / 0.05);
    this.fzLp += (fzL - this.fzLp) * a;
    this.fzRp += (fzR - this.fzRp) * a;
    this.footMidZ = footMidZ(body);
    this.latLocked = false;

    const entryT = Math.max(0.01, num('SQD_ENTRY', 0.35));
    const blend = smooth(Math.min(1, this.t / entryT));
    for (let i = 0; i < n; i++) {
      const d = body.dofs[i]!;
      if (!/^(hip|knee|foot|ankle|spine|neck|shoulder)/.test(d.name)) continue;
      // 只混 qRef；PD 权限保持满，交接帧目标就是 q0，不会跳。
      this.qRef[i] = this.q0[i]! + (this.qRef[i]! - this.q0[i]!) * blend;
      if (d.axis === 0 && /^(hip|knee|foot)_/.test(d.name)) {
        this.kp[i] = d.name.startsWith('hip') ? 800 : d.name.startsWith('knee') ? 800 : 300;
        this.kd[i] = 0.02 * Math.max(10, d.tauMax);
        if (d.name.startsWith('hip')) this.ff[i] = 0;
      }
    }
    // 被动刚度并入同一个 PD：foot2/knee2 加 KpPas/Bpas，不新增写手。
    const footPasK = Math.abs(num('SQC_SQD_FOOT_PAS_K', 80));
    const footPasB = Math.abs(num('SQC_SQD_FOOT_PAS_B', 2));
    for (const sd of ['l', 'r'] as const) {
      const fi = body.dofByName(`foot_${sd}`, 2);
      if (fi >= 0) { this.kp[fi] = this.kp[fi]! + footPasK; this.kd[fi] = this.kd[fi]! + footPasB; }
    }
    // 大腿根侧向虚拟锁：高刚度目标，不做物理硬约束。
    // 膝内收作为随机变量：每次蹲下抽一次 hip0 偏置（0..amp），保持旧交接目标结构。
    const hipLockKp = Math.abs(num('SQC_HIP0_LOCK_KP', 1000));
    const hipLockKd = Math.abs(num('SQC_HIP0_LOCK_KD', 30));
    // 起立不再重抽新的内收偏置：保持交接时的 q0。
    this.hipInRandom = 0;
    const hipIn = this.hipInRandom * smooth(Math.max(0, Math.min(1, (p - 0.25) / 0.45)));
    for (const side of ['l', 'r'] as const) {
      const i = body.dofByName(`hip_${side}`, 0);
      if (i < 0) continue;
      const sign = side === 'l' ? 1 : -1;
      // 交接前保持与旧基线相同的 hip0 目标结构，避免锁定后目标突变。
      this.qRef[i] = this.q0[i]! + sign * hipIn;
      this.kp[i] = hipLockKp;
      this.kd[i] = hipLockKd;
      this.ff[i] = 0;
    }

    // 轴向基线取左右 q0 的公共值：保留支撑，不再把左右各自的 q0 差异带进去。
    const h1l = body.dofByName('hip_l',1), h1r = body.dofByName('hip_r',1);
    const k1l = body.dofByName('knee_l',1), k1r = body.dofByName('knee_r',1);
    const f1l = body.dofByName('foot_l',1), f1r = body.dofByName('foot_r',1);
    const axial0 = axialBaselines(this.q0, body);
    // 交接时先把当前轴向保持住（不突变），随 rise 推进把 shank 轴向目标收回 0。
    const axialRamp = smooth(Math.min(1, this.t / Math.max(0.01, num('SQD_ENTRY', 0.35))));
    const commonHip1 = axial0.hip1 * (1 - axialRamp);
    const commonKnee1 = axial0.knee1 * (1 - axialRamp);
    const commonFoot1 = axial0.foot1 * (1 - axialRamp);
    for (const side of ['l', 'r'] as const) {
      for (const [jn, kpV, kdV, capV] of [
        ['hip', 300, 10, 120],
        ['knee', 300, 10, 90],
        ['foot', 300, 10, 50],
      ] as const) {
        const i = body.dofByName(`${jn}_${side}`, 1);
        if (i < 0) continue;
        const axialEnv = 0.35 + 0.65 * smooth(Math.max(0, Math.min(1, p / 0.25)));
        const active = jn === 'hip' ? Math.abs(num('SQC_HIP1_ACTIVE_ROT', 0)) * axialEnv * (side === 'l' ? 1 : -1) : 0;
        const base = jn === 'hip' ? commonHip1 : jn === 'knee' ? commonKnee1 : commonFoot1;
        this.qRef[i] = base + active;
        this.kp[i] = Math.abs(num(`SQC_${jn.toUpperCase()}1_LOCK_KP`, kpV));
        this.kd[i] = Math.abs(num(`SQC_${jn.toUpperCase()}1_LOCK_KD`, kdV));
        this.ff[i] = 0;
        void capV;
      }
    }

    // 轴向配平：用命令目标相对公共基线，并 clamp。
    for (const side of ['l', 'r'] as const) {
      const h1 = body.dofByName(`hip_${side}`,1);
      const k1 = body.dofByName(`knee_${side}`,1);
      const f1 = body.dofByName(`foot_${side}`,1);
      if (h1 < 0 || f1 < 0) continue;
      const hRel = this.qRef[h1]! - commonHip1;
      const kRel = k1 >= 0 ? this.qRef[k1]! - commonKnee1 : 0;
      this.qRef[f1] = foot1AxialTarget(commonFoot1, hRel, kRel);
      this.kp[f1] = Math.abs(num('SQC_FOOT1_LOCK_KP', 300));
      this.kd[f1] = Math.abs(num('SQC_FOOT1_LOCK_KD', 20));
    }
    // entry-hold is a true q0 hold: after all name/axis special cases, make every
    // owned reference exactly q0 (including spine/neck and axis 1).
    if (entryHold) {
      for (const i of session.owned) {
        this.qRef[i] = this.q0[i]!;
        this.ff[i] = 0;
      }
    }

    // 不覆盖蹲下共享链自己的 CoM 目标；路径只改姿态角。
    // 命令层只覆盖姿态 PD；支撑 ext 仍由 squat 共享链出。
    // 用 direct 提案盖过 squat.hip2/knee2 的 reflex PD，但不碰 support ext。
    // 文献支撑：STS 峰 vGRF≈1.2-1.3BW，髋伸≈1.0、膝伸≈0.8、踝跖屈≈0.3 Nm/kg；
    // 髋+膝峰值和需 >1.53 Nm/kg。这里在 rise 中段给下盘持续伸展 FF，PD 仍跟参考。
    const massKg = Math.max(1, ctx.world.sk.massTotal);
    // Do not keep adding the rise extension impulse while support is lost:
    // that launches the body/foot off the ground and produces contact blow-up.
    const extSupportOk = supportOk && !waitSupport;
    const pExt = extSupportOk
      ? Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, (1 - p) / 0.9))))
      : 0;
    // 起步也要给下盘向上冲量；只靠 p 会在 support gate 里等到没力。
    const tExt = extSupportOk && num('SQR_EXT_STARTUP', 0) !== 0
      ? Math.max(0, Math.sin(Math.PI * Math.min(1, this.t / Math.max(0.1, num('SQR_EXT_T', 0.6)))))
      : 0;
    const extPhase = Math.max(pExt, 0.85 * tExt);
    const extHip = -massKg * Math.abs(num('SQR_EXT_HIP_NPK', 1.0)) * extPhase;
    const extKnee = massKg * Math.abs(num('SQR_EXT_KNEE_NPK', 0.75)) * extPhase;
    (globalThis as { __SQC_RISE_EXT?: unknown }).__SQC_RISE_EXT = {
      phase: +extPhase.toFixed(2), hip: +extHip.toFixed(1), knee: +extKnee.toFixed(1), supportOwns: 1,
    };
    // Old rise posture writer is deleted. Rise-owned support DOFs are written
    // only by Stage1; if Stage1 is invalid, hold the handoff applied torque below.
    // Stage1 command is published by riseServo/squatClean in this same step.
    // Emit it here (before control merge) as the single support writer.
    const stg = (globalThis as { __SQC_STAGE1_CMD?: {
      t?: number; valid?: number; hipL?: number; hipR?: number; kneeL?: number; kneeR?: number;
      footL?: number; footR?: number; trunk?: number[];
    } }).__SQC_STAGE1_CMD;
    // A stale stage1Cmd from a previous frame is worse than no command: it can inject
    // the -178/+71 hip spike after the feet have already lost contact.
    // Only the candidate generated in this control step may be committed. The
    // old 1.5*dt tolerance accepted one stale frame after court/fall stopped
    // squatFrame and submitted a legal zero for every owned axis.
    const stgFresh = !!stg && Number.isFinite(stg.t) && Math.abs((stg.t ?? -1) - ctx.world.clock) <= Math.max(1e-9, ctx.dt * 0.25);
    // First Stage1 frames must not be asymmetrically twisted. The QP once produced
    // hip L=-66.5 R=+66.5 in one frame, which killed both feet immediately.
    const mgSym = Math.max(1, ctx.world.sk.massTotal * 9.81);
    const hL = stg?.hipL ?? 0, hR = stg?.hipR ?? 0;
    const stgSym = hL * hR >= 0 && Math.abs(hL - hR) <= 0.18 * mgSym;
    const stgUse = stg?.valid === 1 && stgFresh && stgSym;
    {
      const tr = (globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE ?? ((globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE = []);
      tr.push({ t: +ctx.world.clock.toFixed(3), stage: 'rise-cmd', valid: stg?.valid ?? -1, fresh: stgFresh ? 1 : 0, sym: stgSym ? 1 : 0, stgT: stg?.t ?? null, hipL: stg?.hipL ?? null, hipR: stg?.hipR ?? null, footL: stg?.footL ?? null, propLen: (globalThis as { __SQC_PROP_LEN?: () => number }).__SQC_PROP_LEN?.() ?? null });
      if (tr.length > 300) tr.shift();
    }
    // R0 强制最终 τ=H applied0；运行期不再用 stage1.hold 冻结上一帧 applied
    // 力矩（那会让 knee/hip 在 hold↔final 之间来回跳并冻结 p）。Stage1 无效时
    // 继续走同一套 Stage1/riseRef 命令输出，由支撑反馈/权限连续降级。
    const mustHold = isEntry;
    session.stage1ValidThisStep = stgUse && !isEntry;
    if (mustHold) {
      session.holdSince = null;
      let nHold = 0;
      for (const di of session.owned) {
        const tau = session.lastApplied[di] ?? 0;
        propose({ dof: di, kind: 'ext', pri: PRI.direct, channel: 'support', tau, src: 'stage1.hold' });
        nHold++;
      }
      {
        const tr = (globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE ?? ((globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE = []);
        tr.push({
          t: +ctx.world.clock.toFixed(3), stage: 'rise-hold', receipt: session.hReceiptOk ? 1 : 0,
          nHold, age: session.holdSince === null ? 0 : +(ctx.world.clock - session.holdSince).toFixed(4),
          hipApplied: +(session.lastApplied[body.dofByName('hip_l', 2)] ?? 0).toFixed(1),
        });
        if (tr.length > 300) tr.shift();
      }
      (globalThis as { __SQC_STAGE1_HOLD?: unknown }).__SQC_STAGE1_HOLD = {
        t: ctx.world.clock, reason: isEntry ? 'entry-hold' : (session.failedReason ?? 'stage1-invalid'),
        age: session.holdSince === null ? 0 : ctx.world.clock - session.holdSince,
      };
    } else {
      session.holdSince = null;
      // Stage1B is the final writer; hold is explicitly withdrawn.
      (globalThis as { __SQC_STAGE1_HOLD?: unknown }).__SQC_STAGE1_HOLD = null;
    }
    session.motionAllowed = session.motionAllowed && !mustHold;
    // 把 rise 的姿态参考交给 riseServo；支撑/姿态共用同一套 qRef。
    (globalThis as { __SQR_RISE_REF?: unknown }).__SQR_RISE_REF = {
      qRef: this.qRef, p: +p.toFixed(4), active: 1, t: +ctx.world.clock.toFixed(3),
    };
    // p reaching 0 is only the reference end. It is NOT a successful rise.
    // Do not hand over to stand until the actual pose/support are there.
    const qTol = Math.abs(num('SQR_RISE_DONE_Q_TOL', 0.25));
    const fzMinDone = Math.max(1, ctx.world.sk.massTotal * 9.81 * Math.abs(num('SQR_RISE_DONE_FZ_FRAC', 0.25)));
    const doneFzL = ctx.world.body.footNormalForce('l', ctx.dt);
    const doneFzR = ctx.world.body.footNormalForce('r', ctx.dt);
    const qErrOf = (name: string): number => {
      const i = body.dofByName(name, 2);
      return i >= 0 ? Math.abs(this.qRef[i]! - body.dofs[i]!.angle) : Infinity;
    };
    const poseErr = Math.max(qErrOf('hip_l'), qErrOf('hip_r'), qErrOf('knee_l'), qErrOf('knee_r'));
    const supportReady = doneFzL >= fzMinDone && doneFzR >= fzMinDone;
    const handoffFeetContact = feet.length >= 2 && !!feet[0]?.contact && !!feet[1]?.contact;
    const supportAllReady = supportReady && handoffFeetContact;
    if (supportAllReady) this.handoffSupportT += ctx.dt; else this.handoffSupportT = 0;
    const supportHold = Math.max(0.02, Math.abs(num('SQC_RISE_HANDOFF_SUPPORT_HOLD', 0.06)));
    const poseReady = poseErr <= qTol;
    const standV2On = String(((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {}).SQC_STAND_V2 ?? '1') !== '0';
    const earlyHandoffP = Math.max(0, Math.min(0.9, Math.abs(num('SQC_RISE_EARLY_HANDOFF_P', standV2On ? 0.20 : 0))));
    const tiltP = ctx.sensors.torsoTilt[0] ?? 0;
    const tiltR = ctx.sensors.torsoTilt[1] ?? 0;
    const handoffPostureOk = Math.abs(tiltP) < Math.abs(num('SQC_RISE_HANDOFF_PITCH_MAX', 1.1))
      && Math.abs(tiltR) < Math.abs(num('SQC_RISE_HANDOFF_ROLL_MAX', 0.6));
    const doneFinal = p <= 0.01 && supportReady && poseReady;
    const doneEarly = earlyHandoffP > 0 && p <= earlyHandoffP && supportAllReady && this.handoffSupportT >= supportHold && poseReady && handoffPostureOk;
    const done = doneFinal || doneEarly;
    (globalThis as { __SQR_RISE_SETTLE?: unknown }).__SQR_RISE_SETTLE = {
      t: +ctx.world.clock.toFixed(3), p: +p.toFixed(3), done: done ? 1 : 0,
      poseErr: +poseErr.toFixed(3), qTol, fzL: +doneFzL.toFixed(0), fzR: +doneFzR.toFixed(0), fzMinDone: +fzMinDone.toFixed(0),
      supportReady: supportReady ? 1 : 0, poseReady: poseReady ? 1 : 0,
    };
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
      p: +p.toFixed(3), done: done ? 1 : 0,
      exit: !canAdvance ? 'wait-support' : done ? 'success' : p <= 0.01 ? 'settle' : 'run',
      elapsed: +this.t.toFixed(3),
    };
    if (done) {
      session.phase = 'done';
      // Defer the state switch to the next control step; the final rise step
      // must still use the rise mask/limits and be fully applied first.
      (globalThis as { __SQR_RISE_STAND_REQUEST?: unknown }).__SQR_RISE_STAND_REQUEST = {
        stepId: ctx.world.steps, sessionId: session.id, t: ctx.world.clock,
      };
    }
    if (isEntry) {
      session.entryCommitted = true;
      if (session.phase === 'entry') session.phase = 'run';
    }
    if (session.failedReason) session.phase = 'failed';
    publishOwner(ctx.world, session);
    const noPd = new Set<number>();
    for (const sd of ['l', 'r'] as const) {
      const i = body.dofByName(`foot_${sd}`, 0);
      if (i >= 0) noPd.add(i);
    }
    this.output = {
      qRef: this.qRef,
      noPd,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support: ctx.world.perception.support,
      mode: this.id,
      delegate: true,
      kp: this.kp,
      kd: this.kd,
      latLocked: this.latLocked,
    };
    return this.output;
  }
}
