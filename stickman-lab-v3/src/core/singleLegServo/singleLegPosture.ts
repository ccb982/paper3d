export type SingleLegSide = 'l' | 'r';

export interface SingleLegPostureTarget {
  stance: SingleLegSide;
  swing: SingleLegSide;
  stanceHipAxis0Rad: number;
  stanceKneeFlexRad: number;
  pelvisRollLimitRad: number;
  trunkRollLimitRad: number;
  swingFootTargetZ: number;
  swingHip2Rad: number;
  swingKnee2Rad: number;
  swingFoot2Rad: number;
  swingMinClearance: number;
  swingMaxClearance: number;
  legalZoneHalfWidth: number;
}

export interface SingleLegPostureAssessment {
  legal: boolean;
  issues: string[];
  stanceHipErrorRad: number;
  trunkRollErrorRad: number;
  swingZErrorM: number;
  swingFootOnOwnSide: boolean;
  swingClearanceM: number;
}

const sideSign = (s: SingleLegSide): number => (s === 'l' ? 1 : -1);

export function computeSingleLegPostureTarget(input: {
  stance: SingleLegSide;
  restFootZ: number;
  restFootY?: number;
}): SingleLegPostureTarget {
  const swing: SingleLegSide = input.stance === 'l' ? 'r' : 'l';
  const halfWidth = Math.max(0.06, Math.abs(input.restFootZ));
  return {
    stance: input.stance,
    swing,
    stanceHipAxis0Rad: sideSign(input.stance) * (7.5 * Math.PI / 180),
    stanceKneeFlexRad: 12 * Math.PI / 180,
    pelvisRollLimitRad: 3 * Math.PI / 180,
    trunkRollLimitRad: 6 * Math.PI / 180,
    swingFootTargetZ: sideSign(swing) * halfWidth * 0.80,
    swingHip2Rad: 30 * Math.PI / 180,
    swingKnee2Rad: 65 * Math.PI / 180,
    swingFoot2Rad: -17 * Math.PI / 180,
    swingMinClearance: 0.02,
    swingMaxClearance: 0.15,
    legalZoneHalfWidth: halfWidth,
  };
}

export function assessSingleLegPosture(input: {
  target: SingleLegPostureTarget;
  stanceHipAxis0Rad: number;
  trunkRollRad: number;
  swingFootZ: number;
  swingFootY: number;
  restFootY?: number;
}): SingleLegPostureAssessment {
  const t = input.target;
  const swingSign = sideSign(t.swing);
  const restY = input.restFootY ?? 0.068;
  const clearance = input.swingFootY - restY;
  const swingOnOwnSide = input.swingFootZ * swingSign > -0.01;
  const issues: string[] = [];
  const stanceHipError = input.stanceHipAxis0Rad - t.stanceHipAxis0Rad;
  const trunkRollError = Math.abs(input.trunkRollRad);
  const swingZError = t.swingFootTargetZ - input.swingFootZ;
  if (Math.abs(stanceHipError) > 10 * Math.PI / 180) issues.push('stance-hip-off-target');
  if (trunkRollError > t.trunkRollLimitRad) issues.push('trunk-roll');
  if (!swingOnOwnSide) issues.push('swing-cross-midline');
  if (Math.abs(swingZError) > 0.06) issues.push('swing-outside-legal-zone');
  if (clearance < t.swingMinClearance) issues.push('swing-too-low');
  if (clearance > t.swingMaxClearance) issues.push('swing-too-high');
  return {
    legal: issues.length === 0,
    issues,
    stanceHipErrorRad: stanceHipError,
    trunkRollErrorRad: trunkRollError,
    swingZErrorM: swingZError,
    swingFootOnOwnSide: swingOnOwnSide,
    swingClearanceM: clearance,
  };
}
