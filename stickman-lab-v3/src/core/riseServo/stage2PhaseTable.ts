import type { PostureState } from './stage2PostureState';

export type Stage2Phase = 'hold' | 'recover';
export type Stage2PhaseParamName = 'bias' | 'kpScale' | 'kdScale';

export interface Stage2PhaseCell {
  bias: number;
  kpScale: number;
  kdScale: number;
}

export type Stage2PhaseTable = Record<Stage2Phase, { hip: Stage2PhaseCell; knee: Stage2PhaseCell }>;

export const STAGE2_PHASES = ['hold', 'recover'] as const;
export const STAGE2_PHASE_JOINTS = ['hip', 'knee'] as const;
export const STAGE2_PHASE_PARAMS: Stage2PhaseParamName[] = ['bias', 'kpScale', 'kdScale'];
export const STAGE2_PHASE_TABLE_LEN = STAGE2_PHASES.length * STAGE2_PHASE_JOINTS.length * STAGE2_PHASE_PARAMS.length;

export const STAGE2_PHASE_BOUNDS: ReadonlyArray<readonly [number, number]> = STAGE2_PHASES.flatMap(() => STAGE2_PHASE_JOINTS.flatMap(() => [[-0.10, 0.10], [0.20, 2.00], [0.20, 2.00]] as const));
export const STAGE2_PHASE_BASE_SIGMA = STAGE2_PHASES.flatMap(() => STAGE2_PHASE_JOINTS.flatMap(() => [0.020, 0.150, 0.150]));

const cell = (): Stage2PhaseCell => ({ bias: 0, kpScale: 1, kdScale: 1 });
const table = (): Stage2PhaseTable => ({
  hold: { hip: cell(), knee: cell() },
  recover: { hip: cell(), knee: cell() },
});

let current = table();
const byWorld = new WeakMap<object, Stage2PhaseTable>();

export function stage2PhaseOf(state: PostureState): Stage2Phase {
  return state === 'recover' ? 'recover' : 'hold';
}

export function getStage2PhaseTable(world?: object): Stage2PhaseTable {
  return (world && byWorld.get(world)) ?? current;
}

export function setStage2PhaseTable(p: Partial<Stage2PhaseTable>, world?: object): void {
  const next = table();
  for (const phase of STAGE2_PHASES) {
    for (const joint of STAGE2_PHASE_JOINTS) {
      const src = p[phase]?.[joint];
      if (!src) continue;
      next[phase][joint] = {
        bias: Math.max(-0.10, Math.min(0.10, Number.isFinite(src.bias) ? src.bias : 0)),
        kpScale: Math.max(0.2, Math.min(2.0, Number.isFinite(src.kpScale) ? src.kpScale : 1)),
        kdScale: Math.max(0.2, Math.min(2.0, Number.isFinite(src.kdScale) ? src.kdScale : 1)),
      };
    }
  }
  current = next;
  if (world) byWorld.set(world, current);
}

export function resetStage2PhaseTable(): void {
  current = table();
}

export function clampStage2PhaseVector(v: number[]): number[] {
  return STAGE2_PHASE_BOUNDS.map(([lo, hi], i) => {
    const d = DEFAULT_STAGE2_PHASE_VECTOR[i] ?? (i % 3 === 0 ? 0 : 1);
    return Math.max(lo, Math.min(hi, Number.isFinite(v[i]) ? v[i]! : d));
  });
}

export function stage2PhaseVector(p: Stage2PhaseTable = current): number[] {
  const out: number[] = [];
  for (const phase of STAGE2_PHASES) {
    for (const joint of STAGE2_PHASE_JOINTS) {
      const c = p[phase][joint];
      out.push(c.bias, c.kpScale, c.kdScale);
    }
  }
  return out;
}

export function stage2PhaseFromVector(v: number[]): Stage2PhaseTable {
  const out = table();
  let i = 0;
  for (const phase of STAGE2_PHASES) {
    for (const joint of STAGE2_PHASE_JOINTS) {
      out[phase][joint] = {
        bias: Math.max(-0.10, Math.min(0.10, Number.isFinite(v[i]) ? v[i]! : 0)),
        kpScale: Math.max(0.2, Math.min(2.0, Number.isFinite(v[i + 1]) ? v[i + 1]! : 1)),
        kdScale: Math.max(0.2, Math.min(2.0, Number.isFinite(v[i + 2]) ? v[i + 2]! : 1)),
      };
      i += 3;
    }
  }
  return out;
}

export const DEFAULT_STAGE2_PHASE_VECTOR = stage2PhaseVector(table());
