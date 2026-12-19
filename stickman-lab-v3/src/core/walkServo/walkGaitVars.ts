import type { WalkObservation } from './walkDecision';
import type { CommittedPlan, SupportRect, TrajectorySample } from './walkPredict';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export interface PhaseGaitVars {
  phase: WalkObservation['phase'];
  stepKind: WalkObservation['stepKind'];
  footX: number;
  footY: number;
  footZ: number;
  footVX: number;
  footVY: number;
  footVZ: number;
  clearance: number;
  stepGap: number;
  widthGap: number;
  kneeFlexContactMax: number;
  hipFlexMax: number;
  comX: number;
  comZ: number;
  dcmX: number;
  dcmZ: number;
  marginX: number;
  marginZ: number;
  loadShareSwing: number;
  supportReady: boolean;
  feasible: boolean;
  reason: string;
}

export function buildPhaseGaitVars(
  obs: WalkObservation,
  phase: WalkObservation['phase'],
  sample: TrajectorySample | null,
  landingTarget: { x: number; y?: number; z: number } | null,
  committed: CommittedPlan | null,
): PhaseGaitVars {
  const groundY = obs.stanceFoot.y;
  let footX = obs.swingFoot.x;
  let footY = obs.swingFoot.y;
  let footZ = obs.swingFoot.z;
  if (phase === 'swing' || phase === 'reach') {
    if (sample && sample.swingX !== undefined && sample.swingY !== undefined && sample.swingZ !== undefined) {
      footX = sample.swingX; footY = sample.swingY; footZ = sample.swingZ;
    } else if (landingTarget) {
      footX = landingTarget.x; footZ = landingTarget.z;
    }
  } else if (phase === 'accept' || phase === 'heelOff' || phase === 'hold') {
    footX = obs.swingFoot.x; footY = obs.swingFoot.y; footZ = obs.swingFoot.z;
  }
  const clearance = Math.max(0, footY - groundY);
  const stepGap = footX - obs.stanceFoot.x;
  const widthGap = Math.abs(footZ - obs.stanceFoot.z);
  const reachEnvelope = committed?.landingRange ?? null;
  const inEnvelope = !reachEnvelope || (footX >= reachEnvelope.minX - 0.08 && footX <= reachEnvelope.maxX + 0.08
    && footZ >= reachEnvelope.minZ - 0.08 && footZ <= reachEnvelope.maxZ + 0.08);
  const supportReady = obs.xcomInside && obs.supportMarginX > -0.01 && obs.supportMarginZ > -0.01;
  const feasible = supportReady && inEnvelope;
  const reason = !supportReady ? 'support' : !inEnvelope ? 'reach-envelope' : 'ok';
  return {
    phase, stepKind: obs.stepKind,
    footX, footY, footZ,
    footVX: obs.swingFoot.vx, footVY: obs.swingFoot.vy, footVZ: obs.swingFoot.vz,
    clearance, stepGap, widthGap,
    kneeFlexContactMax: Math.abs(num('SQC_WALK_TERMINAL_KNEE_FLEX', 0.28)),
    hipFlexMax: Math.abs(num('SQC_WALK_SWING_HIP_MAX', 1.0)),
    comX: obs.comX, comZ: obs.comZ, dcmX: obs.dcmX, dcmZ: obs.dcmZ,
    marginX: obs.supportMarginX, marginZ: obs.supportMarginZ,
    loadShareSwing: obs.loadShareSwing,
    supportReady, feasible, reason,
  };
}
