import type { World } from '../world';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';
import type { RiseStage0Out } from './squatRiseStage0';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const finite = (v: number, d = 0): number => Number.isFinite(v) ? v : d;
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

interface RiseSupportState {
  t: number;
  hipY: number;
  targetY: number;
  fz: number;
  diff: number;
  copX: number;
  copZ: number;
}
const _state = new WeakMap<World, RiseSupportState>();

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

export function riseStage1(w: World, st0: RiseStage0Out): RiseStage1Out {
  const l = st0.l, r = st0.r;
  const body = w.body;
  const mg = Math.max(1, finite(st0.mass, 1) * 9.81);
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
    s = { t: w.clock, hipY, targetY: hipY, fz: mg, diff: 0, copX: finite(st0.comX), copZ: finite(st0.comZ) };
    _state.set(w, s);
  }
  const dt = Math.max(1e-4, w.clock - s.t);
  s.t = w.clock;
  const hipVy = (hipY - s.hipY) / dt;
  s.hipY = hipY;

  const hkp = Math.abs(num('SQR_STAGE1_HIP_KP', 120));
  const hkd = Math.abs(num('SQR_STAGE1_HIP_KD', 100));
  const hipA = clamp(hkp * (s.targetY - hipY) - hkd * hipVy, -3, 3);
  const fzDes = clamp(mg * (1 + hipA / 9.81), mg * Math.abs(num('SQR_STAGE1_FZ_MIN_FRAC', 0.75)), mg * Math.abs(num('SQR_STAGE1_FZ_MAX_FRAC', 1.10)));
  const fzRate = Math.abs(num('SQR_STAGE1_FZ_RATE', 900));
  s.fz += clamp(fzDes - s.fz, -fzRate * dt, fzRate * dt);

  const omega = Math.sqrt(9.81 / Math.max(0.3, finite(st0.comZ, 0.5)));
  const copXDes = finite(st0.comX) + finite((w as unknown as { comVelX?: number }).comVelX ?? 0, 0) / omega;
  const copZDes = finite(st0.comZ) + finite((w as unknown as { comVelZ?: number }).comVelZ ?? 0, 0) / omega;
  const copRate = Math.abs(num('SQR_STAGE1_COP_RATE', 0.02));
  s.copX += clamp(copXDes - s.copX, -copRate * dt, copRate * dt);
  s.copZ += clamp(copZDes - s.copZ, -copRate * dt, copRate * dt);

  const diffCap = Math.abs(num('SQR_STAGE1_FZ_DIFF_CAP_FRAC', 0.30)) * s.fz;
  const diffTarget = clamp(Math.abs(num('SQR_STAGE1_FZ_DIFF_K', 4000)) * (hipL - hipR), -diffCap, diffCap);
  const diffRate = Math.abs(num('SQR_STAGE1_FZ_DIFF_RATE', 1200));
  s.diff += clamp(diffTarget - s.diff, -diffRate * dt, diffRate * dt);
  const minShare = clamp(Math.abs(num('SQR_STAGE1_MIN_SHARE', 0.22)), 0.05, 0.45);
  const minFz = minShare * s.fz;
  const fzLTarget = st0.any ? (st0.both ? clamp(0.5 * s.fz - s.diff, minFz, s.fz - minFz) : l.contact ? s.fz * Math.abs(num('SQR_STAGE1_LOST_FRAC', 0.5)) : 0) : 0;
  const fzRTarget = st0.any ? s.fz - fzLTarget : 0;
  const fzErr = mg - fzAct;
  const loadBoost = clamp(1 + Math.abs(num('SQR_STAGE1_LOAD_K', 0.35)) * (fzErr / mg), 0.7, 1.35);
  const fzL = finite(fzLTarget * loadBoost);
  const fzR = finite(fzRTarget * loadBoost);

  const actualCopX = (finite(l.copXFiltered) * fzLm + finite(r.copXFiltered) * fzRm) / Math.max(1e-6, fzAct);
  const targetCenter = finite(s.copX) + (finite(s.copX) - actualCopX) * Math.abs(num('SQR_STAGE1_COP_KP', 0.20));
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

  const idL = solveStaticLegTorques(w, 'l', { ...l, copX: txL, copZ: tzL }, fzL, {}, {}, [], 0);
  const idR = solveStaticLegTorques(w, 'r', { ...r, copX: txR, copZ: tzR }, fzR, {}, {}, [], 0);
  const vel = (n: string, ax: number): number => {
    const i = body.dofByName(n, ax);
    return i >= 0 ? finite(body.dofs[i]!.vel) : 0;
  };
  const hipDamp = Math.abs(num('SQR_STAGE1_HIP_DAMP', 2));
  const kneeDamp = Math.abs(num('SQR_STAGE1_KNEE_DAMP', 2));
  const ankleDamp = Math.abs(num('SQR_STAGE1_ANKLE_DAMP', 0.5));
  const hipL2 = finite(idL.hip) - hipDamp * vel('hip_l', 2);
  const hipR2 = finite(idR.hip) - hipDamp * vel('hip_r', 2);
  const kneeL2 = finite(idL.knee) - kneeDamp * vel('knee_l', 2);
  const kneeR2 = finite(idR.knee) - kneeDamp * vel('knee_r', 2);
  const ankleL2 = finite(idL.ankle) - ankleDamp * vel('foot_l', 2);
  const ankleR2 = finite(idR.ankle) - ankleDamp * vel('foot_r', 2);

  const loadErr = mg > 1e-6 ? (fzLm - fzRm) / mg : 0;
  const hipLoadK = Math.abs(num('SQR_STAGE1_HIP_LOAD_K', 120));
  const hip0L = clamp(-hipLoadK * loadErr, -200, 200);
  const hip0R = clamp(hipLoadK * loadErr, -200, 200);
  const minMargin = Math.min(l.contact ? finite(l.copMarginNorm) : 1, r.contact ? finite(r.copMarginNorm) : 1);
  const frictionMax = Math.max(finite(st0.gripL.frictionUse), finite(st0.gripR.frictionUse));
  const slip = frictionMax > 0.95 || (st0.gripL.slip && frictionMax > 0.5) || (st0.gripR.slip && frictionMax > 0.5);
  const loadOk = loadRatio >= Math.abs(num('SQR_STAGE1_FZ_MIN_LOAD_FRAC', 0.65));
  const copOk = st0.gripL.copPermit && st0.gripR.copPermit;
  const feasible = st0.both && st0.gripBoth && copOk && !slip && minMargin >= copMin && loadOk;
  const supportScale = !st0.any ? 0 : slip ? Math.abs(num('SQR_STAGE1_SLIP_SCALE', 0.5)) : 1;
  const out: RiseStage1Out = {
    feasible, supportScale, loadOk, loadRatio, minMargin,
    contactL: st0.contactL, contactR: st0.contactR,
    fzL, fzR, copL: txL, copR: txR, copZL: tzL, copZR: tzR,
    hipL: hipL2, hipR: hipR2, hip0L, hip0R, kneeL: kneeL2, kneeR: kneeR2, ankleL: ankleL2, ankleR: ankleR2,
  };
  (globalThis as { __SQC_RISE_SUPPORT?: unknown }).__SQC_RISE_SUPPORT = {
    supportOk: feasible ? 1 : 0, minMargin: +minMargin.toFixed(3),
    fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
    copL: +txL.toFixed(3), copR: +txR.toFixed(3),
    hipL: +hipL2.toFixed(2), hipR: +hipR2.toFixed(2), hip0L: +hip0L.toFixed(2), hip0R: +hip0R.toFixed(2),
    kneeL: +kneeL2.toFixed(2), kneeR: +kneeR2.toFixed(2), ankleL: +ankleL2.toFixed(2), ankleR: +ankleR2.toFixed(2),
    contactL: out.contactL ? 1 : 0, contactR: out.contactR ? 1 : 0,
    supportScale: out.supportScale, slip: slip ? 1 : 0, frictionMax: +frictionMax.toFixed(2),
    loadRatio: +loadRatio.toFixed(3), loadOk: loadOk ? 1 : 0, t: +w.clock.toFixed(3),
  };
  (globalThis as { __SQC_RISE_STAGE1?: unknown }).__SQC_RISE_STAGE1 = out;
  {
    const g = globalThis as unknown as { __SQC_RISE_SUPPORT_TRAIL?: Array<Record<string, number | boolean>> };
    const tr = g.__SQC_RISE_SUPPORT_TRAIL ?? (g.__SQC_RISE_SUPPORT_TRAIL = []);
    tr.push({ t: +w.clock.toFixed(3), ok: feasible ? 1 : 0, cL: st0.contactL ? 1 : 0, cR: st0.contactR ? 1 : 0, slip: slip ? 1 : 0, scale: +supportScale.toFixed(2), load: +loadRatio.toFixed(3), loadOk: loadOk ? 1 : 0, fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0) });
    if (tr.length > 60000) tr.shift();
  }
  return out;
}
