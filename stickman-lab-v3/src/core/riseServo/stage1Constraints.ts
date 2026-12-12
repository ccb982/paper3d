import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { getAnklePosture } from './anklePosture';

/**
 * Stage1 hard constraint: the ankle posture loop owns the joint first.
 * The support target may only use the CoP / torque left after that.
 *
 * This is a projection, not a global W search:
 *   CoP_x in [footX - tauAvail2/fz, footX + tauAvail2/fz] ∩ support polygon
 *   CoP_z in [footZ - tauAvail0/fz, footZ + tauAvail0/fz] ∩ support polygon
 *
 * If the desired CoP is outside, it is projected inward. No support torque is
 * allowed to exceed the ankle posture budget.
 */
export interface Stage1ConstraintOutput {
  target: SupportTarget;
  feasible: boolean;
  clippedX: boolean;
  clippedZ: boolean;
  gripScale: number;
  reason: string;
  stepSide: 'l' | 'r' | null;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

interface GripSmooth { t: number; l: number; r: number; }
const _grip = new WeakMap<World, GripSmooth>();

export function constrainStage1Support(w: World, st: Stage0State, target: SupportTarget): Stage1ConstraintOutput {
  const feet = [st.feet[0], st.feet[1]] as const;
  const fz = [Math.max(0, target.fzL), Math.max(0, target.fzR)] as const;
  const copX = [target.copL, target.copR] as const;
  const copZ = [target.copZL, target.copZR] as const;
  const outX: number[] = [];
  const outZ: number[] = [];
  let clippedX = false;
  let clippedZ = false;
  const dbg: Record<string, unknown> = {};
  const gripScales: number[] = [1, 1];

  for (let k = 0; k < 2; k++) {
    const side = k === 0 ? 'l' : 'r';
    const f = feet[k]!;
    const z = fz[k]!;
    const ap = getAnklePosture(w, st, side);
    const fzUse = Math.max(1, z);
    const tauHalfX = ap.tauAvail2 / fzUse;
    const tauHalfZ = ap.tauAvail0 / fzUse;
    const xLo = Math.max(f.supportMinX, f.footX - tauHalfX);
    const xHi = Math.min(f.supportMaxX, f.footX + tauHalfX);
    const zLo = Math.max(f.supportMinZ, f.footZ - tauHalfZ);
    const zHi = Math.min(f.supportMaxZ, f.footZ + tauHalfZ);
    const wantX = copX[k]!;
    const wantZ = copZ[k]!;
    let nextX = xLo <= xHi ? clamp(wantX, xLo, xHi) : f.footX;
    let nextZ = zLo <= zHi ? clamp(wantZ, zLo, zHi) : f.footZ;
    const mu = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CWC_MU ?? 0.7));
    const warn = Math.max(0, Math.min(0.99, Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_GRIP_WARN ?? 0.6))));
    const minGrip = Math.max(0, Math.min(1, Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_GRIP_MIN ?? 0.45))));
    const gripUse = Math.abs(f.contactFxEst) / Math.max(1, mu * fzUse);
    let gripRaw = 1;
    if (gripUse > warn) gripRaw = Math.max(minGrip, 1 - (gripUse - warn) / Math.max(1e-6, 1 - warn));
    if (f.gripLevel === 'degraded') gripRaw = Math.min(gripRaw, 0.65);
    if (f.gripLevel === 'lost') gripRaw = 0;
    let gs = _grip.get(w);
    if (!gs) { gs = { t: w.clock, l: 1, r: 1 }; _grip.set(w, gs); }
    const dtG = Math.max(1e-4, Math.min(0.05, w.clock - gs.t));
    gs.t = w.clock;
    const tauG = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_GRIP_TAU ?? 0.12));
    const alphaG = tauG <= 1e-6 ? 1 : 1 - Math.exp(-dtG / tauG);
    const prevG = k === 0 ? gs.l : gs.r;
    const gripScale = prevG + (gripRaw - prevG) * alphaG;
    if (k === 0) gs.l = gripScale; else gs.r = gripScale;
    gripScales[k] = gripScale;
    if (gripScale < 1) {
      nextX = f.footX + (nextX - f.footX) * gripScale;
      nextZ = f.footZ + (nextZ - f.footZ) * gripScale;
    }
    if (Math.abs(nextX - wantX) > 1e-9) clippedX = true;
    if (Math.abs(nextZ - wantZ) > 1e-9) clippedZ = true;
    outX.push(nextX);
    outZ.push(nextZ);
    dbg[side] = {
      fz: +z.toFixed(1), footX: +f.footX.toFixed(4), footZ: +f.footZ.toFixed(4),
      wantX: +wantX.toFixed(4), wantZ: +wantZ.toFixed(4),
      xLo: +xLo.toFixed(4), xHi: +xHi.toFixed(4), zLo: +zLo.toFixed(4), zHi: +zHi.toFixed(4),
      copX: +nextX.toFixed(4), copZ: +nextZ.toFixed(4),
      tauAvail0: +ap.tauAvail0.toFixed(1), tauAvail2: +ap.tauAvail2.toFixed(1),
      posTau0: +ap.posTau0.toFixed(1), posTau2: +ap.posTau2.toFixed(1),
      fxEst: +f.contactFxEst.toFixed(1), gripUse: +gripUse.toFixed(3), gripScale: +gripScale.toFixed(3), gripRaw: +gripRaw.toFixed(3), gripLevel: f.gripLevel,
    };
  }

  const bothLost = gripScales[0]! <= 0.05 && gripScales[1]! <= 0.05;
  const oneLost = (gripScales[0]! <= 0.05) !== (gripScales[1]! <= 0.05);
  const stepSide: 'l' | 'r' | null = oneLost ? (gripScales[0]! <= 0.05 ? 'l' : 'r') : null;
  const feasible = target.feasible && !bothLost && !oneLost;
  const reason = !target.feasible ? 'contact' : bothLost ? 'both-grip-lost' : oneLost ? 'one-grip-lost' : 'ok';
  const totalFz = fz[0]! + fz[1]!;
  const minFz = 0.15 * totalFz;
  let fzL = fz[0]!;
  let fzR = fz[1]!;
  const riseSymFz = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_RISE_SYM_FZ ?? 1)) !== 0;
  const loadK = riseSymFz ? 0 : Math.max(0, Math.min(1, Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_GRIP_LOAD_K ?? 0.2))));
  const loadMax = Math.max(0, Math.min(0.3, Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_GRIP_LOAD_MAX_FRAC ?? 0.05))));
  if (gripScales[0] !== gripScales[1] && totalFz > 1e-6) {
    const weakL = gripScales[0]! < gripScales[1]!;
    const delta = Math.min(loadMax * totalFz, loadK * Math.abs(gripScales[0]! - gripScales[1]!) * totalFz);
    if (weakL) { fzL = Math.max(minFz, fzL - delta); fzR = totalFz - fzL; }
    else { fzR = Math.max(minFz, fzR - delta); fzL = totalFz - fzR; }
  }
  const w0 = target.wrenches[0] ?? [0, 0, 0, 0, 0, 0];
  const w1 = target.wrenches[1] ?? [0, 0, 0, 0, 0, 0];
  const next: SupportTarget = {
    ...target,
    fzL, fzR,
    copL: outX[0]!, copR: outX[1]!,
    copZL: outZ[0]!, copZR: outZ[1]!,
    wrenches: [
      [w0[0] ?? 0, fzL, w0[2] ?? 0, w0[3] ?? 0, w0[4] ?? 0, (outX[0]! - feet[0]!.footX) * fzL],
      [w1[0] ?? 0, fzR, w1[2] ?? 0, w1[3] ?? 0, w1[4] ?? 0, (outX[1]! - feet[1]!.footX) * fzR],
    ],
  };
  (globalThis as { __SQC_STAGE1_CONSTRAINT?: unknown }).__SQC_STAGE1_CONSTRAINT = {
    clippedX: clippedX ? 1 : 0, clippedZ: clippedZ ? 1 : 0, gripScale: Math.min(gripScales[0]!, gripScales[1]!), fzL: +fzL.toFixed(1), fzR: +fzR.toFixed(1), feasible: feasible ? 1 : 0, reason, stepSide, feet: dbg,
  };
  return { target: next, feasible, clippedX, clippedZ, gripScale: Math.min(gripScales[0]!, gripScales[1]!), reason, stepSide };
}
