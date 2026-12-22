import type { World } from '../world';
import type { Stage0State } from '../servo/pipelineTypes';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';
import { getStandRightingAnkle } from './standRighting';

export type StandSupportMode = 'both' | 'l' | 'r' | 'none';

export interface StandStage1Output {
  tau: Float64Array;
  support: StandSupportMode;
  fzL: number;
  fzR: number;
  fzTotal: number;
  copX: number;
  copZ: number;
  footCopX: [number, number];
  footCopZ: [number, number];
  feasible: boolean;
  reason: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const footRange = (
  f: Stage0State['feet'][number],
): { minX: number; maxX: number; minZ: number; maxZ: number } => {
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
};

/**
 * Stage1 for standing: allocates gravity + contact wrench to the stance feet
 * and converts each desired foot wrench to leg joint torques. No writer here;
 * the single FinalPD/Executor output consumes these torques as feedforward.
 */
export interface StandStage1SupportTarget {
  copX?: number;
  copZ?: number;
  fz?: number;
}

export function solveStandStage1(w: World, st: Stage0State, _dt: number, supportTarget?: StandStage1SupportTarget): StandStage1Output {
  const n = w.body.dofs.length;
  const tau = new Float64Array(n);
  const body = w.body;
  const mg = Math.max(1, w.sk.massTotal * 9.81);
  const feet = st.feet;
  const activeL = !!feet[0]?.contact && feet[0].state !== 'airborne';
  const activeR = !!feet[1]?.contact && feet[1].state !== 'airborne';
  const support: StandSupportMode = activeL && activeR ? 'both' : activeL ? 'l' : activeR ? 'r' : 'none';

  // Static gravity compensation for the whole body; leg sagittal axes are
  // overwritten below by the contact-wrench leg ID so they carry upper-body
  // weight instead of only their own subtree.
  body.gravityComp(tau, -9.81);

  if (!activeL && !activeR) {
    return {
      tau,
      support,
      fzL: 0,
      fzR: 0,
      fzTotal: 0,
      copX: st.comX,
      copZ: st.comZ,
      footCopX: [feet[0]?.footX ?? 0, feet[1]?.footX ?? 0],
      footCopZ: [feet[0]?.footZ ?? 0, feet[1]?.footZ ?? 0],
      feasible: false,
      reason: 'no-contact',
    };
  }

  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const dcmX = st.comX + (Number(st.comVX) || 0) / omega;
  const dcmZ = st.comZ + (Number(st.comVZ) || 0) / omega;

  const rL = footRange(feet[0]);
  const rR = footRange(feet[1]);
  const activeRanges = [
    ...(activeL ? [rL] : []),
    ...(activeR ? [rR] : []),
  ];
  const minX = Math.min(...activeRanges.map((r) => r.minX));
  const maxX = Math.max(...activeRanges.map((r) => r.maxX));
  const minZ = Math.min(...activeRanges.map((r) => r.minZ));
  const maxZ = Math.max(...activeRanges.map((r) => r.maxZ));
  const mX = Math.min(0.015, Math.max(0, (maxX - minX) * 0.15));
  const mZ = Math.min(0.015, Math.max(0, (maxZ - minZ) * 0.15));
  const refX = activeL && activeR ? 0.5 * (feet[0].footX + feet[1].footX) : activeL ? feet[0].footX : feet[1].footX;
  const refZ = activeL && activeR ? 0.5 * (feet[0].footZ + feet[1].footZ) : activeL ? feet[0].footZ : feet[1].footZ;
  const kPos = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_COM_KP ?? 0.5));
  let copX = clamp(dcmX + kPos * (st.comX - refX), minX + mX, maxX - mX);
  let copZ = clamp(dcmZ + kPos * (st.comZ - refZ), minZ + mZ, maxZ - mZ);
  const ra = getStandRightingAnkle(w);
  if (ra) {
    const envR = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const alignMul = ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_MUL ?? 2.0)) : 1;
    const kR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KP ?? 1.4)) * alignMul;
    const dR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KD ?? 0.25)) * alignMul;
    const capR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_CAP ?? 0.08)) * (ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_CAP_MUL ?? 1.35)) : 1);
    const bx = clamp(ra.rec * (kR * ra.ex + dR * (Number(st.comVX) || 0)), -capR, capR);
    const bz = clamp(ra.rec * (kR * ra.ez + dR * (Number(st.comVZ) || 0)), -capR, capR);
    copX = clamp(copX + bx, minX + mX, maxX - mX);
    copZ = clamp(copZ + bz, minZ + mZ, maxZ - mZ);
  }

  // Righting/align: closed-loop lateral CoP from measured foot load & CoP, so the ankles
  // actually realize the requested lateral correction instead of trusting target fz shares.
  const envLat = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const latCoef = Math.max(0, Number(envLat.SQC_STAND_V2_LAT_COP_COEF ?? 0.8));
  const latMax = Math.max(0, Number(envLat.SQC_STAND_V2_LAT_COP_MAX ?? 0.03));
  let latShift = 0;
  if (ra) {
    const faL = activeL && feet[0]?.copValid ? Math.max(0, Number(feet[0].fz) || 0) : 0;
    const faR = activeR && feet[1]?.copValid ? Math.max(0, Number(feet[1].fz) || 0) : 0;
    if (faL + faR > 1) {
      const actualCopZ = (faL * feet[0].copZ + faR * feet[1].copZ) / (faL + faR);
      latShift = clamp(copZ - actualCopZ, -latMax, latMax);
    }
  }

  if (supportTarget && Number.isFinite(supportTarget.copX)) copX = clamp(supportTarget.copX!, minX + mX, maxX - mX);
  if (supportTarget && Number.isFinite(supportTarget.copZ)) copZ = clamp(supportTarget.copZ!, minZ + mZ, maxZ - mZ);

  let fzL = 0;
  let fzR = 0;
  let footCopX: [number, number] = [feet[0]?.footX ?? 0, feet[1]?.footX ?? 0];
  let footCopZ: [number, number] = [feet[0]?.footZ ?? 0, feet[1]?.footZ ?? 0];

  const floorFrac = clamp(Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_FOOT_FLOOR_FRAC ?? 0.20)), 0, 0.45);
  if (activeL && activeR) {
    const zL = feet[0].footZ;
    const zR = feet[1].footZ;
    const dz = zR - zL;
    const minShare = clamp(floorFrac, 0.05, 0.45);
    const dx = feet[1].footX - feet[0].footX;
    const span2 = dx * dx + dz * dz;
    let shareL = 0.5;
    if (span2 > 0.03 * 0.03) {
      const t = clamp(((copX - feet[0].footX) * dx + (copZ - feet[0].footZ) * dz) / span2, 0, 1);
      shareL = clamp(1 - t, minShare, 1 - minShare);
    }
    fzL = mg * shareL;
    fzR = mg - fzL;
    const lx = clamp(copX, rL.minX + mX, rL.maxX - mX);
    const rx = clamp(copX, rR.minX + mX, rR.maxX - mX);
    const lz = clamp(copZ, rL.minZ + mZ, rL.maxZ - mZ);
    const rz = clamp(copZ, rR.minZ + mZ, rR.maxZ - mZ);
    footCopX = [lx, rx];
    footCopZ = [lz, rz];
  } else if (activeL) {
    fzL = supportTarget && Number.isFinite(supportTarget.fz) ? clamp(supportTarget.fz!, 0.4 * mg, 1.6 * mg) : mg;
    footCopX = [clamp(copX, rL.minX + mX, rL.maxX - mX), feet[1]?.footX ?? 0];
    footCopZ = [clamp(copZ, rL.minZ + mZ, rL.maxZ - mZ), feet[1]?.footZ ?? 0];
  } else {
    fzR = supportTarget && Number.isFinite(supportTarget.fz) ? clamp(supportTarget.fz!, 0.4 * mg, 1.6 * mg) : mg;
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
    const legIdOn = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_LEG_ID ?? '1') !== '0';
    const legIdSign = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_LEG_ID_SIGN ?? 1) < 0 ? -1 : 1;
    if (!legIdOn) return;
    const set = (name: string, v: number): void => {
      const i = body.dofByName(name, 2);
      if (i >= 0 && Number.isFinite(v)) tau[i] = v * legIdSign;
    };
    set(`hip_${side}`, id.hip);
    set(`knee_${side}`, id.knee);
    const ankleCopOn = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_ANKLE_COP ?? '1') !== '0';
    if (ankleCopOn) {
      const fj2 = body.dofByName(`foot_${side}`, 2);
      const fj0 = body.dofByName(`foot_${side}`, 0);
      if (fj2 >= 0) {
        const ax = body.dofs[fj2]!.anchorWorld[0]!;
        const dx = clamp(copFootX - ax, -0.05, 0.14);
        tau[fj2] = -fz * dx;
      }
      if (fj0 >= 0) {
        const fzA = Math.max(0, Number(foot.fz) || 0);
        if (ra && fzA > 5 && foot.copValid) {
          const margin = 0.004;
          const lo = foot.supportMinZ + margin - foot.copZ;
          const hi = foot.supportMaxZ - margin - foot.copZ;
          if (hi > lo) {
            const dz = clamp(latShift, lo, hi);
            tau[fj0] = latCoef * fzA * dz;
          }
        } else {
          const az = body.dofs[fj0]!.anchorWorld[2]!;
          const dz = clamp(copFootZ - az, -0.02, 0.02);
          tau[fj0] = 0.6 * fz * dz;
        }
      }
    } else {
      set(`foot_${side}`, id.ankle);
    }
    if (!id.feasible) { feasible = false; reason = `leg-infeasible-${side}`; }
  };
  if (activeL) applyLeg('l', fzL, footCopX[0], footCopZ[0]);
  if (activeR) applyLeg('r', fzR, footCopX[1], footCopZ[1]);

  const out: StandStage1Output = {
    tau,
    support,
    fzL,
    fzR,
    fzTotal: fzL + fzR,
    copX,
    copZ,
    footCopX,
    footCopZ,
    feasible,
    reason,
  };
  (globalThis as { __SQC_STAND_STAGE1?: unknown }).__SQC_STAND_STAGE1 = {
    t: +w.clock.toFixed(3),
    support,
    fzL: +fzL.toFixed(1),
    fzR: +fzR.toFixed(1),
    fzTotal: +(fzL + fzR).toFixed(1),
    copX: +copX.toFixed(4),
    copZ: +copZ.toFixed(4),
    footCopX: footCopX.map((v) => +v.toFixed(4)),
    footCopZ: footCopZ.map((v) => +v.toFixed(4)),
    feasible,
    reason,
    tauDbg: {
      hipL: +(tau[body.dofByName('hip_l', 2)] ?? 0).toFixed(1),
      kneeL: +(tau[body.dofByName('knee_l', 2)] ?? 0).toFixed(1),
      footL: +(tau[body.dofByName('foot_l', 2)] ?? 0).toFixed(1),
      hipR: +(tau[body.dofByName('hip_r', 2)] ?? 0).toFixed(1),
      kneeR: +(tau[body.dofByName('knee_r', 2)] ?? 0).toFixed(1),
      footR: +(tau[body.dofByName('foot_r', 2)] ?? 0).toFixed(1),
    },
    com: [+st.comX.toFixed(4), +st.comY.toFixed(4), +st.comZ.toFixed(4)],
    comV: [+st.comVX.toFixed(3), +st.comVY.toFixed(3), +st.comVZ.toFixed(3)],
    ref: [+refX.toFixed(4), +refZ.toFixed(4)],
  };
  return out;
}
