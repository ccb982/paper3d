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
}

export interface WalkStage1Output extends StandStage1Output {
  activeL: boolean;
  activeR: boolean;
  frontShare?: number;
}

function footRange(
  f: Stage0State['feet'][number],
): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Number(f.supportMinX);
  let maxX = Number(f.supportMaxX);
  let minZ = Number(f.supportMinZ);
  let maxZ = Number(f.supportMaxZ);
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX - minX < 0.02) {
    const hx = Math.max(0.02, Math.abs(Number(f.halfX) || 0.08));
    minX = f.footX - hx;
    maxX = f.footX + hx;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ) || maxZ - minZ < 0.02) {
    const hz = Math.max(0.02, Math.abs(Number(f.halfZ) || 0.04));
    minZ = f.footZ - hz;
    maxZ = f.footZ + hz;
  }
  return { minX, maxX, minZ, maxZ };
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
    return {
      tau, support, fzL: 0, fzR: 0, fzTotal: 0, copX: st.comX, copZ: st.comZ,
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

  let copX = clamp(dcmX + kPos * (st.comX - refX), minX + mX, maxX - mX);
  let copZ = clamp(dcmZ + kPos * (st.comZ - refZ), minZ + mZ, maxZ - mZ);
  if (opt.copX !== undefined && Number.isFinite(opt.copX)) copX = clamp(opt.copX, minX + mX, maxX - mX);
  if (opt.copZ !== undefined && Number.isFinite(opt.copZ)) copZ = clamp(opt.copZ, minZ + mZ, maxZ - mZ);

  const ra = getStandRightingAnkle(w);
  if (ra) {
    const envR = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const alignMul = ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_MUL ?? 2.0)) : 1;
    const kR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KP ?? 1.4)) * alignMul;
    const dR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KD ?? 0.25)) * alignMul;
    const capR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_CAP ?? 0.08)) * (ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_CAP_MUL ?? 1.35)) : 1);
    copX = clamp(copX + clamp(ra.rec * (kR * ra.ex + dR * (Number(st.comVX) || 0)), -capR, capR), minX + mX, maxX - mX);
    copZ = clamp(copZ + clamp(ra.rec * (kR * ra.ez + dR * (Number(st.comVZ) || 0)), -capR, capR), minZ + mZ, maxZ - mZ);
  }

  let fzL = 0;
  let fzR = 0;
  let footCopX: [number, number] = [feet[0]?.footX ?? 0, feet[1]?.footX ?? 0];
  let footCopZ: [number, number] = [feet[0]?.footZ ?? 0, feet[1]?.footZ ?? 0];
  let frontShare: number | undefined;
  if (activeL && activeR) {
    const cxL = feet[0].footX;
    const czL = feet[0].footZ;
    const cxR = feet[1].footX;
    const czR = feet[1].footZ;
    const dx = cxR - cxL;
    const dz = czR - czL;
    const den = dx * dx + dz * dz;
    const t = den > 1e-6 ? clamp(((copX - cxL) * dx + (copZ - czL) * dz) / den, 0, 1) : 0.5;
    const floorFrac = clamp(Math.abs(num('SQC_WALK_S1_FLOOR_FRAC', 0.08)), 0, 0.45);
    const shareL = clamp(1 - t, floorFrac, 1 - floorFrac);
    fzL = mg * shareL;
    fzR = mg - fzL;
    frontShare = shareL;
    footCopX = [
      clamp(copX, rL.minX + mX, rL.maxX - mX),
      clamp(copX, rR.minX + mX, rR.maxX - mX),
    ];
    footCopZ = [
      clamp(copZ, rL.minZ + mZ, rL.maxZ - mZ),
      clamp(copZ, rR.minZ + mZ, rR.maxZ - mZ),
    ];
  } else if (activeL) {
    fzL = mg;
    footCopX = [clamp(copX, rL.minX + mX, rL.maxX - mX), feet[1]?.footX ?? 0];
    footCopZ = [clamp(copZ, rL.minZ + mZ, rL.maxZ - mZ), feet[1]?.footZ ?? 0];
  } else {
    fzR = mg;
    footCopX = [feet[0]?.footX ?? 0, clamp(copX, rR.minX + mX, rR.maxX - mX)];
    footCopZ = [feet[0]?.footZ ?? 0, clamp(copZ, rR.minZ + mZ, rR.maxZ - mZ)];
  }

  let feasible = true;
  let reason = 'ok';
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
    if (!id.feasible) { feasible = false; reason = `leg-infeasible-${side}`; }
  };
  if (activeL) applyLeg('l', fzL, footCopX[0], footCopZ[0]);
  if (activeR) applyLeg('r', fzR, footCopX[1], footCopZ[1]);

  return {
    tau, support, fzL, fzR, fzTotal: fzL + fzR, copX, copZ, footCopX, footCopZ, feasible, reason,
    activeL, activeR, frontShare,
  };
}
