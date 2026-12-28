// ============================================================
// DockResolver —— 停靠落点安全判定（服务层）
// ============================================================
// 原预设只拒绝坑。连续地貌还要避开无法从地面到达的孤峰、断柱等；
// 水/水边/地面/高台全部合法（雪地、水里出生由入水管线正常处理）。
// 被拒 → 环带就近搜索第一个非坑点（1→24m、16 方向）；
// 连续地貌若在宽峭壁中央，按地块中心补查邻近山道。

import type { RasterMap } from '../map/RasterMap';
import { BLOCK_SIZE, CHUNK_SIZE } from '../map/ChunkGenerator';
import travelConfig from '../../config/travel.json';

export interface DockSpawn {
  x: number;
  z: number;
  y: number;
  /** 是否被就近吸附（原选点在坑里） */
  nudged: boolean;
}

/** 落在孤台或坑内时就近吸附，保留有登顶路线的高地。 */
export function resolveDockSpawn(raster: RasterMap, x: number, z: number): DockSpawn {
  const allowed = (px: number, pz: number) =>
    raster.tileDefAt(px, pz).genRole !== 'pit' && raster.canApproach(px,pz);
  if (allowed(x, z)) return { x, z, y: raster.surfaceHeightAt(x, z), nudged: false };
  const rings = travelConfig.dockSearchRings;
  const dirs = travelConfig.dockSearchDirs;
  for (const r of rings) {
    for (let i = 0; i < dirs; i++) {
      const a = (Math.PI * 2 * i) / dirs;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      if (allowed(px, pz)) return { x: px, z: pz, y: raster.surfaceHeightAt(px, pz), nudged: true };
    }
  }
  if (!raster.canApproach(x, z)) {
    // 沿现有搜索半径再检查到一个区块范围，优先最近且确定有通路的格心。
    const bx = Math.floor(x / BLOCK_SIZE), bz = Math.floor(z / BLOCK_SIZE);
    const limit = CHUNK_SIZE / BLOCK_SIZE;
    let best: { x: number; z: number } | undefined;
    let dist = Infinity;
    for (let j = -limit; j <= limit; j++) for (let i = -limit; i <= limit; i++) {
      const px = (bx + i + .5) * BLOCK_SIZE, pz = (bz + j + .5) * BLOCK_SIZE;
      const d = (px - x) ** 2 + (pz - z) ** 2;
      if (d >= dist || !raster.getChunkData(Math.floor(px / CHUNK_SIZE), Math.floor(pz / CHUNK_SIZE))) continue;
      if (allowed(px, pz)) { best = { x: px, z: pz }; dist = d; }
    }
    if (best) return { ...best, y: raster.surfaceHeightAt(best.x, best.z), nudged: true };
  }
  return { x, z, y: raster.surfaceHeightAt(x, z), nudged: false };
}
