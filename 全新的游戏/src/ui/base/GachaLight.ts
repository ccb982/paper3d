export type GachaResultKind = 'care' | 'inRun' | 'outRun' | 'boss';
export interface GachaResultEntry {
  kind: GachaResultKind;
  id: string;
  name: string;
  rarity: number;
  description: string;
  isNew: boolean;
}
export type OpeningLight = 'white' | 'purple' | 'gold' | 'rainbow';

export const lightColors = {
  purple: ['#a34fff'],
  gold: ['#ffad26'],
  rainbow: ['#ff386c', '#ff9d21', '#ffe34c', '#37f69c', '#25d9ff', '#526aff', '#bd49ff', '#ff47c6'],
  white: ['#ffffff'],
} as const satisfies Record<OpeningLight, readonly string[]>;

/** 包口、冲击环和结果卡共用同一套星级色。 */
export function rarityLight(rarity: number): OpeningLight {
  if (rarity >= 6) return 'rainbow';
  if (rarity >= 5) return 'gold';
  if (rarity >= 4) return 'purple';
  return 'white';
}

export function openingLight(rarities: readonly number[]): OpeningLight {
  return rarityLight(Math.max(0, ...rarities));
}
