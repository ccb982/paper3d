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
  rangeX: [number, number];
  rangeZ: [number, number];
  stepGap: number;
  widthGap: number;
}

function planLandingTarget(inp: LandingPlanInput, c: LandingPlanConfig): LandingPrediction {
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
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
  const maxX0 = inp.stanceX + c.maxStep;
  let minX = Math.max(minX0, inp.comX - Math.max(0, c.backMax));
  let maxX = Math.min(maxX0, inp.comX + Math.max(0.04, c.leadMax));
  if (minX > maxX) {
    const cX = clamp(inp.stanceX + c.stepLength, minX0, maxX0);
    minX = Math.min(cX, Math.max(inp.comX - Math.max(0, c.backMax), minX0));
    maxX = Math.max(minX, Math.min(inp.comX + Math.max(0.04, c.leadMax), maxX0));
    if (minX > maxX) minX = maxX = inp.comX + 0.5 * (Math.max(0.04, c.leadMax) - Math.max(0, c.backMax));
  }
  const laneLo = sideSign > 0 ? c.laneMin : -c.laneMax;
  const laneHi = sideSign > 0 ? c.laneMax : -c.laneMin;
  const maxW = Math.max(c.minWidth + 0.02, c.maxWidth);
  const gapLo = sideSign > 0 ? inp.stanceZ + c.minWidth : inp.stanceZ - maxW;
  const gapHi = sideSign > 0 ? inp.stanceZ + maxW : inp.stanceZ - c.minWidth;
  let lo = Math.max(laneLo, gapLo);
  let hi = Math.min(laneHi, gapHi);
  if (lo > hi) {
    if (sideSign > 0) { lo = inp.stanceZ + c.minWidth; hi = Math.max(lo, lo); }
    else { hi = inp.stanceZ - c.minWidth; lo = Math.min(hi, hi); }
  }
  const targetX = clamp(rawX, minX, maxX);
  const targetZ = clamp(rawZ, lo, hi);
  const clampedX = Math.abs(targetX - rawX) > 1e-9;
  const clampedZ = Math.abs(targetZ - rawZ) > 1e-9;
  return {
    x: +targetX.toFixed(4),
    y: 0,
    z: +targetZ.toFixed(4),
    rawX: +rawX.toFixed(4),
    rawZ: +rawZ.toFixed(4),
    dcmX: +dcmX.toFixed(4),
    dcmZ: +dcmZ.toFixed(4),
    horizon: +T.toFixed(3),
    omega: +omega.toFixed(3),
    clamped: clampedX || clampedZ,
    inRange: !clampedX && !clampedZ,
    rangeX: [+minX.toFixed(4), +maxX.toFixed(4)],
    rangeZ: [+lo.toFixed(4), +hi.toFixed(4)],
    stepGap: +(targetX - inp.stanceX).toFixed(4),
    widthGap: +Math.abs(targetZ - inp.stanceZ).toFixed(4),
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
