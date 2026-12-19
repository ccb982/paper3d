import type { WalkObservation } from './walkDecision';
import type { PhaseGaitVars } from './walkGaitVars';
import { swingLegIK } from './walkFootIK';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export interface PhaseBodySolution {
  phase: WalkObservation['phase'];
  swingFoot: { x: number; y: number; z: number; hipAdd: number; kneeAdd: number; footFlat: number };
  stance: { kneeFlex: number; stepDemand: number };
  support: {
    targetX: number; targetZ: number; copX: number; copZ: number;
    marginX: number; marginZ: number; feasible: boolean; reason: string;
  };
  feasible: boolean;
  reason: string;
}

export function solvePhaseBody(
  obs: WalkObservation,
  vars: PhaseGaitVars,
  phase: WalkObservation['phase'],
  hipX: number,
  hipY: number,
): PhaseBodySolution {
  const stepDemand = clamp((Math.abs(vars.stepGap) - 0.12) / 0.20, 0, 1);
  const supportOk = vars.supportReady && vars.marginX > -0.01 && vars.marginZ > -0.01;
  const scale = supportOk ? 1 : 0.5;
  const targetX = obs.swingFoot.x + (vars.footX - obs.swingFoot.x) * scale;
  const targetY = obs.swingFoot.y + (vars.footY - obs.swingFoot.y) * scale;
  const targetZ = obs.swingFoot.z + (vars.footZ - obs.swingFoot.z) * scale;
  const baseKnee = phase === 'reach' ? 0.22 + 0.08 : 0.22;
  const stanceKneeFlex = clamp(baseKnee + 0.30 * stepDemand, 0.08, 0.78);
  let hipAdd = 0, kneeAdd = 0, footFlat = 0;
  if (Number.isFinite(hipX) && Number.isFinite(hipY) && (phase === 'swing' || phase === 'reach')) {
    const ik = swingLegIK(targetX - hipX, hipY - targetY);
    const maxFlex = phase === 'reach' ? vars.kneeFlexContactMax : 1.7;
    const flex = clamp(-ik.knee, 0.02, Math.max(0.02, maxFlex));
    kneeAdd = -flex;
    hipAdd = clamp(ik.hip, -0.3, vars.hipFlexMax);
    footFlat = -(hipAdd + kneeAdd);
  }
  const supportX = obs.stanceFoot.x;
  const supportZ = obs.stanceFoot.z;
  const marginX = Math.min(obs.dcmX - obs.stanceFoot.supportMinX, obs.stanceFoot.supportMaxX - obs.dcmX);
  const marginZ = Math.min(obs.dcmZ - obs.stanceFoot.supportMinZ, obs.stanceFoot.supportMaxZ - obs.dcmZ);
  const kCop = 0.7;
  const copX = clamp(obs.dcmX - kCop * (supportX - obs.dcmX), obs.stanceFoot.supportMinX + 0.01, obs.stanceFoot.supportMaxX - 0.01);
  const copZ = clamp(obs.dcmZ - kCop * (supportZ - obs.dcmZ), obs.stanceFoot.supportMinZ + 0.01, obs.stanceFoot.supportMaxZ - 0.01);
  const feasible = supportOk && (! (phase === 'reach') || Math.abs(targetX - obs.stanceFoot.x) <= 0.45);
  return {
    phase,
    swingFoot: { x: targetX, y: targetY, z: targetZ, hipAdd, kneeAdd, footFlat },
    stance: { kneeFlex: stanceKneeFlex, stepDemand },
    support: { targetX: supportX, targetZ: supportZ, copX, copZ, marginX, marginZ, feasible: supportOk, reason: supportOk ? 'ok' : !vars.supportReady ? 'support-not-ready' : 'margin' },
    feasible,
    reason: feasible ? 'ok' : !supportOk ? 'support-not-ready' : 'reach-limit',
  };
}
