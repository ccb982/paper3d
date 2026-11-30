import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';

export interface Stage2LegPolicy {
  hipKp: number;
  hipKd: number;
  kneeKp: number;
  kneeKd: number;
  hip2Bias: number;
  knee2Bias: number;
}

export interface Stage2PolicyOut {
  l: Stage2LegPolicy;
  r: Stage2LegPolicy;
  authority: number;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function stage2Policy(st: Stage2State, budget: SupportBudget | null, pelvisOmega: number, trunkPitch = 0): Stage2PolicyOut {
  const errScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_HIP_ERR_SCALE', 0.12)));
  const velScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_HIP_VEL_SCALE', 1.2)));
  const thighScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_THIGH_VEL_SCALE', 2.0)));
  const hipPGain = Math.abs(num('SQC_STAGE2_HIP_P_GAIN', 0.45));
  const hipDGain = Math.abs(num('SQC_STAGE2_HIP_D_GAIN', 0.35));
  const thighDGain = Math.abs(num('SQC_STAGE2_THIGH_D_GAIN', 0.6));
  const kMax = Math.max(1, Math.abs(num('SQC_STAGE2_K_MAX', 1.6)));
  const staticScale = clamp(Math.abs(num('SQC_STAGE2_STATIC_SCALE', 1.0)), 0.2, 1);
  const reserve = (budget ? clamp(budget.copReserve / 0.05, 0.2, 1) : 0.5) * staticScale;
  const disturbance = clamp(st.disturbanceNorm / Math.max(0.01, Math.abs(num('SQC_STAGE2_DIST_SCALE', 0.1))), 0, 1);
  const make = (leg: typeof st.l, side: 'l' | 'r'): Stage2LegPolicy => {
    const hipErr = Math.abs(leg.hip.err);
    const hipVel = Math.abs(leg.hip.qd);
    const kneeErr = Math.abs(leg.knee.err);
    const kneeVel = Math.abs(leg.knee.qd);
    const pelvis = pelvisOmega / Math.max(0.1, Math.abs(num('SQC_STAGE2_PELVIS_SCALE', 1)));
    const trunk = Math.abs(trunkPitch) / Math.max(0.01, Math.abs(num('SQC_STAGE2_TRUNK_SCALE', 0.15)));
    const hipPosture = hipErr + pelvis + trunk;
    const kneePosture = kneeErr + kneeVel / Math.max(0.1, Math.abs(num('SQC_STAGE2_KNEE_VEL_SCALE', 2)));
    const hipKp = clamp(1 + hipPGain * (hipPosture / errScale + disturbance) * reserve, 1, kMax);
    const hipKd = clamp(1 + hipDGain * (hipVel / velScale + pelvis) * reserve, 1, kMax);
    const kneeKp = clamp(1 + Math.abs(num('SQC_STAGE2_KNEE_P_GAIN', 0.35)) * kneePosture / errScale * reserve, 1, kMax);
    const kneeKd = clamp(1 + Math.abs(num('SQC_STAGE2_KNEE_D_GAIN', 0.5)) * kneeVel / thighScale * reserve, 1, kMax);
    const trunkGain = Math.abs(num('SQC_STAGE2_HIP_TRUNK_GAIN', 0));
    const hip2Bias = clamp(-trunkGain * trunkPitch, -Math.abs(num('SQC_STAGE2_HIP2_BIAS_CAP', 0.04)), Math.abs(num('SQC_STAGE2_HIP2_BIAS_CAP', 0.04)));
    return { hipKp, hipKd, kneeKp, kneeKd, hip2Bias, knee2Bias: 0 };
  };
  return { l: make(st.l, 'l'), r: make(st.r, 'r'), authority: reserve };
}
