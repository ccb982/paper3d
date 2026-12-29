/** Normal terrain erodes 0.2m per damage layer. An entire cave roof cell is
 * 4 m square, so boring through it requires multiple hits; thick mountain
 * roofs naturally need much more drilling than the old thin-roof default. */
export const CAVE_ROOF_HIT_DEPTH = .25;
export const MIN_CAVE_ROOF_HITS = 12;
export function caveRoofHitBudget(capY:number,ceiling?:number):number{
  const thick=ceiling!==undefined&&Number.isFinite(ceiling)?Math.max(.3,capY-ceiling):.6;
  return Math.max(MIN_CAVE_ROOF_HITS,Math.ceil(thick/CAVE_ROOF_HIT_DEPTH));
}
