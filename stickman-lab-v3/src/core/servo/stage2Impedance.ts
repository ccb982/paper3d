import type { Stage2State } from './stage2Detect';

export interface LegImpedance {
  hipKpScale: number;
  hipKdScale: number;
  kneeKpScale: number;
  kneeKdScale: number;
}

export interface ImpedanceOut {
  l: LegImpedance;
  r: LegImpedance;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function stage2Impedance(st: Stage2State, reserve: number): ImpedanceOut {
  const dead = Math.abs(num('SQC_S2_POSTURE_DEAD', 0.03));
  const gainMax = Math.abs(num('SQC_S2_GAIN_MAX', 0.6));
  const make = (leg: Stage2State['l']): LegImpedance => {
    const hipE = Math.abs(leg.hip.err);
    const kneeE = Math.abs(leg.knee.err);
    const hipV = Math.abs(leg.hip.qd);
    const kneeV = Math.abs(leg.knee.qd);
    const auth = clamp(Math.max(hipE, kneeE) / Math.max(0.01, dead * 3), 0, 1) * reserve;
    return {
      hipKpScale: 1 + gainMax * clamp(hipE / 0.12 + auth, 0, 1),
      hipKdScale: 1 + gainMax * clamp(hipV / 1.5 + auth, 0, 1),
      kneeKpScale: 1 + gainMax * clamp(kneeE / 0.08 + auth, 0, 1),
      kneeKdScale: 1 + gainMax * clamp(kneeV / 1.5 + auth, 0, 1),
    };
  };
  return { l: make(st.l), r: make(st.r) };
}
