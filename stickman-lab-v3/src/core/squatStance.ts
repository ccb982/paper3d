import type { World } from './world';

interface SquatStanceRef {
  q0: Float64Array;
}

const byWorld = new WeakMap<World, SquatStanceRef>();

export function captureSquatStance(w: World, q0: Float64Array): void {
  byWorld.set(w, { q0: new Float64Array(q0) });
}

export function getSquatStanceQ0(w: World): Float64Array | null {
  return byWorld.get(w)?.q0 ?? null;
}

export function resetSquatStance(w: World): void {
  byWorld.delete(w);
}
