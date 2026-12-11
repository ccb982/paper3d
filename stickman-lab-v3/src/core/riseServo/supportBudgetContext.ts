import type { World } from '../world';
import type { SupportBudget } from './supportBudget';

const byWorld = new WeakMap<World, SupportBudget>();

export function setSupportBudget(w: World, budget: SupportBudget): void {
  byWorld.set(w, budget);
}

export function getSupportBudget(w?: World): SupportBudget | null {
  return w ? (byWorld.get(w) ?? null) : null;
}
