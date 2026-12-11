import { getStage2Baseline } from './stage2Baseline';

export interface MuscleImpedance {
  hipKpScale: number;
  hipKdScale: number;
  kneeKpScale: number;
  kneeKdScale: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function muscleImpedance(st: { l: { hip: { err: number; qd: number }; knee: { err: number; qd: number } }; r: { hip: { err: number; qd: number }; knee: { err: number; qd: number } } }, side: 'l' | 'r', reserve: number, world?: object): MuscleImpedance {
  const leg = side === 'l' ? st.l : st.r;
  const b = getStage2Baseline(world);
  const hipKpBase = Math.abs(num('SQC_MUSCLE_HIP_KP', b.hipKp));
  const hipKdBase = Math.abs(num('SQC_MUSCLE_HIP_KD', b.hipKd));
  const kneeKpBase = Math.abs(num('SQC_MUSCLE_KNEE_KP', b.kneeKp));
  const kneeKdBase = Math.abs(num('SQC_MUSCLE_KNEE_KD', b.kneeKd));
  const errScale = Math.max(0.01, Math.abs(num('SQC_MUSCLE_ERR_SCALE', 0.10)));
  const velScale = Math.max(0.01, Math.abs(num('SQC_MUSCLE_VEL_SCALE', 1.5)));
  const coGain = Math.abs(num('SQC_MUSCLE_CO_GAIN', b.coGain));
  const maxScale = Math.abs(num('SQC_MUSCLE_SCALE_MAX', b.scaleMax));
  const hipAct = clamp(Math.abs(leg.hip.err) / errScale + Math.abs(leg.hip.qd) / velScale, 0, 1) * reserve;
  const kneeAct = clamp(Math.abs(leg.knee.err) / errScale + Math.abs(leg.knee.qd) / velScale, 0, 1) * reserve;
  return {
    hipKpScale: clamp(hipKpBase + coGain * hipAct, 1, maxScale),
    hipKdScale: clamp(hipKdBase + coGain * hipAct, 1, maxScale),
    kneeKpScale: clamp(kneeKpBase + coGain * kneeAct, 1, maxScale),
    kneeKdScale: clamp(kneeKdBase + coGain * kneeAct, 1, maxScale),
  };
}
