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
import { handoffState, setHandoff } from '../squatHandoffContext';
import { sampleMotionAcceleration } from './motionAcceleration';
import { supportDynTorque } from './supportDyn';
import { supportJerkStep, type SupportJerkState } from './supportJerk';
import { updateContactLatch, type ContactLatchState } from './contactSet';
import { projectSupportWrench } from './supportWrench';
import { computeSupportDesired } from './supportDesired';
import { computeMuscleDamping, computeSoftGate } from './muscleDamping';
import { getMuscleImpedance } from './muscleImpedance';
import { getStage1MuscleCommand, resetStage1MuscleCommand } from './stage1Ext';
import { captureShankLeg, solveShankIKToFoot, type ShankLegRef } from './shankIK';
import { measureActualForceChain } from './actualForceChain';
import { solveStaticLegTorques, type LegContactPoint } from './legInverseDynamics';
import { updateFootAnchor, publishFootAnchors } from './footGrip';
import { updateStage0, getStage0 } from './stage0Frame';
import { stage1Frame } from './stage1Frame';
import { resetFootPoseRefs } from './stage0';
import { solveSupportChainV2 } from './supportChainV2';
import { setPoseRef } from './poseLayer';
import { stage2Gain, stage2HipPolicy, stage2AccDamp } from './stage2Gains';
import { recordIkRef } from './poseLayer';
import { lockHipKneeGeometry } from './stage2GeometryLock';
import { ankleSupportCommand } from './ankleSupportCommand';
import { evalFootContactTask } from './footContactTask';
import { evalContactState, type ContactState } from './contactState';
import { contactSupportActive } from '../command/contactGate';
import { solveFloatingBaseId } from './floatingBaseId';
import { computeSupportWbc } from './supportWbc';
import { resetExternalBoundary } from './externalBoundary';
import { upperBodyCommand } from './upperBodyCommand';
import { UpperTaskPD } from './upperTaskPD';
import { computeFzBudget, resetFzBudget } from './fzBudget';
import { solveSupportQp } from './supportQp';
import { readContact, contactActiveFlat, gripOk } from './contactRead';
import { resetHipTask2 } from './hipTaskPD';
import { HipTaskPD, ShankTaskPD, resetPdGroups, muscleFootFf, muscleJointFf } from './pdGroups';

/** 仅保存释放时的姿态目标；不在文档外新增目标。 */
const _tauPrev = new WeakMap<World, Map<number, number>>();
const _velLp = new WeakMap<World, Map<number, number>>();
const _owState = new WeakMap<World, Map<number, { t: number; hold: number; target: number }>>();
const _legRef = new WeakMap<CS, { l: ShankLegRef; r: ShankLegRef }>();
const _pdGroups = new WeakMap<World, { hip: HipTaskPD; shank: ShankTaskPD }>();
const _upperPd = new WeakMap<World, UpperTaskPD>();
/** 力链模式滞回（上一帧是否 FORCE_CHAIN） */
/** 神经命令淡入淡出（0..1）：力链模式 / 回正模式切换用 */
const _idMode = new WeakMap<CS, { mode: 'STABILIZE' | 'RECOVER'; since: number }>();
const _floatingCache = new WeakMap<World, { t: number; out: ReturnType<typeof solveFloatingBaseId> | null }>();
const _fzLoadState = new WeakMap<World, { l: { i: number; lp: number }; r: { i: number; lp: number } }>();
const _fzLoopState = new WeakMap<World, { l: number; r: number }>();
const _supportAccPlan = new WeakMap<World, { l: { a: number }; r: { a: number } }>();
const _gripWHold = new WeakMap<World, { l: { fz: number; copX: number; copZ: number } | null; r: { fz: number; copX: number; copZ: number } | null }>();
const _handoff = new WeakMap<CS, { t0: number; angles: Float64Array }>();
const _supportHipTarget = new WeakMap<CS, { l: number; r: number }>();
const _supportJerk = new WeakMap<CS, { l: { hip: SupportJerkState; knee: SupportJerkState; ankle: SupportJerkState }; r: { hip: SupportJerkState; knee: SupportJerkState; ankle: SupportJerkState } }>();
const _supportResidual = new WeakMap<CS, { l: { hip: number; knee: number; ankle: number }; r: { hip: number; knee: number; ankle: number } }>();
const _contactLatch = new WeakMap<CS, { l: ContactLatchState; r: ContactLatchState }>();
const _contactPhase = new WeakMap<CS, { l: ContactState; r: ContactState }>();
const _postureLatRef = new WeakMap<CS, { l: { hip0: number; hip1: number; knee0: number; knee1: number }; r: { hip0: number; hip1: number; knee0: number; knee1: number } }>();
const _postureHipYRef = new WeakMap<CS, number>();
const _supportComYRef = new WeakMap<CS, number>();
const _supportHandoffT = new WeakMap<CS, number>();
const _supportHipYRef = new WeakMap<CS, number>();
const _supportHipYPrev = new WeakMap<CS, number>();
const _supportHipXZRef = new WeakMap<CS, { l: { x: number; z: number }; r: { x: number; z: number } }>();
const _supportIkHipYRef = new WeakMap<CS, Map<'l' | 'r', number>>();
const _supportPure = new WeakMap<CS, { t: number; stable: boolean }>();
interface PostureHandoff { l: { hip: number; knee: number; ankle: number }; r: { hip: number; knee: number; ankle: number } }
const _postureHandoff = new WeakMap<CS, PostureHandoff>();
/** 释放瞬间捕获的稳定力链基线（fPerp0/fParallel0），侧向回正只追相对偏差。 */
const _ikBase = new WeakMap<World, Map<'l' | 'r', { hip: number; knee: number; ankle: number }>>();

const num = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const v = Number(env[k]);
  return Number.isFinite(v) ? v : d;
};
const di = (w: World, n: string, a: number): number => w.body.dofByName(n, a);

function projectSecondaryToSupport(base: number, sec: number, lo: number, hi: number): number {
  const b = Math.max(lo, Math.min(hi, base));
  if (Math.abs(b) < 1e-9) return Math.max(lo, Math.min(hi, sec));
  const dir = Math.sign(b);
  const secAlong = sec * dir;
  const secUse = secAlong > 0 ? secAlong * dir : 0;
  return Math.max(lo, Math.min(hi, b + secUse));
}

/** 腿三关节的脚底力零空间：投影后不改变 (fx,fz)，即不改变支撑力/支撑加速度。 */
function projectLegForceNull(
  w: World, side: 'l' | 'r', copX: number, copZ: number, contactY: number,
  tau: [number, number, number],
): [number, number, number] {
  const names = [`hip_${side}`, `knee_${side}`, `foot_${side}`] as const;
  const cols: Array<[number, number, number]> = [];
  for (const nm of names) {
    const i = di(w, nm, 2);
    if (i < 0) { cols.push([0, 0, 0]); continue; }
    const d = w.body.dofs[i]!;
    const ax = d.axisWorld;
    const an = d.anchorWorld;
    const sgn = nm.startsWith('foot') ? 1 : -1;
    const axx = ax[0]! * sgn, axy = ax[1]! * sgn, axz = ax[2]! * sgn;
    const rx = copX - an[0]!, ry = contactY - an[1]!, rz = copZ - an[2]!;
    cols.push([axy * rz - axz * ry, axz * rx - axx * rz, axx * ry - axy * rx]);
  }
  const [c0, c1, c2] = cols as [[number, number, number], [number, number, number], [number, number, number]];
  const a00 = c0[0], a01 = c1[0], a02 = c2[0];
  const a10 = c0[2], a11 = c1[2], a12 = c2[2];
  const g00 = a00 * a00 + a01 * a01 + a02 * a02;
  const g01 = a00 * a10 + a01 * a11 + a02 * a12;
  const g11 = a10 * a10 + a11 * a11 + a12 * a12;
  const det = g00 * g11 - g01 * g01;
  if (!(det > 1e-12)) return [0, 0, 0];
  const i00 = g11 / det, i01 = -g01 / det, i11 = g00 / det;
  const A = [[a00, a01, a02], [a10, a11, a12]];
  const Ginv = [[i00, i01], [i01, i11]];
  const out: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let v = 0;
    for (let j = 0; j < 3; j++) {
      let p = 0;
      for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) p += A[r]![k]! * Ginv[r]![c]! * A[c]![j]!;
      v += ((k === j ? 1 : 0) - p) * tau[j]!;
    }
    out[k] = v;
  }
  return out;
}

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
  resetStage1MuscleCommand(w);
  _ikBase.delete(w);
  resetFootSensor(w);
  resetExternalBoundary(w);
}

/** 关节 PD 执行器；只消费 target，不生成新目标。 */
/** 只消费接口目标，不生成文档外目标。 */
function pd(w: World, name: string, axis: number, target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passive = 0): void {
  const i = di(w, name, axis);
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
  const supportLegDamp = src === 'squat.hip2' || src === 'squat.knee2';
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
  if (src === 'squat.hip2' && axis === 2) {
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
  // 被动组织只产生被动力矩，独立于主动 tau；Executor 的 passive 通道自封顶 τmax。
  if (Math.abs(passive) > 1e-9) w.executor.addPassiveTorque(i, passive);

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
    const authScale = auth?.authorityN === undefined ? 0.5 : Math.max(0, Math.min(1, auth.authorityN / authFullN));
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
    setPoseRef(w, { dof: i, rad: poseRad, kp: poseKpIn * holdKp * g.kp, kd: poseKdIn * holdKd * g.kd, src, pri });
    if (Math.abs(ff) > 1e-9) propose({ dof: i, kind: 'ext', pri, channel: 'support', tau: ff, src });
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
}

function getUpperPd(w: World): UpperTaskPD {
  let p = _upperPd.get(w);
  if (!p) { p = new UpperTaskPD(); _upperPd.set(w, p); }
  return p;
}

function getPdGroups(w: World): { hip: HipTaskPD; shank: ShankTaskPD } {
  let g = _pdGroups.get(w);
  if (!g) {
    g = { hip: new HipTaskPD(w, pd), shank: new ShankTaskPD(w, pd) };
    _pdGroups.set(w, g);
  }
  return g;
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

function legContactPoints(w: World, side: 'l' | 'r'): LegContactPoint[] {
  const ji = w.sk.joints.findIndex((j) => j.name === `hip_${side}`);
  if (ji < 0) return [];
  const sub = new Set(w.body.subtree[ji] ?? []);
  return w.body.allContactSamples(w.dt)
    .filter((c) => sub.has(c.body))
    .map((c) => ({ x: c.x, y: c.y, z: c.z, weight: c.jn }));
}

function supportChainV2Frame(w: World, ctl: ControlModule, st: CS): void {
  postureHoldFrame(w, ctl, st);
}

function postureHoldFrame(w: World, ctl: ControlModule, st: CS): void {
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
  const upperCmd = upperBodyCommand(w, st);
  let postureOn = !(num('SQC_SUPPORT_PURE', 1) === 1) || (_supportPure.get(st)?.stable ?? false);
  const upperTargets = new Map(upperCmd.targets);
  for (const n of ['spine1', 'spine2', 'spine3'] as const) {
    const i = w.body.dofByName(n, 2);
    if (i >= 0) upperTargets.set(i, upperCmd.targets.get(i) ?? w.body.dofs[i]!.angle);
  }
  if (!postureOn) {
    for (const n of ['spine1', 'spine2', 'spine3', 'neck'] as const) {
      const i = w.body.dofByName(n, 2);
      if (i >= 0) upperTargets.set(i, w.body.dofs[i]!.angle);
    }
  }
  getUpperPd(w).step(w, { ...upperCmd, targets: upperTargets });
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
  const comFzOn = num('SQC_SUPPORT_COM_FZ_ON', 1) === 1;
  const comY = ctl.sensors.com[1]!;
  const comVY = ctl.sensors.comVel[1]!;
  let comYTarget = _supportComYRef.get(st);
  if (comYTarget === undefined) { comYTarget = comY; _supportComYRef.set(st, comYTarget); }
  let handoffT = _supportHandoffT.get(st);
  if (handoffT === undefined) { handoffT = w.clock; _supportHandoffT.set(st, handoffT); }
  const handoffAge = w.clock - handoffT;
  const accMinHandoff = handoffAge < Math.abs(num('SQC_HANDOFF_FZ_MIN_T', 0.15)) ? 0 : -Math.abs(num('SQC_SUPPORT_HIP_ACC_CAP', 3));
  const hipLi = di(w, 'hip_l', 2);
  const hipRi = di(w, 'hip_r', 2);
  const hipYPos = 0.5 * ((hipLi >= 0 ? w.body.dofs[hipLi]!.anchorWorld[1]! : 0) + (hipRi >= 0 ? w.body.dofs[hipRi]!.anchorWorld[1]! : 0));
  let hipYTarget = _supportHipYRef.get(st);
  if (hipYTarget === undefined) { hipYTarget = hipYPos; _supportHipYRef.set(st, hipYTarget); }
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
  updateFootAnchor(w, 'l', contactStateL.supportActive, footAnchorOn);
  updateFootAnchor(w, 'r', contactStateR.supportActive, footAnchorOn);
  publishFootAnchors(w);
  updateStage0(w, ctl);
  stage1Frame(w, getStage0(w, ctl), w.sk.massTotal, true);
  const stage1Cmd = getStage1MuscleCommand(w);
  const useStage1 = !!stage1Cmd?.valid;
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
  const comYKp = Math.abs(num('SQC_SUPPORT_COM_Y_KP', 12));
  const comYKd = Math.abs(num('SQC_SUPPORT_COM_Y_KD', 6));
  const comYCap = Math.abs(num('SQC_SUPPORT_COM_Y_ACC_CAP', 5));
  const comYAcc = Math.max(-comYCap, Math.min(comYCap, -comYKp * (comY - comYTarget) - comYKd * comVY));
  const fzCom = 0.5 * w.sk.massTotal * (9.81 + comYAcc);
  for (const s of ['l', 'r'] as const) {
    const hi = di(w, `hip_${s}`, 2);
    const ki = di(w, `knee_${s}`, 2);
    const ai = di(w, `foot_${s}`, 2);
    let hipFf = 0;
    let kneeFf = 0;
    let kneeBudget = 0;
    let hipT = 0;
    let kneeT = 0;
    const lr = s === 'l' ? lat.l : lat.r;
    const lrHip0 = lr.hip0;
    const lrHip1 = lr.hip1;
    const hp0 = (stage2HipPolicy(w) as Record<'l' | 'r', { hip0Bias?: number }> | undefined)?.[s]?.hip0Bias ?? 0;
    pdg.hip.hip0(s, lrHip0 + hp0, Math.abs(num('SQC_HIP0_KP', 1200)), Math.abs(num('SQC_HIP0_KD', 20)), Math.abs(num('SQC_HIP0_CAP', 150)), 'squat.hip0', 0, PRI.reflex, 1);
    const hp1 = (stage2HipPolicy(w) as Record<'l' | 'r', { hip1Bias?: number }> | undefined)?.[s]?.hip1Bias ?? 0;
    pdg.hip.hip1(s, lrHip1 + hp1, Math.abs(num('SQC_HIP1_ROLL_KP', 600)), Math.abs(num('SQC_HIP1_ROLL_KD', 30)), Math.abs(num('SQC_HIP1_CAP', 80)), 'squat.hip1', 0);
    pdg.shank.knee0(s, lr.knee0, 300, 12, Math.abs(num('SQC_KNEE0_CAP', 100)), 'squat.knee0');
    pdg.shank.knee1(s, lr.knee1, Math.abs(num('SQC_KNEE1_ROLL_KP', 400)), Math.abs(num('SQC_KNEE1_ROLL_KD', 20)), Math.abs(num('SQC_KNEE1_CAP', 80)), 'squat.knee1');
    const fcS = sampleFootContact(w, s);
    const legS = _legRef.get(st)?.[s] ?? captureShankLeg(w, s);
    let hipXZ = _supportHipXZRef.get(st);
    if (!hipXZ) { hipXZ = { l: { x: Number.NaN, z: Number.NaN }, r: { x: Number.NaN, z: Number.NaN } }; _supportHipXZRef.set(st, hipXZ); }
    if (!Number.isFinite(hipXZ[s].x)) { hipXZ[s].x = legS.hip.x; hipXZ[s].z = legS.hip.z; }
    const worldGripOn = num('SQC_WORLD_GRIP_IK', 1) === 1;
    const footTargetPose = ctl.footAnkle.world.pose.get(s);
    const fzTarget = s === 'l' ? fzBudget.fzLTarget : fzBudget.fzRTarget;
    const fzMax = Math.abs(num('SQC_SUPPORT_FZ_MAX', 1.4));
    const fzAbsFloor = 0.5 * w.sk.massTotal * 9.81 * Math.abs(num('SQC_SUPPORT_FZ_ABS_FLOOR', 0.7));
    const flat = s === 'l' ? flatL : flatR;
    const otherFlat = s === 'l' ? flatR : flatL;
    const fzShareBudget = fzTarget / fzNominalTotal;
    const fzShare = flat === otherFlat ? fzShareBudget : (flat ? 1 : 0);
    const supportContact = useQp
      ? (s === 'l' ? contactL : contactR)
      : contactActiveFlat(readContact(w, s, supportFzGate), flat);
    const hipYForFz = hipYPos;
    const hipTargetForFz = hipYTarget;
    const hipVYForFz = hipVY;
    const fzHipOn = num('SQC_SUPPORT_HIP_FZ_ON', 1) === 1;
    const hipKp = Math.abs(num('SQC_SUPPORT_HIP_KP', 500));
    const hipKd = Math.abs(num('SQC_SUPPORT_HIP_KD', 20));
    const hipAccCap = Math.abs(num('SQC_SUPPORT_HIP_ACC_CAP', 3));
    const hipErrPlan = hipTargetForFz - hipYForFz;
    const aDesRaw = Math.max(accMinHandoff, Math.min(hipAccCap, hipKp * hipErrPlan - hipKd * hipVYForFz));
    let accPlan = _supportAccPlan.get(w);
    if (!accPlan) { accPlan = { l: { a: aDesRaw }, r: { a: aDesRaw } }; _supportAccPlan.set(w, accPlan); }
    const accState = s === 'l' ? accPlan.l : accPlan.r;
    const accPrev = accState.a;
    const accAlpha = Math.max(0.01, Math.min(1, num('SQC_SUPPORT_ACC_LP', 0.1)));
    const accJerk = Math.abs(num('SQC_SUPPORT_ACC_JERK', 10));
    accState.a += (aDesRaw - accState.a) * accAlpha;
    accState.a = Math.max(accPrev - accJerk * w.dt, Math.min(accPrev + accJerk * w.dt, accState.a));
    const desired = computeSupportDesired({
      hipY: hipYForFz, hipVY: hipVYForFz, hipTarget: hipTargetForFz,
      mass: w.sk.massTotal,
      kp: hipKp,
      kd: hipKd,
      accCap: hipAccCap,
      accMin: accMinHandoff,
      aDesOverride: accState.a,
      fzMin: 0,
      fzMax: fzAbsMax,
      fzFeedback: Math.abs(num('SQC_SUPPORT_FZ_FEEDBACK', 0.25)),
      fzActual: fcS.fzFiltered,
      share: fzShare,
      fzTrimMax: Math.abs(num('SQC_SUPPORT_FZ_TRIM_MAX', 0.2)),
    });
    const fzForceErr = useQp ? 0 : desired.fzCmd - fcS.fzFiltered;
    const fzDownK = Math.abs(num('SQC_SUPPORT_FZ_DOWN_K', 0.0006));
    const fzDownCap = Math.abs(num('SQC_SUPPORT_FZ_DOWN_CAP', 0.06));
    const footTargetY = footTargetPose ? footTargetPose.p.y - Math.max(-fzDownCap, Math.min(fzDownCap, fzDownK * fzForceErr)) : 0;
    let ikHipYs = _supportIkHipYRef.get(st);
    if (!ikHipYs) { ikHipYs = new Map(); _supportIkHipYRef.set(st, ikHipYs); }
    if (!ikHipYs.has(s)) ikHipYs.set(s, legS.hip.y);
    const lockIkHipY = num('SQC_IK_LOCK_HIP_Y', 1) !== 0;
    const lockIkFootY = num('SQC_IK_LOCK_FOOT_Y', 1) !== 0;
    const hipTargetIk = { x: hipXZ[s].x, y: lockIkHipY ? ikHipYs.get(s)! : legS.hip.y, z: hipXZ[s].z };
    const ikFootTarget = footTargetPose ? { x: footTargetPose.p.x, y: lockIkFootY ? footTargetPose.p.y : footTargetY, z: footTargetPose.p.z } : null;
    const ikForVis = worldGripOn && ikFootTarget ? solveShankIKToFoot(w, legS, hipTargetIk, ikFootTarget) : null;
    (globalThis as { __SQC_IK_GATE?: unknown }).__SQC_IK_GATE = { worldGripOn, hasFoot: !!ikFootTarget, ikForVis: !!ikForVis, t: w.clock };
    (globalThis as { __SQC_POSTURE_GATE?: unknown }).__SQC_POSTURE_GATE = { t: w.clock, at: 'before-worldIk' };
    const worldIk = ikForVis;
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
      ov[s] = { H, A, targetKnee, qRef: { hip2: ikForVis.hip2, knee2: ikForVis.knee2, foot2: ikForVis.foot2 }, t: w.clock };
      gv.__SQC_WORLD_IK = ov;
    }
    const fzNom = Math.max(1, w.sk.massTotal * 9.81 * Math.max(0.1, Math.min(0.9, num('SQC_POSTURE_FZ_FRAC', 0.5))));
    const useActualLoad = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_POSTURE_ACTUAL_LOAD ?? '1') !== '0';
    const useActualFz = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_POSTURE_FZ_ACTUAL ?? '1') !== '0';
    const fzActual = fcS.contact && fcS.fzFiltered > 1 ? fcS.fzFiltered : fzTarget;
    const fzBand = Math.abs(num('SQC_POSTURE_FZ_BAND', 0.35));
    const fzBlend = Math.max(0, Math.min(1, num('SQC_POSTURE_FZ_BLEND', 1)));
    const fzWithin = Math.abs(fzActual - fzTarget) <= fzBand * Math.max(1, fzTarget);
    const fzRawUse = useActualLoad ? (useActualFz && fzWithin ? fzTarget + (fzActual - fzTarget) * fzBlend : fzTarget) : fzNom;
    const fzFloor = Math.abs(num('SQC_SUPPORT_FZ_FLOOR', 0.85));
    const fzUseRaw = fzHipOn
      ? Math.max(0, desired.fzCmd)
      : (useActualLoad ? Math.max(fzTarget * fzFloor, fzAbsFloor, comFzOn ? fzCom : 0, fzRawUse) : fzRawUse);
    const fzUsePre = fzHipOn
      ? Math.min(fzUseRaw, fzAbsMax)
      : Math.min(fzUseRaw, fzTarget * fzMax, fzAbsMax);
    const copHalfXUse = Math.max(0.005, fcS.copHalfX - copMargin);
    const copHalfZUse = Math.max(0.005, fcS.copHalfZ - copMargin);
    const omegaCop = Math.sqrt(9.81 / Math.max(0.3, comY));
    const xcp = ctl.sensors.com[0]! + ctl.sensors.comVel[0]! / omegaCop;
    const centerBlend = Math.max(0, Math.min(1, Math.abs(num('SQC_COP_CENTER_BLEND', 0))));
    let copXDesired = num('SQC_COP_RECENTER', 0) !== 0 && !(s === 'l' ? gripOkL : gripOkR) ? fcS.footX : Math.max(fcS.footX - copHalfXUse, Math.min(fcS.footX + copHalfXUse, fcS.footX + (xcp + num('SQC_COP_X_BIAS', 0) - fcS.footX) * (1 - centerBlend)));
    const copZDesired = useActualLoad && fcS.copValid ? fcS.copZFiltered : fcS.footZ;
    const wrench = projectSupportWrench({
      fz: fzUsePre, copX: copXDesired, copZ: copZDesired,
      footX: fcS.footX, footZ: fcS.footZ,
      halfX: copHalfXUse, halfZ: copHalfZUse,
      fzMax: fzHipOn ? fzAbsMax : fzTarget * fzMax,
      mu: Math.abs(num('SQC_SUPPORT_MU', 0.7)),
    });
    const qi = s === 'l' ? 0 : 1;
    const v2 = supportChainV2?.feasible ? supportChainV2.feet[qi]! : null;
    const fzUseBase = v2 ? v2.fy : useQp ? qp!.fz[qi]! : wrench.fz;
    const fzLoopOn = num('SQC_SUPPORT_FZ_CLOSED_LOOP', 0) !== 0;
    let fzLoop = 0;
    if (fzLoopOn) {
      let m = _fzLoopState.get(w);
      if (!m) { m = { l: 0, r: 0 }; _fzLoopState.set(w, m); }
      const gain = Math.abs(num('SQC_SUPPORT_FZ_LOOP_KI', 0.05));
      const cap = Math.abs(num('SQC_SUPPORT_FZ_LOOP_CAP', 0.2)) * Math.max(1, fzUseBase);
      m[s] = Math.max(-cap, Math.min(cap, m[s] + (fzUseBase - fcS.fzFiltered) * w.dt * gain));
      fzLoop = m[s];
    }
    const fzScale = Math.abs(num('SQC_SUPPORT_FZ_SCALE', 1.1));
    const fzUse0 = Math.max(0, (fzUseBase + fzLoop) * fzScale);
    let fzCopShift = 0;
    const fzShareOn = num('SQC_SUPPORT_FZ_COP_SHARE', 1) !== 0;
    const fzShareMax = Math.abs(num('SQC_SUPPORT_FZ_COP_SHARE_MAX', 5));
    const fzShareTotal = fzBudget.fzLTarget + fzBudget.fzRTarget;
    const fzActBoth = fcL.fzFiltered + fcR.fzFiltered;
    const fzShareMin = Math.abs(num('SQC_SUPPORT_FZ_COP_SHARE_MIN', 0.2)) * 0.5 * w.sk.massTotal * 9.81;
    const fzBothLoaded = Math.min(fcL.fzFiltered, fcR.fzFiltered) > fzShareMin;
    if (fzShareOn && fzShareTotal > 1 && fzBothLoaded && gripL && gripR && fcL.copInside && fcR.copInside && fcL.copValid && fcR.copValid) {
      const pAct = (fcL.copXFiltered * fcL.fzFiltered + fcR.copXFiltered * fcR.fzFiltered) / fzActBoth;
      const omegaShare = Math.sqrt(9.81 / Math.max(0.3, comY));
      const pDes = ctl.sensors.com[0]! + ctl.sensors.comVel[0]! / omegaShare;
      const dx = fcL.footX - fcR.footX;
      if (Math.abs(dx) > 1e-4) fzCopShift = Math.max(-fzShareMax, Math.min(fzShareMax, (pAct - pDes) * fzShareTotal / dx));
    }
    const fzUseRawFinal = Math.max(0, fzUse0 + (s === 'l' ? fzCopShift : -fzCopShift));
    const supportGripNow = s === 'l' ? gripL : gripR;
    const supportGripGate = num('SQC_SUPPORT_GRIP_GATE', 0) !== 0;
    const supportActiveNow = v2 ? fcS.contact : (s === 'l' ? contactStateL.supportActive : contactStateR.supportActive);
    const fzUse = supportActiveNow ? (supportGripGate && !supportGripNow ? 0 : fzUseRawFinal) : 0;
    const v2Cop = v2 && num('SQC_V2_COP', 0) !== 0;
    const fxUse = v2Cop ? v2!.fx : useQp ? qp!.fx[qi]! : 0;
    const copXUse = v2Cop ? v2!.copX : useQp ? qp!.copX[qi]! : wrench.copX;
    // Support uses the measured CoP when valid; the target CoP is reserved for righting.
    const copXSupport = !v2Cop && num('SQC_SUPPORT_ACTUAL_COP', 1) !== 0 && fcS.copValid && fcS.contact ? fcS.copXFiltered : copXUse;
    const copZSupport = num('SQC_SUPPORT_ACTUAL_COP', 1) !== 0 && fcS.copValid && fcS.contact ? fcS.copZFiltered : wrench.copZ;
    const fcUse = { ...fcS, copX: copXSupport, copZ: copZSupport };
    const contacts = v2Cop || useQp ? [] : (num('SQC_SUPPORT_CONTACTS', 1) === 1 ? legContactPoints(w, s) : []);
    let cl = _contactLatch.get(st);
    if (!cl) { cl = { l: { active: false, since: 0, lostAt: -1, count: 0, fzLp: 0 }, r: { active: false, since: 0, lostAt: -1, count: 0, fzLp: 0 } }; _contactLatch.set(st, cl); }
    const contactState = updateContactLatch(cl[s], fcS.fzFiltered, contacts.length, w.clock, w.dt, {
      onFz: Math.abs(num('SQC_CONTACT_ON_FZ', 5)),
      offFz: Math.abs(num('SQC_CONTACT_OFF_FZ', 2)),
      minOnTime: Math.abs(num('SQC_CONTACT_MIN_ON', 0.05)),
    });
    cl[s] = contactState;
    const contactNow = contactState.active;
    const idS = solveStaticLegTorques(w, s, fcUse, fzUse, {}, {}, contacts, fxUse);
    let idUse = idS;
    let mixDebug = -1;
    let footSafeDebug = -1;
    if (floating) {
      const cOn = num('SQC_FLOATING_C', 0) !== 0;
      const cDyn = cOn ? supportDynTorque(w, s, [0, 0, 0]) : [0, 0, 0];
      const ft = s === 'l' ? gripTaskL : gripTaskR;
      const guardOn = num('SQC_FLOATING_FOOT_GUARD', 1) !== 0;
      const posM = Math.abs(num('SQC_FOOT_POS_MARGIN', 0.02));
      const rotM = Math.abs(num('SQC_FOOT_ROT_MARGIN', 0.12));
      const angM = Math.abs(num('SQC_FOOT_ANGVEL_MARGIN', 1.5));
      const footSafe = !guardOn || ((s === 'l' ? contactStateL.safe : contactStateR.safe) && !!ft && ft.posErr <= posM && ft.rotErr <= rotM && ft.angVelErr <= angM);
      const mixUse = footSafe ? floatingMix : 0.05;
      mixDebug = mixUse;
      footSafeDebug = footSafe ? 1 : 0;
      const getTau = (name: string, ci: number): number => {
        const j = w.body.dofByName(name, 2);
        return j >= 0 ? (floating!.tau[j] ?? 0) + (cDyn[ci] ?? 0) : 0;
      };
      idUse = mixUse >= 0.999
        ? { ...idS, hip: getTau(`hip_${s}`, 0), knee: getTau(`knee_${s}`, 1), ankle: getTau(`foot_${s}`, 2) }
        : {
          ...idS,
          hip: idS.hip + (getTau(`hip_${s}`, 0) - idS.hip) * mixUse,
          knee: idS.knee + (getTau(`knee_${s}`, 1) - idS.knee) * mixUse,
          ankle: idS.ankle + (getTau(`foot_${s}`, 2) - idS.ankle) * mixUse,
        };
    }

    let jm = _supportJerk.get(st);
    if (!jm) { jm = { l: { hip: { tau: idS.hip, dot: 0, acc: 0 }, knee: { tau: idS.knee, dot: 0, acc: 0 }, ankle: { tau: idS.ankle, dot: 0, acc: 0 } }, r: { hip: { tau: idS.hip, dot: 0, acc: 0 }, knee: { tau: idS.knee, dot: 0, acc: 0 }, ankle: { tau: idS.ankle, dot: 0, acc: 0 } } }; _supportJerk.set(st, jm); }
    const jState = s === 'l' ? jm.l : jm.r;
    const jCfg = {
      acc: Math.abs(num('SQC_SUPPORT_ACC', 900)),
      jerk: Math.abs(num('SQC_SUPPORT_JERK', 4000)),
      slew: Math.abs(num('SQC_SUPPORT_SLEW', 180)),
    };
    const hipTauMax = hi >= 0 ? Math.max(1, w.body.dofs[hi]!.tauMax) : 150;
    const kneeTauMax = ki >= 0 ? Math.max(1, w.body.dofs[ki]!.tauMax) : 150;
    const ankleTauMax = ai >= 0 ? Math.max(1, w.body.dofs[ai]!.tauMax) : 150;
    const budgetMargin = Math.abs(num('SQC_SUPPORT_BUDGET_MARGIN', 10));
    const clampBudget = (v: number, mx: number): number => Math.max(-Math.max(0, mx - budgetMargin), Math.min(Math.max(0, mx - budgetMargin), v));
    const hipYNow = hi >= 0 ? w.body.dofs[hi]!.anchorWorld[1]! : 0;
    let hipY0 = _postureHipYRef.get(st);
    if (hipY0 === undefined) { hipY0 = hipYNow; _postureHipYRef.set(st, hipY0); }
    const hipLift = hipYNow - hipY0;
    const v2Active = supportChainV2?.feasible === true;
    const liftK = Math.abs(num('SQC_POSTURE_HIPY_K', 2.5));
    const hipLiftScale = Math.max(0.35, Math.min(1, 1 - liftK * Math.max(0, hipLift)));
    const kneeLiftK = Math.abs(num('SQC_POSTURE_HIPY_KNEE_K', 5));
    const ankleLiftK = Math.abs(num('SQC_POSTURE_HIPY_ANKLE_K', 6));
    const kneeLiftScale = Math.max(0.2, Math.min(1, 1 - kneeLiftK * Math.max(0, hipLift)));
    const ankleLiftScale = Math.max(0.2, Math.min(1, 1 - ankleLiftK * Math.max(0, hipLift)));
    const hipDropK = Math.abs(num('SQC_POSTURE_HIPY_DROP_K', 3));
    const hipBoostMax = Math.max(1, Math.abs(num('SQC_POSTURE_HIPY_BOOST_MAX', 1.5)));
    const hipHeightScale = v2Active ? 1 : Math.min(hipBoostMax, 1 + hipDropK * Math.max(0, -hipLift));
    const hipTarget = clampBudget(idUse.hip * hipLiftScale * hipHeightScale, hipTauMax);
    const kneeTarget = clampBudget(idUse.knee * kneeLiftScale * hipHeightScale, kneeTauMax);
    const ankleTarget = clampBudget(idUse.ankle * ankleLiftScale * hipHeightScale, ankleTauMax);
    const nextHip = supportJerkStep(jState.hip, hipTarget, w.dt, jCfg);
    const nextKnee = supportJerkStep(jState.knee, kneeTarget, w.dt, jCfg);
    const nextAnkle = supportJerkStep(jState.ankle, ankleTarget, w.dt, jCfg);
    let handoffU = 1;
    let handHip = 0;
    let handKnee = 0;
    let handAnkle = 0;
    let prevHip = 0;
    let prevKnee = 0;
    let prevAnkle = 0;
    const hg = handoffState(w).handoff;
    if (st.handoff && hg && num('SQC_HANDOFF_CORR_ON', 1) === 1) {
      handoffU = Math.max(0, Math.min(1, hg.u));
      let ph = _postureHandoff.get(st);
      if (!ph) {
        ph = { l: { hip: Number.NaN, knee: Number.NaN, ankle: Number.NaN }, r: { hip: Number.NaN, knee: Number.NaN, ankle: Number.NaN } };
        _postureHandoff.set(st, ph);
      }
      const p = s === 'l' ? ph.l : ph.r;
      const htq = handoffState(w).torque;
      if (!Number.isFinite(p.hip)) p.hip = htq?.[`hip_${s}`] ?? (hi >= 0 ? (w.executor.ledger[hi]?.applied ?? 0) : 0);
      if (!Number.isFinite(p.knee)) p.knee = htq?.[`knee_${s}`] ?? (ki >= 0 ? (w.executor.ledger[ki]?.applied ?? 0) : 0);
      if (!Number.isFinite(p.ankle)) p.ankle = htq?.[`foot_${s}`] ?? (ai >= 0 ? (w.executor.ledger[ai]?.applied ?? 0) : 0);
      prevHip = p.hip;
      prevKnee = p.knee;
      prevAnkle = p.ankle;
      const k = 1 - handoffU;
      const capHip = Math.abs(num('SQC_HANDOFF_CORR_CAP_HIP', 250));
      const capKnee = Math.abs(num('SQC_HANDOFF_CORR_CAP_KNEE', 250));
      const capAnkle = Math.abs(num('SQC_HANDOFF_CORR_CAP_ANKLE', 100));
      handHip = Math.max(-capHip, Math.min(capHip, (p.hip - nextHip) * k));
      handKnee = Math.max(-capKnee, Math.min(capKnee, (p.knee - nextKnee) * k));
      handAnkle = Math.max(-capAnkle, Math.min(capAnkle, (p.ankle - nextAnkle) * k));
    }
    const fcSNow = sampleFootContact(w, s);
    const gripOkNow = s === 'l' ? gripOkL : gripOkR;
    const copHalfUse = Math.max(0.005, fcS.copHalfX - copMargin);
    const ankleSupportCmdOn = num('SQC_STAGE1_ONLY', 1) === 0 && num('SQC_ANKLE_SUPPORT_CMD', 1) !== 0;
    const ankleSupportCmd = ankleSupportCmdOn && supportContact && contactSupportActive(s) && (num('SQC_FOOT_GRIP_ANKLE_GATE', 0) === 0 || gripOkNow) && fcSNow.copValid
      ? ankleSupportCommand({
        fzDes: fzUse,
        fzAct: fcSNow.fzFiltered,
        copDes: supportChainV2?.feasible ? copXUse : (num('SQC_ANKLE_SUPPORT_CMD_USE_QP', 0) !== 0 ? copXUse : copXDesired),
        copAct: fcSNow.copXFiltered,
        copVel: fcSNow.copVelX,
        ankleX: fcS.footX,
        copMin: fcS.footX - copHalfUse,
        copMax: fcS.footX + copHalfUse,
        tauMax: Math.abs(num(supportChainV2?.feasible ? 'SQC_V2_ANKLE_CAP' : 'SQC_ANKLE_SUPPORT_CMD_CAP', supportChainV2?.feasible ? 60 : 120)),
        kp: Math.abs(num(supportChainV2?.feasible ? 'SQC_V2_ANKLE_COP_KP' : 'SQC_ANKLE_SUPPORT_CMD_KP', supportChainV2?.feasible ? 8 : 4)),
        kd: Math.abs(num(supportChainV2?.feasible ? 'SQC_V2_ANKLE_COP_KD' : 'SQC_ANKLE_SUPPORT_CMD_KD', supportChainV2?.feasible ? 0.3 : 0.2)),
        sign: num('SQC_ANKLE_SUPPORT_CMD_SIGN', -1),
      })
      : null;
    let accHip = 0;
    let accKnee = 0;
    let accAnkle = 0;
    let dynRawHip = 0;
    let dynRawKnee = 0;
    let dynRawAnkle = 0;
    let dynM: number[] = [0, 0, 0];
    let dynC: number[] = [0, 0, 0];
    if (supportContact && num('SQC_DYN_SUPPORT_ON', 1) === 1) {
      const j = (globalThis as { __JOINT_EKF_PRED?: Record<string, number> }).__JOINT_EKF_PRED ?? {};
      const ma = (globalThis as { __MOTION_ACC?: Record<string, number> }).__MOTION_ACC ?? {};
      const mix = Math.max(0, Math.min(1, num('SQC_DYN_SUPPORT_RAW_MIX', 0)));
      const qdd = [
        (j.hip ?? 0) + mix * ((ma.hip2Acc ?? 0) - (j.hip ?? 0)),
        (j.knee ?? 0) + mix * ((ma.knee2Acc ?? 0) - (j.knee ?? 0)),
        (j.ankle ?? 0) + mix * ((ma.ankle2Acc ?? 0) - (j.ankle ?? 0)),
      ];
      const dyn = supportDynTorque(w, s, qdd);
      dynRawHip = dyn[0]!; dynRawKnee = dyn[1]!; dynRawAnkle = dyn[2]!;
      const dp = (globalThis as { __SUPPORT_DYN?: Record<string, number[]> }).__SUPPORT_DYN?.[s] ?? [];
      dynM = [dp[0]!, dp[1]!, dp[2]!];
      dynC = [dp[3]!, dp[4]!, dp[5]!];
      const capH = Math.abs(num('SQC_DYN_SUPPORT_CAP_HIP', 15));
      const capK = Math.abs(num('SQC_DYN_SUPPORT_CAP_KNEE', 10));
      const capA = Math.abs(num('SQC_DYN_SUPPORT_CAP_ANKLE', 6));
      const dynSign = num('SQC_DYN_SUPPORT_SIGN', 1);
      const obs = (globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {};
      const comAcc = Math.hypot(obs.obsComAccX ?? 0, obs.obsComAccY ?? 0);
      const comMin = Math.abs(num('SQC_DYN_COM_MIN', 0.3));
      const comFull = Math.max(comMin + 1e-3, Math.abs(num('SQC_DYN_COM_FULL', 2.0)));
      const comGate = Math.max(0, Math.min(1, (comAcc - comMin) / (comFull - comMin)));
      const dynScale = Math.max(Math.abs(num('SQC_DYN_GATE_FLOOR', 0.6)), comGate * Math.max(0, Math.min(1, obs.confidence ?? 1)));
      accHip = Math.max(-capH, Math.min(capH, dynSign * dyn[0]! * dynScale));
      accKnee = Math.max(-capK, Math.min(capK, dynSign * dyn[1]! * dynScale));
      accAnkle = Math.max(-capA, Math.min(capA, dynSign * dyn[2]! * dynScale));
      (globalThis as { __DYN_GATE?: Record<string, number> }).__DYN_GATE = { comAcc, comGate, dynScale };
    }
    let sr = _supportResidual.get(st);
    if (!sr) { sr = { l: { hip: 0, knee: 0, ankle: 0 }, r: { hip: 0, knee: 0, ankle: 0 } }; _supportResidual.set(st, sr); }
    const resPrev = s === 'l' ? sr.l : sr.r;
    const corrGain = Math.abs(num('SQC_TAUCORR_ACC_GAIN', 0.45));
    const corrCapHip = Math.abs(num('SQC_TAUCORR_ACC_CAP_HIP', 24));
    const corrCapKnee = Math.abs(num('SQC_TAUCORR_ACC_CAP_KNEE', 18));
    const corrCapAnkle = Math.abs(num('SQC_TAUCORR_ACC_CAP_ANKLE', 10));
    const tauCorrAccHip = contactNow ? Math.max(-corrCapHip, Math.min(corrCapHip, -resPrev.hip * corrGain)) : 0;
    const tauCorrAccKnee = contactNow ? Math.max(-corrCapKnee, Math.min(corrCapKnee, -resPrev.knee * corrGain)) : 0;
    const tauCorrAccAnkle = contactNow ? Math.max(-corrCapAnkle, Math.min(corrCapAnkle, -resPrev.ankle * corrGain)) : 0;
    const supportPdScale = Math.abs(num('SQC_SUPPORT_PD_SCALE', 0.3));
    const idSign = num('SQC_SUPPORT_ID_SIGN', 1);
    const hipBudget = Math.abs(num('SQC_HIP2_CAP', 400));
    const kneeBudgetMin = Math.abs(num('SQC_KNEE_SUPPORT_MIN', 250));
    kneeBudget = Math.min(
      Math.abs(num('SQC_KNEE_SUPPORT_CAP', 250)),
      Math.max(kneeBudgetMin, Math.abs(idUse.knee) + Math.abs(num('SQC_KNEE_SUPPORT_MARGIN', 10))),
    );
    const ankleCap = Math.abs(num('SQC_ANKLE_BASE_CAP', 120));
    const fzLoadK = num('SQC_SUPPORT_FZ_LOAD_K', 0);
    const fzLoadKi = num('SQC_SUPPORT_FZ_LOAD_KI', 0);
    const fzLoadErr = fzUse - fcSNow.fzFiltered;
    const fzLoadCap = Math.abs(num('SQC_SUPPORT_FZ_LOAD_CAP', 30));
    let fzState = _fzLoadState.get(w);
    if (!fzState) { fzState = { l: { i: 0, lp: 0 }, r: { i: 0, lp: 0 } }; _fzLoadState.set(w, fzState); }
    const fst = s === 'l' ? fzState.l : fzState.r;
    const fzLpA = Math.max(0, Math.min(1, Math.abs(num('SQC_SUPPORT_FZ_LOAD_LP', 0.08))));
    fst.lp += (fzLoadErr - fst.lp) * fzLpA;
    fst.i = Math.max(-fzLoadCap, Math.min(fzLoadCap, fst.i + fst.lp * w.dt * Math.abs(num('SQC_SUPPORT_FZ_LOAD_KI_T', 1))));
    const fzLoadRaw = fzLoadK * fst.lp + fzLoadKi * fst.i;
    const hipLoadTrim = Math.max(-fzLoadCap, Math.min(fzLoadCap, fzLoadRaw)) * num('SQC_SUPPORT_FZ_LOAD_HIP', 1);
    const kneeLoadTrim = Math.max(-fzLoadCap, Math.min(fzLoadCap, fzLoadRaw)) * num('SQC_SUPPORT_FZ_LOAD_KNEE', 1);
    const hipBase = idSign * idUse.hip + (useQp ? 0 : handHip) + hipLoadTrim;
    const hipDof = hi >= 0 ? w.body.dofs[hi] : undefined;
    const kneeDof = ki >= 0 ? w.body.dofs[ki] : undefined;
    const hipDampMd = hipDof ? computeMuscleDamping({
      mass: Math.max(1e-6, (hipDof as unknown as { inertiaLow?: number }).inertiaLow ?? 0.05),
      wn: 20, zeta: 1, amax: 60, c: 0.5, c0: 0.5,
      acc: ((globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {}).qddHip ?? 0,
      accRef: 0, accGain: 0.03, vel: hipDof.vel,
      dGain: 2, tauCap: Math.max(1, hipDof.tauMax) * 0.5,
      soft: 1, softD: 1, dev: 0, srsFrac: 0.5, srsYield: 0.06,
      eccGain: 0.6, conGain: 0.3, vRef: 2,
    }) : null;
    const kneeDampMd = kneeDof ? computeMuscleDamping({
      mass: Math.max(1e-6, (kneeDof as unknown as { inertiaLow?: number }).inertiaLow ?? 0.05),
      wn: 25, zeta: 1, amax: 60, c: 0.5, c0: 0.5,
      acc: ((globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {}).qddKnee ?? 0,
      accRef: 0, accGain: 0.03, vel: kneeDof.vel,
      dGain: 2, tauCap: Math.max(1, kneeDof.tauMax) * 0.5,
      soft: 1, softD: 1, dev: 0, srsFrac: 0.5, srsYield: 0.06,
      eccGain: 0.6, conGain: 0.3, vRef: 2,
    }) : null;
    let hipSec = (useQp ? handHip : 0) + accHip + tauCorrAccHip + (hipDampMd?.tauDyn ?? 0);
    const kneeBase = idSign * idUse.knee + (useQp ? 0 : handKnee) + kneeLoadTrim;
    let kneeSec = (useQp ? handKnee : 0) + accKnee + tauCorrAccKnee + (kneeDampMd?.tauDyn ?? 0);
    const actualTauZ = (copXSupport - fcS.footX) * fzUse;
    const ankleCmdTrim = ankleSupportCmd ? ankleSupportCmd.tau - actualTauZ : 0;
    const ankleSimple = num('SQC_ANKLE_SIMPLE', 0) !== 0;
    let ankleBase = ankleSimple
      ? -nextAnkle + (useQp ? 0 : handAnkle) + (ankleSupportCmdOn ? ankleCmdTrim : 0)
      : idSign * nextAnkle * -1 + (useQp ? 0 : handAnkle) + (ankleSupportCmdOn ? ankleCmdTrim : 0) + num('SQC_ANKLE_FF', 10);
    const ankleSec = (useQp ? handAnkle : 0) + accAnkle + tauCorrAccAnkle;

    const proj = supportContact
      ? projectLegForceNull(w, s, copXSupport, copZSupport, fcS.footY, [hipSec, kneeSec, ankleSec])
      : [0, 0, 0];
    if (hi >= 0) {
      const q = w.body.dofs[hi]!.angle;
      const targetRaw = worldIk ? worldIk.hip2 : q;
      let hipHold = _supportHipTarget.get(st);
      if (!hipHold) { hipHold = { l: targetRaw, r: targetRaw }; _supportHipTarget.set(st, hipHold); }
      const prevTarget = s === 'l' ? hipHold.l : hipHold.r;
      const maxStep = Math.abs(num('SQC_HIP2_TARGET_SLEW', 0));
      const target = Math.max(prevTarget - maxStep, Math.min(prevTarget + maxStep, targetRaw));
      if (s === 'l') hipHold.l = target; else hipHold.r = target;
      hipT = target;
      const ownHipFf = supportContact ? Math.max(-hipBudget, Math.min(hipBudget, hipBase + proj[0]!)) : 0;
      hipFf = num('SQC_STAGE1_ONLY', 1) !== 0 ? 0 : ownHipFf;
      pdg.hip.hip2(s, target, Math.abs(num('SQC_HIP2_KP', 50)) * supportPdScale, Math.abs(num('SQC_HIP2_KD', 2)) * supportPdScale, Math.abs(num('SQC_HIP2_CAP', 400)), 'squat.hip2', hipFf);
      if (useStage1) muscleJointFf(w, `hip_${s}`, 2, s === 'l' ? stage1Cmd!.hipL : stage1Cmd!.hipR, Math.abs(num('SQC_HIP2_CAP', 400)), 'muscle.hip');
    }
    if (ki >= 0) {
      const q = w.body.dofs[ki]!.angle;
      const target = worldIk ? worldIk.knee2 : q;
      kneeT = target;
      const ownKneeFf = supportContact ? Math.max(-kneeBudget, Math.min(kneeBudget, kneeBase + proj[1]!)) : 0;
      kneeFf = num('SQC_STAGE1_ONLY', 1) !== 0 ? 0 : ownKneeFf;
      const kp = Math.abs(num('SQC_SUPPORT_KP', 50) + num('SQC_KNEE_PAS_K', 120));
      const kd = Math.abs(num('SQC_KNEE_KD', 8) + num('SQC_KNEE_PAS_B', 6));
      pdg.shank.knee2(s, target, kp * supportPdScale, kd * supportPdScale, Math.min(Math.abs(num('SQC_SUPPORT_CAP', 250)), kneeBudget), 'squat.knee2', kneeFf);
      if (useStage1) muscleJointFf(w, `knee_${s}`, 2, s === 'l' ? stage1Cmd!.kneeL : stage1Cmd!.kneeR, Math.min(Math.abs(num('SQC_SUPPORT_CAP', 250)), kneeBudget), 'muscle.knee');
    }
    let ankleFf = 0;
    if (num('SQC_ANKLE_BASE_ON', 1) === 1 && supportContact && contactSupportActive(s) && (num('SQC_FOOT_GRIP_ANKLE_GATE', 0) === 0 || gripOkNow)) {
      ankleFf = Math.max(-ankleCap, Math.min(ankleCap, ankleBase + proj[2]!));
      const footIdx = w.body.indexByKey.get(`foot_${s}`);
      const footP = footIdx !== undefined ? w.body.bodies[footIdx]!.translation() : { x: 0, z: 0 };
      const copMarginX = fcSNow.copHalfX - Math.abs(fcSNow.copXFiltered - footP.x);
      const copMarginZ = fcSNow.copHalfZ - Math.abs(fcSNow.copZFiltered - footP.z);
      const copMargin = Math.min(copMarginX, copMarginZ);
      const footTask = (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { gripOk?: boolean; rotErr?: number; posErr?: number; angVelErr?: number }> }).__SQC_FOOT_CONTACT?.[s];
      const gripNow = s === 'l' ? gripL : gripR;
      const rotErrNow = footTask?.rotErr ?? 0;
      const posErrNow = footTask?.posErr ?? Number.POSITIVE_INFINITY;
      const angVelErrNow = footTask?.angVelErr ?? Number.POSITIVE_INFINITY;
      const footStable = !!footTask
        && posErrNow <= Math.abs(num('SQC_ANKLE_SMALL_POS_ERR', 0.03))
        && Math.abs(rotErrNow) <= Math.abs(num('SQC_ANKLE_SMALL_ROT_ERR', 0.25))
        && angVelErrNow <= Math.abs(num('SQC_ANKLE_SMALL_ANGVEL_ERR', 0.5));
      const smallGrip = !!gripNow && footStable && fcSNow.copInside && (ankleSupportCmd?.feasible ?? false) && Math.abs(fcSNow.copXFiltered - fcSNow.footX) < Math.abs(num('SQC_ANKLE_SMALL_COP_ERR', 0.03));
      const directScale = smallGrip ? Math.abs(num('SQC_ANKLE_DIRECT_SCALE_SMALL', 1)) : Math.abs(num('SQC_ANKLE_DIRECT_SCALE', 1));
      const ankleTauNeed = ankleSupportCmd?.tau ?? 0;
      (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fz: number; copX: number; tau: number; tauDes: number; tauAct: number; tauErr: number; fzErr: number; copErr: number; fzAct: number; copAct: number; gripOk: boolean; copMargin: number; copInside: boolean; rotErr: number; angVelErr: number; smallGrip: boolean; footStable: boolean; directScale: number; ankleTauNeed: number; ankleFeasible: boolean }> }).__SQC_SUPPORT_CMD = {
        ...((globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fz: number; copX: number; tau: number; tauDes: number; tauAct: number; tauErr: number; fzErr: number; copErr: number; fzAct: number; copAct: number; gripOk: boolean; copMargin: number; copInside: boolean; rotErr: number; angVelErr: number; smallGrip: boolean; footStable: boolean; directScale: number; ankleTauNeed: number; ankleFeasible: boolean }> }).__SQC_SUPPORT_CMD ?? {}),
        [s]: { fz: fzUse, copX: copXUse, tau: ankleFf, tauDes: ankleFf, tauAct: 0, tauErr: 0, fzErr: fzUse - fcSNow.fzFiltered, copErr: copXUse - fcSNow.copXFiltered, fzAct: fcSNow.fzFiltered, copAct: fcSNow.copXFiltered, gripOk: gripNow, copMargin, copInside: fcSNow.copInside, rotErr: rotErrNow, angVelErr: footTask?.angVelErr ?? 0, smallGrip, footStable, directScale, ankleTauNeed, ankleFeasible: ankleSupportCmd?.feasible ?? false },
      };
      if (ai >= 0 && num('SQC_STAGE1_ONLY', 1) === 0 && Math.abs(ankleFf) > 1e-9) {
        const directSign = num('SQC_ANKLE_DIRECT_SIGN', 1);
        propose({ dof: ai, kind: 'ext', pri: PRI.direct, channel: 'support', tau: ankleFf * directSign * directScale, src: 'lowerCommand.ankleSupport' });
      }
    }
    if (useStage1) {
      const gate = num('SQC_STAGE1_FOOT_GRIP_GATE', 0) !== 0;
      const gripNow = s === 'l' ? stage1Cmd!.gripL : stage1Cmd!.gripR;
      const ff = s === 'l' ? stage1Cmd!.footL : stage1Cmd!.footR;
      for (const ax of [0, 1, 2] as const) {
        if (gate && gripNow !== 'ok') continue;
        const j = w.body.dofByName(`foot_${s}`, ax);
        if (j < 0) continue;
        const v = ff[ax] ?? 0;
        if (Math.abs(v) < 1e-9) continue;
        const d = w.body.dofs[j]!;
        muscleFootFf(w, s, ax, v, Math.max(1, d.tauMax), `muscle.foot${ax}`);
      }
    }
    {
      const ledHip = hi >= 0 ? w.executor.ledger[hi] : undefined;
      const ledKnee = ki >= 0 ? w.executor.ledger[ki] : undefined;
      const ledAnkle = ai >= 0 ? w.executor.ledger[ai] : undefined;
      const appliedHip = ledHip?.applied ?? 0;
      const appliedKnee = ledKnee?.applied ?? 0;
      const appliedAnkle = ledAnkle?.applied ?? 0;
      const supportCmdNow = (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fz: number; copX: number; tau: number; tauDes: number; tauAct: number; tauErr: number; fzErr: number; copErr: number; fzAct: number; copAct: number }> }).__SQC_SUPPORT_CMD;
      if (supportCmdNow?.[s]) {
        const sc = supportCmdNow[s]!;
        sc.tau = appliedAnkle;
        sc.tauAct = appliedAnkle;
        sc.tauErr = sc.tauDes - appliedAnkle;
        sc.fzErr = sc.fz - sc.fzAct;
        sc.copErr = sc.copX - sc.copAct;
      }
      const resHip = appliedHip - (idS.hip + accHip);
      const resKnee = appliedKnee - (idS.knee + accKnee);
      const resAnkle = appliedAnkle - (idS.ankle + accAnkle);
      sr[s] = { hip: resHip, knee: resKnee, ankle: resAnkle };
      const legS = _legRef.get(st)?.[s] ?? captureShankLeg(w, s);
      const chain = measureActualForceChain(w, s, legS.hip, legS.knee, legS.ankle);
      const g = globalThis as { __SQC_KNEE_FOOT_DBG?: Record<string, unknown> };
      const o = g.__SQC_KNEE_FOOT_DBG ?? {};
      o[s] = { t: w.clock, knee2T: kneeT, knee2Cmd: kneeT, kneeFf, kneeBudget, worldGripOn: worldGripOn ? 1 : 0, worldIkHip: worldIk?.hip2 ?? 0, worldIkKnee: worldIk?.knee2 ?? 0, contactLatch: contactState.active ? 1 : 0, contactLatchSince: contactState.since, contactLatchLost: contactState.lostAt, contactFzLp: contactState.fzLp, hip2T: hipT, hip2Cmd: hipT, hipFf, idHip: idS.hip, idKnee: idS.knee, idAnkle: idS.ankle, fzUse, fzRawUse, fzFloor, fzCom, comY, comYTarget, comYAcc, idUseHip: idUse.hip, idUseKnee: idUse.knee, idUseAnkle: idUse.ankle, mixUse: mixDebug, footSafe: footSafeDebug, floatingActive: floating ? 1 : 0, floatingAnkleLocal: floating ? (floating.tau[ai] ?? 0) : 0, ankleBase, ankleCmdTrim, ankleFf, hipSec, kneeSec, ankleSec, projHip: proj[0] ?? 0, projKnee: proj[1] ?? 0, projAnkle: proj[2] ?? 0, supportCopX: wrench.copX, supportCopZ: wrench.copZ, supportWrenchFeasible: wrench.feasible ? 1 : 0, fzAbsMax, fzAbsFloor, hipErrFz: desired.hipErr, hipAccDes: desired.aDes, accMinHandoff, handoffAge, footPitch: s === 'l' ? footPitchL : footPitchR, flat: flat ? 1 : 0, fzTotalDesired: desired.fzTotalDes, fzShare, fzDesired: desired.fzDes, fzCmd: desired.fzCmd, hipTargetForFz, hipYForFz, copXUse: fcUse.copX, kneePasK: 120, kneePasB: 6, supportContact: supportContact ? 1 : 0, contact: fcSNow.contact ? 1 : 0, fz: fcSNow.fzFiltered, copValid: fcSNow.copValid ? 1 : 0, handoffU, handHip, handKnee, handAnkle, prevHip, prevKnee, prevAnkle, accHip, accKnee, accAnkle, dynRawHip, dynRawKnee, dynRawAnkle, dynMHip: dynM[0]!, dynMKnee: dynM[1]!, dynMAnkle: dynM[2]!, dynCHip: dynC[0]!, dynCKnee: dynC[1]!, dynCAnkle: dynC[2]!, appliedHip, appliedKnee, appliedAnkle, pdHip: appliedHip - hipFf, pdKnee: appliedKnee - kneeFf, pdAnkle: appliedAnkle - ankleFf, tauCorrAccHip, tauCorrAccKnee, tauCorrAccAnkle, resHip, resKnee, resAnkle, hipCmdT: ledHip?.cmd ?? 0, kneeCmdT: ledKnee?.cmd ?? 0, hipPassive: ledHip?.passive ?? 0, kneePassive: ledKnee?.passive ?? 0, chainHip: chain.tau.hip, chainKnee: chain.tau.knee, chainAnkle: chain.tau.ankle, hipYNow, hipY0, hipLift, hipLiftScale, kneeLiftScale, ankleLiftScale, hipHeightScale,
      hipTarget, kneeTarget, ankleTarget, hipTauMax, kneeTauMax, ankleTauMax, supportAcc: jCfg.acc, supportJerk: jCfg.jerk, supportSlew: jCfg.slew, chainFx: chain.F.x, chainFy: chain.F.y, chainFz: chain.F.z, chainCopX: chain.cop.x, chainCopZ: chain.cop.z, chainContact: chain.contact ? 1 : 0, chainCopInside: chain.copInside ? 1 : 0, chainResHip: appliedHip - chain.tau.hip, chainResKnee: appliedKnee - chain.tau.knee, chainResAnkle: appliedAnkle - chain.tau.ankle };
      g.__SQC_KNEE_FOOT_DBG = o;
    }
  }
}

export function squatFrame(w: World, ctl: ControlModule, st: CS): void {
  const g = globalThis as { __V3_SQUAT_FRAME_CLOCK?: number };
  if (g.__V3_SQUAT_FRAME_CLOCK === w.clock) return;
  g.__V3_SQUAT_FRAME_CLOCK = w.clock;
  sampleMotionAcceleration(w);
  courtStep(w, ctl, st);
  if (st.handoff) {
    let h = _handoff.get(st);
    if (!h) {
      const angles = new Float64Array(w.body.dofs.length);
      for (let i = 0; i < angles.length; i++) angles[i] = w.body.dofs[i]!.angle;
      h = { t0: w.clock, angles };
      _handoff.set(st, h);
      resetFootPoseRefs(w);
    }
    const u = Math.max(0, Math.min(1, (w.clock - h.t0) / 0.50));
    setHandoff(w, { u, angles: h.angles });
  } else {
    setHandoff(w, null);
  }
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
