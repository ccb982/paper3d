export interface Stage2BaselineParams {
  hipBiasGain: number;
  hipBiasCap: number;
  kneeBiasGain: number;
  kneeBiasCap: number;
  hipKp: number;
  hipKd: number;
  kneeKp: number;
  kneeKd: number;
  coGain: number;
  scaleMax: number;
}

export const DEFAULT_STAGE2_BASELINE: Stage2BaselineParams = {
  hipBiasGain: 0.10,
  hipBiasCap: 0.04,
  kneeBiasGain: 0.04,
  kneeBiasCap: 0.02,
  hipKp: 1.15,
  hipKd: 1.35,
  kneeKp: 1.0,
  kneeKd: 1.4,
  coGain: 0.25,
  scaleMax: 1.8,
};

export const STAGE2_BASELINE_KEYS = Object.keys(DEFAULT_STAGE2_BASELINE) as Array<keyof Stage2BaselineParams>;

export const STAGE2_BASELINE_BOUNDS: Record<keyof Stage2BaselineParams, readonly [number, number]> = {
  hipBiasGain: [0, 0.30],
  hipBiasCap: [0, 0.15],
  kneeBiasGain: [0, 0.20],
  kneeBiasCap: [0, 0.10],
  hipKp: [0.6, 2.2],
  hipKd: [0.6, 2.5],
  kneeKp: [0.6, 2.2],
  kneeKd: [0.6, 2.5],
  coGain: [0, 0.60],
  scaleMax: [1.0, 2.6],
};

let current: Stage2BaselineParams = { ...DEFAULT_STAGE2_BASELINE };
const byWorld = new WeakMap<object, Stage2BaselineParams>();

export function getStage2Baseline(world?: object): Stage2BaselineParams {
  return (world && byWorld.get(world)) ?? current;
}

export function setStage2Baseline(p: Partial<Stage2BaselineParams>, world?: object): void {
  current = { ...DEFAULT_STAGE2_BASELINE, ...p };
  for (const k of STAGE2_BASELINE_KEYS) {
    const [lo, hi] = STAGE2_BASELINE_BOUNDS[k];
    current[k] = Math.max(lo, Math.min(hi, current[k]));
  }
  if (world) byWorld.set(world, current);
}

export function resetStage2Baseline(): void {
  current = { ...DEFAULT_STAGE2_BASELINE };
}

export function stage2BaselineToVector(p: Stage2BaselineParams = current): number[] {
  return STAGE2_BASELINE_KEYS.map((k) => p[k]);
}

export function stage2BaselineFromVector(v: number[]): Stage2BaselineParams {
  const p = { ...DEFAULT_STAGE2_BASELINE };
  STAGE2_BASELINE_KEYS.forEach((k, i) => {
    const [lo, hi] = STAGE2_BASELINE_BOUNDS[k];
    p[k] = Math.max(lo, Math.min(hi, Number.isFinite(v[i]) ? v[i]! : DEFAULT_STAGE2_BASELINE[k]));
  });
  return p;
}

export const DEFAULT_STAGE2_BASELINE_VECTOR = stage2BaselineToVector(DEFAULT_STAGE2_BASELINE);
