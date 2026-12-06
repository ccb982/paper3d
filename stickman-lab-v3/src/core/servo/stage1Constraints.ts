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
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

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
    const nextX = xLo <= xHi ? clamp(wantX, xLo, xHi) : f.footX;
    const nextZ = zLo <= zHi ? clamp(wantZ, zLo, zHi) : f.footZ;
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
    };
  }

  const w0 = target.wrenches[0] ?? [0, 0, 0, 0, 0, 0];
  const w1 = target.wrenches[1] ?? [0, 0, 0, 0, 0, 0];
  const next: SupportTarget = {
    ...target,
    copL: outX[0]!, copR: outX[1]!,
    copZL: outZ[0]!, copZR: outZ[1]!,
    wrenches: [
      [w0[0] ?? 0, fz[0]!, w0[2] ?? 0, w0[3] ?? 0, w0[4] ?? 0, (outX[0]! - feet[0]!.footX) * fz[0]!],
      [w1[0] ?? 0, fz[1]!, w1[2] ?? 0, w1[3] ?? 0, w1[4] ?? 0, (outX[1]! - feet[1]!.footX) * fz[1]!],
    ],
  };
  (globalThis as { __SQC_STAGE1_CONSTRAINT?: unknown }).__SQC_STAGE1_CONSTRAINT = {
    clippedX: clippedX ? 1 : 0, clippedZ: clippedZ ? 1 : 0, feet: dbg,
  };
  return { target: next, feasible: target.feasible, clippedX, clippedZ };
}
