export type LandingPhaseInput = Omit<LandingPlanInput, 'phase'>;
export type SwingPosePhaseInput = Omit<SwingPoseInput, 'phase'>;

export interface LandingPlanConfig {
  swingTime: number;
  reachTime: number;
  horizon: number;
  leadZ: number;
  minStep: number;
  maxStep: number;
  stepLength: number;
  leadMax: number;
  backMax: number;
  laneMin: number;
  laneMax: number;
  minWidth: number;
  maxWidth: number;
  landGate: number;
}

export interface LandingPlanInput {
  phase: 'swing' | 'reach';
  phaseT: number;
  reachU: number;
  comX: number;
  comY: number;
  comZ: number;
  comVX: number;
  comVZ: number;
  stanceX: number;
  stanceZ: number;
  swingKey: 'l' | 'r';
  nominalX: number;
  nominalZ: number;
  gainX: number;
  gainZ: number;
  leadX: number;
}

export interface LandingPrediction {
  x: number;
  y: number;
  z: number;
  rawX: number;
  rawZ: number;
  dcmX: number;
  dcmZ: number;
  horizon: number;
  omega: number;
  clamped: boolean;
  inRange: boolean;
  rangeConflict?: boolean;
  rangeX: [number, number];
  rangeZ: [number, number];
  stepGap: number;
  widthGap: number;
}

function planLandingTarget(inp: LandingPlanInput, c: LandingPlanConfig): LandingPrediction {
  const sideSign = inp.swingKey === 'l' ? 1 : -1;
  const rem = inp.phase === 'swing'
    ? Math.max(0, c.swingTime - inp.phaseT) + c.reachTime * c.landGate
    : Math.max(0, c.landGate - inp.reachU) * c.reachTime;
  const T = clamp(rem, 0.04, Math.max(0.05, c.horizon));
  const omega = Math.sqrt(9.81 / Math.max(0.3, inp.comY));
  const icpX = inp.comX + inp.comVX / omega;
  const icpZ = inp.comZ + inp.comVZ / omega;
  const pX = inp.stanceX;
  const pZ = inp.stanceZ;
  const decay = Math.exp(omega * T);
  const dcmX = pX + (icpX - pX) * decay;
  const dcmZ = pZ + (icpZ - pZ) * decay;
  const desDcmX = inp.nominalX + inp.leadX;
  const desDcmZ = inp.nominalZ - sideSign * c.leadZ;
  const rawX = inp.nominalX + inp.gainX * (dcmX - desDcmX);
  const rawZ = inp.nominalZ + inp.gainZ * (dcmZ - desDcmZ);
  const minX0 = inp.stanceX + c.minStep;
  const maxX0 = inp.stanceX + Math.max(c.minStep, c.maxStep);
  let minX = Math.max(minX0, inp.comX - Math.max(0, c.backMax));
  let maxX = Math.min(maxX0, inp.comX + Math.max(0.04, c.leadMax));
  // If the CoM window misses the foot-relative range, keep the nearest
  // step boundary as a fallback and report the missing intersection.
  const conflict = minX > maxX || c.maxStep < c.minStep || c.maxWidth < c.minWidth;
  if (minX > maxX) minX = maxX = maxX < minX0 ? minX0 : maxX0;
  const maxW = Math.max(c.minWidth, c.maxWidth);
  const lo = sideSign > 0 ? inp.stanceZ + c.minWidth : inp.stanceZ - maxW;
  const hi = sideSign > 0 ? inp.stanceZ + maxW : inp.stanceZ - c.minWidth;
  const targetX = clamp(rawX, minX, maxX);
  const targetZ = clamp(rawZ, lo, hi);
  const clampedX = Math.abs(targetX - rawX) > 1e-9;
  const clampedZ = Math.abs(targetZ - rawZ) > 1e-9;
  return {
    x: targetX,
    y: 0,
    z: targetZ,
    rawX,
    rawZ,
    dcmX: +dcmX.toFixed(4),
    dcmZ: +dcmZ.toFixed(4),
    horizon: +T.toFixed(3),
    omega: +omega.toFixed(3),
    clamped: clampedX || clampedZ,
    inRange: !conflict && !clampedX && !clampedZ,
    rangeConflict: conflict,
    rangeX: [minX, maxX],
    rangeZ: [lo, hi],
    stepGap: targetX - inp.stanceX,
    widthGap: Math.abs(targetZ - inp.stanceZ),
  };
}

export interface SwingPoseInput {
  phase: 'swing' | 'reach' | 'afterLanding';
  swingU: number;
  reachU: number;
  liftHip: number;
  liftKnee: number;
  hipDelay: number;
  kneeLead: number;
  kneeBoost: number;
  boostSpan: number;
  landHip: number;
  landKnee: number;
  landShin: number;
  stanceFootY?: number;
  swingFootY?: number;
  swingContact: boolean;
  landPress: number;
  footLevel: number;
}

export interface SwingPoseTarget {
  hipAdd: number;
  kneeAdd: number;
  footFlat: number;
}

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function planSwingLegPose(inp: SwingPoseInput): SwingPoseTarget {
  let hipAdd: number;
  let kneeAdd: number;
  let footFlat: number;
  if (inp.phase === 'swing') {
    const u = inp.swingU;
    const hipDelay = clamp(inp.hipDelay, 0, 0.6);
    const kneeLead = clamp(inp.kneeLead, 0.2, 1);
    const hipU = hipDelay > 0 ? smooth(clamp((u - hipDelay) / (1 - hipDelay), 0, 1)) : u;
    const kneeU = kneeLead < 1 ? smooth(clamp(u / kneeLead, 0, 1)) : u;
    hipAdd = inp.liftHip * hipU;
    kneeAdd = -inp.liftKnee * kneeU;
    const boost = Math.max(0, inp.kneeBoost);
    if (boost > 0) {
      const boostU = clamp(u / Math.max(0.05, inp.boostSpan), 0, 1);
      const bump = Math.sin(Math.PI * boostU);
      kneeAdd -= boost * bump * bump;
    }
    footFlat = -(hipAdd + kneeAdd);
  } else if (inp.phase === 'reach') {
    hipAdd = inp.liftHip + (inp.landHip - inp.liftHip) * inp.reachU;
    kneeAdd = -inp.liftKnee + (inp.landKnee + inp.liftKnee) * inp.reachU;
    if (inp.reachU > 0.5 && inp.stanceFootY !== undefined && inp.swingFootY !== undefined && !inp.swingContact) {
      const footErr = Math.max(0, inp.swingFootY - inp.stanceFootY - 0.005);
      const press = clamp(footErr / 0.06, 0, 1) * Math.abs(inp.landPress);
      hipAdd -= press;
      kneeAdd += press;
    }
    footFlat = -(hipAdd + kneeAdd);
  } else {
    hipAdd = inp.landHip;
    kneeAdd = inp.landKnee;
    footFlat = -inp.landShin;
  }
  return { hipAdd, kneeAdd, footFlat };
}

export function planSwingPhaseLanding(inp: LandingPhaseInput, c: LandingPlanConfig): LandingPrediction {
  return planLandingTarget({ ...inp, phase: 'swing' }, c);
}

export function planReachPhaseLanding(inp: LandingPhaseInput, c: LandingPlanConfig): LandingPrediction {
  return planLandingTarget({ ...inp, phase: 'reach' }, c);
}

export function planSwingPhasePose(inp: SwingPosePhaseInput): SwingPoseTarget {
  return planSwingLegPose({ ...inp, phase: 'swing' });
}

export function planReachPhasePose(inp: SwingPosePhaseInput): SwingPoseTarget {
  return planSwingLegPose({ ...inp, phase: 'reach' });
}

export function planAcceptPhasePose(inp: SwingPosePhaseInput): SwingPoseTarget {
  return planSwingLegPose({ ...inp, phase: 'afterLanding' });
}

export function planHeelOffPhasePose(inp: SwingPosePhaseInput): SwingPoseTarget {
  return planSwingLegPose({ ...inp, phase: 'afterLanding' });
}

export function planHoldPhasePose(inp: SwingPosePhaseInput): SwingPoseTarget {
  return planSwingLegPose({ ...inp, phase: 'afterLanding' });
}
