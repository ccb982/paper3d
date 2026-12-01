import type { Stage2State } from './stage2Detect';
import { muscleImpedance } from './stage2Muscle';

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

export function stage2Impedance(st: Stage2State, reserve: number, world?: object): ImpedanceOut {
  return {
    l: muscleImpedance(st, 'l', reserve, world),
    r: muscleImpedance(st, 'r', reserve, world),
  };
}

