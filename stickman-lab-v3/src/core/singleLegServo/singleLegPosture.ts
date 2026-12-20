export type SingleLegSide = 'l' | 'r';

export interface SingleLegPostureTarget {
  stance: SingleLegSide;
  swing: SingleLegSide;
  stanceHipAxis0Rad: number;
  stanceKneeFlexRad: number;
  pelvisRollLimitRad: number;
  trunkRollLimitRad: number;
  trunkPitchTargetRad: number;
  swingFootTargetX: number;
  swingFootTargetZ: number;
  midlineZ: number;
  restFootY: number;
  footPositionTolerance: number;
  footTiltLimit: number;
  hipDriftLimit: number;
  swingHip2Rad: number;
  swingKnee2Rad: number;
  swingFoot2Rad: number;
  stanceHipHalfBandRad: number;
  stanceKneeHalfBandRad: number;
  spineHalfBandRad: number;
  swingMinClearance: number;
  swingMaxClearance: number;
  legalZoneHalfWidth: number;
}

export interface SingleLegPostureAssessment {
  legal: boolean;
  issues: string[];
  stanceHipErrorRad: number;
  stanceKneeErrorRad: number;
  spineErrorRad: number;
  trunkRollErrorRad: number;
  swingXErrorM: number;
  swingZErrorM: number;
  horizontalErrorM: number;
  hipDriftM: number;
  swingFootOnOwnSide: boolean;
  swingClearanceM: number;
}

const sideSign = (s: SingleLegSide): number => (s === 'l' ? 1 : -1);

export function computeSingleLegPostureTarget(input: {
  stance: SingleLegSide;
  restFootZ: number;
  restSwingX?: number;
  restSwingZ?: number;
  swingTargetX?: number;
  swingTargetZ?: number;
  trunkPitchTargetRad?: number;
  stanceHipAxis0Rad?: number;
  stanceKneeFlexRad?: number;
  restFootY?: number;
}): SingleLegPostureTarget {
  const swing: SingleLegSide = input.stance === 'l' ? 'r' : 'l';
  const swingZ = input.restSwingZ ?? -input.restFootZ;
  const halfWidth = 0.5 * Math.abs(swingZ - input.restFootZ);
  return {
    stance: input.stance,
    swing,
    stanceHipAxis0Rad: input.stanceHipAxis0Rad ?? sideSign(input.stance) * (7.5 * Math.PI / 180),
    stanceKneeFlexRad: input.stanceKneeFlexRad ?? 12 * Math.PI / 180,
    pelvisRollLimitRad: 3 * Math.PI / 180,
    trunkRollLimitRad: 6 * Math.PI / 180,
    trunkPitchTargetRad: input.trunkPitchTargetRad ?? 0,
    // 落点由双支撑原脚位定义；抬起保持期可指定前伸/靠拢的展示目标，中线仍用原双脚位置。
    swingFootTargetX: input.swingTargetX ?? input.restSwingX ?? 0,
    swingFootTargetZ: input.swingTargetZ ?? swingZ,
    midlineZ: (input.restFootZ + swingZ) * 0.5,
    restFootY: input.restFootY ?? 0.068,
    footPositionTolerance: 0.010,
    footTiltLimit: 3 * Math.PI / 180,
    hipDriftLimit: 0.025,
    swingHip2Rad: 30 * Math.PI / 180,
    swingKnee2Rad: 65 * Math.PI / 180,
    swingFoot2Rad: -17 * Math.PI / 180,
    stanceHipHalfBandRad: 10 * Math.PI / 180,
    stanceKneeHalfBandRad: 10 * Math.PI / 180,
    spineHalfBandRad: 6 * Math.PI / 180,
    swingMinClearance: 0.02,
    swingMaxClearance: 0.15,
    legalZoneHalfWidth: halfWidth,
  };
}

export function assessSingleLegPosture(input: {
  target: SingleLegPostureTarget;
  stanceHipAxis0Rad: number;
  stanceKneeAxis2Rad?: number;
  spineAxis0Rad?: number;
  trunkRollRad: number;
  swingFootZ: number;
  swingFootX?: number;
  swingFootTilt?: number;
  swingYawError?: number;
  pelvisRollRad?: number;
  pelvisPitchRad?: number;
  trunkPitchRad?: number;
  hipDriftM?: number;
  stanceContact?: boolean;
  stanceLoadRatio?: number;
  stanceTilt?: number;
  swingContact?: boolean;
  landingReachError?: number;
  swingFootY: number;
  restFootY?: number;
}): SingleLegPostureAssessment {
  const t = input.target;
  const swingSign = sideSign(t.swing);
  const restY = input.restFootY ?? t.restFootY;
  const clearance = input.swingFootY - restY;
  const swingOnOwnSide = (input.swingFootZ - t.midlineZ) * swingSign > 0;
  const issues: string[] = [];
  const stanceHipError = input.stanceHipAxis0Rad - t.stanceHipAxis0Rad;
  const stanceKneeError = (input.stanceKneeAxis2Rad ?? -t.stanceKneeFlexRad) - (-t.stanceKneeFlexRad);
  const spineError = input.spineAxis0Rad ?? 0;
  const trunkRollError = Math.abs(input.trunkRollRad);
  const swingXError = t.swingFootTargetX - (input.swingFootX ?? t.swingFootTargetX);
  const swingZError = t.swingFootTargetZ - input.swingFootZ;
  const horizontalErrorM = Math.hypot(swingXError, swingZError);
  const hipDriftM = input.hipDriftM ?? 0;
  if (![stanceHipError, stanceKneeError, spineError, trunkRollError, horizontalErrorM, clearance, hipDriftM,
    input.pelvisRollRad ?? 0, input.pelvisPitchRad ?? 0, input.trunkPitchRad ?? 0, input.stanceLoadRatio ?? 0,
    input.swingFootTilt ?? 0, input.stanceTilt ?? 0, input.swingYawError ?? 0, input.landingReachError ?? 0,
  ].every(Number.isFinite)) issues.push('invalid-sample');
  if (input.stanceContact === false || (input.stanceLoadRatio ?? 1) < 0.8) issues.push('stance-unloaded');
  if (input.swingContact) issues.push('swing-contact');
  if ((input.stanceTilt ?? 0) > 6 * Math.PI / 180) issues.push('stance-tilted');
  if ((input.swingFootTilt ?? 0) > t.footTiltLimit) issues.push('swing-tilted');
  if (Math.abs(input.swingYawError ?? 0) > 6 * Math.PI / 180) issues.push('swing-yaw');
  if (Math.abs(input.pelvisRollRad ?? 0) > t.pelvisRollLimitRad) issues.push('pelvis-roll');
  if (Math.abs(input.pelvisPitchRad ?? 0) > t.pelvisRollLimitRad) issues.push('pelvis-pitch');
  if (Math.abs((input.trunkPitchRad ?? 0) - t.trunkPitchTargetRad) > t.spineHalfBandRad) issues.push('trunk-pitch');
  if (hipDriftM > t.hipDriftLimit) issues.push('hip-drift');
  if ((input.landingReachError ?? 0) > 0.006) issues.push('landing-out-of-reach');
  if (Math.abs(stanceHipError) > t.stanceHipHalfBandRad) issues.push('stance-hip-off-target');
  if (Math.abs(stanceKneeError) > t.stanceKneeHalfBandRad) issues.push('stance-knee-off-band');
  if (Math.abs(spineError) > t.spineHalfBandRad) issues.push('spine-off-band');
  if (trunkRollError > t.trunkRollLimitRad) issues.push('trunk-roll');
  if (!swingOnOwnSide) issues.push('swing-cross-midline');
  if (horizontalErrorM > t.footPositionTolerance) issues.push('swing-outside-legal-zone');
  if (clearance < t.swingMinClearance) issues.push('swing-too-low');
  if (clearance > t.swingMaxClearance) issues.push('swing-too-high');
  return {
    legal: issues.length === 0,
    issues,
    stanceHipErrorRad: stanceHipError,
    stanceKneeErrorRad: stanceKneeError,
    spineErrorRad: spineError,
    trunkRollErrorRad: trunkRollError,
    swingXErrorM: swingXError,
    swingZErrorM: swingZError,
    horizontalErrorM,
    hipDriftM,
    swingFootOnOwnSide: swingOnOwnSide,
    swingClearanceM: clearance,
  };
}
