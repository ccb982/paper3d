// 粗地块场景数据层：移植自《全新的游戏》ChunkGenerator / Tiles / TileGroups / TerrainPalette 的粗块口径。
// 60m 一个 chunk，15×15 个 4m 地块，每块顶面绝对平整；粗加载只出硬边几何 + 纯色顶点色。
import { hash2 } from './terrainNoise';
import type { TerrainKind } from './terrainMap';

export const CHUNK_SIZE = 60;
export const BLOCK_SIZE = 4;
export const BLOCKS_PER_SIDE = CHUNK_SIZE / BLOCK_SIZE;
export const TILES_PER_CHUNK = BLOCKS_PER_SIDE * BLOCKS_PER_SIDE;

export interface Hsl { h: number; s: number; l: number }
export type TileGenRole = 'ground' | 'platform' | 'liquid' | 'pit';

export interface CoarseTileDef {
  id: number;
  key: string;
  label: string;
  genRole: TileGenRole;
  kind: TerrainKind;
  baseHsl: Hsl;
  jitter: number;
  semantic?: boolean;
  walkable: boolean;
}

/** 地块注册表：装饰/地面变体与基础类物理一致（换皮不改结构）。 */
export const TILES: CoarseTileDef[] = [
  { id: 0, key: 'flat_sand', label: '沙土地', genRole: 'ground', kind: 'flat', baseHsl: { h: 0.105, s: 0.32, l: 0.74 }, jitter: 0.05, walkable: true },
  { id: 1, key: 'grass', label: '草地', genRole: 'ground', kind: 'slope', baseHsl: { h: 0.235, s: 0.34, l: 0.54 }, jitter: 0.05, walkable: true },
  { id: 2, key: 'plateau_sand', label: '沙土高台', genRole: 'platform', kind: 'plateau', baseHsl: { h: 0.105, s: 0.34, l: 0.80 }, jitter: 0.04, walkable: true },
  { id: 3, key: 'plateau_grass', label: '草甸高台', genRole: 'platform', kind: 'plateau', baseHsl: { h: 0.25, s: 0.36, l: 0.64 }, jitter: 0.04, walkable: true },
  { id: 4, key: 'rock', label: '岩石陡壁', genRole: 'platform', kind: 'cliff', baseHsl: { h: 0.09, s: 0.07, l: 0.46 }, jitter: 0.06, walkable: true },
  { id: 5, key: 'water', label: '水洼', genRole: 'liquid', kind: 'flat', baseHsl: { h: 0.56, s: 0.46, l: 0.52 }, jitter: 0.025, semantic: true, walkable: true },
  { id: 6, key: 'pit', label: '洼地', genRole: 'pit', kind: 'flat', baseHsl: { h: 0.56, s: 0.22, l: 0.32 }, jitter: 0.03, semantic: true, walkable: true },
  { id: 7, key: 'ridge', label: '陡脊岩', genRole: 'platform', kind: 'cliff', baseHsl: { h: 0.06, s: 0.10, l: 0.40 }, jitter: 0.055, walkable: true },
  { id: 8, key: 'dirt', label: '土路', genRole: 'ground', kind: 'flat', baseHsl: { h: 0.075, s: 0.30, l: 0.60 }, jitter: 0.05, walkable: true },
  { id: 9, key: 'ash_flat', label: '灰烬地', genRole: 'ground', kind: 'slope', baseHsl: { h: 0.07, s: 0.10, l: 0.50 }, jitter: 0.05, walkable: true },
  { id: 10, key: 'ice_flat', label: '霜蓝地', genRole: 'ground', kind: 'slope', baseHsl: { h: 0.54, s: 0.24, l: 0.72 }, jitter: 0.04, walkable: true },
];
export const TILES_BY_KEY: Record<string, CoarseTileDef> = Object.fromEntries(TILES.map(t => [t.key, t]));
export const TILE_FLAT_SAND = TILES_BY_KEY.flat_sand!;
export const TILE_GRASS = TILES_BY_KEY.grass!;
export const TILE_PLATEAU_GRASS = TILES_BY_KEY.plateau_grass!;
export const TILE_PLATEAU_SAND = TILES_BY_KEY.plateau_sand!;
export const TILE_PLATFORM_SAND = TILE_PLATEAU_SAND;
export const TILE_ROCK = TILES_BY_KEY.rock!;
export const TILE_RIDGE = TILES_BY_KEY.ridge!;
export const TILE_WATER = TILES_BY_KEY.water!;
export const TILE_PIT = TILES_BY_KEY.pit!;
export const TILE_DIRT = TILES_BY_KEY.dirt!;

/** chunk 风格组（粗块直接用组调色板染顶点色）。 */
export interface CoarseGroupDef {
  key: string;
  label: string;
  weight: number;
  palette: { hueShift: number; satMul: number; lightMul: number };
  groundKey: string;
  altKey: string;
  platformKey: string;
}
export const GROUPS: CoarseGroupDef[] = [
  { key: 'foundation', label: '沙土基石', weight: 2, palette: { hueShift: 0, satMul: 1, lightMul: 1 }, groundKey: 'flat_sand', altKey: 'dirt', platformKey: 'plateau_sand' },
  { key: 'overgrown', label: '沃绿蔓生', weight: 2, palette: { hueShift: 0.01, satMul: 1.02, lightMul: 0.98 }, groundKey: 'grass', altKey: 'dirt', platformKey: 'plateau_grass' },
  { key: 'ashen', label: '灰烬废土', weight: 1, palette: { hueShift: 0, satMul: 0.76, lightMul: 0.92 }, groundKey: 'ash_flat', altKey: 'dirt', platformKey: 'plateau_sand' },
  { key: 'crystal', label: '霜蓝结晶', weight: 1, palette: { hueShift: 0.012, satMul: 0.88, lightMul: 1.04 }, groundKey: 'ice_flat', altKey: 'dirt', platformKey: 'plateau_sand' },
];

export function hsl2rgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 1) + 1) % 1;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => {
    const k = (n + h * 12) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

export function applyGroupTint(hsl: Hsl, p: CoarseGroupDef['palette'], mix = 1): Hsl {
  return {
    h: ((((hsl.h + p.hueShift * mix) % 1) + 1) % 1),
    s: Math.max(0, Math.min(1, hsl.s * (1 + (p.satMul - 1) * mix))),
    l: Math.max(0, Math.min(1, hsl.l * (1 + (p.lightMul - 1) * mix))),
  };
}

/** 粗块顶点色：地块底色 + 组调色 + 世界地块坐标 hash 抖动（sRGB 0..255）。 */
export function tileLookRgb(def: CoarseTileDef, group: CoarseGroupDef, tx: number, tz: number, seed: number): [number, number, number] {
  const tinted = applyGroupTint(def.baseHsl, group.palette, def.semantic ? 0.45 : 1);
  const j = (hash2(tx, tz, seed + def.id * 97 + 13) - 0.5) * 2 * def.jitter;
  return hsl2rgb(tinted.h + j * 0.12, Math.max(0, Math.min(1, tinted.s + j * 0.15)), Math.max(0, Math.min(1, tinted.l + j)));
}

/** 与《全新的游戏》L2 一致的每 chunk 选组：确定性加权抽取。 */
export function pickGroup(seed: number, cx: number, cz: number): CoarseGroupDef {
  let total = 0;
  for (const g of GROUPS) total += g.weight;
  let r = hash2(cx, cz, seed + 5519) * total;
  for (const g of GROUPS) {
    r -= g.weight;
    if (r <= 0) return g;
  }
  return GROUPS[0]!;
}
