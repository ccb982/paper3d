import type { Stage2State } from './stage2Detect';
import type { PostureState } from './stage2PostureState';
import { getStage2Baseline } from './stage2Baseline';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function hipBias(st: Stage2State, leg: Stage2State['l'], state: PostureState, world?: object): number {
  const b = getStage2Baseline(world);
  const gain = Math.abs(num('SQC_S2_HIP_BIAS_GAIN', b.hipBiasGain));
  const cap = Math.abs(num('SQC_S2_HIP_BIAS_CAP', b.hipBiasCap));
  const xK = Math.abs(num('SQC_STAGE2_HIP_XCOM_K', 0));
  const xCap = Math.abs(num('SQC_STAGE2_HIP_XCOM_CAP', 0.20));
  const xSign = num('SQC_STAGE2_HIP_XCOM_SIGN', -1) >= 0 ? 1 : -1;
  const xcomErr = st.xcomX - st.copX;
  const xcomBias = xK > 0 ? clamp(-xSign * xK * xcomErr, -xCap, xCap) : 0;
  if (state === 'hold' && xK <= 0) return 0;
  const dead = Math.abs(num('SQC_S2_POSTURE_DEAD', 0.03));
  if (Math.abs(leg.hip.err) <= dead && xK <= 0) return 0;
  const lim = xK > 0 ? cap + xCap : cap;
  return clamp(-gain * st.trunkPitch + xcomBias, -lim, lim);
}
