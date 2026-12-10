import type { World } from '../world';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';
import { computeSquatSupport } from './squatSupport';
import type { RiseStage0Out } from './squatRiseStage0';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (u: number): number => { const x = Math.max(0, Math.min(1, u)); return x * x * (3 - 2 * x); };
const finite = (v: number, d = 0): number => Number.isFinite(v) ? v : d;
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

interface RiseSupportState {
  t: number;
  hipY: number;
  targetY: number;
  holdY: number;
  fz: number;
  diff: number;
  copX: number;
  copZ: number;
  loadReadyT: number;
}
const _state = new WeakMap<World, RiseSupportState>();
interface SquatSupportBufs { g: Float64Array; s: Float64Array; t: Float64Array }
const _squatBufs = new WeakMap<World, SquatSupportBufs>();

export interface RiseStage1Out {
  feasible: boolean;
  supportScale: number;
  loadOk: boolean;
  loadRatio: number;
  minMargin: number;
  contactL: boolean;
  contactR: boolean;
  fzL: number; fzR: number;
  copL: number; copR: number;
  copZL: number; copZR: number;
  hipL: number; hipR: number;
  hip0L: number; hip0R: number;
  kneeL: number; kneeR: number;
  ankleL: number; ankleR: number;
}

export function riseStage1(w: World, st0: RiseStage0Out, opts: { riseU?: number } = {}): RiseStage1Out {
  const l = st0.l, r = st0.r;
  const body = w.body;
  const mg = Math.max(1, finite(st0.mass, 1) * 9.81);
  const riseU = clamp(finite(opts.riseU ?? 1, 1), 0, 1);
  let sqb = _squatBufs.get(w);
  if (!sqb || sqb.t.length !== body.dofs.length) {
    sqb = { g: new Float64Array(body.dofs.length), s: new Float64Array(body.dofs.length), t: new Float64Array(body.dofs.length) };
    _squatBufs.set(w, sqb);
  }
  computeSquatSupport(body, sqb.g, sqb.s, sqb.t);
  const sqTorque = (name: string): number => {
    const i = body.dofByName(name, 2);
    return i >= 0 ? finite(sqb!.t[i]) : 0;
  };
  const margin = Math.max(0.005, Math.abs(num('SQR_STAGE1_MARGIN', 0.02)));
  const copMin = Math.max(0.002, Math.abs(num('SQR_STAGE1_COP_MIN', 0.01)));
  const fwd = clamp(num('SQR_COP_FWD_FRAC', 0.30), 0, 1);
  const span = Math.max(0.05, Math.abs(finite(r.footX) - finite(l.footX)));
  const fzLm = Math.max(0, finite(l.fzFiltered));
  const fzRm = Math.max(0, finite(r.fzFiltered));
  const fzAct = fzLm + fzRm;
  const loadRatio = mg > 1e-6 ? fzAct / mg : 1;

  const hipL = body.dofs[body.dofByName('hip_l', 0)]?.anchorWorld[1] ?? st0.comZ;
  const hipR = body.dofs[body.dofByName('hip_r', 0)]?.anchorWorld[1] ?? st0.comZ;
  const hipY = 0.5 * (hipL + hipR);
  let s = _state.get(w);
  if (!s) {
    s = { t: w.clock, hipY, targetY: hipY, holdY: hipY, fz: mg, diff: 0, copX: finite(st0.comX), copZ: finite(st0.comZ), loadReadyT: 0 };
    _state.set(w, s);
  }
  const dt = Math.max(1e-4, w.clock - s.t);
  s.t = w.clock;
  const hipVy = (hipY - s.hipY) / dt;
  s.hipY = hipY;
  // 载荷 ready 用滞回，不用瞬时 loadOk 门控：>0.9 持续 50ms 才算支撑已建立。
  if (loadRatio >= Math.abs(num('SQR_STAGE1_LOAD_READY_HI', 0.90))) s.loadReadyT += dt;
  else if (loadRatio < Math.abs(num('SQR_STAGE1_LOAD_READY_LO', 0.70))) s.loadReadyT = 0;
  const loadReady = s.loadReadyT >= Math.abs(num('SQR_STAGE1_LOAD_READY_T', 0.05));
  // 接触力/CoP 闭环归 Stage0；Stage1 只按 Stage0 的 supportScale 执行支撑，并保持 mg 前馈。
  const loadScale = clamp(finite(st0.supportScale, 1), 0.5, 2.0);
  s.targetY = hipY;
  const fzDes = mg;
  const fzRate = Math.abs(num('SQR_STAGE1_FZ_RATE', 1500));
  s.fz += clamp(fzDes - s.fz, -fzRate * dt, fzRate * dt);

  const omega = Math.sqrt(9.81 / Math.max(0.3, finite(st0.comZ, 0.5)));
  const copXDes = finite(st0.comX) + finite((w as unknown as { comVelX?: number }).comVelX ?? 0, 0) / omega;
  const copZDes = finite(st0.comZ) + finite((w as unknown as { comVelZ?: number }).comVelZ ?? 0, 0) / omega;
  const copRate = Math.abs(num('SQR_STAGE1_COP_RATE', 0.02));
  s.copX += clamp(copXDes - s.copX, -copRate * dt, copRate * dt);
  s.copZ += clamp(copZDes - s.copZ, -copRate * dt, copRate * dt);

  const diffCap = Math.abs(num('SQR_STAGE1_FZ_DIFF_CAP_FRAC', 0.30)) * s.fz;
  const loadDiff = Math.abs(num('SQR_STAGE1_LOAD_DIFF_K', 0.55)) * (fzLm - fzRm);
  const diffTarget = clamp(Math.abs(num('SQR_STAGE1_FZ_DIFF_K', 4000)) * (hipL - hipR) + loadDiff, -diffCap, diffCap);
  const diffRate = Math.abs(num('SQR_STAGE1_FZ_DIFF_RATE', 1200));
  s.diff += clamp(diffTarget - s.diff, -diffRate * dt, diffRate * dt);
  const minShare = clamp(Math.abs(num('SQR_STAGE1_MIN_SHARE', 0.22)), 0.05, 0.45);
  const minFz = minShare * s.fz;
  const both = st0.contactL && st0.contactR;
  // 支撑 FF 不跟接触标志清零：有接触必须托住；单脚丢失由保留脚承担全身，离地脚不再出支撑力矩。
  let fzLTarget = 0;
  let fzRTarget = 0;
  if (both) {
    fzLTarget = clamp(0.5 * s.fz - s.diff, minFz, s.fz - minFz);
    fzRTarget = s.fz - fzLTarget;
  } else if (st0.contactL) {
    fzLTarget = s.fz;
  } else if (st0.contactR) {
    fzRTarget = s.fz;
  }
  // 总 fz 来自 mg；左右差由 s.diff（髋高 + 实测 fz 差）决定，不用实测 fz 直接当目标。
  const loadBoost = 1;
  const boostUse = 1;
  const fzL = finite(fzLTarget * boostUse);
  const fzR = finite(fzRTarget * boostUse);

  const copUseL = st0.contactL ? fzLm : 0;
  const copUseR = st0.contactR ? fzRm : 0;
  const fzCop = copUseL + copUseR;
  const actualCopX = fzCop > 1e-6
    ? (finite(l.copXFiltered) * copUseL + finite(r.copXFiltered) * copUseR) / fzCop
    : finite(s.copX);
  const targetCenter = finite(s.copX);
  const tx = (f: typeof l): number => {
    const lo = finite(f.supportMinX) + margin;
    const hi = Math.max(lo + 1e-4, finite(f.supportMaxX, lo + 0.1) - margin);
    return clamp(targetCenter, lo, hi);
  };
  const tz = (f: typeof l): number => {
    const lo = finite(f.supportMinZ) + margin;
    const hi = Math.max(lo + 1e-4, finite(f.supportMaxZ, lo + 0.2) - margin);
    return clamp(lo + (hi - lo) * fwd, lo, hi);
  };
  const txL = l.contact ? tx(l) : finite(l.copX);
  const txR = r.contact ? tx(r) : finite(r.copX);
  const tzL = l.contact ? tz(l) : finite(l.copZ);
  const tzR = r.contact ? tz(r) : finite(r.copZ);

  const idL = l.contact ? solveStaticLegTorques(w, 'l', { ...l, copX: txL, copZ: tzL }, fzL, {}, {}, [], 0) : null;
  const idR = r.contact ? solveStaticLegTorques(w, 'r', { ...r, copX: txR, copZ: tzR }, fzR, {}, {}, [], 0) : null;
  const vel = (n: string, ax: number): number => {
    const i = body.dofByName(n, ax);
    return i >= 0 ? finite(body.dofs[i]!.vel) : 0;
  };
  const hipDamp = Math.abs(num('SQR_STAGE1_HIP_DAMP', 0.2));
  const kneeDamp = Math.abs(num('SQR_STAGE1_KNEE_DAMP', 0.2));
  const ankleDamp = Math.abs(num('SQR_STAGE1_ANKLE_DAMP', 0.1));
  const idHipL = idL ? finite(idL.hip) - hipDamp * vel('hip_l', 2) : 0;
  const idHipR = idR ? finite(idR.hip) - hipDamp * vel('hip_r', 2) : 0;
  const idKneeL = idL ? finite(idL.knee) - kneeDamp * vel('knee_l', 2) : 0;
  const idKneeR = idR ? finite(idR.knee) - kneeDamp * vel('knee_r', 2) : 0;
  const ankleL2 = idL ? finite(idL.ankle) - ankleDamp * vel('foot_l', 2) : 0;
  const ankleR2 = idR ? finite(idR.ankle) - ankleDamp * vel('foot_r', 2) : 0;
  // 保持段不要用 ID 去“解释”支撑：court 捕获力矩就是已验证的支撑基底；
  // 接触力积分只缩放这个基底。ID 仅用于 riseU 真正推进后的姿态支撑。
  const hand = (globalThis as { __SQC_RISE_HANDOFF?: { torques?: Record<string, number> } }).__SQC_RISE_HANDOFF?.torques;
  const hasCourt = !!hand;
  // courtW 可 A/B：1 = 交接瞬间用 court 捕获力矩做力连续（默认），0 = 直接用静态 leg ID 支撑。
  const courtW = clamp(num('SQR_STAGE1_COURT_W', 1), 0, 1);
  const holdW = hasCourt ? courtW * (1 - smooth(Math.min(1, riseU * 3))) : 0;
  const cHipL = hand?.hip_l ?? 0, cHipR = hand?.hip_r ?? 0;
  const cKneeL = hand?.knee_l ?? 0, cKneeR = hand?.knee_r ?? 0;
  const cAnkleL = hand?.foot_l ?? 0, cAnkleR = hand?.foot_r ?? 0;
  // 竖直高度闭环：court 捕获的是瞬时 applied，不是静载平衡点；保持段用交接髋高做
  // 目标，hip 高于目标/上冲 → 减支撑，低于/下落 → 加支撑，避免开环 FF 把身体蹬离地。
  const holdYOn = num('SQR_STAGE1_HOLD_Y', 0) !== 0;
  const holdYKp = Math.abs(num('SQR_STAGE1_HOLD_Y_KP', 500));
  const holdYKd = Math.abs(num('SQR_STAGE1_HOLD_Y_KD', 20));
  const aYMax = Math.abs(num('SQR_STAGE1_HOLD_Y_A', 3));
  const aY = clamp(holdYKp * (s.holdY - hipY) - holdYKd * hipVy, -aYMax, aYMax);
  const heightScale = holdYOn ? clamp(1 + aY / 9.81, 0.25, 1.6) : 1;
  const hipL2 = l.contact ? loadScale * heightScale * (holdW * cHipL + (1 - holdW) * idHipL) : 0;
  const hipR2 = r.contact ? loadScale * heightScale * (holdW * cHipR + (1 - holdW) * idHipR) : 0;
  const kneeL2 = l.contact ? loadScale * heightScale * (holdW * cKneeL + (1 - holdW) * idKneeL) : 0;
  const kneeR2 = r.contact ? loadScale * heightScale * (holdW * cKneeR + (1 - holdW) * idKneeR) : 0;
  // 踝也必须进支撑链：ID 解出的 foot2 力矩不写，hip/knee 的支撑链就少一环，
  // 脚底力/CoP 无法按目标建立，身体会靠髋膝 FF 硬顶起来。
  const ankleOutL = idL ? loadScale * heightScale * (holdW * cAnkleL + (1 - holdW) * ankleL2) : 0;
  const ankleOutR = idR ? loadScale * heightScale * (holdW * cAnkleR + (1 - holdW) * ankleR2) : 0;

  const loadErr = both && mg > 1e-6 ? (fzLm - fzRm) / mg : 0;
  const hipLoadK = Math.abs(num('SQR_STAGE1_HIP_LOAD_K', 120));
  const hip0L = both ? clamp(-hipLoadK * loadErr, -200, 200) : 0;
  const hip0R = both ? clamp(hipLoadK * loadErr, -200, 200) : 0;
  const minMargin = Math.min(l.contact ? finite(l.copMarginNorm) : 1, r.contact ? finite(r.copMarginNorm) : 1);
  const frictionMax = Math.max(finite(st0.gripL.frictionUse), finite(st0.gripR.frictionUse));
  const slip = frictionMax > 0.95 || (st0.gripL.slip && frictionMax > 0.5) || (st0.gripR.slip && frictionMax > 0.5);
  const loadOk = loadRatio >= Math.abs(num('SQR_STAGE1_FZ_MIN_LOAD_FRAC', 0.65));
  const copOk = st0.gripL.copPermit && st0.gripR.copPermit;
  // loadOk 只做诊断：交接/起步瞬间的 fz 滤波下冲不能成为 command 的总开关。
  // loadReady 是支撑产生的结果，却又用来放行支撑/路径（死锁）。
  // 默认保留旧行为；A/B 验证时 SQR_STAGE1_NEED_READY=0 只做诊断。
  const needReady = num('SQR_STAGE1_NEED_READY', 1) !== 0;
  const feasible = st0.both && st0.gripBoth && copOk && !slip && minMargin >= copMin && (!needReady || loadReady);
  const supportScale = !st0.any ? 0 : slip ? Math.abs(num('SQR_STAGE1_SLIP_SCALE', 0.5)) : 1;
  const out: RiseStage1Out = {
    feasible, supportScale, loadOk, loadRatio, minMargin,
    contactL: st0.contactL, contactR: st0.contactR,
    fzL, fzR, copL: txL, copR: txR, copZL: tzL, copZR: tzR,
    hipL: hipL2, hipR: hipR2, hip0L, hip0R, kneeL: kneeL2, kneeR: kneeR2,
    ankleL: ankleOutL, ankleR: ankleOutR,
  };
  (globalThis as { __SQC_RISE_SUPPORT?: unknown }).__SQC_RISE_SUPPORT = {
    supportOk: feasible ? 1 : 0, minMargin: +minMargin.toFixed(3),
    fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
    copL: +txL.toFixed(3), copR: +txR.toFixed(3), copZL: +tzL.toFixed(3), copZR: +tzR.toFixed(3),
    hipL: +hipL2.toFixed(2), hipR: +hipR2.toFixed(2), hip0L: +hip0L.toFixed(2), hip0R: +hip0R.toFixed(2),
    kneeL: +kneeL2.toFixed(2), kneeR: +kneeR2.toFixed(2), ankleL: +ankleOutL.toFixed(2), ankleR: +ankleOutR.toFixed(2),
    contactL: out.contactL ? 1 : 0, contactR: out.contactR ? 1 : 0,
    supportScale: out.supportScale, slip: slip ? 1 : 0, frictionMax: +frictionMax.toFixed(2),
    loadRatio: +loadRatio.toFixed(3), loadOk: loadOk ? 1 : 0, loadReady: loadReady ? 1 : 0, t: +w.clock.toFixed(3),
    fzAct: +fzAct.toFixed(0), loadBoost: +loadBoost.toFixed(3), targetY: +s.targetY.toFixed(3), hipY: +hipY.toFixed(3), holdY: +s.holdY.toFixed(3), heightScale: +heightScale.toFixed(3),
    riseU: +riseU.toFixed(3), loadScale: +loadScale.toFixed(3),
  };
  (globalThis as { __SQC_RISE_STAGE1?: unknown }).__SQC_RISE_STAGE1 = out;
  {
    const g = globalThis as unknown as { __SQC_RISE_SUPPORT_TRAIL?: Array<Record<string, number | boolean>> };
    const tr = g.__SQC_RISE_SUPPORT_TRAIL ?? (g.__SQC_RISE_SUPPORT_TRAIL = []);
    tr.push({ t: +w.clock.toFixed(3), ok: feasible ? 1 : 0, cL: st0.contactL ? 1 : 0, cR: st0.contactR ? 1 : 0, slip: slip ? 1 : 0, scale: +supportScale.toFixed(2), load: +loadRatio.toFixed(3), loadOk: loadOk ? 1 : 0, fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0), fzAct: +fzAct.toFixed(0), hipY: +hipY.toFixed(3) });
    if (tr.length > 60000) tr.shift();
  }
  return out;
}
