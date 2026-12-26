import pool from '../config/gachaPool.json';

export const gachaRates = pool.rates;
export const bossPity = pool.bossPity;
export const relicPityLimit = pool.relicPity;
type OrdinaryKind = 'care' | 'inRun' | 'outRun';
type Weighted = { kind: OrdinaryKind; weight: number };

/** nth is the current pull since the last rainbow reward, including this pull. */
export function priestessChance(nth: number, owned = false): number {
  if (owned) return 0;
  const base = gachaRates.boss / 100;
  if (nth <= bossPity.softAfter) return base;
  return Math.min(1, base + (1 - base) *
    (nth - bossPity.softAfter) / (bossPity.hardAt - bossPity.softAfter));
}

/** Preserve relative item weights within a tier while enforcing its configured rate. */
export function ordinaryPool<T extends Weighted>(entries: readonly T[]): T[] {
  const sum: Record<OrdinaryKind, number> = {care:0,inRun:0,outRun:0};
  for (const e of entries) sum[e.kind] += e.weight;
  return entries.filter(e => e.weight > 0).map(e => ({
    ...e, weight: gachaRates[e.kind] * e.weight / sum[e.kind],
  }));
}

/** Marginal tier odds before any separate relic guarantee. */
export function tierChances(nth: number, owned = false, careAvailable = true) {
  const boss = priestessChance(nth, owned), remain = 1 - boss;
  const careRate = careAvailable ? gachaRates.care : 0;
  const total = careRate + gachaRates.inRun + gachaRates.outRun;
  return {care:remain*careRate/total,inRun:remain*gachaRates.inRun/total,
    outRun:remain*gachaRates.outRun/total,boss};
}
