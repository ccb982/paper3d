import { CHUNK_SIZE } from './ChunkGenerator';
import type { RasterMap } from './RasterMap';

/** 探索物查询的单位为世界米。未加载返回 undefined，无法落地返回 null。
 * 更换地图生成器时，提供此接口即可。布点不读取材质名、颜色、贴图或地块编号。 */
export interface ExplorationTerrain {
  siteHeightAt(x: number, z: number): number | null | undefined;
}

type RasterSource = Pick<RasterMap, 'getChunkData'|'tileDefAt'|'surfaceHeightAt'|'isWalkable'|'canApproach'>;
export type ExplorationGround = ExplorationTerrain | RasterSource;

export function landHeight(map: ExplorationGround, x: number, z: number): number | null | undefined {
  if ('siteHeightAt' in map) {
    const height = map.siteHeightAt(x,z);
    return height === undefined || Number.isFinite(height) ? height : null;
  }
  if (!map.getChunkData(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE))) return undefined;
  const tile = map.tileDefAt(x,z);
  if (tile.genRole !== 'ground' || tile.physics?.lethal || !map.isWalkable(x,z) ||
      map.canApproach?.(x,z) === false) return null;
  const height = map.surfaceHeightAt(x,z);
  return Number.isFinite(height) && height >= -1.2 ? height : null;
}
