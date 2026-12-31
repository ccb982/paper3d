// 粗地块 chunk 形态预设：移植自《全新的游戏》TerrainPresets 的粗口径（角色槽位→粗地块）。
// 每个 chunk 按 seed+坐标抽一个形态；相邻 chunk 去重；chunk 外圈 1 圈地块强制 h=0 作为共享通路，
// 内部 13×13 个 4m 地块由预设塑形。高差 >0.5m 的台阶/高台/陡壁按规则需要跳跃。
import { hash2, vnoise } from './terrainNoise';
import {
  BLOCK_SIZE, BLOCKS_PER_SIDE, TILES_BY_KEY,
  TILE_FLAT_SAND, TILE_DIRT, TILE_PLATFORM_SAND, TILE_ROCK, TILE_RIDGE,
  TILE_WATER, TILE_PIT, type CoarseGroupDef, type CoarseTileDef,
} from './tileDefs';

export type ChunkPresetKey = 'plain' | 'highland' | 'ridge' | 'lake' | 'ruins' | 'pitfield' | 'corridor' | 'crags' | 'terrace';
export interface ChunkPresetDef { key: ChunkPresetKey; label: string; weight: number; }

export const CHUNK_PRESETS: ChunkPresetDef[] = [
  { key: 'plain', label: '平原', weight: 1.0 },
  { key: 'highland', label: '高原', weight: 1.5 },
  { key: 'ridge', label: '陡脊', weight: 1.3 },
  { key: 'lake', label: '湖盆', weight: 1.4 },
  { key: 'ruins', label: '遗迹', weight: 1.2 },
  { key: 'pitfield', label: '坑原', weight: 1.0 },
  { key: 'corridor', label: '峡道', weight: 1.1 },
  { key: 'crags', label: '岩林', weight: 1.1 },
  { key: 'terrace', label: '梯田', weight: 1.3 },
];
const PRESET_BY_KEY: Record<string, ChunkPresetDef> = Object.fromEntries(CHUNK_PRESETS.map(p => [p.key, p]));

function weightedPick(seed: number, cx: number, cz: number): ChunkPresetDef {
  let total = 0;
  for (const p of CHUNK_PRESETS) total += p.weight;
  let r = hash2(cx, cz, seed + 9101) * total;
  for (const p of CHUNK_PRESETS) { r -= p.weight; if (r <= 0) return p; }
  return CHUNK_PRESETS[0]!;
}

/** 参照 TerrainPresets.regionPick：与相邻 chunk 原始预设去重，减少同类地形连片。 */
export function presetForChunk(seed: number, cx: number, cz: number): ChunkPresetDef {
  const raw = weightedPick(seed, cx, cz);
  const bad = new Set([
    weightedPick(seed, cx - 1, cz).key, weightedPick(seed, cx, cz - 1).key,
    weightedPick(seed, cx - 1, cz - 1).key, weightedPick(seed, cx + 1, cz - 1).key,
  ]);
  if (!bad.has(raw.key)) return raw;
  let total = 0;
  for (const p of CHUNK_PRESETS) if (!bad.has(p.key)) total += p.weight;
  if (total <= 0) return raw;
  let r = hash2(cx, cz, seed + 9505) * total;
  for (const p of CHUNK_PRESETS) {
    if (bad.has(p.key)) continue;
    r -= p.weight;
    if (r <= 0) return p;
  }
  return raw;
}

function rollingHeight(wx: number, wz: number, seed: number): number {
  const v = vnoise(wx * 0.04, wz * 0.04, seed + 1733);
  return Math.max(-0.5, Math.min(0.5, Math.round(((v - 0.5) * 1.3) / 0.25) * 0.25));
}

interface BuildCtx {
  seed: number; cx: number; cz: number; salt: number;
  group: CoarseGroupDef; preset: ChunkPresetDef;
  heights: Float32Array; blockTypes: Uint8Array;
  ground: CoarseTileDef; alt: CoarseTileDef; platform: CoarseTileDef;
  set: (lx: number, lz: number, h: number, def: CoarseTileDef) => void;
}
const S = BLOCKS_PER_SIDE;
const h01 = (a: number, b: number, salt: number, o: number): number => hash2(a, b, salt + o);

function buildHighland(c: BuildCtx): void {
  const ccx = 6.2 + h01(c.cx, c.cz, c.salt, 11) * 2.6;
  const ccz = 6.2 + h01(c.cz, c.cx, c.salt, 12) * 2.6;
  const rx = 4.2 + h01(c.cx + 3, c.cz, c.salt, 13) * 1.8;
  const rz = 4.0 + h01(c.cx, c.cz + 3, c.salt, 14) * 1.8;
  const base = 1.8 + h01(c.cx + 7, c.cz + 1, c.salt, 15) * 0.9;
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const d2 = Math.pow((lx - ccx) / rx, 2) + Math.pow((lz - ccz) / rz, 2);
    const wob = (vnoise(lx * 0.42, lz * 0.42, c.salt + 16) - 0.5) * 0.42;
    if (d2 + wob < 1) {
      const h = base + (d2 < 0.26 ? 0.75 : 0);
      if (d2 < 0.07 && h01(lx, lz, c.salt, 17) < 0.45) c.set(lx, lz, -0.8, TILE_WATER);
      else c.set(lx, lz, h, c.platform);
    }
  }
}

function buildRidge(c: BuildCtx): void {
  const alongX = h01(c.cx, c.cz, c.salt, 21) < 0.5;
  const baseH = 2.7 + h01(c.cx + 2, c.cz + 5, c.salt, 22) * 1.1;
  const ph = h01(c.cx + 9, c.cz + 3, c.salt, 23) * 6.28;
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const a = alongX ? lx : lz;
    const cross = alongX ? lz : lx;
    let hit = -1;
    for (let k = 0; k < 2; k++) {
      const basePos = 4.5 + k * 5 + h01(k, c.cx * 3 + c.cz, c.salt, 24 + k);
      const center = basePos + Math.sin(a * 0.58 + ph + k * 2.1) * 1.15;
      if (Math.abs(cross - center) < 0.95 + (k === 0 ? 0.25 : 0)) { hit = k; break; }
    }
    if (hit >= 0) c.set(lx, lz, baseH * (hit === 0 ? 1 : 0.78), TILE_RIDGE);
  }
}

function buildLake(c: BuildCtx): void {
  const ccx = 6.2 + h01(c.cx, c.cz, c.salt, 31) * 2.6;
  const ccz = 6.2 + h01(c.cz, c.cx, c.salt, 32) * 2.6;
  const rx = 4.2 + h01(c.cx + 4, c.cz, c.salt, 33) * 2.0;
  const rz = 3.8 + h01(c.cx, c.cz + 4, c.salt, 34) * 1.9;
  const depth = 1.0 + h01(c.cx + 6, c.cz + 2, c.salt, 35) * 0.9;
  const hasIsland = h01(c.cx + 8, c.cz + 5, c.salt, 36) < 0.5;
  const ix = ccx + (h01(c.cx, c.cz + 9, c.salt, 37) - 0.5) * 2.4;
  const iz = ccz + (h01(c.cx + 9, c.cz, c.salt, 38) - 0.5) * 2.4;
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const d2 = Math.pow((lx - ccx) / rx, 2) + Math.pow((lz - ccz) / rz, 2);
    const wob = (vnoise(lx * 0.4, lz * 0.4, c.salt + 39) - 0.5) * 0.5;
    if (d2 + wob < 1) {
      const island = hasIsland && Math.pow((lx - ix) / 1.35, 2) + Math.pow((lz - iz) / 1.25, 2) < 1;
      if (island) c.set(lx, lz, 0.9 + h01(lx, lz, c.salt, 40) * 0.4, c.platform);
      else c.set(lx, lz, -depth * (0.72 + 0.28 * (1 - Math.min(1, Math.sqrt(Math.max(0, d2))))), TILE_WATER);
    }
  }
}

function buildRuins(c: BuildCtx): void {
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const onV = lx % 4 === 0, onH = lz % 4 === 0;
    const gapV = h01(lx, Math.floor(lz / 2), c.salt, 49) < 0.3;
    const gapH = h01(Math.floor(lx / 2), lz, c.salt, 50) < 0.3;
    if ((onV && !gapV) || (onH && !gapH)) {
      c.set(lx, lz, 1.8 + h01(lx, lz, c.salt, 51) * 0.55, c.platform);
    } else if (h01(lx, lz, c.salt, 52) < 0.35) {
      c.set(lx, lz, rollingHeight(lx * 4 + 2, lz * 4 + 2, c.seed), c.alt);
    }
    if (lx > 2 && lx < 12 && lz > 2 && lz < 12 && h01(lx, lz, c.salt, 53) < 0.035) c.set(lx, lz, -1.0, TILE_WATER);
  }
}

function buildPitfield(c: BuildCtx): void {
  const pits = 4 + Math.floor(h01(c.cx, c.cz, c.salt, 61) * 3);
  const mesas = 3 + Math.floor(h01(c.cx, c.cx, c.salt, 62) * 2);
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    let done = false;
    for (let k = 0; k < pits && !done; k++) {
      const px = 2.2 + h01(k, c.cx + 11, c.salt, 63 + k) * 9.6;
      const pz = 2.2 + h01(c.cz + 11, k, c.salt, 73 + k) * 9.6;
      const r = 1.25 + h01(k + 3, c.cx + c.cz, c.salt, 83) * 1.15;
      if (Math.hypot(lx - px, lz - pz) < r) {
        c.set(lx, lz, -(1.1 + h01(k, lx + lz, c.salt, 84) * 0.9), k % 2 ? TILE_PIT : TILE_WATER);
        done = true;
      }
    }
    for (let k = 0; k < mesas && !done; k++) {
      const px = 2.2 + h01(k + 7, c.cz + 13, c.salt, 91 + k) * 9.6;
      const pz = 2.2 + h01(c.cx + 13, k + 7, c.salt, 99 + k) * 9.6;
      const r = 0.95 + h01(k + 11, c.cx, c.salt, 107) * 0.8;
      if (Math.hypot(lx - px, lz - pz) < r) {
        c.set(lx, lz, 1.5 + h01(k, lx, c.salt, 108) * 0.8, c.platform);
        done = true;
      }
    }
  }
}

function buildCorridor(c: BuildCtx): void {
  const alongX = h01(c.cx, c.cz, c.salt, 111) < 0.5;
  const b1 = 3.0 + h01(c.cx + 1, c.cz, c.salt, 112) * 2.4;
  const b2 = 8.6 + h01(c.cx, c.cz + 1, c.salt, 113) * 2.2;
  const w1 = 1.1 + h01(c.cx + 2, c.cz, c.salt, 114) * 0.55;
  const w2 = 1.0 + h01(c.cx, c.cz + 2, c.salt, 115) * 0.6;
  const ph1 = h01(c.cx + 4, c.cz + 4, c.salt, 116) * 6.28;
  const wallH = 2.6 + h01(c.cx + 5, c.cz + 6, c.salt, 117) * 0.8;
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const along = alongX ? lx : lz, cross = alongX ? lz : lx;
    const p1 = b1 + Math.sin(along * 0.52 + ph1) * 1.1;
    const p2 = b2 + Math.cos(along * 0.47 + ph1 * 0.7) * 1.1;
    const inLane = Math.abs(cross - p1) < w1 || Math.abs(cross - p2) < w2;
    if (inLane) {
      c.set(lx, lz, h01(lx, lz, c.salt, 118) < 0.25 ? 0.25 : 0, h01(lx, lz, c.salt, 119) < 0.3 ? c.alt : c.ground);
    } else {
      c.set(lx, lz, wallH + (h01(lx, lz, c.salt, 120) < 0.18 ? 0.6 : 0), TILE_RIDGE);
    }
  }
}

function buildCrags(c: BuildCtx): void {
  const n = 6 + Math.floor(h01(c.cx, c.cz, c.salt, 121) * 4);
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    for (let k = 0; k < n; k++) {
      const px = 1.8 + h01(k, c.cx + 17, c.salt, 122 + k) * 10.4;
      const pz = 1.8 + h01(c.cz + 17, k, c.salt, 142 + k) * 10.4;
      const r = 0.85 + h01(k + 5, c.cx + c.cz, c.salt, 162) * 0.75;
      if (Math.hypot(lx - px, lz - pz) < r) {
        c.set(lx, lz, 2.8 + h01(k, lx, c.salt, 163) * 1.5, TILE_ROCK);
        break;
      }
    }
  }
}

function buildTerrace(c: BuildCtx): void {
  const ccx = 6.2 + h01(c.cx, c.cz, c.salt, 171) * 2.6;
  const ccz = 6.2 + h01(c.cz, c.cx, c.salt, 172) * 2.6;
  const rx = 5.4 + h01(c.cx + 2, c.cz, c.salt, 173) * 0.8;
  const rz = 4.9 + h01(c.cx, c.cz + 2, c.salt, 174) * 0.8;
  const top = 2.4 + h01(c.cx + 6, c.cz, c.salt, 175) * 0.7;
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const d = Math.hypot((lx - ccx) / rx, (lz - ccz) / rz);
    const wob = (vnoise(lx * 0.5, lz * 0.5, c.salt + 176) - 0.5) * 0.18;
    const dd = d + wob;
    if (dd < 0.36) c.set(lx, lz, top, c.platform);
    else if (dd < 0.63) c.set(lx, lz, top * 0.68, c.platform);
    else if (dd < 0.92) c.set(lx, lz, top * 0.36, c.platform);
  }
}

/** 生成单个 chunk 的粗地块高度/类型数组（纯函数）。 */
export function generateChunkTiles(
  seed: number, cx: number, cz: number, group: CoarseGroupDef, preset: ChunkPresetDef,
): { heights: Float32Array; blockTypes: Uint8Array; salt: number } {
  const heights = new Float32Array(S * S);
  const blockTypes = new Uint8Array(S * S);
  const ground = TILES_BY_KEY[group.groundKey] ?? TILE_FLAT_SAND;
  const alt = TILES_BY_KEY[group.altKey] ?? TILE_DIRT;
  const platform = TILES_BY_KEY[group.platformKey] ?? TILE_PLATFORM_SAND;
  const salt = (hash2(cx, cz, seed + 7717) * 1_000_000_000) | 0;
  for (let lz = 0; lz < S; lz++) for (let lx = 0; lx < S; lx++) {
    const idx = lz * S + lx;
    const tx = cx * S + lx, tz = cz * S + lz;
    const border = lx === 0 || lx === S - 1 || lz === 0 || lz === S - 1;
    if (border) {
      heights[idx] = 0;
      blockTypes[idx] = ground.id;
    } else {
      heights[idx] = rollingHeight(tx * BLOCK_SIZE + 2, tz * BLOCK_SIZE + 2, seed);
      blockTypes[idx] = (hash2(tx, tz, seed + 7331) > 0.68 ? alt : ground).id;
    }
  }
  const ctx: BuildCtx = {
    seed, cx, cz, salt, group, preset, heights, blockTypes, ground, alt, platform,
    set: (lx, lz, h, def) => {
      if (lx < 1 || lx > S - 2 || lz < 1 || lz > S - 2) return;
      const i = lz * S + lx;
      heights[i] = h; blockTypes[i] = def.id;
    },
  };
  switch (preset.key) {
    case 'highland': buildHighland(ctx); break;
    case 'ridge': buildRidge(ctx); break;
    case 'lake': buildLake(ctx); break;
    case 'ruins': buildRuins(ctx); break;
    case 'pitfield': buildPitfield(ctx); break;
    case 'corridor': buildCorridor(ctx); break;
    case 'crags': buildCrags(ctx); break;
    case 'terrace': buildTerrace(ctx); break;
    default: break;
  }
  return { heights, blockTypes, salt };
}

export function presetByKey(key: string): ChunkPresetDef | undefined { return PRESET_BY_KEY[key]; }
