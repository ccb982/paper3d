import type { World } from '../world';
import type { Stage0State } from '../servo/pipelineTypes';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';
import { getStandRightingAnkle } from '../standServo/standRighting';
import type { StandStage1Output } from '../standServo/standStage1';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
  const v = Number(env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export interface WalkStage1Options {
  releaseSwing?: 'l' | 'r' | null;
  stanceSide?: 'l' | 'r' | null;
  copX?: number;
  copZ?: number;
  rightingScale?: number;
  rightingScaleZ?: number;
}

export interface WalkStage1Output extends StandStage1Output {
  activeL: boolean;
  activeR: boolean;
  frontShare?: number;
  /** After balance corrections, before contact and load limits. */
  requestedCopX: number;
  requestedCopZ: number;
  /** Requested minus allocated CoP, in metres. This is not a sensor error. */
  copResidualX: number;
  copResidualZ: number;
  copResidual: number;
  contactOkL: boolean;
  contactOkR: boolean;
  loadFeasible: boolean;
}

type Foot = Stage0State['feet'][number];
type Range = { minX: number; maxX: number; minZ: number; maxZ: number };

function footRange(f: Foot): Range {
  let minX = Number(f.supportMinX);
  let maxX = Number(f.supportMaxX);
  let minZ = Number(f.supportMinZ);
  let maxZ = Number(f.supportMaxZ);
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX < minX) {
    const hx = Math.max(0.02, Math.abs(Number(f.halfX) || 0.08));
    minX = f.footX - hx;
    maxX = f.footX + hx;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ) || maxZ < minZ) {
    const hz = Math.max(0.02, Math.abs(Number(f.halfZ) || 0.04));
    minZ = f.footZ - hz;
    maxZ = f.footZ + hz;
  }
  return { minX, maxX, minZ, maxZ };
}

// A narrow toe/heel contact must not grow back into a full-sized foot.
function insetRange(r: Range, f: Foot, mx: number, mz: number): boolean {
  const cx = (r.minX + r.maxX) * 0.5;
  const cz = (r.minZ + r.maxZ) * 0.5;
  const dx = Math.min(mx, (r.maxX - r.minX) * 0.5);
  const dz = Math.min(mz, (r.maxZ - r.minZ) * 0.5);
  r.minX = Math.max(r.minX + dx, f.cwc?.copMinX ?? -Infinity);
  r.maxX = Math.min(r.maxX - dx, f.cwc?.copMaxX ?? Infinity);
  r.minZ = Math.max(r.minZ + dz, f.cwc?.copMinZ ?? -Infinity);
  r.maxZ = Math.min(r.maxZ - dz, f.cwc?.copMaxZ ?? Infinity);
  const valid = r.minX <= r.maxX && r.minZ <= r.maxZ;
  if (r.minX > r.maxX) r.minX = r.maxX = cx;
  if (r.minZ > r.maxZ) r.minZ = r.maxZ = cz;
  return valid;
}

// A rolling foot need not be flat to carry load. Slip means reduced authority,
// not absence of normal force. Keep it in the support set until release.
function contactOk(f: Foot): boolean {
  return f.state !== 'slipping' && !f.slip && f.gripState !== 'slipping'
    && f.gripState !== 'lost' && f.cwcOk !== false && f.cwc?.feasible !== false;
}

function loadCeiling(f: Foot, ok: boolean, measured: number, mg: number): number {
  const max = clamp((f.cwc?.fzMax ?? mg) / mg, 0, 1);
  if (!ok) return Math.min(max, measured);
  // Stage0 confidence also falls with the filtered load during touchdown.
  if (f.supportOk === false || f.state === 'touchdown' || f.gripState === 'rocking') {
    return max - (1 - clamp(f.contactConfidence ?? 1, 0, 1)) * Math.max(0, max - measured);
  }
  return max;
}

/**
 * With right load fraction t, the reachable CoP on each axis is
 * [(1-t) Lmin + t Rmin, (1-t) Lmax + t Rmax]. Intersect the two
 * axis constraints before changing the preferred load distribution.
 */
function chooseShare(l: Range, r: Range, x: number, z: number, preferred: number, lo: number, hi: number): number {
  let a = lo, b = hi;
  const restrict = (offset: number, slope: number): void => {
    // offset + t * slope <= 0
    if (slope > 0) b = Math.min(b, -offset / slope);
    else if (slope < 0) a = Math.max(a, -offset / slope);
    else if (offset > 0) b = -1;
  };
  restrict(l.minX - x, r.minX - l.minX);
  restrict(x - l.maxX, l.maxX - r.maxX);
  restrict(l.minZ - z, r.minZ - l.minZ);
  restrict(z - l.maxZ, l.maxZ - r.maxZ);
  if (a <= b) return clamp(preferred, a, b);

  // Outside the reachable set, minimise squared CoP error on the allowed
  // load interval. The derivative is monotone and piecewise linear.
  const slope = (t: number, target: number, l0: number, l1: number, r0: number, r1: number): number =>
    Math.min(0, l1 + t * (r1 - l1) - target) * (r1 - l1)
    + Math.max(0, l0 + t * (r0 - l0) - target) * (r0 - l0);
  let t = clamp(preferred, lo, hi);
  for (let i = 0; i < 18; i++) {
    const d = slope(t, x, l.minX, l.maxX, r.minX, r.maxX) + slope(t, z, l.minZ, l.maxZ, r.minZ, r.maxZ);
    if (d > 0) hi = t;
    else if (d < 0) lo = t;
    else return t;
    t = (lo + hi) * 0.5;
  }
  return t;
}

function splitAxis(x: number, t: number, l0: number, l1: number, r0: number, r1: number): [number, number] {
  const u = 1 - t;
  if (t <= 0 || u <= 0) return [clamp(x, l0, l1), clamp(x, r0, r1)];
  const target = clamp(x, u * l0 + t * r0, u * l1 + t * r1);
  // Find the nearest left CoP which still lets the right foot meet target.
  const left = clamp(clamp(target, (target - t * r1) / u, (target - t * r0) / u), l0, l1);
  return [left, clamp((target - u * left) / t, r0, r1)];
}

export function solveWalkStage1(
  w: World,
  st: Stage0State,
  _dt: number,
  opt: WalkStage1Options = {},
): WalkStage1Output {
  const n = w.body.dofs.length;
  const tau = new Float64Array(n);
  const body = w.body;
  const mg = Math.max(1, w.sk.massTotal * 9.81);
  const feet = st.feet;
  const released = opt.releaseSwing ?? null;
  const activeL = released !== 'l' && !!feet[0]?.contact && feet[0].state !== 'airborne';
  const activeR = released !== 'r' && !!feet[1]?.contact && feet[1].state !== 'airborne';
  const support: StandStage1Output['support'] = activeL && activeR ? 'both' : activeL ? 'l' : activeR ? 'r' : 'none';
  body.gravityComp(tau, -9.81);
  if (!activeL && !activeR) {
    const requestedCopX = Number.isFinite(opt.copX) ? opt.copX! : st.comX;
    const requestedCopZ = Number.isFinite(opt.copZ) ? opt.copZ! : st.comZ;
    return {
      tau, support, fzL: 0, fzR: 0, fzTotal: 0, copX: st.comX, copZ: st.comZ,
      requestedCopX, requestedCopZ, copResidualX: requestedCopX - st.comX, copResidualZ: requestedCopZ - st.comZ,
      copResidual: Math.hypot(requestedCopX - st.comX, requestedCopZ - st.comZ),
      contactOkL: false, contactOkR: false, loadFeasible: false,
      footCopX: [feet[0]?.footX ?? 0, feet[1]?.footX ?? 0],
      footCopZ: [feet[0]?.footZ ?? 0, feet[1]?.footZ ?? 0],
      feasible: false, reason: 'no-contact', activeL, activeR,
    };
  }

  const rL = footRange(feet[0]);
  const rR = footRange(feet[1]);
  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const kPos = Math.abs(num('SQC_WALK_S1_COM_KP', 0.5));
  const dcmX = st.comX + (Number(st.comVX) || 0) / omega;
  const dcmZ = st.comZ + (Number(st.comVZ) || 0) / omega;

  const activeRanges = [...(activeL ? [rL] : []), ...(activeR ? [rR] : [])];
  const minX = Math.min(...activeRanges.map((r) => r.minX));
  const maxX = Math.max(...activeRanges.map((r) => r.maxX));
  const minZ = Math.min(...activeRanges.map((r) => r.minZ));
  const maxZ = Math.max(...activeRanges.map((r) => r.maxZ));
  const mX = Math.min(0.015, Math.max(0, (maxX - minX) * 0.15));
  const mZ = Math.min(0.015, Math.max(0, (maxZ - minZ) * 0.15));
  const refX = activeL && activeR ? 0.5 * (feet[0].footX + feet[1].footX) : activeL ? feet[0].footX : feet[1].footX;
  const refZ = activeL && activeR ? 0.5 * (feet[0].footZ + feet[1].footZ) : activeL ? feet[0].footZ : feet[1].footZ;

  let requestedCopX = Number.isFinite(opt.copX) ? opt.copX! : dcmX + kPos * (st.comX - refX);
  let requestedCopZ = Number.isFinite(opt.copZ) ? opt.copZ! : dcmZ + kPos * (st.comZ - refZ);

  const ra = getStandRightingAnkle(w);
  if (ra) {
    const envR = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const alignMul = ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_MUL ?? 2.0)) : 1;
    const kR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KP ?? 1.4)) * alignMul;
    const dR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KD ?? 0.25)) * alignMul;
    const capR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_CAP ?? 0.08)) * (ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_CAP_MUL ?? 1.35)) : 1);
    const rScale = Number.isFinite(opt.rightingScale) ? Math.max(0, opt.rightingScale!) : 1;
    const rScaleZ = Number.isFinite(opt.rightingScaleZ) ? Math.max(0, opt.rightingScaleZ!) : rScale;
    // An explicit command CoP target is authoritative; righting ankle is only a fallback.
    const rScaleXEff = Number.isFinite(opt.copX) ? 0 : rScale;
    const rScaleZEff = Number.isFinite(opt.copZ) ? 0 : rScaleZ;
    requestedCopX += rScaleXEff * clamp(ra.rec * (kR * ra.ex + dR * (Number(st.comVX) || 0)), -capR, capR);
    requestedCopZ += rScaleZEff * clamp(ra.rec * (kR * ra.ez + dR * (Number(st.comVZ) || 0)), -capR, capR);
  }

  const contactOkL = activeL && insetRange(rL, feet[0], mX, mZ) && contactOk(feet[0]);
  const contactOkR = activeR && insetRange(rR, feet[1], mX, mZ) && contactOk(feet[1]);
  const loadL = activeL ? Math.max(0, feet[0].fz || 0) : 0;
  const loadR = activeR ? Math.max(0, feet[1].fz || 0) : 0;
  const measuredR = loadL + loadR > 1e-6 ? loadR / (loadL + loadR) : activeL && activeR ? 0.5 : activeR ? 1 : 0;
  // Don't abruptly unload a foot on a one-frame loss of grip. Constrain
  // additional load by the Stage0 envelope and measured normal-force share.
  const minL = activeL ? Math.max(0, feet[0].cwc?.fzMin ?? 0) / mg : 0;
  const minR = activeR ? Math.max(0, feet[1].cwc?.fzMin ?? 0) / mg : 0;
  const maxL = activeL ? loadCeiling(feet[0], contactOkL, Math.max(minL, 1 - measuredR), mg) : 0;
  const maxR = activeR ? loadCeiling(feet[1], contactOkR, Math.max(minR, measuredR), mg) : 0;
  const total = Math.min(1, maxL + maxR);
  const loadFeasible = total >= 1 - 1e-8 && minL + minR <= 1 && minL <= maxL && minR <= maxR;
  let shareR = activeR ? 1 : 0;
  if (activeL && activeR) {
    const dx = feet[1].footX - feet[0].footX;
    const dz = feet[1].footZ - feet[0].footZ;
    const den = dx * dx + dz * dz;
    const t = den > 1e-6
      ? ((requestedCopX - feet[0].footX) * dx + (requestedCopZ - feet[0].footZ) * dz) / den
      : 0.5;
    const floorFrac = clamp(Math.abs(num('SQC_WALK_S1_FLOOR_FRAC', 0.08)), 0, 0.45);
    const lo = Math.max(minR, 1 - maxL);
    const hi = Math.min(maxR, 1 - minL);
    shareR = loadFeasible
      ? chooseShare(rL, rR, requestedCopX, requestedCopZ, clamp(t, floorFrac, 1 - floorFrac), lo, hi)
      : maxL + maxR > 0 ? maxR / (maxL + maxR) : measuredR;
  }
  const fzR = mg * total * shareR;
  const fzL = mg * total - fzR;
  const frontShare = activeL && activeR ? 1 - shareR : undefined;
  const footCopX = splitAxis(requestedCopX, shareR, rL.minX, rL.maxX, rR.minX, rR.maxX);
  const footCopZ = splitAxis(requestedCopZ, shareR, rL.minZ, rL.maxZ, rR.minZ, rR.maxZ);
  if (!activeL) { footCopX[0] = feet[0].footX; footCopZ[0] = feet[0].footZ; }
  if (!activeR) { footCopX[1] = feet[1].footX; footCopZ[1] = feet[1].footZ; }
  const copX = (1 - shareR) * footCopX[0] + shareR * footCopX[1];
  const copZ = (1 - shareR) * footCopZ[0] + shareR * footCopZ[1];
  const copResidualX = requestedCopX - copX, copResidualZ = requestedCopZ - copZ;
  const copResidual = Math.hypot(copResidualX, copResidualZ);
  let reason = !loadFeasible ? 'load-limit'
    : activeL && !contactOkL ? 'contact-l'
      : activeR && !contactOkR ? 'contact-r'
        : copResidual > 1e-6 ? 'cop-limit' : 'ok';
  const applyLeg = (side: 'l' | 'r', fz: number, copFootX: number, copFootZ: number): void => {
    if (fz <= 0) return;
    const idx = side === 'l' ? 0 : 1;
    const foot = feet[idx]!;
    const fc = { ...foot.sensor, copX: copFootX, copZ: copFootZ };
    const id = solveStaticLegTorques(w, side, fc, fz, {}, {}, [], 0);
    const legIdOn = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_WALK_S1_LEG_ID ?? '1') !== '0';
    if (!legIdOn) return;
    const set = (name: string, v: number): void => {
      const i = body.dofByName(name, 2);
      if (i >= 0 && Number.isFinite(v)) tau[i] = v;
    };
    set(`hip_${side}`, id.hip);
    set(`knee_${side}`, id.knee);
    const ankleCopOn = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_WALK_S1_ANKLE_COP ?? '1') !== '0';
    if (ankleCopOn) {
      const fj2 = body.dofByName(`foot_${side}`, 2);
      const fj0 = body.dofByName(`foot_${side}`, 0);
      if (fj2 >= 0) {
        const ax = body.dofs[fj2]!.anchorWorld[0]!;
        const dxp = clamp(copFootX - ax, -0.05, 0.14);
        tau[fj2] = -fz * dxp;
      }
      if (fj0 >= 0) {
        const az = body.dofs[fj0]!.anchorWorld[2]!;
        const dzp = clamp(copFootZ - az, -0.02, 0.02);
        tau[fj0] = 0.6 * fz * dzp;
      }
    } else {
      set(`foot_${side}`, id.ankle);
    }
    if (!id.feasible && reason === 'ok') reason = `leg-infeasible-${side}`;
  };
  if (activeL) applyLeg('l', fzL, footCopX[0], footCopZ[0]);
  if (activeR) applyLeg('r', fzR, footCopX[1], footCopZ[1]);

  return {
    tau, support, fzL, fzR, fzTotal: fzL + fzR, copX, copZ, footCopX, footCopZ, feasible: reason === 'ok', reason,
    requestedCopX, requestedCopZ, copResidualX, copResidualZ, copResidual, contactOkL, contactOkR, loadFeasible,
    activeL, activeR, frontShare,
  };
}
