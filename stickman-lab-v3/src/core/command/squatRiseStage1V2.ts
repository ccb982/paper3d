import type { World } from '../world';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';
import type { RiseStage0Out } from './squatRiseStage0';
import type { RiseStage1Out } from './squatRiseStage1';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const finite = (v: number, d = 0): number => Number.isFinite(v) ? v : d;
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const smooth = (u: number): number => { const x = clamp(u, 0, 1); return x * x * (3 - 2 * x); };

interface V2State {
  init: boolean;
  t: number;
  holdY: number;
  hipY: number;
  hipVyLp: number;
  fzInt: number;
  copXLp: number;
  copZLp: number;
}
const _state = new WeakMap<World, V2State>();

/**
 * Stage1 V2：实测 fz/CoP 的力闭环，不再回放 court captured applied。
 *
 * 竖向外环：髋高 PD → 目标竖直加速度 aY → 总法向力 fzDes = m(g+aY)
 * 竖向内环：fzAct 误差 P+I → fzCmd
 * 横向分配：由 CoM/CoM 速度得到目标总 CoP z，按双脚实际 z 位置反解 fzL/fzR
 * 矢状 CoP：目标总 CoP x 钳到双脚支撑面，逐脚 ID 求 hip/knee/ankle 支撑力矩
 */
export function riseStage1V2(w: World, st0: RiseStage0Out, opts: { riseU?: number; comVel?: Float64Array | number[] } = {}): RiseStage1Out {
  const l = st0.l, r = st0.r;
  const body = w.body;
  const mg = Math.max(1, finite(st0.mass, 1) * 9.81);
  const riseU = clamp(finite(opts.riseU ?? 0), 0, 1);
  const comVel = opts.comVel ?? [];
  const comVX = finite(comVel[0] ?? 0);
  const comVZ = finite(comVel[2] ?? 0);

  const hiL = body.dofs[body.dofByName('hip_l', 0)]?.anchorWorld[1] ?? st0.comZ;
  const hiR = body.dofs[body.dofByName('hip_r', 0)]?.anchorWorld[1] ?? st0.comZ;
  const hipY = 0.5 * (hiL + hiR);
  let s = _state.get(w);
  if (!s) {
    s = { init: false, t: w.clock, holdY: hipY, hipY, hipVyLp: 0, fzInt: 0, copXLp: st0.comX, copZLp: st0.comZ };
    _state.set(w, s);
  }
  const dt = Math.max(1e-4, w.clock - s.t);
  s.t = w.clock;
  if (!s.init) { s.init = true; s.holdY = hipY; s.hipY = hipY; }
  const hipVyRaw = (hipY - s.hipY) / dt;
  s.hipY = hipY;
  const lp = 1 - Math.exp(-dt / Math.max(1e-4, Math.abs(num('SQR_STAGE1_V2_VY_LP', 0.02))));
  s.hipVyLp += (hipVyRaw - s.hipVyLp) * lp;
  const hipVy = s.hipVyLp;

  const contactL = st0.contactL, contactR = st0.contactR;
  const both = contactL && contactR;
  const fzAct = Math.max(0, finite(l.fzFiltered)) + Math.max(0, finite(r.fzFiltered));
  const loadRatio = fzAct / mg;

  // 竖向外环：保持交接髋高；上冲减支撑，下落加支撑。
  const kpY = Math.abs(num('SQR_STAGE1_V2_HIP_KP', 400));
  const kdY = Math.abs(num('SQR_STAGE1_V2_HIP_KD', 25));
  const aMax = Math.abs(num('SQR_STAGE1_V2_HIP_A', 1.5));
  const yRef = s.holdY + Math.abs(num('SQR_STAGE1_V2_Y_OFFSET', 0));
  const aY = clamp(kpY * (yRef - hipY) - kdY * hipVy, -aMax, aMax);
  const fzDes = mg + finite(st0.mass, 1) * aY;

  // 竖向内环：力误差 P+I。只在有接触时积分，防离地 windup。
  const kpF = Math.abs(num('SQR_STAGE1_V2_FZ_KP', 0.6));
  const kiF = Math.abs(num('SQR_STAGE1_V2_FZ_KI', 2.0));
  const fzErr = fzDes - fzAct;
  if (contactL || contactR) s.fzInt = clamp(s.fzInt + kiF * fzErr * dt, -0.4 * mg, 0.4 * mg);
  else s.fzInt = clamp(s.fzInt + clamp(-s.fzInt, -Math.abs(num('SQR_STAGE1_V2_FZ_I_RATE', 2)) * dt, Math.abs(num('SQR_STAGE1_V2_FZ_I_RATE', 2)) * dt), -0.4 * mg, 0.4 * mg);
  let fzCmd = fzDes + kpF * fzErr + s.fzInt;
  fzCmd = clamp(fzCmd * Math.abs(num('SQR_STAGE1_V2_FZ_SCALE', 1)), 0.35 * mg, 1.55 * mg);
  if (!contactL && !contactR) fzCmd = 0;

  // 目标总 CoP（XCoM）。速度项现在真的从 sensors 来。
  const omega = Math.sqrt(9.81 / Math.max(0.3, finite(st0.comZ, 0.55)));
  const copXDes = finite(st0.comX) + comVX / omega;
  const copZDes = finite(st0.comZ) + comVZ / omega;
  s.copXLp += (copXDes - s.copXLp) * lp;
  s.copZLp += (copZDes - s.copZLp) * lp;

  const margin = Math.max(0.005, Math.abs(num('SQR_STAGE1_V2_MARGIN', 0.02)));
  const minShare = clamp(Math.abs(num('SQR_STAGE1_V2_MIN_SHARE', 0.15)), 0.05, 0.45);
  const clampCopX = (f: typeof l): number => {
    const lo = finite(f.supportMinX) + margin;
    const hi = Math.max(lo + 1e-4, finite(f.supportMaxX, lo + 0.1) - margin);
    return clamp(s.copXLp, lo, hi);
  };
  const clampCopZ = (f: typeof l): number => {
    const lo = finite(f.supportMinZ) + margin;
    const hi = Math.max(lo + 1e-4, finite(f.supportMaxZ, lo + 0.2) - margin);
    return clamp(s.copZLp, lo, hi);
  };
  const copXTargetL = contactL ? clampCopX(l) : finite(l.copX);
  const copXTargetR = contactR ? clampCopX(r) : finite(r.copX);
  // 双脚站立时，总 CoP z 由 fz 分配控制；逐脚 CoP 目标只维持在各自脚掌中心，
  // 不能把总 CoP 目标钳到单脚内缘（会把脚 roll 到内缘、最后单脚卸载）。
  const footCenterZ = (f: typeof l): number => {
    const lo = finite(f.supportMinZ);
    const hi = finite(f.supportMaxZ, lo + 0.2);
    return 0.5 * (Math.min(lo, hi) + Math.max(lo, hi));
  };
  const copZTargetL = contactL ? footCenterZ(l) : finite(l.copZ);
  const copZTargetR = contactR ? footCenterZ(r) : finite(r.copZ);

  // 横向载荷由总 CoP z + 双脚实际 z 位置直接反解，不用 hip 高差/fz 差开环式。
  let fzL = 0, fzR = 0;
  if (both) {
    const zL = finite(l.footZ), zR = finite(r.footZ);
    const span = zR - zL;
    // 用“总 CoP 目标”分配载荷；逐脚 CoP 只用于踝 roll，不能拿来反解 fz
    //（逐脚目标被钳到单脚支撑面边缘，会让两脚分载全跑到一侧）。
    const combinedMinZ = Math.min(finite(l.supportMinZ), finite(r.supportMinZ)) + margin;
    const combinedMaxZ = Math.max(finite(l.supportMaxZ, 0.2), finite(r.supportMaxZ, 0.2)) - margin;
    const copZTotal = clamp(s.copZLp, Math.min(combinedMinZ, combinedMaxZ), Math.max(combinedMinZ, combinedMaxZ));
    if (Math.abs(span) > 0.02) {
      const fracL = clamp((zR - copZTotal) / span, minShare, 1 - minShare);
      fzL = fzCmd * fracL;
      fzR = fzCmd - fzL;
    } else {
      fzL = fzR = 0.5 * fzCmd;
    }
  } else if (contactL) fzL = fzCmd;
  else if (contactR) fzR = fzCmd;

  const hipDamp = Math.abs(num('SQR_STAGE1_V2_HIP_DAMP', 0.15));
  const kneeDamp = Math.abs(num('SQR_STAGE1_V2_KNEE_DAMP', 0.15));
  const ankleDamp = Math.abs(num('SQR_STAGE1_V2_ANKLE_DAMP', 0.08));
  const vel = (n: string, ax: number): number => {
    const i = body.dofByName(n, ax);
    return i >= 0 ? finite(body.dofs[i]!.vel) : 0;
  };
  const idL = contactL ? solveStaticLegTorques(w, 'l', { ...l, copX: copXTargetL, copZ: copZTargetL }, fzL, {}, {}, [], 0) : null;
  const idR = contactR ? solveStaticLegTorques(w, 'r', { ...r, copX: copXTargetR, copZ: copZTargetR }, fzR, {}, {}, [], 0) : null;
  // 力矩级力伺服：ID 只是前馈，实际 fz 超目标时必须立刻收力矩；否则越顶越高。
  const forceServo = num('SQR_STAGE1_V2_FORCE_SERVO', 1) !== 0;
  const forceRatio = forceServo ? clamp(fzCmd / Math.max(1, fzAct), 0.4, 1.6) : 1;
  const hipL = idL ? (finite(idL.hip) - hipDamp * vel('hip_l', 2)) * forceRatio : 0;
  const hipR = idR ? (finite(idR.hip) - hipDamp * vel('hip_r', 2)) * forceRatio : 0;
  const kneeL = idL ? (finite(idL.knee) - kneeDamp * vel('knee_l', 2)) * forceRatio : 0;
  const kneeR = idR ? (finite(idR.knee) - kneeDamp * vel('knee_r', 2)) * forceRatio : 0;
  const ankleL = idL ? (finite(idL.ankle) - ankleDamp * vel('foot_l', 2)) * forceRatio : 0;
  const ankleR = idR ? (finite(idR.ankle) - ankleDamp * vel('foot_r', 2)) * forceRatio : 0;

  // 髋0 只做左右载荷差的小修正；横向 CoP 交给 Stage0 的 foot roll。
  const fzLm = Math.max(0, finite(l.fzFiltered));
  const fzRm = Math.max(0, finite(r.fzFiltered));
  const loadErr = both ? (fzLm - fzRm) / mg : 0;
  const hipLoadK = num('SQR_STAGE1_V2_HIP_LOAD_K', 0);
  const hip0L = both ? clamp(-hipLoadK * loadErr, -120, 120) : 0;
  const hip0R = both ? clamp(hipLoadK * loadErr, -120, 120) : 0;

  const minMargin = Math.min(contactL ? finite(l.copMarginNorm) : 1, contactR ? finite(r.copMarginNorm) : 1);
  const frictionMax = Math.max(finite(st0.gripL.frictionUse), finite(st0.gripR.frictionUse));
  const slip = frictionMax > 0.95 || (st0.gripL.slip && frictionMax > 0.5) || (st0.gripR.slip && frictionMax > 0.5);
  const loadOk = loadRatio >= Math.abs(num('SQR_STAGE1_V2_FZ_MIN_LOAD_FRAC', 0.55));
  const copOk = st0.gripL.copPermit && st0.gripR.copPermit;
  const copMin = Math.max(0.002, Math.abs(num('SQR_STAGE1_V2_COP_MIN', 0.01)));
  const feasible = st0.both && st0.gripBoth && copOk && !slip && minMargin >= copMin && loadOk;
  const supportScale = st0.any ? 1 : 0;

  const out: RiseStage1Out = {
    feasible, supportScale, loadOk, loadRatio, minMargin,
    contactL, contactR,
    fzL, fzR, copL: copXTargetL, copR: copXTargetR, copZL: copZTargetL, copZR: copZTargetR,
    hipL, hipR, hip0L, hip0R, kneeL, kneeR, ankleL, ankleR,
  };

  (globalThis as { __SQC_RISE_SUPPORT?: unknown }).__SQC_RISE_SUPPORT = {
    supportOk: feasible ? 1 : 0, minMargin: +minMargin.toFixed(3),
    fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
    copL: +copXTargetL.toFixed(3), copR: +copXTargetR.toFixed(3), copZL: +copZTargetL.toFixed(3), copZR: +copZTargetR.toFixed(3),
    hipL: +hipL.toFixed(2), hipR: +hipR.toFixed(2), hip0L: +hip0L.toFixed(2), hip0R: +hip0R.toFixed(2),
    kneeL: +kneeL.toFixed(2), kneeR: +kneeR.toFixed(2), ankleL: +ankleL.toFixed(2), ankleR: +ankleR.toFixed(2),
    contactL: contactL ? 1 : 0, contactR: contactR ? 1 : 0,
    supportScale, slip: slip ? 1 : 0, frictionMax: +frictionMax.toFixed(2),
    loadRatio: +loadRatio.toFixed(3), loadOk: loadOk ? 1 : 0, loadReady: loadOk ? 1 : 0, t: +w.clock.toFixed(3),
    fzAct: +fzAct.toFixed(0), loadBoost: 1, targetY: +yRef.toFixed(3), hipY: +hipY.toFixed(3), holdY: +s.holdY.toFixed(3),
    riseU: +riseU.toFixed(3), loadScale: 1, heightScale: +forceRatio.toFixed(3), fzCmd: +fzCmd.toFixed(0), aY: +aY.toFixed(2),
  };
  (globalThis as { __SQC_RISE_STAGE1?: unknown }).__SQC_RISE_STAGE1 = out;
  {
    const g = globalThis as unknown as { __SQC_RISE_SUPPORT_TRAIL?: Array<Record<string, number | boolean>> };
    const tr = g.__SQC_RISE_SUPPORT_TRAIL ?? (g.__SQC_RISE_SUPPORT_TRAIL = []);
    tr.push({ t: +w.clock.toFixed(3), ok: feasible ? 1 : 0, cL: contactL ? 1 : 0, cR: contactR ? 1 : 0, slip: slip ? 1 : 0, scale: supportScale, load: +loadRatio.toFixed(3), loadOk: loadOk ? 1 : 0, fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0), fzAct: +fzAct.toFixed(0), hipY: +hipY.toFixed(3), fzCmd: +fzCmd.toFixed(0) });
    if (tr.length > 60000) tr.shift();
  }
  return out;
}
