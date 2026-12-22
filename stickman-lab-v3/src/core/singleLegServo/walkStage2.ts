import type { World } from '../world';
import type { Stage0FootState, Stage0State } from '../servo/pipelineTypes';

export interface WalkStage2Input {
  w: World;
  st: Stage0State;
  phase: string;
  stanceSide: 'l' | 'r';
  swingSide: 'l' | 'r';
  stance: Stage0FootState;
  swing: Stage0FootState;
  xRef: number;
  zRef: number;
  plannedVX: number;
  plannedVZ?: number;
  pelvisAngles: [number, number, number];
  chestAngles: [number, number, number];
  omega: { x: number; y: number; z: number };
  weight: number;
}

export interface WalkStage2Result {
  active: boolean;
  residualX: number;
  residualZ: number;
  residualVX: number;
  residualVZ: number;
  copDX: number;
  copDZ: number;
  hipRollDelta: number;
  hipPitchDelta: number;
  trunkPitchDelta: number;
  trunkRollDelta: number;
  ankleRollDelta: number;
  anklePitchDelta: number;
  supportMargin: number;
  saturated: boolean;
}

/**
 * Walking Stage2 balance layer. It only reads measured body/contact error and
 * proposes bounded corrections into the existing command targets and Stage1 CoP demand.
 * It never reads external test disturbance events.
 */
const envNumLocal = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
export function computeWalkStage2(i: WalkStage2Input): WalkStage2Result {
  const ex = i.st.comX - i.xRef;
  const ez = i.st.comZ - i.zRef;
  const evx = i.st.comVX - i.plannedVX;
  const evz = i.st.comVZ - (i.plannedVZ ?? 0);
  const wp = Math.sqrt(9.81 / Math.max(0.55, i.st.comY));
  const margin = Math.max(0, Math.min(
    i.stance.copMarginNorm ?? 0.02,
    i.swing.contact ? (i.swing.copMarginNorm ?? 0.02) : 0.02,
  ));
  const auth = Math.max(0.35, Math.min(1, (margin - 0.002) / 0.022));
  const kx = 1.35, kdx = 0.28, kz = 1.75, kdz = 0.38;
  const rawCopX = kx * ex + kdx * evx;
  const rawCopZ = kz * ez + kdz * evz;
  const copLimit = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_WALK2_COP_LIMIT ?? 0.018));
  const copDX = Math.max(-copLimit, Math.min(copLimit, rawCopX * 0.18)) * auth;
  const copDZ = Math.max(-copLimit, Math.min(copLimit, rawCopZ * 0.18)) * auth;
  const dead = Math.max(0, envNumLocal('SQC_WALK2_POSTURE_DEADBAND', 0.070));
  const over = (v: number) => Math.sign(v) * Math.max(0, Math.abs(v) - dead);
  const pr = over(i.pelvisAngles[0]), pp = over(i.pelvisAngles[2]);
  const cp = over(i.chestAngles[2]), cr = over(i.chestAngles[0]);
  const hipRollDelta = Math.max(-0.050, Math.min(0.050, (0.45 * pr + 0.050 * i.omega.x) * auth));
  const hipPitchDelta = Math.max(-0.050, Math.min(0.050, (0.45 * pp + 0.050 * i.omega.z) * auth));
  const xiX = ex + evx / wp;
  const trunkResidual = Math.max(-0.045, Math.min(0.045,
    envNumLocal('SQC_WALK2_TRUNK_RESIDUAL_K', 0.0) * xiX * auth));
  const trunkPitchDelta = Math.max(-0.045, Math.min(0.045, (-0.40 * cp - 0.045 * i.omega.z) * auth + trunkResidual));
  const trunkRollDelta = Math.max(-0.045, Math.min(0.045, (-0.40 * cr - 0.045 * i.omega.x) * auth));
  const ankleRollDelta = Math.max(-0.035, Math.min(0.035, (-0.30 * pr - 0.030 * i.omega.x) * auth));
  const anklePitchDelta = Math.max(-0.035, Math.min(0.035, (-0.30 * pp - 0.030 * i.omega.z) * auth));
  const saturated = Math.abs(rawCopX * 0.30) > copLimit || Math.abs(rawCopZ * 0.30) > copLimit
    || Math.abs(rawCopX) > 0.062 || Math.abs(rawCopZ) > 0.062;
  const result: WalkStage2Result = {
    active: true, residualX: ex, residualZ: ez, residualVX: evx, residualVZ: evz,
    copDX, copDZ, hipRollDelta, hipPitchDelta, trunkPitchDelta, trunkRollDelta,
    ankleRollDelta, anklePitchDelta, supportMargin: margin, saturated,
  };
  (globalThis as { __SQC_WALK_STAGE2?: unknown }).__SQC_WALK_STAGE2 = {
    t: +i.w.clock.toFixed(4), phase: i.phase, stance: i.stanceSide, swing: i.swingSide,
    residual: { x: +ex.toFixed(4), z: +ez.toFixed(4), vx: +evx.toFixed(4), vz: +evz.toFixed(4) },
    delta: { copX: +copDX.toFixed(4), copZ: +copDZ.toFixed(4), hipRoll: +hipRollDelta.toFixed(4),
      hipPitch: +hipPitchDelta.toFixed(4), trunkPitch: +trunkPitchDelta.toFixed(4),
      trunkRoll: +trunkRollDelta.toFixed(4), ankleRoll: +ankleRollDelta.toFixed(4),
      anklePitch: +anklePitchDelta.toFixed(4) },
    margin: +margin.toFixed(4), auth: +auth.toFixed(3), saturated,
  };
  return result;
}
