/**
 * 蹲下伺服唯一入口。
 *
 * 架构真源：
 *   docs/蹲下唯一回正PD-架构-2026-10-29.md
 * 写手白名单见第 112 节。
 *
 * 当前只实现：
 *   - 矢状基础力
 *   - FootSensor 接触门控
 *   - hip/0、knee/2 PD
 *   - 接触时的 knee/0、foot/0/1/2 PD
 *   - hip/1、离地关节阻尼
 *
 * 未实现（不得在文档外补）：
 *   - F_support 前馈（部分）
 *   - CoP 控制（部分）
 *   - capacity 限力（部分）
 *   - 运行时力链检查
 */
import { propose, PRI } from '../proposalBus';
import type { World } from '../world';
import type { ControlModule } from '../control';
import type { CourtState as CS } from '../court';
import { courtStep } from '../court';
import { sampleFootContact, resetFootSensor } from './footContact';
import { handoffState } from '../squatHandoffContext';
import { getRiseSession } from './riseSession';
import { sampleMotionAcceleration } from './motionAcceleration';
import { computeMuscleDamping, computeSoftGate } from './muscleDamping';
import { getMuscleImpedance } from './muscleImpedance';
import { buildPdSupportFeedforward, emptyPdSupportFeedforward } from './pdSupportFeedforward';
import { buildStage1B } from './stage1B';
import { captureShankLeg, shankTwistError, shankTwistErrorSagittal, type ShankLegRef } from './shankIK';
import { stage2PostureTarget } from './stage2IK';
import { governStage2Ref } from './stage2RefGovernor';
import { updateFootAnchor, publishFootAnchors, getFootAnchor, anchorAnklePos, anchorQRef } from './footGrip';
import { updateStage0, getStage0 } from './stage0Frame';
import { getAnklePosture } from './anklePosture';
import { stage1Frame } from './stage1Frame';
import { footGripPerturbation } from './footGripPerturbation';
import { solveSupportChainV2 } from './supportChainV2';
import { setPoseRef } from './poseLayer';
import { stage2Gain, stage2HipPolicy, stage2AccDamp } from './stage2Gains';
import { recordIkRef } from './poseLayer';
import { lockHipKneeGeometry } from './stage2GeometryLock';
import { evalFootContactTask } from './footContactTask';
import { evalContactState, type ContactState } from './contactState';
import { solveFloatingBaseId } from './floatingBaseId';
import { computeSupportWbc } from './supportWbc';
import { resetExternalBoundary } from './externalBoundary';
import { upperBodyCommand } from './upperBodyCommand';
import { UpperTaskPD } from './upperTaskPD';
import { computeFzBudget, resetFzBudget } from './fzBudget';
import { solveSupportQp } from './supportQp';
import { readContact, gripOk } from './contactRead';
import { resetHipTask2 } from './hipTaskPD';
import { HipTaskPD, ShankTaskPD, resetPdGroups, type PDCommand } from './pdGroups';
import type { LowerBodyOutput } from '../command/lowerBody';

/** 仅保存释放时的姿态目标；不在文档外新增目标。 */
const _tauPrev = new WeakMap<World, Map<number, number>>();
const _velLp = new WeakMap<World, Map<number, number>>();
const _owState = new WeakMap<World, Map<number, { t: number; hold: number; target: number }>>();
const _legRef = new WeakMap<CS, { l: ShankLegRef; r: ShankLegRef }>();
const _pdGroups = new WeakMap<World, Map<string, { hip: HipTaskPD; shank: ShankTaskPD }>>();
const _upperPd = new WeakMap<World, UpperTaskPD>();
/** 力链模式滞回（上一帧是否 FORCE_CHAIN） */
/** 神经命令淡入淡出（0..1）：力链模式 / 回正模式切换用 */
const _idMode = new WeakMap<CS, { mode: 'STABILIZE' | 'RECOVER'; since: number }>();
const _floatingCache = new WeakMap<World, { t: number; out: ReturnType<typeof solveFloatingBaseId> | null }>();
const _gripWHold = new WeakMap<World, { l: { fz: number; copX: number; copZ: number } | null; r: { fz: number; copX: number; copZ: number } | null }>();
const _supportHipTarget = new WeakMap<CS, { l: number; r: number }>();
const _contactPhase = new WeakMap<CS, { l: ContactState; r: ContactState }>();
const _postureLatRef = new WeakMap<CS, { l: { hip0: number; hip1: number; knee0: number; knee1: number }; r: { hip0: number; hip1: number; knee0: number; knee1: number } }>();
const _hip0Load = new WeakMap<CS, { bias: number; t: number; eLp: number }>();
const _footYawRef = new WeakMap<CS, { l: number; r: number }>();
const _supportHandoffT = new WeakMap<CS, number>();
const _supportHipYRef = new WeakMap<CS, number>();
const _supportHipYPrev = new WeakMap<CS, number>();
const _supportHipXZRef = new WeakMap<CS, { l: { x: number; z: number }; r: { x: number; z: number } }>();
const _supportIkHipYRef = new WeakMap<CS, Map<'l' | 'r', number>>();
const _supportPure = new WeakMap<CS, { t: number; stable: boolean }>();
/** 释放瞬间捕获的稳定力链基线（fPerp0/fParallel0），侧向回正只追相对偏差。 */
const _ikBase = new WeakMap<World, Map<'l' | 'r', { hip: number; knee: number; ankle: number }>>();

const num = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const v = Number(env[k]);
  return Number.isFinite(v) ? v : d;
};
const di = (w: World, n: string, a: number): number => w.body.dofByName(n, a);
const _stage2DampSlew = new WeakMap<World, Map<string, number>>();
function slewStage2Damp(w: World, key: string, target: number, dt: number): number {
  const maxStep = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE2_DAMP_SLEW ?? 300)) * Math.max(0, dt);
  let m = _stage2DampSlew.get(w);
  if (!m) { m = new Map(); _stage2DampSlew.set(w, m); }
  const prev = m.get(key) ?? target;
  const out = prev + Math.max(-maxStep, Math.min(maxStep, target - prev));
  m.set(key, out);
  return out;
}
const _footFfLp = new WeakMap<World, Map<string, number>>();
const _footLockSlew = new WeakMap<World, Map<string, number>>();
function smoothFootFf(w: World, key: string, tau: number, dt: number, appliedBase?: number): number {
  const tauF = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_LP_TAU ?? 0.008));
  if (tauF <= 1e-6) return tau;
  let m = _footFfLp.get(w);
  if (!m) { m = new Map(); _footFfLp.set(w, m); }
  // Base the filter on the last *committed actual* force, not on a candidate
  // that may have been rejected (entry/hold). This removes the R0->R1 jump.
  const prev = Number.isFinite(appliedBase) ? appliedBase! : (m.get(key) ?? tau);
  const a = 1 - Math.exp(-Math.max(0, dt) / tauF);
  const out = prev + (tau - prev) * a;
  m.set(key, out);
  return out;
}

function projectSecondaryToSupport(base: number, sec: number, lo: number, hi: number): number {
  const b = Math.max(lo, Math.min(hi, base));
  if (Math.abs(b) < 1e-9) return Math.max(lo, Math.min(hi, sec));
  const dir = Math.sign(b);
  const secAlong = sec * dir;
  const secUse = secAlong > 0 ? secAlong * dir : 0;
  return Math.max(lo, Math.min(hi, b + secUse));
}

/** 腿三关节的脚底力零空间：投影后不改变 (fx,fz)，即不改变支撑力/支撑加速度。 */
function preload(st: CS): boolean { return !st.released && st.t >= st.settle - num('SQC_PRELOAD_T', 0.05); }

export function squatResetLimits(w: World): void {
  // 跨局清掉 PD 滤波/速率状态，避免第二次法庭继承上一局的力矩
  // squatFrame 每帧把 hip1/hip2/knee2 的 min/max 改到本局目标附近；
  // 下一局不恢复，就会继承上一局的窄限位 → 接触/承重一开始就顶死、高频翻号。
  w.applyJointLimits('squat');
  {
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.__ID;
    delete g.__ID_GLOBAL;
    delete g.__SQUAT_DBG;
    delete g.__SAG16;
    delete g.__BS;
    delete g.__IK_STATE;
    delete g.__FZ_BUDGET;
    delete g.__HIP_FRAME;
    delete g.__QP;
    delete g.__SQC_MUSCLE_GATE;
    delete g.__MUSCLE_PD;
  }
  resetPdGroups(w);
  _pdGroups.delete(w);
  _upperPd.delete(w);
  _tauPrev.delete(w);
  _velLp.delete(w);
  _owState.delete(w);
  _idMode.delete(w as unknown as CS);
  resetFzBudget(w);
  resetHipTask2(w);
  _ikBase.delete(w);
  resetFootSensor(w);
  resetExternalBoundary(w);
}

function recordRiseProp(w: World, src: string, i: number, tau: number, pri: number, target: number, kp: number, kd: number, ff: number): void {
  if (!src.startsWith('rise.')) return;
  const g = globalThis as unknown as { __SQC_RISE_PROP?: Record<string, unknown>; __SQC_RISE_PROP_TRAIL?: Array<Record<string, unknown>> };
  const rec = { t: +w.clock.toFixed(3), src, i, tau: +tau.toFixed(2), pri, target: +target.toFixed(3), kp: +kp.toFixed(1), kd: +kd.toFixed(1), ff: +ff.toFixed(2) };
  g.__SQC_RISE_PROP = { ...(g.__SQC_RISE_PROP ?? {}), [src]: rec };
  const tr = g.__SQC_RISE_PROP_TRAIL ?? (g.__SQC_RISE_PROP_TRAIL = []);
  tr.push(rec); if (tr.length > 60000) tr.shift();
}

/** 关节 PD 执行器；只消费 target，不生成新目标。 */
/** 只消费接口目标，不生成文档外目标。 */
function pd(w: World, name: string, axis: number, target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passive = 0, forcePd = false): void {
  const i = di(w, name, axis);
  if (src.startsWith('rise.')) {
    const g = globalThis as unknown as { __SQC_RISE_PD_CALL?: Record<string, unknown>; __SQC_RISE_PD_CALL_TRAIL?: Array<Record<string, unknown>> };
    g.__SQC_RISE_PD_CALL = { t: +w.clock.toFixed(3), src, i, forcePd: forcePd ? 1 : 0, target: +target.toFixed(3), kp: +kp.toFixed(1), kd: +kd.toFixed(1), ff: +ff.toFixed(2) };
    const tr = g.__SQC_RISE_PD_CALL_TRAIL ?? (g.__SQC_RISE_PD_CALL_TRAIL = []);
    tr.push(g.__SQC_RISE_PD_CALL); if (tr.length > 60000) tr.shift();
  }
  const poseKpIn = kp, poseKdIn = kd;
  if (i < 0) return;
  const d = w.body.dofs[i]!;
  const inertia = Math.max(1e-6, (d as unknown as { inertiaLow?: number }).inertiaLow ?? 0.05);
  const accObs = (globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {};
  const qdd = /^hip_/.test(name) ? (accObs.qddHip ?? 0) : /^knee_/.test(name) ? (accObs.qddKnee ?? 0) : /^(foot_|ankle_)/.test(name) ? (accObs.qddAnkle ?? 0) : 0;
  const jointKey = /^hip_/.test(name) ? 'HIP' : /^knee_/.test(name) ? 'KNEE' : /^(foot_|ankle_)/.test(name) ? 'ANKLE' : /^spine/.test(name) ? 'SPINE' : /^neck/.test(name) ? 'NECK' : 'LIMB';
  const side = /_(l|r)$/.test(name) ? name.slice(-1) : '';
  const supportGate = side ? ((globalThis as { __SQC_MUSCLE_GATE?: { l: number; r: number } }).__SQC_MUSCLE_GATE?.[side as 'l' | 'r'] ?? 1) : 1;
  const legMuscleJoint = jointKey === 'ANKLE' || jointKey === 'KNEE' || jointKey === 'HIP';
  const wnDef = jointKey === 'ANKLE' ? 30 : jointKey === 'KNEE' ? 25 : jointKey === 'HIP' ? 20 : jointKey === 'SPINE' ? 15 : jointKey === 'NECK' ? 12 : 15;
  const zetaDef = legMuscleJoint ? 1.0 : 0.9;
  const amaxDef = jointKey === 'ANKLE' ? 60 : jointKey === 'KNEE' ? 60 : jointKey === 'HIP' ? 60 : jointKey === 'SPINE' ? 30 : jointKey === 'NECK' ? 20 : 30;
  const srsDef = legMuscleJoint ? 0.5 : 0.3;
  const cM = Math.abs(num('SQC_MUSCLE_C', 0.5));
  const c0M = Math.abs(num('SQC_MUSCLE_C0', cM));
  const wn = Math.abs(num(`SQC_MUSCLE_WN_${jointKey}`, wnDef));
  const zeta = Math.abs(num(`SQC_MUSCLE_ZETA_${jointKey}`, zetaDef));
  const amax = Math.abs(num(`SQC_MUSCLE_AMAX_${jointKey}`, amaxDef));
  const accGain = num(`SQC_MUSCLE_ACC_GAIN_${jointKey}`, num('SQC_MUSCLE_ACC_GAIN', 0.03));
  const cmd = getMuscleImpedance(w.body, name, axis);
  const dev = target - d.angle;
  const softBase = cmd?.soft ?? computeSoftGate({
    vel: d.vel, acc: qdd, dev,
    softMin: num(`SQC_MUSCLE_SOFT_MIN_${jointKey}`, num('SQC_MUSCLE_SOFT_MIN', 0.5)),
    vScale: num(`SQC_MUSCLE_SOFT_V_${jointKey}`, num('SQC_MUSCLE_SOFT_V', 2)),
    aScale: num(`SQC_MUSCLE_SOFT_A_${jointKey}`, num('SQC_MUSCLE_SOFT_A', 20)),
    xScale: num(`SQC_MUSCLE_SOFT_X_${jointKey}`, num('SQC_MUSCLE_SOFT_X', 0.5)),
  });
  const soft = Math.min(softBase, supportGate);
  const md = computeMuscleDamping({
    mass: inertia, wn, zeta, amax, c: cM, c0: c0M,
    acc: qdd, accRef: cmd?.accRef ?? 0,
    accGain: cmd?.accGain ?? accGain,
    vel: d.vel, cmdK: cmd?.k, cmdD: cmd?.d, soft, dev,
    srsFrac: num(`SQC_MUSCLE_SRS_FRAC_${jointKey}`, srsDef),
    srsYield: num(`SQC_MUSCLE_SRS_YIELD_${jointKey}`, num('SQC_MUSCLE_SRS_YIELD', 0.06)),
    eccGain: num(`SQC_MUSCLE_ECC_GAIN_${jointKey}`, num('SQC_MUSCLE_ECC_GAIN', 0.6)),
    conGain: num(`SQC_MUSCLE_CON_GAIN_${jointKey}`, num('SQC_MUSCLE_CON_GAIN', 0.3)),
    vRef: num(`SQC_MUSCLE_V_REF_${jointKey}`, num('SQC_MUSCLE_V_REF', 2)),
    dGain: Math.abs(num('SQC_MUSCLE_D_GAIN', 2.0)),
    tauCap: Math.abs(cap) * Math.abs(num('SQC_MUSCLE_TAU_CAP_FRAC', 0.5)),
    softD: supportGate * Math.max(0.5, Math.min(1, 0.75 + 0.25 * softBase)),
  });
  kp = md.kp;
  kd = md.kd;
  const splitMode = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_PD_SPLIT ?? '1') === '1';
  const supportLegDamp = src === 'stage1.hip2' || src === 'stage1.knee2';
  if (supportLegDamp && !splitMode) kd = 0;
  {
    const gm = globalThis as { __MUSCLE_PD?: Record<string, Record<string, number>> };
    gm.__MUSCLE_PD = gm.__MUSCLE_PD ?? {};
    gm.__MUSCLE_PD[`${name}/${axis}`] = { kp, kd, wn, zeta, amax, accGain: cmd?.accGain ?? accGain, acc: qdd, tauAcc: md.tauAcc, soft: md.soft, kPassive: md.kPassive, dScale: md.dScale, cmdK: cmd?.k ?? -1, cmdD: cmd?.d ?? -1 };
  }
  let vm = _velLp.get(w);
  if (!vm) { vm = new Map(); _velLp.set(w, vm); }
  const vPrev = vm.get(i) ?? d.vel;
  const vLp = vPrev + (d.vel - vPrev) * Math.max(0, Math.min(1, num('SQC_PD_VEL_LP', 0.2)));
  vm.set(i, vLp);
  // 踝 forcePd 用 Stage1 的绝对踝目标，不参与 handoff 姿势混合。
  const forceTarget = target;
  const h = handoffState(w).handoff;
  if (h && h.u < 1 && i < h.angles.length) {
    const u = h.u * h.u * (3 - 2 * h.u);
    target = h.angles[i]! + (target - h.angles[i]!) * u;
  }
  const posTerm = kp * (target - d.angle);
  const dampTerm = -kd * vLp;
  const latAxis = axis === 0 && /^(hip|knee|foot)_/.test(name);
  const dampCap = Math.abs(num('SQC_LAT_DAMP_CAP', 15));
  const dampUse = latAxis ? Math.max(-dampCap, Math.min(dampCap, dampTerm)) : dampTerm;
  // ★ 近目标、向外运动时的单向内部阻尼：回正到位后限制往外抖，不拖慢回正接近段。
  const err = target - d.angle;
  const owBand = Math.abs(num('SQC_OW_BAND', 0.05));
  const owDead = Math.abs(num('SQC_OW_DEAD', 0.02));
  const owCap = Math.abs(num('SQC_OW_CAP', 10));
  const owGain = Math.abs(num('SQC_OW_GAIN', 1));
  const owHoldReq = Math.abs(num('SQC_OW_HOLD', 0.05));
  const owHipOnly = num('SQC_OW_HIP_ONLY', 0) !== 0;
  const owTgtMax = Math.abs(num('SQC_OW_TGT_MAX', 0.02));
  let owDamp = 0;
  let owWin = 0;
  let owHold = 0;
  if (num('SQC_OW_DAMP', 1) !== 0 && (owHipOnly ? /^hip_/.test(name) : /^(hip|knee|foot|ankle)_/.test(name))) {
    let sm = _owState.get(w);
    if (!sm) { sm = new Map(); _owState.set(w, sm); }
    let st = sm.get(i);
    if (!st) { st = { t: -1, hold: 0, target: Number.NaN }; sm.set(i, st); }
    const targetJump = !Number.isFinite(st.target) || Math.abs(target - st.target) > owTgtMax;
    if (st.t !== w.clock) {
      if (!targetJump && Math.abs(err) < owBand) st.hold += Math.min(w.dt, 0.05);
      else st.hold = 0;
      st.t = w.clock;
    }
    st.target = target;
    owHold = st.hold;
    const outward = err * d.vel < 0;
    if (st.hold >= owHoldReq && Math.abs(err) < owBand && Math.abs(d.vel) > owDead && outward) {
      const u = Math.max(0, Math.min(1, 1 - Math.abs(err) / Math.max(1e-6, owBand)));
      owWin = u * u * (3 - 2 * u);
      owDamp = -owGain * kd * owWin * d.vel;
      owDamp = Math.max(-owCap, Math.min(owCap, owDamp));
    }
  }
  const s2Acc = /^hip_|^knee_/.test(name) ? stage2AccDamp(name, axis, w) : 0;
  const accDampTerm = s2Acc > 0 ? Math.max(-30, Math.min(30, -s2Acc * qdd)) : 0;
  // Stage2 阻尼：split 模式下 pdVal 会被丢弃，所以必须单独加进实际 ff。
  const sideKey = name.endsWith('_l') ? 'l' : 'r';
  const stage2DampOn = num('SQC_STAGE2_DAMP_ON', 1) !== 0;
  const stage2DampAuth = (globalThis as { __SQC_STAGE2_DAMP_AUTH?: { l: number; r: number } }).__SQC_STAGE2_DAMP_AUTH?.[sideKey] ?? 0;
  const stage2VelK = Math.abs(num('SQC_STAGE2_VEL_DAMP', 5));
  const stage2DampRaw = stage2DampOn && /^hip_|^knee_/.test(name) && axis === 2
    ? stage2DampAuth * (accDampTerm - stage2VelK * vLp)
    : 0;
  // 只做小幅、低频的加速度阻尼：deadband + slew，防止频繁反号破坏支撑。
  const stage2DampDead = Math.abs(num('SQC_STAGE2_DAMP_DEAD', 0.5));
  const stage2Damp = Math.abs(stage2DampRaw) < stage2DampDead
    ? 0
    : slewStage2Damp(w, `${name}/${axis}`, stage2DampRaw, w.dt);
  const rawPd0 = posTerm + dampUse + owDamp + md.tauAcc * supportGate + accDampTerm;
  const legJoint = /^squat\.(knee0|foot0|foot2)$/.test(src);
  const dead = Math.abs(legJoint ? num('SQC_LEG_DEAD', 0.5) : num('SQC_PD_DEADBAND', 4));
  const rawPd = Math.abs(rawPd0) < dead ? 0 : rawPd0;
  let m = _tauPrev.get(w);
  if (!m) { m = new Map(); _tauPrev.set(w, m); }
  const prev = m.get(i);
  const slew = Math.abs(num('SQC_TAU_SLEW', 3));
  const pdVal = prev === undefined ? rawPd : Math.max(prev - slew, Math.min(prev + slew, rawPd));
  m.set(i, pdVal);
  if (src === 'stage1.hip2' && axis === 2) {
    const envH = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const softDeg = Number.isFinite(Number(envH.SQC_HIP2_SOFT_DEG)) ? Number(envH.SQC_HIP2_SOFT_DEG) : 115;
    const soft = Math.abs(softDeg) * Math.PI / 180;
    const over = Math.abs(d.angle) - soft;
    if (over > 0) {
      const k = Math.abs(Number.isFinite(Number(envH.SQC_HIP2_PASSIVE_K)) ? Number(envH.SQC_HIP2_PASSIVE_K) : 1200);
      const b = Math.abs(Number.isFinite(Number(envH.SQC_HIP2_PASSIVE_B)) ? Number(envH.SQC_HIP2_PASSIVE_B) : 40);
      const capP = Math.abs(Number.isFinite(Number(envH.SQC_HIP2_PASSIVE_CAP)) ? Number(envH.SQC_HIP2_PASSIVE_CAP) : 500);
      const damp = -b * d.vel * Math.min(1, over / 0.05);
      const tp = -Math.sign(d.angle) * k * over + damp;
      passive += Math.max(-capP, Math.min(capP, tp));
    }
  }
  if (/^hip_/.test(name)) {
    const otherName = name.endsWith('_l') ? 'hip_r' : 'hip_l';
    const oi = di(w, otherName, axis);
    if (oi >= 0) {
      const od = w.body.dofs[oi]!;
      const envC = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
      const mirror = axis === 0 || axis === 1;
      const e = mirror ? d.angle + od.angle : d.angle - od.angle;
      const dv = mirror ? d.vel + od.vel : d.vel - od.vel;
      const kc = Math.abs(Number.isFinite(Number(envC.SQC_HIP_LINK_K)) ? Number(envC.SQC_HIP_LINK_K) : 2000);
      const bc = Math.abs(Number.isFinite(Number(envC.SQC_HIP_LINK_B)) ? Number(envC.SQC_HIP_LINK_B) : 50);
      const cc = Math.abs(Number.isFinite(Number(envC.SQC_HIP_LINK_CAP)) ? Number(envC.SQC_HIP_LINK_CAP) : 300);
      const tc = -0.5 * kc * e - 0.5 * bc * dv;
      passive += Math.max(-cc, Math.min(cc, tc));
    }
  }
  const split = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_PD_FF_SPLIT ?? '0') === '1';
  const qpUse = (globalThis as { __SQC_SUPPORT_QP?: { useQp?: number } }).__SQC_SUPPORT_QP?.useQp === 1;
  let tau: number;
  if (qpUse && Math.abs(ff) > 1e-9) {
    tau = Math.max(-cap, Math.min(cap, ff + pdVal));
  } else if (split) {
    const pdCap = Math.abs(num('SQC_PD_CAP_FRAC', 0.5)) * cap;
    const ffCap = Math.max(0, cap - pdCap);
    const ffPart = Math.max(-ffCap, Math.min(ffCap, ff));
    const pdPart = Math.max(-pdCap, Math.min(pdCap, pdVal));
    tau = Math.max(-cap, Math.min(cap, ffPart + pdPart));
  } else {
    tau = projectSecondaryToSupport(ff, pdVal, -cap, cap);
  }
  // Stage1-owned sagittal joint 不生成任何 passive/soft-limit 力矩；
  // 清零必须放在 pd 生成端，不能靠 executor 事后清。
  const stage1NoPassive = /^stage1\./.test(src) && /^(hip|knee|spine|neck)_/.test(name) && axis === 2;
  // P4: in rise, squatFrame runs inside the control step (unlike the pure squat
  // servo call after advance), so its direct addPassiveTorque would become real
  // physics. The pre-handoff effective path never applied this channel. Keep
  // non-owned lateral/axial axes on their proposal/drive path; owned axes are
  // committed once by the final gate.
  const riseDirectPassive = (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE === 1;
  if (riseDirectPassive && Math.abs(passive) > 1e-9) {
    (globalThis as { __SQC_RISE_PASSIVE_SKIP?: unknown }).__SQC_RISE_PASSIVE_SKIP = {
      t: +w.clock.toFixed(4), name, axis, tau: +passive.toFixed(1), src,
    };
  }
  if (!riseDirectPassive && !stage1NoPassive && Math.abs(passive) > 1e-9) w.executor.addPassiveTorque(i, passive);

  if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_PD_SPLIT ?? '1') === '1') {
    // Pose 只写角度参考；Support 只写 ff ext；Passive 已独立写入。
    let poseRad = target;
    const ikRad = lockHipKneeGeometry(w, i, poseRad);
    poseRad = ikRad;
    recordIkRef(w, i, ikRad);
    if (name === `hip_${name.endsWith('_l') ? 'l' : 'r'}` && axis === 2) {
      const hp = stage2HipPolicy(w) as Record<'l' | 'r', { hip2Bias?: number }> | undefined;
      poseRad += hp?.[name.endsWith('_l') ? 'l' : 'r']?.hip2Bias ?? 0;
    }
    if (name === `knee_${name.endsWith('_l') ? 'l' : 'r'}` && axis === 2) {
      const hp = stage2HipPolicy(w) as Record<'l' | 'r', { knee2Bias?: number }> | undefined;
      poseRad += hp?.[name.endsWith('_l') ? 'l' : 'r']?.knee2Bias ?? 0;
    }
    const banned = globalThis as { process?: { env?: Record<string, string> } };
    const envS2 = banned.process?.env ?? {};
    const ikMaxDevBase = Math.abs(Number.isFinite(Number(envS2.SQC_STAGE2_IK_MAX_DEV))
      ? Number(envS2.SQC_STAGE2_IK_MAX_DEV) : 0.10);
    const auth = (globalThis as { __SQC_STAGE2_AUTHORITY?: { authorityN?: number } }).__SQC_STAGE2_AUTHORITY;
    const authFullN = Math.max(1, w.sk.massTotal * 9.81 * Math.abs(Number.isFinite(Number(envS2.SQC_STAGE2_AUTH_FRAC))
      ? Number(envS2.SQC_STAGE2_AUTH_FRAC) : 0.15));
    const authFloor = Math.max(0, Math.min(1, Number.isFinite(Number(envS2.SQC_STAGE2_IK_AUTH_FLOOR))
      ? Number(envS2.SQC_STAGE2_IK_AUTH_FLOOR) : 0.5));
    const authScale = Math.max(authFloor, auth?.authorityN === undefined ? 0.5 : Math.max(0, Math.min(1, auth.authorityN / authFullN)));
    const ikMaxDev = ikMaxDevBase * (0.4 + 0.6 * authScale);
    poseRad = Math.max(ikRad - ikMaxDev, Math.min(ikRad + ikMaxDev, poseRad));
    const g = stage2Gain(name, axis, w);
    let holdKp = 1;
    let holdKd = 1;
    if (name === `hip_${name.endsWith('_l') ? 'l' : 'r'}` && axis === 2) {
      holdKp = Math.abs(num('SQC_STAGE2_HIP_HOLD_KP', 1.0));
      holdKd = Math.abs(num('SQC_STAGE2_HIP_HOLD_KD', 1.0));
    } else if (name === `knee_${name.endsWith('_l') ? 'l' : 'r'}` && axis === 2) {
      holdKp = Math.abs(num('SQC_STAGE2_KNEE_HOLD_KP', 1.0));
      holdKd = Math.abs(num('SQC_STAGE2_KNEE_HOLD_KD', 1.0));
    }
    if (forcePd) {
      // foot 没有 drive 角度通道：PD 与支撑前馈合成同一条 ext，由 ShankTaskPD 独占该 dof。
      let pdForce = poseKpIn * (forceTarget - d.angle) - poseKdIn * d.vel;
      // rise PD 不再延迟 0.1s：q0 就是交接姿态，PD 从第一帧直接承担姿态保持；
      // 交接力连续由命令层 court FF 交叉淡出完成，不能靠撤掉 PD 换稳定。
      // 限位只在踝 PD 真正激活时生效；必须限定在踝关节：
      // hip/knee 的 axis=2 是屈伸轴，不是踝 pitch，不能被踝限位放大成上千 Nm。
      if ((poseKpIn > 0 || poseKdIn > 0) && /^(foot_|ankle_)/.test(name)) {
        if (axis === 0) {
          const limK = Math.abs(num('SQC_ANKLE_LIMIT_K', 600));
          const rollLim = Math.abs(num('SQC_ANKLE_ROLL_LIMIT', 10 * Math.PI / 180));
          if (d.angle > rollLim) pdForce -= limK * (d.angle - rollLim);
          if (d.angle < -rollLim) pdForce -= limK * (d.angle + rollLim);
        } else if (axis === 2) {
          const limK = Math.abs(num('SQC_ANKLE_LIMIT_K', 600));
          const pitchMin = -Math.abs(num('SQC_ANKLE_PITCH_MIN', 25 * Math.PI / 180));
          const pitchMax = Math.abs(num('SQC_ANKLE_PITCH_MAX', 25 * Math.PI / 180));
          if (d.angle > pitchMax) pdForce -= limK * (d.angle - pitchMax);
          if (d.angle < pitchMin) pdForce -= limK * (d.angle - pitchMin);
        }
      }
      // 踝力高频抖动：deadband + 限速（支撑力低频环），不改 td。
      const sessNow = getRiseSession(w);
      const appliedBase = sessNow?.lastApplied[i];
      let tau = pdForce + ff;
      const footDead = Math.abs(num('SQC_FOOT_DEAD', 0.5));
      if (Math.abs(tau) < footDead) tau = 0;
      else tau = smoothFootFf(w, `${name}/${axis}`, tau, w.dt, appliedBase);
      // Soft ankle roll/yaw/pitch: the ankle moment must stay inside the foot
      // contact moment capacity (Fn * half-width/length), otherwise the foot
      // rolls on its edge and drags. Cap by that physical bound plus a slew.
      if (/^foot_/.test(name)) {
        let cap = Math.abs(num(axis === 0 ? 'SQR_RISE_FOOT0_CAP' : axis === 1 ? 'SQR_RISE_FOOT1_CAP' : 'SQR_RISE_FOOT2_CAP', axis === 0 ? 90 : axis === 1 ? 18 : 400));
        if (axis === 0 || axis === 2) {
          const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ sensor?: { fz?: number }; fz?: number; halfX?: number; halfZ?: number }> } }).__SQC_STAGE0;
          const f = st0?.feet?.[name.endsWith('_l') ? 0 : 1];
          const fzNow = Math.max(0, Number(f?.sensor?.fz ?? f?.fz ?? 0));
          const half = Math.max(0.01, Number(axis === 0 ? f?.halfZ ?? 0.05 : f?.halfX ?? 0.12));
          const momCap = Math.abs(num('SQR_RISE_FOOT_MOMENT_CAP', 0.8)) * fzNow * half;
          cap = Math.min(cap, momCap);
        }
        if (cap > 0) tau = Math.max(-cap, Math.min(cap, tau));
        let m = _footLockSlew.get(w);
        if (!m) { m = new Map(); _footLockSlew.set(w, m); }
        const key = `${name}/${axis}`;
        const prev = Number.isFinite(appliedBase) ? appliedBase! : m.get(key);
        const maxStep = Math.abs(num(axis === 0 ? 'SQR_RISE_FOOT0_SLEW' : axis === 1 ? 'SQR_RISE_FOOT1_SLEW' : 'SQR_RISE_FOOT2_SLEW', axis === 0 ? 4000 : axis === 1 ? 2000 : 6000)) * w.dt;
        if (prev !== undefined) tau = prev + Math.max(-maxStep, Math.min(maxStep, tau - prev));
        m.set(key, tau);
      }
      // Every force-PD axis submits exactly one logical final value, including a
      // legal zero. The single commit gate in control.ts decides hold vs final.
      const finalSrc = src.startsWith('stage1.') && src !== 'stage1.hold' ? 'stage1.final' : src;
      propose({ dof: i, kind: 'ext', pri, channel: 'support', tau, src: finalSrc });
      recordRiseProp(w, finalSrc, i, tau, pri, target, kp, kd, ff);
      const gs = globalThis as { __PD_SPLIT?: Record<string, unknown> };
      gs.__PD_SPLIT = gs.__PD_SPLIT ?? {};
      gs.__PD_SPLIT[`${name}/${axis}`] = { dof: i, target, forceTarget, angle: d.angle, vel: d.vel, poseKpIn, poseKdIn, supportTau: ff, pdForce, src, forcePd: 1 };
      return;
    }
    const supportFirstOn = num('SQC_STAGE2_SUPPORT_FIRST', 1) !== 0 && /^squat\.(hip2|knee2)$/.test(src);
    const supportFrac = Math.min(1, Math.abs(ff) / Math.max(1, cap));
    const postureScale = supportFirstOn
      ? Math.max(Math.abs(num('SQC_STAGE2_SUPPORT_FIRST_MIN', 0.25)), 1 - supportFrac * Math.abs(num('SQC_STAGE2_SUPPORT_FIRST_GAIN', 0.8)))
      : 1;
    if (supportFirstOn) {
      (globalThis as { __SQC_STAGE2_SUPPORT_FIRST?: Record<string, unknown> }).__SQC_STAGE2_SUPPORT_FIRST = {
        ...((globalThis as { __SQC_STAGE2_SUPPORT_FIRST?: Record<string, unknown> }).__SQC_STAGE2_SUPPORT_FIRST ?? {}),
        [`${name}/${axis}`]: { supportTau: +ff.toFixed(1), cap: +cap.toFixed(1), supportFrac: +supportFrac.toFixed(3), postureScale: +postureScale.toFixed(3) },
      };
    }
    const ffOut = ff + stage2Damp;
    // Lateral/axial leg lock belongs to the rise command (Stage1 lock), not to
    // the old squat writer. The final gate will turn this into one applied PD.
    const lockSrc = /^(hip|knee|foot)_/.test(name) && axis !== 2 ? 'stage1.lock' : src;
    setPoseRef(w, { dof: i, rad: poseRad, kp: poseKpIn * holdKp * g.kp * postureScale, kd: poseKdIn * holdKd * g.kd * postureScale, src: lockSrc, pri, ff: ffOut });
    if (stage2DampOn && Math.abs(stage2Damp) > 1e-9) {
      const gd = globalThis as { __SQC_STAGE2_DAMP?: Record<string, unknown> };
      gd.__SQC_STAGE2_DAMP = gd.__SQC_STAGE2_DAMP ?? {};
      gd.__SQC_STAGE2_DAMP[`${name}/${axis}`] = { auth: stage2DampAuth, acc: accDampTerm, velK: stage2VelK, vel: -stage2VelK * vLp, total: stage2Damp, src };
    }
    const gs = globalThis as { __PD_SPLIT?: Record<string, unknown> };
    gs.__PD_SPLIT = gs.__PD_SPLIT ?? {};
    gs.__PD_SPLIT[`${name}/${axis}`] = { dof: i, target, kp, kd, supportTau: ff, src };
    return;
  }

  if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_SQUAT_DBG ?? '0') === '1') {
    const g = globalThis as unknown as { __PD_TAU?: Record<string, number> };
    const o = g.__PD_TAU ?? {};
    o[`${name}/${axis}`] = rawPd;
    g.__PD_TAU = o;
  }

  if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_PD_DBG ?? '0') === '1') {
    const g = globalThis as unknown as { __PD_PARTS?: Record<string, unknown> };
    const o = g.__PD_PARTS ?? {};
    o[`${name}/${axis}`] = { target, angle: d.angle, vel: d.vel, vLp, posTerm, dampTerm, dampUse, owDamp, owWin, owHold, rawPd0, dead, rawPd, slew, prev, cap, ff, passive, tau, legJoint };
    g.__PD_PARTS = o;
  }
  propose({ dof: i, kind: 'ext', pri, tau, src, channel: 'support' });
  recordRiseProp(w, src, i, tau, pri, target, kp, kd, ff);
}

function getUpperPd(w: World): UpperTaskPD {
  let p = _upperPd.get(w);
  if (!p) { p = new UpperTaskPD(); _upperPd.set(w, p); }
  return p;
}

function getPdGroups(w: World, layer = 'squat'): { hip: HipTaskPD; shank: ShankTaskPD } {
  let m = _pdGroups.get(w);
  if (!m) { m = new Map(); _pdGroups.set(w, m); }
  let g = m.get(layer);
  if (!g) {
    g = { hip: new HipTaskPD(w, pd, layer), shank: new ShankTaskPD(w, pd, layer) };
    m.set(layer, g);
  }
  return g;
}

/** 起立命令层只接入唯一两组 PD：HipTaskPD(hip/knee) + ShankTaskPD(foot/ankle)，不产生第三套 PD。 */
export function applyRiseCommand(w: World, out: LowerBodyOutput): void {
  const pdg = getPdGroups(w, 'rise');
  const dbg: Record<string, unknown> = { t: +w.clock.toFixed(3), calls: 0, skips: 0 };
  try {
    const hw = (pdg.hip as unknown as { write?: unknown }).write;
    const sw = (pdg.shank as unknown as { write?: unknown }).write;
    dbg.hipWriteSame = hw === (pd as unknown);
    dbg.shankWriteSame = sw === (pd as unknown);
    dbg.hipWriteName = (hw as { name?: string })?.name ?? null;
    dbg.shankWriteName = (sw as { name?: string })?.name ?? null;
  } catch { /* debug only */ }
  for (const side of ['l', 'r'] as const) {
    for (const ax of [0, 1, 2] as const) {
      const i = w.body.dofByName(`hip_${side}`, ax);
      if (i >= 0 && !out.noPd?.has(i)) {
        dbg.calls = Number(dbg.calls) + 1;
        const d = w.body.dofs[i]!;
        const cmd: PDCommand = {
          target: out.qRef[i]!, kp: out.kp?.[i] ?? 0, kd: out.kd?.[i] ?? 0,
          cap: Math.max(1, d.tauMax), ff: out.ff[i] ?? 0, src: `rise.hip${ax}`, pri: PRI.direct,
        };
        if (ax === 0) pdg.hip.hip0(side, cmd.target, cmd.kp, cmd.kd, cmd.cap, cmd.src, cmd.ff, cmd.pri, 0, true);
        else if (ax === 1) pdg.hip.hip1(side, cmd.target, cmd.kp, cmd.kd, cmd.cap, cmd.src, cmd.ff, cmd.pri, 0, true);
        else pdg.hip.hip2Command(side, cmd, true, 0);
      }
      const ki = w.body.dofByName(`knee_${side}`, ax);
      if (ki >= 0 && !out.noPd?.has(ki)) {
        dbg.calls = Number(dbg.calls) + 1;
        const d = w.body.dofs[ki]!;
        const cmd: PDCommand = {
          target: out.qRef[ki]!, kp: out.kp?.[ki] ?? 0, kd: out.kd?.[ki] ?? 0,
          cap: Math.max(1, d.tauMax), ff: out.ff[ki] ?? 0, src: `rise.knee${ax}`, pri: PRI.direct,
        };
        if (ax === 0) pdg.shank.knee0(side, cmd.target, cmd.kp, cmd.kd, cmd.cap, cmd.src, cmd.ff, cmd.pri, 0, true);
        else if (ax === 1) pdg.shank.knee1(side, cmd.target, cmd.kp, cmd.kd, cmd.cap, cmd.src, cmd.ff, cmd.pri, 0, true);
        else pdg.shank.knee2Command(side, cmd, true);
      }
      const fi = w.body.dofByName(`foot_${side}`, ax);
      if (fi >= 0 && !out.noPd?.has(fi)) {
        dbg.calls = Number(dbg.calls) + 1;
        const d = w.body.dofs[fi]!;
        const cmd: PDCommand = {
          target: out.qRef[fi]!, kp: out.kp?.[fi] ?? 0, kd: out.kd?.[fi] ?? 0,
          cap: Math.max(1, d.tauMax), ff: out.ff[fi] ?? 0, src: `rise.foot${ax}`, pri: PRI.direct,
        };
        pdg.shank.footCommand(side, ax, cmd, true);
      }
    }
  }
  const g = globalThis as unknown as { __SQC_RISE_PD_IN?: unknown; __SQC_RISE_PD_IN_TRAIL?: unknown[] };
  g.__SQC_RISE_PD_IN = dbg;
  const tr = g.__SQC_RISE_PD_IN_TRAIL ?? (g.__SQC_RISE_PD_IN_TRAIL = []);
  tr.push(dbg); if (tr.length > 60000) tr.shift();
}

function armSupportCurrent(w: World, ctl: ControlModule): void {
  const drv = ctl.warner.drive as unknown as { setSupportRef(i: number, q: number): void };
  for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r'] as const) {
    for (const ax of [0, 2] as const) {
      const i = di(w, n, ax);
      if (i >= 0) drv.setSupportRef(i, w.body.dofs[i]!.angle);
    }
  }
}

function supportChainV2Frame(w: World, ctl: ControlModule, st: CS): void {
  postureHoldFrame(w, ctl, st);
}

function postureHoldFrame(w: World, ctl: ControlModule, st: CS): void {
  footGripPerturbation(w, st.t);
  (globalThis as { __SQC_POSTURE_GATE?: unknown }).__SQC_POSTURE_GATE = { t: w.clock, at: 'start' };
  {
    const sw = computeSupportWbc(w, ctl.sensors);
    (globalThis as { __SQC_SUPPORT_WBC?: unknown }).__SQC_SUPPORT_WBC = sw;
  }
  if (!_legRef.get(st)) {
    _legRef.set(st, { l: captureShankLeg(w, 'l'), r: captureShankLeg(w, 'r') });
  }
  const pdg = getPdGroups(w);
  let lat = _postureLatRef.get(st);
  if (!lat) {
    const q = (n: string, a: number): number => { const i = di(w, n, a); return i >= 0 ? w.body.dofs[i]!.angle : 0; };
    lat = {
      l: { hip0: q('hip_l', 0), hip1: q('hip_l', 1), knee0: q('knee_l', 0), knee1: q('knee_l', 1) },
      r: { hip0: q('hip_r', 0), hip1: q('hip_r', 1), knee0: q('knee_r', 0), knee1: q('knee_r', 1) },
    };
    _postureLatRef.set(st, lat);
  }
  (globalThis as { __SQC_LAT_REF?: unknown }).__SQC_LAT_REF = lat;
  const upperCmd = upperBodyCommand(w, st);
  let postureOn = !(num('SQC_SUPPORT_PURE', 1) === 1) || (_supportPure.get(st)?.stable ?? false);
  const upperTargets = new Map(upperCmd.targets);
  for (const n of ['spine1', 'spine2', 'spine3'] as const) {
    const i = w.body.dofByName(n, 2);
    if (i >= 0) upperTargets.set(i, upperCmd.targets.get(i) ?? w.body.dofs[i]!.angle);
  }
  // 文献相位：先躯干前倾/动量，后转髋膝伸展，最后躯干直立。
  // rise 上身目标按 s=1-p 延迟进入；早段保留 squat 的前倾基座。
  const riseRefUpper = (globalThis as { __SQR_RISE_REF?: { qRef?: Float64Array; active?: number; p?: number } }).__SQR_RISE_REF;
  if (riseRefUpper?.active === 1 && riseRefUpper.qRef) {
    const pNow = Number((globalThis as { __SQC_RISE_CMD?: { p?: number } }).__SQC_RISE_CMD?.p ?? riseRefUpper.p ?? 1);
    const sPhase = Math.max(0, Math.min(1, 1 - pNow));
    const upperBlend = Math.max(0, Math.min(1, (sPhase - 0.30) / 0.45));
    const ub = upperBlend * upperBlend * (3 - 2 * upperBlend);
    for (const n of ['spine1', 'spine2', 'spine3', 'neck', 'shoulder_l', 'shoulder_r'] as const) {
      const i = w.body.dofByName(n, 2);
      if (i >= 0 && Number.isFinite(riseRefUpper.qRef[i])) {
        const base = upperTargets.get(i) ?? w.body.dofs[i]!.angle;
        upperTargets.set(i, base + (riseRefUpper.qRef[i]! - base) * ub);
      }
    }
    (globalThis as { __SQC_RISE_UPPER_REF?: unknown }).__SQC_RISE_UPPER_REF = {
      t: w.clock, p: pNow, s: +sPhase.toFixed(3), blend: +ub.toFixed(3),
      sp1: riseRefUpper.qRef[w.body.dofByName('spine1', 2)] ?? null,
      sp2: riseRefUpper.qRef[w.body.dofByName('spine2', 2)] ?? null,
      sp3: riseRefUpper.qRef[w.body.dofByName('spine3', 2)] ?? null,
    };
    // Frozen entry-hold must consume q0 for the upper body too. The normal
    // phase blend intentionally keeps the squat lean until s>0.30; that is not
    // a q0 hold and must not be used for the entry-hold acceptance.
    if (num('SQR_ENTRY_HOLD', 0) !== 0) {
      for (const n of ['spine1', 'spine2', 'spine3', 'neck'] as const) {
        const i = w.body.dofByName(n, 2);
        if (i >= 0 && Number.isFinite(riseRefUpper.qRef[i])) upperTargets.set(i, riseRefUpper.qRef[i]!);
      }
    }
  }
  const riseActiveNow = !!((globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD);
  const stage1OwnTrunk = riseActiveNow && num('SQC_STAGE1_OWN_TRUNK', 1) !== 0;
  // rise 时上身目标由 rise/Stage1 持有；不能因为 postureOn=false 又退回当前角度。
  if (!postureOn && !stage1OwnTrunk) {
    for (const n of ['spine1', 'spine2', 'spine3', 'neck'] as const) {
      const i = w.body.dofByName(n, 2);
      if (i >= 0) upperTargets.set(i, w.body.dofs[i]!.angle);
    }
  }
  getUpperPd(w).step(w, { ...upperCmd, targets: upperTargets, ramp: stage1OwnTrunk ? 1 : (upperCmd.ramp ?? 1) });
  {
    const pick = (i: number): number | null => i >= 0 && Number.isFinite(w.body.dofs[i]!.angle) ? +w.body.dofs[i]!.angle.toFixed(4) : null;
    const tgt: Record<string, number> = {};
    const q: Record<string, number> = {};
    for (const n of ['spine1', 'spine2', 'spine3', 'neck'] as const) {
      const i = w.body.dofByName(n, 2);
      if (i >= 0) { tgt[n] = +upperTargets.get(i)!.toFixed(4); q[n] = +pick(i)!.toFixed(4); }
    }
    (globalThis as { __SQC_UPPER_REF_CONSUMED?: unknown }).__SQC_UPPER_REF_CONSUMED = {
      t: +w.clock.toFixed(4), entryHold: num('SQR_ENTRY_HOLD', 0) !== 0 ? 1 : 0,
      targets: tgt, q,
    };
  }
  const fcL = sampleFootContact(w, 'l');
  const fcR = sampleFootContact(w, 'r');
  const zL = w.body.bodies[w.body.indexByKey.get('foot_l') ?? 0]?.translation().z ?? 0;
  const zR = w.body.bodies[w.body.indexByKey.get('foot_r') ?? 0]?.translation().z ?? 0;
  const fzBudget = computeFzBudget(w, {
    fzTotal: fcL.fzFiltered + fcR.fzFiltered,
    fzNominal: w.sk.massTotal * 9.81,
    comZ: ctl.sensors.com[2]!, comVZ: ctl.sensors.comVel[2]!, comTargetZ: ctl.warner.getComTarget().z, comY: ctl.sensors.com[1]!,
    zL, zR,
    contactL: fcL.contact, contactR: fcR.contact,
    copValidL: fcL.copValid, copValidR: fcR.copValid,
    dt: w.dt,
  });
  (globalThis as { __FZ_BUDGET?: typeof fzBudget }).__FZ_BUDGET = fzBudget;

  const evalGrip = (side: 'l' | 'r', fc: ReturnType<typeof sampleFootContact>) => {
    const bi = w.body.indexByKey.get(`foot_${side}`);
    const target = ctl.footAnkle.world.pose.get(side);
    if (bi === undefined || !target) return null;
    const rb = w.body.bodies[bi]!;
    const pNow = rb.translation();
    const qNow = rb.rotation() as { x: number; y: number; z: number; w: number };
    const vNow = rb.linvel();
    const wNow = rb.angvel();
    const task = evalFootContactTask({
      contact: fc.contact, copInside: fc.copInside, fz: fc.fzFiltered,
      fzMin: Math.abs(num('SQC_FOOT_FZ_MIN', 5)),
      targetP: target.p, actualP: { x: pNow.x, y: pNow.y, z: pNow.z },
      targetQ: target.q, actualQ: qNow,
      linVel: { x: vNow.x, y: vNow.y, z: vNow.z },
      angVel: { x: wNow.x, y: wNow.y, z: wNow.z },
      posMargin: Math.abs(num('SQC_FOOT_POS_MARGIN', 0.02)),
      rotMargin: Math.abs(num('SQC_FOOT_ROT_MARGIN', 0.12)),
      linVelMargin: Math.abs(num('SQC_FOOT_LINVEL_MARGIN', 0.2)),
      angVelMargin: Math.abs(num('SQC_FOOT_ANGVEL_MARGIN', 1.5)),
    });
    const g = globalThis as { __SQC_FOOT_CONTACT?: Record<string, unknown> };
    g.__SQC_FOOT_CONTACT = g.__SQC_FOOT_CONTACT ?? {};
    g.__SQC_FOOT_CONTACT[side] = task;
    return task;
  };
  const gripTaskL = evalGrip('l', fcL);
  const gripTaskR = evalGrip('r', fcR);
  const gripOkL = gripTaskL?.gripOk ?? true;
  const gripOkR = gripTaskR?.gripOk ?? true;
  const gripScaleOf = (t: ReturnType<typeof evalFootContactTask> | null): number => {
    if (!t) return 1;
    const e = Math.max(
      t.posErr / Math.max(1e-6, Math.abs(num('SQC_FOOT_POS_MARGIN', 0.02))),
      t.rotErr / Math.max(1e-6, Math.abs(num('SQC_FOOT_ROT_MARGIN', 0.12))),
      t.linVelErr / Math.max(1e-6, Math.abs(num('SQC_FOOT_LINVEL_MARGIN', 0.2))),
      t.angVelErr / Math.max(1e-6, Math.abs(num('SQC_FOOT_ANGVEL_MARGIN', 1.5))),
    );
    return Math.max(0.2, Math.min(1, 1 - e));
  };
  const footPitchOf = (side: 'l' | 'r'): number => {
    const bi = w.body.indexByKey.get(`foot_${side}`);
    if (bi === undefined) return 0;
    const q = w.body.bodies[bi]!.rotation();
    const ux = 2 * (q.x * q.y - q.w * q.z);
    const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
    return Math.atan2(ux, uy);
  };
  const footPitchL = footPitchOf('l');
  const footPitchR = footPitchOf('r');
  const flatMax = Math.abs(num('SQC_FOOT_FLAT_MAX_DEG', 12)) / 57.29578;
  const flatL = Math.abs(footPitchL) < flatMax;
  const flatR = Math.abs(footPitchR) < flatMax;
  const gateL = flatL && (fcL.contact || fcL.loadValid) ? 1 : 0.15;
  const gateR = flatR && (fcR.contact || fcR.loadValid) ? 1 : 0.15;
  (globalThis as { __SQC_MUSCLE_GATE?: { l: number; r: number } }).__SQC_MUSCLE_GATE = { l: gateL, r: gateR };
  const fzNominalTotal = Math.max(1e-6, w.sk.massTotal * 9.81);
  const fzAbsMax = fzNominalTotal * Math.abs(num('SQC_SUPPORT_FZ_ABS_MAX', 1.5));
  const comY = ctl.sensors.com[1]!;
  const comVY = ctl.sensors.comVel[1]!;
  let handoffT = _supportHandoffT.get(st);
  if (handoffT === undefined) { handoffT = w.clock; _supportHandoffT.set(st, handoffT); }
  const handoffAge = w.clock - handoffT;
  const accMinHandoff = handoffAge < Math.abs(num('SQC_HANDOFF_FZ_MIN_T', 0.15)) ? 0 : -Math.abs(num('SQC_SUPPORT_HIP_ACC_CAP', 3));
  const hipLi = di(w, 'hip_l', 2);
  const hipRi = di(w, 'hip_r', 2);
  const hipYPos = 0.5 * ((hipLi >= 0 ? w.body.dofs[hipLi]!.anchorWorld[1]! : 0) + (hipRi >= 0 ? w.body.dofs[hipRi]!.anchorWorld[1]! : 0));
  let hipYTarget = _supportHipYRef.get(st);
  if (hipYTarget === undefined) { hipYTarget = hipYPos; _supportHipYRef.set(st, hipYTarget); }
  {
    // 只有当前帧处于 rise 命令时才吃动态 hip 目标；否则纯蹲下会被上一次 rise 的全局残留污染。
    const riseCmd = (globalThis as { __SQC_RISE_CMD?: { p?: number } }).__SQC_RISE_CMD;
    const dyn = (globalThis as { __SQC_STAGE1_DYNAMIC?: { hipYTarget?: number } }).__SQC_STAGE1_DYNAMIC;
    const t = Number(dyn?.hipYTarget);
    if (riseCmd && Number.isFinite(t)) { hipYTarget = t; _supportHipYRef.set(st, t); }
  }
  const prevHipY = _supportHipYPrev.get(st);
  const hipVY = prevHipY === undefined ? 0 : (hipYPos - prevHipY) / Math.max(1e-6, w.dt);
  _supportHipYPrev.set(st, hipYPos);
  const pureOn = num('SQC_SUPPORT_PURE', 1) === 1;
  const stableT = Math.abs(num('SQC_SUPPORT_STABLE_T', 0.25));
  const stableVel = Math.abs(num('SQC_SUPPORT_STABLE_VEL', 0.08));
  const stableFzFrac = Math.abs(num('SQC_SUPPORT_STABLE_FZ', 0.25));
  let pure = _supportPure.get(st);
  if (!pure) { pure = { t: 0, stable: false }; _supportPure.set(st, pure); }
  const fzErrL = Math.abs(fcL.fzFiltered - fzBudget.fzLTarget);
  const fzErrR = Math.abs(fcR.fzFiltered - fzBudget.fzRTarget);
  const stableNow = fcL.contact && fcR.contact
    && Math.abs(hipVY) < stableVel && Math.abs(comVY) < stableVel * 1.5
    && fzErrL < stableFzFrac * Math.max(1, fzBudget.fzLTarget)
    && fzErrR < stableFzFrac * Math.max(1, fzBudget.fzRTarget);
  pure.t = stableNow ? pure.t + w.dt : 0;
  pure.stable = pure.t >= stableT;
  postureOn = !pureOn || pure.stable;
  (globalThis as { __SQC_SUPPORT_PURE?: Record<string, number> }).__SQC_SUPPORT_PURE = {
    pureOn: pureOn ? 1 : 0, postureOn: postureOn ? 1 : 0, stable: pure.stable ? 1 : 0,
    stableT: pure.t, stableNow: stableNow ? 1 : 0, fzErrL, fzErrR,
  };
  const supportFzGate = Math.max(5, num('SQC_ANKLE_SUPPORT_FZ', 0.03) * w.sk.massTotal * 9.81);
  const crL = readContact(w, 'l', supportFzGate);
  const crR = readContact(w, 'r', supportFzGate);
  const contactL = crL.active;
  const contactR = crR.active;
  const comX = ctl.sensors.com[0]!;
  const comVX = ctl.sensors.comVel[0]!;
  const gripFzMin = Math.max(5, Math.abs(num('SQC_GRIP_FZ_MIN', 0.02)) * w.sk.massTotal * 9.81);
  const gripSpeedMax = Math.abs(num('SQC_GRIP_FOOT_SPEED', 0.15));
  const gripL = gripOk(crL, { fzMin: gripFzMin, footSpeedMax: gripSpeedMax });
  const gripR = gripOk(crR, { fzMin: gripFzMin, footSpeedMax: gripSpeedMax });
  const phasePrev = _contactPhase.get(st) ?? { l: undefined, r: undefined } as unknown as { l: ContactState; r: ContactState };
  const contactFzMin = Math.abs(num('SQC_FOOT_FZ_MIN', 5));
  const poseOk = (t: ReturnType<typeof evalFootContactTask> | null): boolean => !!t
    && t.posErr <= Math.abs(num('SQC_CONTACT_POS_ERR', 0.05))
    && t.rotErr <= Math.abs(num('SQC_CONTACT_ROT_ERR', 0.35))
    && t.angVelErr <= Math.abs(num('SQC_CONTACT_ANGVEL_ERR', 2.0));
  const contactStateL = evalContactState(phasePrev.l, {
    contact: fcL.contact, copInside: fcL.copInside, fz: fcL.fzFiltered, fzMin: contactFzMin,
    footGrip: gripL, poseStable: poseOk(gripTaskL),
  }, w.clock);
  const contactStateR = evalContactState(phasePrev.r, {
    contact: fcR.contact, copInside: fcR.copInside, fz: fcR.fzFiltered, fzMin: contactFzMin,
    footGrip: gripR, poseStable: poseOk(gripTaskR),
  }, w.clock);
  _contactPhase.set(st, { l: contactStateL, r: contactStateR });
  (globalThis as { __SQC_CONTACT_STATE?: { l: ContactState; r: ContactState } }).__SQC_CONTACT_STATE = { l: contactStateL, r: contactStateR };
  const stage0Support = contactStateL.supportActive || contactStateR.supportActive;
  const footAnchorOn = num('SQC_V2_FOOT_ANCHOR', 1) !== 0 && num('SQC_SUPPORT_CHAIN_V2', 1) !== 0;
  updateFootAnchor(w, 'l', contactStateL.supportActive, footAnchorOn, fcL.flat);
  updateFootAnchor(w, 'r', contactStateR.supportActive, footAnchorOn, fcR.flat);
  publishFootAnchors(w);
  updateStage0(w, ctl);
  const st0 = getStage0(w, ctl);
  const stage1 = stage1Frame(w, st0, w.sk.massTotal, fzBudget);
  const riseRefForStage1B = (globalThis as { __SQR_RISE_REF?: { qRef?: Float64Array; active?: number } }).__SQR_RISE_REF;
  const stage1QRef = riseRefForStage1B?.active === 1 && riseRefForStage1B.qRef ? riseRefForStage1B.qRef : st0.q;
  const stage1Cmd = stage1.target.feasible
    ? buildStage1B({ w, st: st0, target: stage1.target, plan: stage1.plan, qRef: stage1QRef })
    : emptyPdSupportFeedforward();
  {
    const lt = (stage1Cmd as { lateralTau?: Array<{ dof: number; tau: number }> }).lateralTau;
    if (lt) {
      for (const x of lt) {
        if (!Number.isFinite(x.tau) || Math.abs(x.tau) < 1e-6) continue;
        propose({ dof: x.dof, kind: 'ext', pri: PRI.reflex, channel: 'support', tau: x.tau, src: 'stage1.anchor' });
      }
    }
  }
  {
    const tr = (globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE ?? ((globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE = []);
    tr.push({ t: +w.clock.toFixed(3), stage: 'squat-publish', valid: stage1Cmd.valid ? 1 : 0, hipL: +stage1Cmd.hipL.toFixed(1), footL: +stage1Cmd.footL[2].toFixed(1), targetFeasible: stage1.target.feasible ? 1 : 0 });
    if (tr.length > 300) tr.shift();
  }
  (globalThis as { __SQC_STAGE1_CMD?: unknown }).__SQC_STAGE1_CMD = {
    t: w.clock, valid: stage1Cmd.valid ? 1 : 0,
    hipL: stage1Cmd.hipL, hipR: stage1Cmd.hipR,
    kneeL: stage1Cmd.kneeL, kneeR: stage1Cmd.kneeR,
    footL: stage1Cmd.footL[2], footR: stage1Cmd.footR[2],
    trunk: stage1Cmd.trunkFf,
  };
  const riseTrunkActive = !!((globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD);
  if (riseTrunkActive && stage1Cmd.valid) {
    const trunkBase = new Map<number, number>();
    for (let k = 0; k < 3; k++) {
      const i = w.body.dofByName(`spine${k + 1}`, 2);
      if (i >= 0) trunkBase.set(i, stage1Cmd.trunkFf[k]!);
    }
    // 复用现有 UpperTaskPD 的 baseOnly 通道，不新建 PD。
    getUpperPd(w).step(w, { base: trunkBase, targets: upperTargets, hCorr: 0, ramp: 1 }, true);
    (globalThis as { __SQC_RISE_TRUNK?: unknown }).__SQC_RISE_TRUNK = {
      t: w.clock, trunk: stage1Cmd.trunkFf.map((v) => +v.toFixed(1)), via: 'UpperTaskPD.baseOnly',
    };
  }
  const useStage1 = stage1Cmd.valid;
  (globalThis as { __SQC_USE_STAGE1?: unknown }).__SQC_USE_STAGE1 = {
    valid: stage1Cmd.valid ? 1 : 0,
    use: useStage1 ? 1 : 0,
    targetFeasible: stage1.target.feasible ? 1 : 0,
    hipL: stage1Cmd.hipL, hipR: stage1Cmd.hipR,
    kneeL: stage1Cmd.kneeL, kneeR: stage1Cmd.kneeR,
    t: w.clock,
  };
  const supportChainV2On = num('SQC_V2_W', 0) !== 0 && num('SQC_STAGE1_ONLY', 1) === 0;
  const supportChainV2 = supportChainV2On
    ? solveSupportChainV2({
      mass: w.sk.massTotal,
      comX: ctl.sensors.com[0]!,
      comVX: ctl.sensors.comVel[0]!,
      comY: ctl.sensors.com[1]!,
      fzScale: Math.abs(num('SQC_V2_FZ_SCALE', 1)),
      copBlend: Math.max(0, Math.min(1, num('SQC_V2_COP_BLEND', 0))),
      copKp: Math.abs(num('SQC_V2_COP_KP', 0.8)),
      copKd: Math.abs(num('SQC_V2_COP_KD', 0.05)),
      copFeedback: num('SQC_V2_COP_FB', 0) !== 0,
      mu: Math.abs(num('SQC_SUPPORT_MU', 0.7)),
      fzMax: w.sk.massTotal * 9.81,
      feet: [
        {
          active: fcL.contact || contactStateL.supportActive,
          footX: fcL.footX, footZ: fcL.footZ, halfX: fcL.copHalfX, halfZ: fcL.copHalfZ,
          copX: fcL.copXFiltered, copVelX: fcL.copVelX, copValid: fcL.copValid,
          fzRef: fzBudget.fzLTarget,
          tauMax: Math.max(1, w.body.dofs[w.body.dofByName('foot_l', 2)]?.tauMax ?? 1),
        },
        {
          active: fcR.contact || contactStateR.supportActive,
          footX: fcR.footX, footZ: fcR.footZ, halfX: fcR.copHalfX, halfZ: fcR.copHalfZ,
          copX: fcR.copXFiltered, copVelX: fcR.copVelX, copValid: fcR.copValid,
          fzRef: fzBudget.fzRTarget,
          tauMax: Math.max(1, w.body.dofs[w.body.dofByName('foot_r', 2)]?.tauMax ?? 1),
        },
      ],
    })
    : null;
  if (supportChainV2) {
    (globalThis as { __SQC_SUPPORT_CHAIN_V2?: unknown }).__SQC_SUPPORT_CHAIN_V2 = {
      t: w.clock, feasible: supportChainV2.feasible ? 1 : 0,
      fzL: supportChainV2.feet[0].fy, fzR: supportChainV2.feet[1].fy,
      fxL: supportChainV2.feet[0].fx, fxR: supportChainV2.feet[1].fx,
      copL: supportChainV2.feet[0].copX, copR: supportChainV2.feet[1].copX,
      authL: supportChainV2.feet[0].auth, authR: supportChainV2.feet[1].auth,
      copErrL: supportChainV2.feet[0].copErr, copErrR: supportChainV2.feet[1].copErr,
      fzTotal: supportChainV2.fzTotal,
    };
    (globalThis as { __SQC_CWC_V2?: unknown }).__SQC_CWC_V2 = supportChainV2.cwc;
  }
  if (!gripL || !gripR) postureOn = false;
  (globalThis as { __SQC_GRIP?: Record<string, number> }).__SQC_GRIP = {
    gripL: gripL ? 1 : 0, gripR: gripR ? 1 : 0,
    copInsideL: crL.copInside ? 1 : 0, copInsideR: crR.copInside ? 1 : 0,
    fzL: crL.fz, fzR: crR.fz, speedL: crL.footSpeed, speedR: crR.footSpeed,
  };
  const copMargin = Math.abs(num('SQC_SUPPORT_COP_MARGIN', 0.02));
  const qpOn = num('SQC_SUPPORT_QP', 0) === 1;
  const hipKp = Math.abs(num('SQC_SUPPORT_HIP_KP', 500));
  const hipKd = Math.abs(num('SQC_SUPPORT_HIP_KD', 20));
  const hipAccCap = Math.abs(num('SQC_SUPPORT_HIP_ACC_CAP', 3));
  const aY = Math.max(accMinHandoff, Math.min(hipAccCap, hipKp * (hipYTarget - hipYPos) - hipKd * hipVY));
  const qpFzTotal = Math.max(0, w.sk.massTotal * (9.81 + aY));
  const fzRefScale = qpFzTotal / Math.max(1, fzNominalTotal);
  const fzRefL = Math.max(0, fzBudget.fzLTarget * fzRefScale);
  const fzRefR = Math.max(0, fzBudget.fzRTarget * fzRefScale);
  const omegaCop = Math.sqrt(9.81 / Math.max(0.3, comY));
  const xcp = comX + comVX / omegaCop;
  const qpHalfXL = Math.max(0.005, fcL.copHalfX - copMargin);
  const qpHalfXR = Math.max(0.005, fcR.copHalfX - copMargin);
  const copBias = num('SQC_COP_X_BIAS', 0);
  const copCenterBlend = Math.max(0, Math.min(1, Math.abs(num('SQC_COP_CENTER_BLEND', 0))));
  const qpCopXL = num('SQC_COP_RECENTER', 0) !== 0 && !gripOkL ? fcL.footX : Math.max(fcL.footX - qpHalfXL, Math.min(fcL.footX + qpHalfXL, fcL.footX + (xcp + copBias - fcL.footX) * (1 - copCenterBlend)));
  const qpCopXR = num('SQC_COP_RECENTER', 0) !== 0 && !gripOkR ? fcR.footX : Math.max(fcR.footX - qpHalfXR, Math.min(fcR.footX + qpHalfXR, fcR.footX + (xcp + copBias - fcR.footX) * (1 - copCenterBlend)));
  const qpFzMin = contactL && contactR ? Math.min(0.45 * qpFzTotal, Math.abs(num('SQC_SUPPORT_QP_FZ_MIN', 0)) * qpFzTotal) : 0;
  const qp = qpOn ? solveSupportQp({
    mass: w.sk.massTotal,
    gravity: 9.81,
    aY,
    feet: [
      { active: contactL, x: fcL.footX, halfX: qpHalfXL, fzRef: fzRefL, copXRef: qpCopXL, fzMax: fzAbsMax, fzMin: qpFzMin, mu: Math.abs(num('SQC_SUPPORT_MU', 0.7)) },
      { active: contactR, x: fcR.footX, halfX: qpHalfXR, fzRef: fzRefR, copXRef: qpCopXR, fzMax: fzAbsMax, fzMin: qpFzMin, mu: Math.abs(num('SQC_SUPPORT_MU', 0.7)) },
    ],
  }) : null;
  const useQp = qp?.feasible === true && (contactL || contactR);
  (globalThis as { __SQC_MODULE_AUDIT?: unknown }).__SQC_MODULE_AUDIT = {
    supportQp: useQp ? 1 : 0,
    supportQpFeasible: qp?.feasible ? 1 : 0,
    supportQpFzL: qp?.fz[0] ?? 0,
    supportQpFzR: qp?.fz[1] ?? 0,
    contactL: contactL ? 1 : 0,
    contactR: contactR ? 1 : 0,
  };
  const floatingPressureRatio = qp && qp.fz[0] + qp.fz[1] > 1e-6 ? qp.fz[0] / (qp.fz[0] + qp.fz[1]) : 0.5;
  const floatingOn = num('SQC_FLOATING_ID', 0) !== 0;
  const floatingMix = Math.max(0, Math.min(1, num('SQC_FLOATING_MIX', 1)));
  let floating: ReturnType<typeof solveFloatingBaseId> | null = null;
  if (floatingOn && stage0Support) {
    const hz = Math.max(1, Math.abs(num('SQC_FLOATING_HZ', 10)));
    const cached = _floatingCache.get(w);
    if (cached && w.clock - cached.t < 1 / hz) {
      floating = cached.out;
    } else {
    const dofN = w.body.dofs.length;
    const qdd = new Array<number>(dofN + 6).fill(0);
    const acc = (globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {};
    qdd[0] = 0;
    qdd[1] = aY;
    qdd[2] = 0;
    const addAx2 = (name: string, v: number): void => { const j = w.body.dofByName(name, 2); if (j >= 0) qdd[6 + j] = v; };
    addAx2('hip_l', acc.qddHip ?? 0);
    addAx2('hip_r', acc.qddHip ?? 0);
    addAx2('knee_l', acc.qddKnee ?? 0);
    addAx2('knee_r', acc.qddKnee ?? 0);
    addAx2('foot_l', acc.qddAnkle ?? 0);
    addAx2('foot_r', acc.qddAnkle ?? 0);
    const footW = (s: 'l' | 'r') => {
      const fc = s === 'l' ? fcL : fcR;
      const bi = w.body.indexByKey.get(`foot_${s}`);
      const cs = (globalThis as { __SQC_CONTACT_STATE?: Record<string, { supportActive?: boolean }> }).__SQC_CONTACT_STATE?.[s];
      if (bi === undefined || !fc.contact || cs?.supportActive === false) return null;
      const gripTask = s === 'l' ? gripTaskL : gripTaskR;
      const gripOk = !(num('SQC_FOOT_GRIP_FREEZE', 1) !== 0) || (gripTask?.gripOk ?? true);
      let fz = qp ? qp.fz[s === 'l' ? 0 : 1]! : fc.fzFiltered;
      let cx = qp ? qp.copX[s === 'l' ? 0 : 1]! : fc.copXFiltered;
      let hold = _gripWHold.get(w);
      if (!hold) { hold = { l: null, r: null }; _gripWHold.set(w, hold); }
      if (gripOk) {
        hold[s] = { fz, copX: cx, copZ: fc.copZFiltered };
      } else if (hold[s]) {
        fz = hold[s]!.fz;
        cx = hold[s]!.copX;
      }
      if (num('SQC_FOOT_GRIP_GATE', 0) !== 0 && !gripOk && !hold[s]) return null;
      const footX = fc.footX;
      const footZ = fc.footZ;
      const gripQpScale = num('SQC_FOOT_GRIP_QP', 0) !== 0 ? gripScaleOf(gripTask) : 1;
      const hipJ = w.body.dofByName(`hip_${s}`, 2);
      const hipPose = hipJ >= 0 ? Math.abs(w.body.dofs[hipJ]!.angle) : 0;
      const hipAuth = num('SQC_HIP_COP_AUTH', 0) !== 0 ? Math.max(0, Math.min(1, (hipPose - 0.6) / 0.8)) : 0;
      const copScale = 1 - 0.35 * hipAuth;
      const cxUse = footX + (cx - footX) * copScale;
      return { body: bi, x: footX, y: fc.footY, z: footZ, fx: 0, fy: fz, fz: 0, tx: 0, ty: 0, tz: (cxUse - footX) * fz, halfX: fc.copHalfX * gripQpScale * (1 - 0.25 * hipAuth), halfZ: fc.copHalfZ * gripQpScale, mu: 0.7, fzMin: 0 };
    };
    let contacts = [footW('l'), footW('r')].filter((x): x is NonNullable<typeof x> => !!x);
    floating = solveFloatingBaseId({ w, qdd, contacts, baseCorrect: num('SQC_FLOATING_BASE_SOLVE', 1) !== 0, ankleWeight: num('SQC_FLOATING_W_ANKLE_W', 0.2), pressureWeight: num('SQC_FLOATING_W_PRESSURE_W', 20), pressureRatio: floatingPressureRatio, baseWeight: num('SQC_FLOATING_W_BASE_W', 1000) });
    if (num('SQC_FLOATING_BASE_TRIM', 1) !== 0 && contacts.length > 0) {
      const per = -floating.baseResidual[1]! / contacts.length;
      contacts = contacts.map((c) => ({ ...c, fy: Math.max(0, c.fy + per) }));
      floating = solveFloatingBaseId({ w, qdd, contacts, baseCorrect: num('SQC_FLOATING_BASE_SOLVE', 1) !== 0, ankleWeight: num('SQC_FLOATING_W_ANKLE_W', 0.2), pressureWeight: num('SQC_FLOATING_W_PRESSURE_W', 20), pressureRatio: floatingPressureRatio, baseWeight: num('SQC_FLOATING_W_BASE_W', 1000) });
    }
    _floatingCache.set(w, { t: w.clock, out: floating });
    (globalThis as { __SQC_FLOATING_ID?: unknown }).__SQC_FLOATING_ID = floating;
    const ft = floating.tau;
    const ankleLIdx = di(w, 'foot_l', 2);
    const ankleRIdx = di(w, 'foot_r', 2);
    (globalThis as { __SQC_FLOATING_DEBUG?: unknown }).__SQC_FLOATING_DEBUG = {
      t: w.clock,
      active: floating ? 1 : 0,
      cacheT: _floatingCache.get(w)?.t ?? -1,
      ankleL: ankleLIdx >= 0 ? (floating.tau[ankleLIdx] ?? 0) : 0,
      ankleR: ankleRIdx >= 0 ? (floating.tau[ankleRIdx] ?? 0) : 0,
    };
    (globalThis as { __SQC_FLOATING_TAU?: Record<string, number> }).__SQC_FLOATING_TAU = {
      hipL: ft[di(w, 'hip_l', 2)] ?? 0,
      kneeL: ft[di(w, 'knee_l', 2)] ?? 0,
      ankleL: ft[di(w, 'foot_l', 2)] ?? 0,
      hipR: ft[di(w, 'hip_r', 2)] ?? 0,
      kneeR: ft[di(w, 'knee_r', 2)] ?? 0,
      ankleR: ft[di(w, 'foot_r', 2)] ?? 0,
    };
    }
  }
  {
    const a = (globalThis as { __SQC_MODULE_AUDIT?: Record<string, unknown> }).__SQC_MODULE_AUDIT ?? {};
    a.floatingQp = floating ? 1 : 0;
    a.floatingMix = floatingMix;
    a.floatingTauFinite = floating ? Number(floating.tau.every(Number.isFinite)) : 0;
    (globalThis as { __SQC_MODULE_AUDIT?: Record<string, unknown> }).__SQC_MODULE_AUDIT = a;
  }
  if (qp) {
    (globalThis as { __SQC_SUPPORT_QP?: Record<string, unknown> }).__SQC_SUPPORT_QP = {
      feasible: qp.feasible ? 1 : 0, useQp: useQp ? 1 : 0,
      fzL: qp.fz[0], fzR: qp.fz[1],
      copXL: qp.copX[0], copXR: qp.copX[1], totalFz: qp.totalFz,
      fzRefL, fzRefR, aY, qpFzTotal, contactL: contactL ? 1 : 0, contactR: contactR ? 1 : 0,
    };
  }
  {
  const stage2DampOn = num('SQC_STAGE2_DAMP_ON', 1) !== 0;
    // 阻尼是支撑稳定器：不被 support budget 衰减；grip/pose 仍可限。
    const auth = stage2DampOn
      ? Math.max(0, Math.min(1, Math.min(stage1.out.gripBudget, stage1.out.footPoseBudget)))
      : 0;
    (globalThis as { __SQC_STAGE2_DAMP_AUTH?: { l: number; r: number } }).__SQC_STAGE2_DAMP_AUTH = { l: auth, r: auth };
  }
  const hip0LoadOn = num('SQC_HIP0_LOAD_CTL', 1) !== 0;
  let hip0LoadBias = 0;
  let hip0LoadFF = 0;
  if (hip0LoadOn) {
    const fzDeltaAct = fcL.fzFiltered - fcR.fzFiltered;
    const stage1Delta = stage1.target.feasible ? stage1.target.fzL - stage1.target.fzR : null;
    const fromStage1 = num('SQC_HIP0_LOAD_FROM_STAGE1', 0) !== 0 && stage1Delta !== null;
    const fzDeltaTgt = fromStage1 ? stage1Delta! : (fzBudget.valid ? fzBudget.delta : 0);
    const dead = Math.abs(num('SQC_HIP0_LOAD_DEAD', 20));
    const eRaw = fzDeltaTgt - fzDeltaAct;
    const e = Math.abs(eRaw) < dead ? 0 : eRaw;
    const mZL = fcL.copHalfZ - Math.abs(fcL.copZFiltered - fcL.footZ);
    const mZR = fcR.copHalfZ - Math.abs(fcR.copZFiltered - fcR.footZ);
    const mZ = Math.min(mZL, mZR);
    const marginAuth = Math.max(0, Math.min(1, mZ / Math.abs(num('SQC_HIP0_LOAD_MARGIN', 0.02))));
    const supportAuth = Math.max(0, Math.min(1, stage1.out.supportScale));
    const hipAuth = Math.max(0, Math.min(1, Math.min(stage1.out.hipTauReserveL, stage1.out.hipTauReserveR) / Math.abs(num('SQC_HIP0_LOAD_HIP_TAU', 20))));
    const auth = marginAuth * supportAuth * hipAuth;
    const sign = num('SQC_HIP0_LOAD_SIGN', 1) >= 0 ? 1 : -1;
    let stLd = _hip0Load.get(st);
    if (!stLd) { stLd = { bias: 0, t: w.clock, eLp: 0 }; _hip0Load.set(st, stLd); }
    const dtL = Math.max(1e-4, Math.min(0.05, w.clock - stLd.t));
    stLd.t = w.clock;
    const tauE = Math.abs(num('SQC_HIP0_LOAD_TAU', 0.12));
    stLd.eLp += (e - stLd.eLp) * (tauE > 1e-6 ? 1 - Math.exp(-dtL / tauE) : 1);
    const eUse = stLd.eLp;
    const raw = auth * sign * Math.abs(num('SQC_HIP0_LOAD_K', 0.0002)) * eUse;
    const cap = Math.abs(num('SQC_HIP0_LOAD_CAP', 0.08));
    const want = Math.max(-cap, Math.min(cap, raw));
    const slew = Math.abs(num('SQC_HIP0_LOAD_SLEW', 1.5)) * dtL;
    stLd.bias += Math.max(-slew, Math.min(slew, want - stLd.bias));
    hip0LoadBias = stLd.bias;
    const ffK = Math.abs(num('SQC_HIP0_LOAD_FF_K', 0.05));
    const ffCap = Math.abs(num('SQC_HIP0_LOAD_FF_CAP', 40));
    hip0LoadFF = Math.max(-ffCap, Math.min(ffCap, auth * sign * ffK * eUse));
    (globalThis as { __SQC_HIP0_LOAD?: unknown }).__SQC_HIP0_LOAD = {
      t: w.clock, tgtDelta: +fzDeltaTgt.toFixed(1), actDelta: +fzDeltaAct.toFixed(1),
      e: +e.toFixed(1), eUse: +eUse.toFixed(1), bias: +hip0LoadBias.toFixed(4), ff: +hip0LoadFF.toFixed(1), auth: +auth.toFixed(3),
      margin: +mZ.toFixed(4), support: +stage1.out.supportScale.toFixed(3),
      src: fromStage1 ? 'stage1' : 'budget',
    };
  }
  for (const s of ['l', 'r'] as const) {
    const hi = di(w, `hip_${s}`, 2);
    const ki = di(w, `knee_${s}`, 2);
    const ki1 = di(w, `knee_${s}`, 1);
    const lr = s === 'l' ? lat.l : lat.r;
    // Soft foot-anchor blend for the lateral leg axes. A pure angle lock drags
    // the foot when the pelvis moves; as the anchor error grows, blend the
    // hip0/knee0 targets toward the anchor IK so the foot is kept in place.
    const footSt = st0.feet[s === 'l' ? 0 : 1];
    const anchorNow = getFootAnchor(w, s);
    const anchorQ = anchorNow ? anchorQRef(w, anchorNow) : null;
    const anchorErr = Math.abs(footSt?.anchorError ?? 0);
    const anchOn = num('SQR_RISE_ANCHOR_BLEND', 0) !== 0;
    const anchFrom = Math.abs(num('SQR_RISE_ANCHOR_BLEND_FROM', 0.008));
    const anchTo = Math.max(anchFrom + 0.002, Math.abs(num('SQR_RISE_ANCHOR_BLEND_TO', 0.04)));
    const anchorW = anchOn ? Math.max(0, Math.min(1, (anchorErr - anchFrom) / (anchTo - anchFrom))) : 0;
    (globalThis as { __SQC_RISE_ANCHOR_BLEND?: unknown }).__SQC_RISE_ANCHOR_BLEND = {
      ...((globalThis as { __SQC_RISE_ANCHOR_BLEND?: Record<string, unknown> }).__SQC_RISE_ANCHOR_BLEND ?? {}),
      [s]: { err: +anchorErr.toFixed(4), w: +anchorW.toFixed(3), hasQ: !!anchorQ, t: +w.clock.toFixed(3) },
    };
    const lrHip0 = lr.hip0;
    const lrHip1 = lr.hip1;
    const hp0 = (stage2HipPolicy(w) as Record<'l' | 'r', { hip0Bias?: number }> | undefined)?.[s]?.hip0Bias ?? 0;
    const latErr = Number.isFinite(st0.frameRollError) ? st0.frameRollError : 0;
    const latSign = num('SQC_STAGE2_HIP0_ROLL_SIGN', 1) >= 0 ? 1 : -1;
    const latMirror = num('SQC_STAGE2_HIP0_ROLL_MIRROR', 1) !== 0;
    const sideSign = latMirror ? (s === 'l' ? 1 : -1) : 1;
    const hip0Lat = Math.max(-Math.abs(num('SQC_STAGE2_HIP0_ROLL_CAP', 0.025)), Math.min(Math.abs(num('SQC_STAGE2_HIP0_ROLL_CAP', 0.025)), sideSign * latSign * Math.abs(num('SQC_STAGE2_HIP0_ROLL_K', 0.3)) * latErr));
    const knee0Lat = Math.max(-Math.abs(num('SQC_STAGE2_KNEE0_ROLL_CAP', 0.0)), Math.min(Math.abs(num('SQC_STAGE2_KNEE0_ROLL_CAP', 0.0)), sideSign * latSign * Math.abs(num('SQC_STAGE2_KNEE0_ROLL_K', 0.0)) * latErr));
    const rollBias = hip0LoadOn ? 0 : hip0Lat;
    const loadBias = hip0LoadOn ? sideSign * hip0LoadBias : 0;
    const loadFf = hip0LoadOn ? sideSign * hip0LoadFF : 0;
    const comZErr = ctl.sensors.com[2]! - (ctl.warner.getComTarget().z ?? 0);
    const hip0Com = Math.max(-Math.abs(num('SQR_RISE_HIP0_COM_CAP', 0.035)), Math.min(Math.abs(num('SQR_RISE_HIP0_COM_CAP', 0.035)), -num('SQR_RISE_HIP0_COM_K', 0) * comZErr));
    const hip0Base = lrHip0 + hp0 + rollBias + loadBias + hip0Com;
    const hip0Target = anchorQ && Number.isFinite(anchorQ.hip0) ? hip0Base * (1 - anchorW) + anchorQ.hip0 * anchorW : hip0Base;
    pdg.hip.hip0(s, hip0Target, Math.abs(num('SQC_HIP0_KP', 1200)), Math.abs(num('SQC_HIP0_KD', 20)), Math.abs(num('SQC_HIP0_CAP', 150)), 'squat.hip0', loadFf, PRI.reflex, 1);
    (globalThis as { __SQC_RISE_HIP0_COM?: unknown }).__SQC_RISE_HIP0_COM = {
      t: +w.clock.toFixed(3), side: s, comZ: +ctl.sensors.com[2]!.toFixed(4),
      targetZ: +(ctl.warner.getComTarget().z ?? 0).toFixed(4), err: +comZErr.toFixed(4),
      corr: +hip0Com.toFixed(4), k: num('SQR_RISE_HIP0_COM_K', 0),
    };
    const hp1 = (stage2HipPolicy(w) as Record<'l' | 'r', { hip1Bias?: number }> | undefined)?.[s]?.hip1Bias ?? 0;
    pdg.hip.hip1(s, lrHip1 + hp1, Math.abs(num('SQC_HIP1_ROLL_KP', 600)), Math.abs(num('SQC_HIP1_ROLL_KD', 30)), Math.abs(num('SQC_HIP1_CAP', 80)), 'squat.hip1', 0);
    const knee0Base = lr.knee0 + knee0Lat;
    const knee0Target = anchorQ && Number.isFinite(anchorQ.knee0) ? knee0Base * (1 - anchorW) + anchorQ.knee0 * anchorW : knee0Base;
    pdg.shank.knee0(s, knee0Target, 300, 12, Math.abs(num('SQC_KNEE0_CAP', 100)), 'squat.knee0');
    (globalThis as { __SQC_STAGE2_HIP0_LAT?: unknown }).__SQC_STAGE2_HIP0_LAT = {
      ...((globalThis as { __SQC_STAGE2_HIP0_LAT?: Record<string, unknown> }).__SQC_STAGE2_HIP0_LAT ?? {}),
      [s]: { roll: +latErr.toFixed(4), hip0: +hip0Lat.toFixed(4), knee0: +knee0Lat.toFixed(4), load: +loadBias.toFixed(4), t: w.clock },
    };
    const legS = _legRef.get(st)?.[s] ?? captureShankLeg(w, s);
    let hipXZ = _supportHipXZRef.get(st);
    if (!hipXZ) { hipXZ = { l: { x: Number.NaN, z: Number.NaN }, r: { x: Number.NaN, z: Number.NaN } }; _supportHipXZRef.set(st, hipXZ); }
    if (!Number.isFinite(hipXZ[s].x)) { hipXZ[s].x = legS.hip.x; hipXZ[s].z = legS.hip.z; }
    const worldGripOn = num('SQC_WORLD_GRIP_IK', 1) === 1;
    const footTargetPose = ctl.footAnkle.world.pose.get(s);
    let ikHipYs = _supportIkHipYRef.get(st);
    if (!ikHipYs) { ikHipYs = new Map(); _supportIkHipYRef.set(st, ikHipYs); }
    if (!ikHipYs.has(s)) ikHipYs.set(s, legS.hip.y);
    const lockIkHipY = num('SQC_IK_LOCK_HIP_Y', 1) !== 0;
    const localHipTarget = num('SQC_STAGE2_LOCAL_HIP_TARGET', 1) !== 0;
    const riseDyn = (globalThis as { __SQC_STAGE1_DYNAMIC?: { hipYTarget?: number } }).__SQC_STAGE1_DYNAMIC;
    const riseHipY = Number(riseDyn?.hipYTarget);
    let hipTargetIk = { x: hipXZ[s].x, y: lockIkHipY ? ikHipYs.get(s)! : legS.hip.y, z: hipXZ[s].z };
    if (hi >= 0) {
      const hp = w.body.dofs[hi]!.anchorWorld;
      if (localHipTarget || num('SQC_HIP_TARGET_TRACK_ACTUAL', 0) !== 0) {
        // Local x/z follows the actual pelvis; y follows the rise hip-height
        // trajectory. Keeping the actual y let p reach 0 while the legs stayed
        // bent, so the feet eventually unloaded. The foot anchor is fixed.
        hipTargetIk = {
          x: hp[0]!,
          y: Number.isFinite(riseHipY) ? riseHipY : hp[1]!,
          z: hp[2]!,
        };
      } else {
        // 世界参考：x/y/z 锁理想 hip anchor；actual 低于参考时 PD 才抬髋。
        hipTargetIk = { x: hipXZ[s].x, y: ikHipYs.get(s)!, z: hipXZ[s].z };
      }
      (globalThis as { __SQC_HIP_TARGET_TRACK?: unknown }).__SQC_HIP_TARGET_TRACK = {
        ...((globalThis as { __SQC_HIP_TARGET_TRACK?: Record<string, unknown> }).__SQC_HIP_TARGET_TRACK ?? {}),
        [s]: { x: hipTargetIk.x, y: hipTargetIk.y, z: hipTargetIk.z, local: localHipTarget ? 1 : 0 },
      };
    }
    if (num('SQC_SHANK_STRATEGY', 0) !== 0) {
      const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ gripState: string; supportAreaTrend: number; supportCenterX: number; supportCenterZ: number }> } }).__SQC_STAGE0;
      const feet0 = st0?.feet;
      const need = !!feet0?.some((f) => f.gripState === 'rocking' || f.gripState === 'slipping' || f.supportAreaTrend < -Math.abs(num('SQC_SHANK_AREA_TREND', 0.02)));
      if (need && feet0 && feet0.length > 0) {
        const scx = feet0.reduce((a, f) => a + f.supportCenterX, 0) / feet0.length;
        const scz = feet0.reduce((a, f) => a + f.supportCenterZ, 0) / feet0.length;
        const gain = num('SQC_SHANK_COM_K', 0.5);
        const cap = Math.abs(num('SQC_SHANK_COM_CAP', 0.08));
        const dx = Math.max(-cap, Math.min(cap, gain * (scx - ctl.sensors.com[0]!)));
        const dz = Math.max(-cap, Math.min(cap, gain * (scz - ctl.sensors.com[2]!)));
        hipTargetIk = { ...hipTargetIk, x: hipTargetIk.x + dx, z: hipTargetIk.z + dz };
        (globalThis as { __SQC_SHANK_STRATEGY?: unknown }).__SQC_SHANK_STRATEGY = { t: w.clock, dx, dz, need, scx, scz };
      }
    }
    const footBody = w.body.bodies[w.body.indexByKey.get(`foot_${s}`) ?? -1];
    const actualFoot = footBody ? footBody.translation() : null;
    const ikFootTarget = actualFoot ? { x: actualFoot.x, y: actualFoot.y, z: actualFoot.z } : null;
    const localFootTarget = num('SQC_STAGE2_LOCAL_FOOT_TARGET', 0) !== 0;
    const footAnchor = getFootAnchor(w, s);
    const targetFoot = localFootTarget
      ? actualFoot ? { x: actualFoot.x, y: actualFoot.y, z: actualFoot.z } : null
      : footAnchor ? anchorAnklePos(footAnchor)
      : footTargetPose ? { x: footTargetPose.p.x, y: footTargetPose.p.y, z: footTargetPose.p.z } : null;
    const footLock = Math.max(0, Math.min(1, num('SQC_IK_FOOT_LOCK', 1)));
    const st2 = stage2PostureTarget({ w, ref: legS, hipTarget: hipTargetIk, actualFoot, targetFoot, footLock, worldGripOn });
    const ikForVis = st2.ikForVis;
    const ikControl = st2.ikControl;
    const controlFoot = st2.controlFoot;
    (globalThis as { __SQC_IK_CTRL?: unknown }).__SQC_IK_CTRL = { actualFoot, targetFoot, controlFoot, footLock, ikControl: !!ikControl, t: w.clock };
    (globalThis as { __SQC_IK_GATE?: unknown }).__SQC_IK_GATE = { worldGripOn, hasFoot: !!ikFootTarget, ikForVis: !!ikForVis, t: w.clock };
    (globalThis as { __SQC_POSTURE_GATE?: unknown }).__SQC_POSTURE_GATE = { t: w.clock, at: 'before-worldIk' };
    const ikSaneOn = num('SQC_IK_SANE', 0) !== 0;
    const jlim = (n: string, a: number): { min: number; max: number } => {
      const j = w.body.dofByName(n, a);
      const d = j >= 0 ? w.body.dofs[j] : undefined;
      return d ? { min: d.min, max: d.max } : { min: -Math.PI, max: Math.PI };
    };
    const hipLim = jlim(`hip_${s}`, 2);
    const kneeLim = jlim(`knee_${s}`, 2);
    const footLim = jlim(`foot_${s}`, 2);
    let ikSane = true;
    let ikReason = '';
    let ikD = 0;
    if (ikSaneOn && ikControl && controlFoot) {
      ikD = Math.hypot(controlFoot.x - hipTargetIk.x, controlFoot.y - hipTargetIk.y, controlFoot.z - hipTargetIk.z);
      const dMin = Math.abs(legS.l1 - legS.l2) + 0.005;
      const dMax = legS.l1 + legS.l2 - 0.005;
      const inR = (v: number, l: { min: number; max: number }): boolean => v >= l.min - 0.03 && v <= l.max + 0.03;
      if (ikD < dMin || ikD > dMax) { ikSane = false; ikReason = 'reach'; }
      else if (!inR(ikControl.hip2, hipLim)) { ikSane = false; ikReason = 'hip-range'; }
      else if (!inR(ikControl.knee2, kneeLim)) { ikSane = false; ikReason = 'knee-range'; }
      else if (!inR(ikControl.foot2, footLim)) { ikSane = false; ikReason = 'foot-range'; }
      else if (ikControl.knee2 > 0.02) { ikSane = false; ikReason = 'knee-hyper'; }
      else if (controlFoot.y > hipTargetIk.y - 0.05) { ikSane = false; ikReason = 'foot-above-hip'; }
    }
    (globalThis as { __SQC_IK_SANE?: Record<string, unknown> }).__SQC_IK_SANE = {
      ...((globalThis as { __SQC_IK_SANE?: Record<string, unknown> }).__SQC_IK_SANE ?? {}),
      [s]: {
        t: w.clock, ok: ikSane, on: ikSaneOn, reason: ikReason, d: ikD,
        H: hipTargetIk, A: controlFoot, ik: ikControl,
        hipLim, kneeLim, footLim, l1: legS.l1, l2: legS.l2,
      },
    };
    const worldIk = ikSaneOn && !ikSane ? null : ikControl;
    // Stage2 姿态：小腿轴向只跟随 IK 腿平面，不再锁死 handoff 的 knee1 角；支撑 Stage1 不动。
    if (ki1 >= 0) {
      const twOn = num('SQC_SHANK_TWIST', 1) !== 0;
      const sagittal = num('SQC_KNEE_SAGITTAL', 1) !== 0;
      const tw = twOn ? (sagittal ? shankTwistErrorSagittal(w, s) : shankTwistError(w, s, hipTargetIk)) : null;
      const kp = Math.abs(num('SQC_KNEE1_ROLL_KP', 400));
      const kd = Math.abs(num('SQC_KNEE1_ROLL_KD', 20));
      const cap = Math.abs(num('SQC_KNEE1_CAP', 80));
      const pasK = Math.abs(num('SQC_SHANK_PAS_K', 80));
      const pasB = Math.abs(num('SQC_SHANK_PAS_B', 4));
      const pasCap = Math.abs(num('SQC_SHANK_PAS_CAP', 40));
      const kq = w.body.dofs[ki1]!.angle;
      const kvel = w.body.dofs[ki1]!.vel;
      const passive = pasK > 0 ? Math.max(-pasCap, Math.min(pasCap, -pasK * (kq - lr.knee1) - pasB * kvel)) : 0;
      if (tw !== null) {
        const cur = w.body.dofs[ki1]!.angle;
        const gain = Math.abs(num('SQC_SHANK_TWIST_GAIN', 0.8));
        const maxStep = Math.abs(num('SQC_SHANK_TWIST_MAX', 0.6));
        const sign = num('SQC_SHANK_TWIST_SIGN', 1) >= 0 ? 1 : -1;
        const corr = Math.max(-maxStep, Math.min(maxStep, gain * tw));
        const target = cur + sign * corr;
        pdg.shank.knee1(s, target, kp, kd, cap, 'squat.knee1.twist', 0, PRI.reflex, passive);
        (globalThis as { __SQC_SHANK_TWIST?: unknown }).__SQC_SHANK_TWIST = {
          ...((globalThis as { __SQC_SHANK_TWIST?: Record<string, unknown> }).__SQC_SHANK_TWIST ?? {}),
          [s]: { err: +tw.toFixed(4), cur: +cur.toFixed(4), target: +target.toFixed(4), corr: +corr.toFixed(4), pas: +passive.toFixed(1), mode: sagittal ? 'sagittal' : 'plane', t: w.clock },
        };
      } else {
        pdg.shank.knee1(s, lr.knee1, kp, kd, cap, 'squat.knee1', 0, PRI.reflex, passive);
      }
    }
    if (ikForVis && ikFootTarget) {
      const H = hipTargetIk; const A = ikFootTarget;
      const ux = A.x - H.x, uy = A.y - H.y, uz = A.z - H.z;
      const dLen = Math.max(1e-5, Math.hypot(ux, uy, uz));
      const u = { x: ux / dLen, y: uy / dLen, z: uz / dLen };
      const along = (legS.l1 * legS.l1 - legS.l2 * legS.l2 + dLen * dLen) / (2 * dLen);
      const h = Math.sqrt(Math.max(0, legS.l1 * legS.l1 - along * along));
      let nx = -u.y, ny = u.x, nz = 0;
      const nn = Math.hypot(nx, ny, nz) || 1;
      nx /= nn; ny /= nn; nz /= nn;
      if (nx < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const targetKnee = { x: H.x + u.x * along + nx * h, y: H.y + u.y * along + ny * h, z: H.z + u.z * along + nz * h };
      const gv = globalThis as { __SQC_WORLD_IK?: Record<string, unknown> };
      const ov = gv.__SQC_WORLD_IK ?? {};
      ov[s] = { H, A, targetKnee, qRef: { hip0: ikForVis.hip0, hip2: ikForVis.hip2, knee0: ikForVis.knee0, knee2: ikForVis.knee2, foot0: ikForVis.foot0, foot2: ikForVis.foot2 }, t: w.clock };
      gv.__SQC_WORLD_IK = ov;
    }
    const supportPdScale = Math.abs(num('SQC_SUPPORT_PD_SCALE', 0.2));
    const kneeCap = Math.abs(num('SQC_SUPPORT_CAP', 250));
    const governor = num('SQC_STAGE2_TARGET_GOVERNOR', 0) !== 0;
    const qHipNow = hi >= 0 ? w.body.dofs[hi]!.angle : 0;
    const qKneeNow = ki >= 0 ? w.body.dofs[ki]!.angle : 0;
    const ikHip = worldIk ? worldIk.hip2 : qHipNow;
    const ikKnee = worldIk ? worldIk.knee2 : qKneeNow;
    const refBase = governStage2Ref(
      w, s, ikHip, ikKnee,
      s === 'l' ? stage1.out.hipScaleL : stage1.out.hipScaleR,
      s === 'l' ? stage1.out.kneeScaleL : stage1.out.kneeScaleR,
    );
    const refCmd = { ...refBase };
    // rise 命令的唯一姿态参考：支撑链也吃同一套 hip/knee qRef，避免姿态/支撑两套。
    const riseRef = (globalThis as { __SQR_RISE_REF?: { qRef?: Float64Array; p?: number; active?: number } }).__SQR_RISE_REF;
    if (riseRef?.active === 1 && riseRef.qRef) {
      const rh = riseRef.qRef[hi];
      const rk = riseRef.qRef[ki];
      if (hi >= 0 && Number.isFinite(rh)) refCmd.hip = rh;
      if (ki >= 0 && Number.isFinite(rk)) refCmd.knee = rk;
      (globalThis as { __SQR_RISE_REF_APPLY?: unknown }).__SQR_RISE_REF_APPLY = {
        t: w.clock, side: s, hip: refCmd.hip, knee: refCmd.knee, p: riseRef.p ?? null,
      };
    }
    if (hi >= 0) {
      const q = w.body.dofs[hi]!.angle;
      const actualTarget = num('SQC_HIP_TARGET_ACTUAL', 0) !== 0;
      const hipActual = actualTarget || governor;
      const targetRaw = hipActual ? q : refCmd.hip;
      let hipHold = _supportHipTarget.get(st);
      if (!hipHold) { hipHold = { l: targetRaw, r: targetRaw }; _supportHipTarget.set(st, hipHold); }
      const prevTarget = s === 'l' ? hipHold.l : hipHold.r;
      const maxStep = hipActual ? Infinity : Math.abs(num('SQC_HIP2_TARGET_SLEW', 0));
      const target = hipActual ? q : Math.max(prevTarget - maxStep, Math.min(prevTarget + maxStep, targetRaw));
      if (s === 'l') hipHold.l = target; else hipHold.r = target;
      if (governor) {
        (globalThis as { __SQC_TARGET_GOVERNOR?: Record<string, unknown> }).__SQC_TARGET_GOVERNOR = {
          ...((globalThis as { __SQC_TARGET_GOVERNOR?: Record<string, unknown> }).__SQC_TARGET_GOVERNOR ?? {}),
          [`hip_${s}`]: { q, target, world: worldIk?.hip2 ?? null },
        };
      }
      const hipPostureScale = Math.abs(num('SQC_HIP2_POSTURE_SCALE', 1));
      const stage1OwnHip = useStage1 && num('SQC_STAGE1_OWN_HIP', 1) !== 0;
      const hipPd = {
        target, kp: Math.abs(num('SQC_HIP2_KP', 30)) * hipPostureScale,
        kd: Math.abs(num('SQC_HIP2_KD', 2)) * hipPostureScale,
        cap: Math.abs(num('SQC_HIP2_CAP', 400)),
        ff: useStage1 ? (s === 'l' ? stage1Cmd.hipL : stage1Cmd.hipR) : 0,
        src: 'stage1.hip2', pri: PRI.reflex,
      };
      if (stage1OwnHip) {
        // Support posture must follow the same refCmd as the pre-handoff squat.
        // Retargeting to raw foot-anchor IK changes hip 1.705 -> 1.918 and makes
        // the support torque fight the posture target; keep that as opt-in only.
        const useIkTarget = num('SQC_STAGE1_IK_TARGET', 1) !== 0;
        const ikTarget = useIkTarget
          ? (ikForVis ? ikForVis.hip2 : (Number.isFinite(refCmd.hip) ? refCmd.hip : q))
          : (Number.isFinite(refCmd.hip) ? refCmd.hip : q);
        hipPd.target = ikTarget;
        hipPd.kp = Math.abs(num(useIkTarget ? 'SQC_STAGE1_IK_HIP_KP' : 'SQR_STAGE1_HIP_PD_KP', useIkTarget ? 120 : num('SQC_HIP2_KP', 30)));
        hipPd.kd = Math.abs(num(useIkTarget ? 'SQC_STAGE1_IK_HIP_KD' : 'SQR_STAGE1_HIP_PD_KD', useIkTarget ? 12 : num('SQC_HIP2_KD', 2)));
        (globalThis as { __SQC_STAGE1_HIP_TARGET?: unknown }).__SQC_STAGE1_HIP_TARGET = {
          t: w.clock, side: s, ikForVis: ikForVis ? +ikForVis.hip2.toFixed(4) : null,
          worldIk: worldIk ? +worldIk.hip2.toFixed(4) : null, refCmd: +refCmd.hip.toFixed(4),
          pdTarget: +hipPd.target.toFixed(4), q: +q.toFixed(4),
        };
      }
      const riseRefHip = (globalThis as { __SQR_RISE_REF?: { qRef?: Float64Array; active?: number } }).__SQR_RISE_REF;
      if (!stage1OwnHip && riseRefHip?.active === 1 && riseRefHip.qRef && Number.isFinite(riseRefHip.qRef[hi])) {
        hipPd.target = riseRefHip.qRef[hi]!;
        hipPd.kp = Math.abs(num('SQR_RISE_HIP_KP', 300));
        hipPd.kd = Math.abs(num('SQR_RISE_HIP_KD', 16));
        const e = (globalThis as { __SQC_RISE_EXT?: { hip?: number } }).__SQC_RISE_EXT;
        if (Number.isFinite(e?.hip)) hipPd.ff = (hipPd.ff ?? 0) + e!.hip!;
      }
      (globalThis as { __SQC_STAGE1_HIP_PD?: unknown }).__SQC_STAGE1_HIP_PD = {
        t: w.clock, side: s, target: +hipPd.target.toFixed(4), kp: +hipPd.kp.toFixed(1), kd: +hipPd.kd.toFixed(1),
        ff: +(hipPd.ff ?? 0).toFixed(1), q: +q.toFixed(4), vel: +(w.body.dofs[hi]?.vel ?? 0).toFixed(3),
        calc: +(hipPd.kp * (hipPd.target - q) - hipPd.kd * (w.body.dofs[hi]?.vel ?? 0) + (hipPd.ff ?? 0)).toFixed(1),
      };
      // Stage1 hip 必须是纯 support torque：走 forcePd，不能再让 pd split 叠加 pose kp。
      pdg.hip.hip2Command(s, hipPd, stage1OwnHip, stage1OwnHip ? 0 : 1);
      (globalThis as { __SQC_STAGE1_OWN?: Record<string, unknown> }).__SQC_STAGE1_OWN = {
        ...((globalThis as { __SQC_STAGE1_OWN?: Record<string, unknown> }).__SQC_STAGE1_OWN ?? {}),
        [s]: {
          use: useStage1 ? 1 : 0, own: stage1OwnHip ? 1 : 0,
          stage1Hip: +(stage1Cmd?.hipL ?? 0).toFixed(1),
          stage1HipR: +(stage1Cmd?.hipR ?? 0).toFixed(1),
          pdFf: +(hipPd.ff ?? 0).toFixed(1), pdTarget: +hipPd.target.toFixed(3), pdKp: +hipPd.kp.toFixed(1),
          q: +q.toFixed(3), t: w.clock,
        },
      };
      (globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND = {
        ...((globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND ?? {}),
        [`hip_${s}`]: { ...hipPd, q: w.body.dofs[hi]!.angle },
      };
    }
    if (ki >= 0) {
      const q = w.body.dofs[ki]!.angle;
      const targetRaw = num('SQC_KNEE_TARGET_ACTUAL', 0) !== 0 ? q : refCmd.knee;
      const kneeMin = -Math.abs(num('SQC_STAGE2_KNEE_TARGET_MIN', 1.80));
      const kneeMax = -Math.abs(num('SQC_STAGE2_KNEE_TARGET_MAX', 1.20));
      const target = governor ? Math.max(kneeMin, Math.min(kneeMax, targetRaw)) : targetRaw;
      if (governor) {
        (globalThis as { __SQC_TARGET_GOVERNOR?: Record<string, unknown> }).__SQC_TARGET_GOVERNOR = {
          ...((globalThis as { __SQC_TARGET_GOVERNOR?: Record<string, unknown> }).__SQC_TARGET_GOVERNOR ?? {}),
          [`knee_${s}`]: { q, target, world: worldIk?.knee2 ?? null, min: kneeMin, max: kneeMax },
        };
      }
      const kp = Math.abs(num('SQC_SUPPORT_KP', 30) + num('SQC_KNEE_PAS_K', 120));
      const kd = Math.abs(num('SQC_KNEE_KD', 8) + num('SQC_KNEE_PAS_B', 6));
      const kneePd = {
        target, kp: kp * supportPdScale, kd: kd * supportPdScale, cap: kneeCap,
        ff: useStage1 ? (s === 'l' ? stage1Cmd.kneeL : stage1Cmd.kneeR) : 0,
        src: 'stage1.knee2', pri: PRI.reflex,
      };
      const riseRefKnee = (globalThis as { __SQR_RISE_REF?: { qRef?: Float64Array; active?: number } }).__SQR_RISE_REF;
      if (useStage1) {
        const useIkTarget = num('SQC_STAGE1_IK_TARGET', 1) !== 0;
        kneePd.target = useIkTarget
          ? (ikForVis ? ikForVis.knee2 : (Number.isFinite(refCmd.knee) ? refCmd.knee : kneePd.target))
          : (Number.isFinite(refCmd.knee) ? refCmd.knee : kneePd.target);
        if (useIkTarget) {
          kneePd.kp = Math.abs(num('SQC_STAGE1_IK_KNEE_KP', 90));
          kneePd.kd = Math.abs(num('SQC_STAGE1_IK_KNEE_KD', 10));
        } else {
          // Support FF and the motion PD share this force-PD command. The old
          // support-only gain (30) leaves the posture effectively uncontrolled.
          kneePd.kp = Math.abs(num('SQR_STAGE1_KNEE_PD_KP', kneePd.kp));
          kneePd.kd = Math.abs(num('SQR_STAGE1_KNEE_PD_KD', kneePd.kd));
        }
      } else if (riseRefKnee?.active === 1 && riseRefKnee.qRef && Number.isFinite(riseRefKnee.qRef[ki])) {
        kneePd.target = riseRefKnee.qRef[ki]!;
        kneePd.kp = Math.abs(num('SQR_RISE_KNEE_KP', 550));
        kneePd.kd = Math.abs(num('SQR_RISE_KNEE_KD', 10));
      }
      // P1: Stage1 valid knee must go through the same force-PD support route as
      // hip/foot, otherwise the command lands in driveTau and is cut by the rise
      // single-writer gate. Keep the pose split path only while Stage1 is invalid
      // (stage1.hold covers that axis).
      pdg.shank.knee2Command(s, kneePd, useStage1);
      (globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND = {
        ...((globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND ?? {}),
        [`knee_${s}`]: { ...kneePd, q: w.body.dofs[ki]!.angle },
      };
    }
    if (useStage1) {
      const ff = s === 'l' ? stage1Cmd!.footL : stage1Cmd!.footR;
      const legPd = s === 'l' ? stage1Cmd!.footPdL : stage1Cmd!.footPdR;
      const footForcePd = num('SQC_FOOT_FORCE_PD', 1) !== 0;
      for (const ax of [0, 1, 2] as const) {
        const j = w.body.dofByName(`foot_${s}`, ax);
        if (j < 0) continue;
        const v = ff[ax] ?? 0;
        const hasPd = footForcePd && legPd !== null && (ax === 0 || ax === 2);
        if (!hasPd && Math.abs(v) < 1e-9) continue;
        const d = w.body.dofs[j]!;
        const pdTarget = hasPd ? (ax === 0 ? legPd!.ref0 : legPd!.ref2) : d.angle;
        const softFoot0 = hasPd && ax === 0;
        const footPdCmd = {
          target: pdTarget,
          kp: hasPd ? (softFoot0 ? Math.abs(num('SQR_RISE_FOOT0_KP', 400)) : legPd!.kp) : 0,
          kd: hasPd ? (softFoot0 ? Math.abs(num('SQR_RISE_FOOT0_KD', 20)) : legPd!.kd) : 0,
          cap: Math.max(1, d.tauMax), ff: v, src: `stage1.foot${ax}`, pri: PRI.direct,
        };
        pdg.shank.footCommand(s, ax, footPdCmd, footForcePd);
        (globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND = {
          ...((globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND ?? {}),
          [`foot_${s}/${ax}`]: { ...footPdCmd, q: d.angle },
        };
      }
      if (num('SQC_STAGE1_FOOT_YAW_HOLD', 1) !== 0) {
        const j1 = w.body.dofByName(`foot_${s}`, 1);
        if (j1 >= 0) {
          let yaw = _footYawRef.get(st);
          if (!yaw) { yaw = { l: Number.NaN, r: Number.NaN }; _footYawRef.set(st, yaw); }
          const cur = w.body.dofs[j1]!;
          if (s === 'l' && !Number.isFinite(yaw.l)) yaw.l = cur.angle;
          if (s === 'r' && !Number.isFinite(yaw.r)) yaw.r = cur.angle;
          const footYawCmd = {
            target: s === 'l' ? yaw.l : yaw.r,
            kp: Math.abs(num('SQC_FOOT_YAW_KP', 40)),
            kd: Math.abs(num('SQC_FOOT_YAW_KD', 10)),
            cap: Math.max(1, cur.tauMax), ff: 0, src: 'stage1.foot1', pri: PRI.direct,
          };
          pdg.shank.footCommand(s, 1, footYawCmd, true);
          (globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND = {
            ...((globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND ?? {}),
            [`foot_${s}/1`]: { ...footYawCmd, q: cur.angle },
          };
        }
      }
    }
    if (!useStage1 && num('SQC_STAGE1_FOOT_FALLBACK', 0) !== 0) {
      const ap = getAnklePosture(w, st0, s);
      for (const ax of [0, 2] as const) {
        const j = w.body.dofByName(`foot_${s}`, ax);
        if (j < 0) continue;
        const d = w.body.dofs[j]!;
        const target = ax === 0 ? ap.ref0 : ap.ref2;
        const cmd = {
          target,
          kp: Math.abs(num(ax === 0 ? 'SQC_FOOT_FALLBACK_KP0' : 'SQC_FOOT_FALLBACK_KP2', ax === 0 ? 400 : 800)),
          kd: Math.abs(num(ax === 0 ? 'SQC_FOOT_FALLBACK_KD0' : 'SQC_FOOT_FALLBACK_KD2', ax === 0 ? 40 : 80)),
          cap: Math.max(1, d.tauMax), ff: 0, src: `stage1.foot${ax}`, pri: PRI.direct,
        };
        pdg.shank.footCommand(s, ax, cmd, true);
        (globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND = {
          ...((globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND ?? {}),
          [`foot_${s}/${ax}`]: { ...cmd, q: d.angle },
        };
      }
      const j1 = w.body.dofByName(`foot_${s}`, 1);
      if (j1 >= 0) {
        let yaw = _footYawRef.get(st);
        if (!yaw) { yaw = { l: Number.NaN, r: Number.NaN }; _footYawRef.set(st, yaw); }
        const cur = w.body.dofs[j1]!;
        if (s === 'l' && !Number.isFinite(yaw.l)) yaw.l = cur.angle;
        if (s === 'r' && !Number.isFinite(yaw.r)) yaw.r = cur.angle;
        const cmd = { target: s === 'l' ? yaw.l : yaw.r, kp: 40, kd: 10, cap: Math.max(1, cur.tauMax), ff: 0, src: 'stage1.foot1', pri: PRI.direct };
        pdg.shank.footCommand(s, 1, cmd, true);
        (globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND = {
          ...((globalThis as { __SQC_PD_COMMAND?: Record<string, unknown> }).__SQC_PD_COMMAND ?? {}),
          [`foot_${s}/1`]: { ...cmd, q: cur.angle },
        };
      }
    }
  }
}

const qMul = (a: { x: number; y: number; z: number; w: number }, b: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number; w: number } => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});

function levelFootTargets(ctl: ControlModule): void {
  const mode = num('SQC_FOOT_TARGET_FLAT', 1);
  if (mode === 0) return;
  for (const s of ['l', 'r'] as const) {
    const t = ctl.footAnkle.world.pose.get(s);
    if (!t) continue;
    if (mode === 2) { t.q = { x: 0, y: 0, z: 0, w: 1 }; continue; }
    const q = t.q;
    const nx = 2 * (q.y * 0 - q.z * 1);
    const ny = 2 * (q.z * 0 - q.x * 0);
    const nz = 2 * (q.x * 1 - q.y * 0);
    const nRaw = { x: 0 + q.w * nx + q.y * nz - q.z * ny, y: 1 + q.w * ny + q.z * nx - q.x * nz, z: 0 + q.w * nz + q.x * ny - q.y * nx };
    const flip = nRaw.y < 0 ? -1 : 1;
    const n = { x: flip * nRaw.x, y: flip * nRaw.y, z: flip * nRaw.z };
    const len = Math.hypot(n.x, n.y, n.z) || 1;
    const ux = n.x / len, uy = n.y / len, uz = n.z / len;
    const angle = Math.acos(Math.max(-1, Math.min(1, uy)));
    if (angle < 1e-6) continue;
    const ax = { x: uz, y: 0, z: -ux };
    const al = Math.hypot(ax.x, ax.y, ax.z);
    if (al < 1e-9) continue;
    const h = angle * 0.5;
    const sh = Math.sin(h);
    const qc = { x: ax.x / al * sh, y: ax.y / al * sh, z: ax.z / al * sh, w: Math.cos(h) };
    t.q = qMul(qc, q);
  }
}

export function squatFrame(w: World, ctl: ControlModule, st: CS): void {
  (globalThis as { __SQC_SQUATFRAME_ENTRY?: unknown }).__SQC_SQUATFRAME_ENTRY = { who: 'rise', t: w.clock };
  // Do not share the guard with servo/squatClean: the old servo frame can run
  // earlier in the same clock and starve the RiseCommand Stage1 path.
  const g = globalThis as { __SQC_RISE_FRAME_CLOCK?: number };
  if (g.__SQC_RISE_FRAME_CLOCK === w.clock) return;
  g.__SQC_RISE_FRAME_CLOCK = w.clock;
  sampleMotionAcceleration(w);
  levelFootTargets(ctl);
  courtStep(w, ctl, st);
  // P3: do not replay A at B. The pre-handoff servo already finished its court
  // handoff blend and captured the foot anchors/contacts; rewriting foot pose
  // targets or starting a fresh 0.5 s angle blend here would reset them.
  // 法庭已经判死后不再跑蹲下 PD，避免倒地把控制器带成高频抽搐
  if (st.fall >= 0) return;
  const pre = preload(st);
  // 冻结期不跑主动 PD，但被动层必须在场；否则静置期也会无支撑漂移。
  if (!pre && !st.released) {
    if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_PASSIVE2 ?? '1') === '1') armSupportCurrent(w, ctl);
      return;
  }
  supportChainV2Frame(w, ctl, st);
}
