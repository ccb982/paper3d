import catalog from '../config/priestessCare.json';
import type { GameSession } from './Session';

export const priestessCare = catalog;
type CareState = Pick<GameSession['gacha'], 'priestessCareIds'>;
const byId = new Map(catalog.lines.map(line => [line.id, line]));

/** Only messages collected in the current run, in acquisition order. */
export function collectedCare(state: CareState) {
  const ids = Array.isArray(state.priestessCareIds) ? state.priestessCareIds : [];
  return [...new Set(ids)].flatMap(id => {
    const line = byId.get(id);
    return line ? [line] : [];
  });
}

export function hasUncollectedCare(state: CareState): boolean {
  return collectedCare(state).length < catalog.lines.length;
}

/** Strict sampling without replacement. Exhaustion is handled by the reward pool. */
export function drawCare(state: CareState, random = Math.random) {
  const owned = new Set(collectedCare(state).map(line => line.id));
  const unseen = catalog.lines.filter(line => !owned.has(line.id));
  if(!unseen.length) throw new Error('Priestess care collection is complete');
  const pool = unseen;
  const index = Math.max(0, Math.min(pool.length - 1, Math.floor(random() * pool.length)));
  const line = pool[index];
  const isNew = true;
  owned.add(line.id);
  state.priestessCareIds = [...owned];
  return { kind: 'care' as const, id: line.id, name: catalog.name, rarity: catalog.rarity, description: line.text, isNew };
}
