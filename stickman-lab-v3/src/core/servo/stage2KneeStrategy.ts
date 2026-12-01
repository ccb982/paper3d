import type { Stage2State } from './stage2Detect';
import type { PostureState } from './stage2PostureState';
import { getStage2Baseline } from './stage2Baseline';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function kneeBias(st: Stage2State, leg: Stage2State['l'], state: PostureState, world?: object): number {
  if (state === 'hold') return 0;
  const dead = Math.abs(num('SQC_S2_POSTURE_DEAD', 0.03));
  if (Math.abs(leg.knee.err) <= dead) return 0;
  const b = getStage2Baseline(world);
  const gain = Math.abs(num('SQC_S2_KNEE_BIAS_GAIN', b.kneeBiasGain));
  const cap = Math.abs(num('SQC_S2_KNEE_BIAS_CAP', b.kneeBiasCap));
  return clamp(-gain * st.trunkPitch, -cap, cap);
}
