import type { Stage2State } from './stage2Detect';

export interface HumanLegPosture {
  hipBias: number;
  kneeBias: number;
  state: 'hold' | 'hip' | 'knee';
}

export interface HumanPostureOut {
  l: HumanLegPosture;
  r: HumanLegPosture;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function stage2HumanPosture(st: Stage2State): HumanPostureOut {
  if (num('SQC_POSTURE_LOCK', 1) !== 0) {
    const zero: HumanLegPosture = { hipBias: 0, kneeBias: 0, state: 'hold' };
    return { l: { ...zero }, r: { ...zero } };
  }
  const hipCap = Math.abs(num('SQC_HUMAN_HIP_BIAS_CAP', 0.03));
  const kneeCap = Math.abs(num('SQC_HUMAN_KNEE_BIAS_CAP', 0.02));
  const hipTrunk = Math.abs(num('SQC_HUMAN_HIP_TRUNK_GAIN', 0.08));
  const kneeErrG = Math.abs(num('SQC_HUMAN_KNEE_ERR_GAIN', 0));
  const kneeTrunkG = Math.abs(num('SQC_HUMAN_KNEE_TRUNK_GAIN', 0.04));
  const deadTrunk = Math.abs(num('SQC_HUMAN_TRUNK_DEAD', 0.02));
  const deadKnee = Math.abs(num('SQC_HUMAN_KNEE_DEAD', 0.01));
  const make = (leg: Stage2State['l']): HumanLegPosture => {
    const trunk = Math.abs(st.trunkPitch) < deadTrunk ? 0 : st.trunkPitch;
    const kneeErr = Math.abs(leg.knee.err) < deadKnee ? 0 : leg.knee.err;
    if (Math.abs(trunk) > 1e-9) {
      const sign = Math.sign(num('SQC_HUMAN_HIP_TRUNK_SIGN', 1)) || 1;
      return { hipBias: clamp(-sign * hipTrunk * trunk, -hipCap, hipCap), kneeBias: clamp(-sign * kneeTrunkG * trunk, -kneeCap, kneeCap), state: 'hip' };
    }
    if (Math.abs(kneeErr) > 1e-9) {
      return { hipBias: 0, kneeBias: clamp(kneeErrG * kneeErr, -kneeCap, kneeCap), state: 'knee' };
    }
    return { hipBias: 0, kneeBias: 0, state: 'hold' };
  };
  return { l: make(st.l), r: make(st.r) };
}
