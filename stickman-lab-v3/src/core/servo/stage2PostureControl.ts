import type { Stage2State } from './stage2Detect';

export interface PostureLegCmd {
  authority: number;
  hipKpScale: number;
  hipKdScale: number;
  kneeKpScale: number;
  kneeKdScale: number;
  state: 'hold' | 'recover';
}

export interface PostureCmd {
  l: PostureLegCmd;
  r: PostureLegCmd;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function stage2PostureControl(st: Stage2State): PostureCmd {
  if (num('SQC_POSTURE_LOCK', 1) !== 0) {
    const one: PostureLegCmd = { authority: 0, hipKpScale: 1, hipKdScale: 1, kneeKpScale: 1, kneeKdScale: 1, state: 'hold' };
    return { l: { ...one }, r: { ...one } };
  }
  const hipDead = Math.abs(num('SQC_POSTURE_HIP_DEAD', 0.02));
  const kneeDead = Math.abs(num('SQC_POSTURE_KNEE_DEAD', 0.01));
  const hipScale = Math.abs(num('SQC_POSTURE_HIP_SCALE', 0.06));
  const kneeScale = Math.abs(num('SQC_POSTURE_KNEE_SCALE', 0.03));
  const maxScale = Math.abs(num('SQC_POSTURE_GAIN_MAX', 0.6));
  const make = (leg: Stage2State['l']): PostureLegCmd => {
    const hipE = Math.max(0, Math.abs(leg.hip.err) - hipDead) / Math.max(1e-4, hipScale);
    const kneeE = Math.max(0, Math.abs(leg.knee.err) - kneeDead) / Math.max(1e-4, kneeScale);
    const authority = clamp(Math.max(hipE, kneeE), 0, 1);
    const g = 1 + maxScale * authority;
    return {
      authority,
      hipKpScale: g,
      hipKdScale: g,
      kneeKpScale: 1 + maxScale * clamp(kneeE, 0, 1),
      kneeKdScale: 1 + maxScale * clamp(kneeE, 0, 1),
      state: authority > 0.01 ? 'recover' : 'hold',
    };
  };
  return { l: make(st.l), r: make(st.r) };
}
