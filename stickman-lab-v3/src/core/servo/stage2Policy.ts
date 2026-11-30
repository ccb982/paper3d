import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';

export interface Stage2LegPolicy {
  hipKp: number;
  hipKd: number;
  kneeKp: number;
  kneeKd: number;
  hip2Bias: number;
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

export function stage2Policy(st: Stage2State, budget: SupportBudget | null, pelvisOmega: number): Stage2PolicyOut {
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
    const e = Math.abs(leg.hip.err);
    const v = Math.abs(leg.hip.qd);
    const kv = Math.abs(leg.knee.qd);
    const fzImb = clamp(Math.abs(st.copX - (side === 'l' ? st.copX : st.copX)) * 0, 0, 1);
    const common = pelvisOmega / Math.max(0.1, Math.abs(num('SQC_STAGE2_PELVIS_SCALE', 1))) + disturbance + fzImb;
    const hipKp = clamp(1 + hipPGain * (e / errScale + common) * reserve, 1, kMax);
    const hipKd = clamp(1 + hipDGain * (v / velScale + common) * reserve, 1, kMax);
    const kneeKp = clamp(1 + hipPGain * 0.5 * (Math.abs(leg.knee.err) / errScale + common) * reserve, 1, kMax);
    const kneeKd = clamp(1 + thighDGain * (kv / thighScale + common) * reserve, 1, kMax);
    const hip2Bias = clamp(-Math.abs(num('SQC_STAGE2_HIP2_BIAS_GAIN', 0.15)) * leg.hip.err * reserve, -Math.abs(num('SQC_STAGE2_HIP2_BIAS_CAP', 0.12)), Math.abs(num('SQC_STAGE2_HIP2_BIAS_CAP', 0.12)));
    return { hipKp, hipKd, kneeKp, kneeKd, hip2Bias };
  };
  return { l: make(st.l, 'l'), r: make(st.r, 'r'), authority: reserve };
}
