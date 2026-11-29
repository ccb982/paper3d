import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';

export interface HipPolicyLeg {
  kp: number;
  kd: number;
  authority: number;
  hip2Bias: number;
  loadBias: number;
  copBias: number;
}

export interface HipPolicyResult {
  l: HipPolicyLeg;
  r: HipPolicyLeg;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function hipPolicy(st: Stage2State, budget: SupportBudget | null, fzL: number, fzR: number): HipPolicyResult {
  const errScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_HIP_ERR_SCALE', 0.12)));
  const velScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_HIP_VEL_SCALE', 1.2)));
  const kpGain = Math.abs(num('SQC_STAGE2_HIP_POLICY_P', 0.5));
  const kdGain = Math.abs(num('SQC_STAGE2_HIP_POLICY_D', 0.4));
  const kMax = Math.max(1, Math.abs(num('SQC_STAGE2_HIP_POLICY_MAX', 1.6)));
  const loadSum = Math.max(1, fzL + fzR);
  const imbalance = Math.abs(fzL - fzR) / loadSum;
  const reserve = budget ? clamp(budget.copReserve / 0.05, 0.2, 1) : 0.5;
  const make = (leg: typeof st.l): HipPolicyLeg => {
    const e = Math.abs(leg.hip.err);
    const v = Math.abs(leg.hip.qd);
    const kp = clamp(1 + kpGain * (e / errScale + imbalance) * reserve, 1, kMax);
    const kd = clamp(1 + kdGain * (v / velScale + imbalance) * reserve, 1, kMax);
    const biasGain = Math.abs(num('SQC_STAGE2_HIP2_BIAS_GAIN', 0.15));
    const biasCap = Math.abs(num('SQC_STAGE2_HIP2_BIAS_CAP', 0.12));
    const hip2Bias = clamp(-biasGain * (leg.hip.err + 0.02) * reserve, -biasCap, biasCap);
    const loadBias = clamp(imbalance * Math.abs(num('SQC_STAGE2_LOAD_BIAS_GAIN', 0.2)) * reserve, -0.2, 0.2);
    return { kp, kd, authority: reserve, hip2Bias, loadBias, copBias: loadBias * 0.05 };
  };
  return { l: make(st.l), r: make(st.r) };
}
