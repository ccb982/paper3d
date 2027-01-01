// ============================================================
// terrainChunks —— 粗地块场景：60m chunk × 15×15 个 4m 地块
// ============================================================
// 移植自《全新的游戏》ChunkGenerator / CoarsePatch 的粗加载口径：
//   · chunk 尺寸 60m，地块 4m，每 chunk 225 个地块；
//   · 每块顶面绝对平整（粗块不细分），块型/高度/风格组由 seed + chunk 坐标确定性生成；
//   · 风格组每 chunk 抽一次（沙土/沃绿/灰烬/霜蓝），顶面纯色顶点色 + 硬边侧壁；
//   · 物理/通行规则：相邻地块高差超过通行阈值需要跳跃，其余当平地走/冲，高度自动抬升。
import { hash2, vnoise } from './terrainNoise';
import { WALKABLE_STEP_HEIGHT, type TerrainKind } from './terrainMap';
import {
  CHUNK_SIZE, BLOCK_SIZE, BLOCKS_PER_SIDE, TILES_PER_CHUNK, TILES, TILES_BY_KEY,
  TILE_FLAT_SAND, pickGroup, tileLookRgb, type CoarseGroupDef, type CoarseTileDef,
} from './tileDefs';
import {
  CHUNK_PRESETS, presetForChunk, generateChunkTiles, presetByKey, WATER_LEVEL,
  type ChunkPresetDef, type ChunkPresetKey,
} from './chunkPresets';

export { CHUNK_SIZE, BLOCK_SIZE, BLOCKS_PER_SIDE, TILES_PER_CHUNK, TILES, TILES_BY_KEY };
export { CHUNK_PRESETS, presetForChunk, presetByKey, WATER_LEVEL, type ChunkPresetDef, type ChunkPresetKey };

export interface CoarseChunk {
  cx: number;
  cz: number;
  groupKey: string;
  group: CoarseGroupDef;
  presetKey: ChunkPresetKey;
  presetLabel: string;
  preset: ChunkPresetDef;
  salt: number;
  /** 225 个 4m 地块高度（米），块内平整。 */
  heights: Float32Array;
  /** 225 个地块 TileDef.id（与《全新的游戏》blockTypes 同义）。 */
  blockTypes: Uint8Array;
}

/** 地形种子参数（种子本身即全部程序化地形的根；每块形态/地块/风格由 seed+chunk 坐标派生）。 */
export interface TerrainSeedParams { seed: number; }
export function seedParams(seed: number): TerrainSeedParams { return { seed }; }

/** 确定性生成一个粗地块 chunk（纯函数；换 seed/坐标结果固定）。 */
export function generateCoarseChunk(seed: number, cx: number, cz: number, worldScale = 1): CoarseChunk {
  const group = pickGroup(seed, cx, cz);
  const preset = presetForChunk(seed, cx, cz);
  const { heights, blockTypes, salt } = generateChunkTiles(seed, cx, cz, group, preset);
  if (worldScale !== 1) for (let i = 0; i < heights.length; i++) heights[i] = heights[i]! * worldScale;
  return { cx, cz, groupKey: group.key, group, presetKey: preset.key, presetLabel: preset.label, preset, salt, heights, blockTypes };
}

export interface TileHit {
  tx: number; tz: number;
  lx: number; lz: number;
  chunkX: number; chunkZ: number;
  index: number;
  x: number; z: number;
  height: number;
  def: CoarseTileDef;
  group: CoarseGroupDef;
  chunk: CoarseChunk;
}

export interface ChunkSample {
  x: number; z: number; h: number; slope: number; kind: TerrainKind; tile: TileHit;
}

export class ChunkTerrain {
  readonly seed: number;
  /** 世界缩放：几何（chunk/地块/高度）统一 ×worldScale；海猫本体与台阶阈值保持真实米制。 */
  readonly worldScale: number;
  readonly cell: number;
  readonly chunkSize: number;
  readonly tilesPerSide = BLOCKS_PER_SIDE;
  readonly stepHeight: number;
  readonly waterLevel: number;
  readonly params: TerrainSeedParams;
  private readonly chunks = new Map<string, CoarseChunk>();

  constructor(opts: { seed?: number; stepHeight?: number; worldScale?: number } = {}) {
    this.seed = Math.floor(opts.seed ?? 3009);
    this.worldScale = Math.max(0.05, opts.worldScale ?? 1);
    this.cell = BLOCK_SIZE * this.worldScale;
    this.chunkSize = CHUNK_SIZE * this.worldScale;
    this.stepHeight = opts.stepHeight ?? WALKABLE_STEP_HEIGHT;
    this.waterLevel = WATER_LEVEL * this.worldScale;
    this.params = seedParams(this.seed);
  }

  chunkCoordAt(x: number, z: number): { cx: number; cz: number } {
    return { cx: Math.floor(x / this.chunkSize), cz: Math.floor(z / this.chunkSize) };
  }

  chunkAt(cx: number, cz: number): CoarseChunk {
    const key = `${cx},${cz}`;
    let c = this.chunks.get(key);
    if (!c) {
      c = generateCoarseChunk(this.seed, cx, cz, this.worldScale);
      this.chunks.set(key, c);
    }
    return c;
  }

  tileAt(x: number, z: number): TileHit {
    const tx = Math.floor(x / this.cell), tz = Math.floor(z / this.cell);
    const cx = Math.floor(tx / BLOCKS_PER_SIDE), cz = Math.floor(tz / BLOCKS_PER_SIDE);
    const lx = tx - cx * BLOCKS_PER_SIDE, lz = tz - cz * BLOCKS_PER_SIDE;
    const index = lz * BLOCKS_PER_SIDE + lx;
    const chunk = this.chunkAt(cx, cz);
    const def = TILES[chunk.blockTypes[index]!] ?? TILE_FLAT_SAND;
    return {
      tx, tz, lx, lz, chunkX: cx, chunkZ: cz, index,
      x: tx * this.cell, z: tz * this.cell,
      height: chunk.heights[index]!, def, group: chunk.group, chunk,
    };
  }

  heightAt(x: number, z: number): number {
    return this.tileAt(x, z).height;
  }

  /** 粗块顶面绝对平整，梯度只作坡度读数；地形结构 kind 取地块自身类型。 */
  slopeAt(x: number, z: number): number {
    const e = this.cell;
    const gx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const gz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return Math.hypot(gx, gz);
  }

  kindAt(x: number, z: number): TerrainKind {
    return this.tileAt(x, z).def.kind;
  }

  sample(x: number, z: number): ChunkSample {
    const tile = this.tileAt(x, z);
    return { x, z, h: tile.height, slope: this.slopeAt(x, z), kind: tile.def.kind, tile };
  }

  lineOfSight(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, clearance = 0.15): { visible: boolean; hit?: { x: number; y: number; z: number } } {
    const dx = b.x - a.x, dz = b.z - a.z, dy = b.y - a.y;
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-4) return { visible: true };
    const n = Math.max(2, Math.ceil(dist / Math.max(0.02, 0.2 * this.worldScale)));
    for (let i = 1; i < n; i++) {
      const u = i / n;
      const x = a.x + dx * u, z = a.z + dz * u, y = a.y + dy * u;
      if (this.heightAt(x, z) + clearance > y) return { visible: false, hit: { x, y, z } };
    }
    return { visible: true };
  }

  segmentBlocked(a: { x: number; z: number }, b: { x: number; z: number }): {
    blocked: boolean; needJump: boolean; maxRise: number; maxDrop: number;
    at?: { x: number; z: number; h: number }; blockedDir?: 'up' | 'down';
  } {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    if (dist < 1e-4) return { blocked: false, needJump: false, maxRise: 0, maxDrop: 0 };
    // 准确枚举线段跨过的网格边界，斜穿格角的短区间也要检查。水面以下以水面通行。
    const dx = b.x - a.x, dz = b.z - a.z;
    const cuts = [0, 1];
    const collect = (start: number, end: number) => {
      const first = Math.floor(Math.min(start, end) / this.cell) + 1;
      const last = Math.ceil(Math.max(start, end) / this.cell);
      for (let k = first; k < last; k++) cuts.push((k * this.cell - start) / (end - start));
    };
    collect(a.x, b.x); collect(a.z, b.z);
    cuts.sort((u, v) => u - v);
    let prev = Math.max(this.waterLevel, this.heightAt(a.x, a.z));
    let maxRise = 0, maxDrop = 0;
    for (let i = 1; i <= cuts.length; i++) {
      if (i < cuts.length && cuts[i]! - cuts[i - 1]! < 1e-10) continue;
      const u = i === cuts.length ? 1 : (cuts[i]! + cuts[i - 1]!) / 2;
      const x = a.x + dx * u, z = a.z + dz * u;
      const h = Math.max(this.waterLevel, this.heightAt(x, z));
      const rise = h - prev;
      maxRise = Math.max(maxRise, rise); maxDrop = Math.max(maxDrop, -rise);
      if (rise > this.stepHeight + 1e-6) {
        return { blocked: true, needJump: true, maxRise, maxDrop, at: { x, z, h }, blockedDir: 'up' };
      }
      if (-rise > this.stepHeight + 1e-6) {
        return { blocked: true, needJump: true, maxRise, maxDrop, at: { x, z, h }, blockedDir: 'down' };
      }
      prev = h;
    }
    return { blocked: false, needJump: false, maxRise, maxDrop };
  }

  characterPose(x: number, z: number, bodyY?: number): {
    x: number; z: number; groundH: number; clearance: number;
    kind: TerrainKind; slope: number; sample: ChunkSample; tile: TileHit;
  } {
    const s = this.sample(x, z);
    return {
      x, z, groundH: s.h,
      clearance: Number.isFinite(bodyY) ? (bodyY as number) - s.h : 0,
      kind: s.kind, slope: s.slope, sample: s, tile: s.tile,
    };
  }

  /** 以世界坐标为中心的 Chebyshev 半径 chunk 列表（供粗块流式加载用）。 */
  chunksAround(x: number, z: number, radius: number): Array<{ cx: number; cz: number }> {
    const { cx, cz } = this.chunkCoordAt(x, z);
    const out: Array<{ cx: number; cz: number }> = [];
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) out.push({ cx: cx + dx, cz: cz + dz });
    }
    return out;
  }

  cachedChunkCount(): number { return this.chunks.size; }
  tileColor(def: CoarseTileDef, group: CoarseGroupDef, tx: number, tz: number): [number, number, number] {
    return tileLookRgb(def, group, tx, tz, this.seed);
  }
}
