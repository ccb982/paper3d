import { CHUNK_SIZE, hash2 } from '../../services/map/ChunkGenerator';
import type { RasterMap } from '../../services/map/RasterMap';

export type ExplorationGround = Pick<RasterMap, 'getChunkData'|'tileDefAt'|'surfaceHeightAt'|'isWalkable'>;
export type SitePosition = { x: number; y: number; z: number };
export function onLand(map: ExplorationGround, x: number, z: number): boolean {
  return !!map.getChunkData(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE)) &&
    map.tileDefAt(x, z).genRole === 'ground' && map.isWalkable(x, z) && map.surfaceHeightAt(x, z) >= -1.2;
}

/** Shared deterministic world-region selection; never generates distant chunks.
 * Separate salts keep different kinds independent. The seed excludes day and landing location. */
export function locateExplorationSite(map: ExplorationGround, seed: number, rx: number, rz: number,
  regionChunks: number, reject?: (p: SitePosition)=>boolean): SitePosition | null {
  const cx = rx * regionChunks + Math.floor(hash2(rx, rz, seed + 107) * regionChunks);
  const cz = rz * regionChunks + Math.floor(hash2(rx, rz, seed + 331) * regionChunks);
  if (!map.getChunkData(cx, cz)) return null;
  const start = Math.floor(hash2(rx, rz, seed + 401) * 121);
  for (let i = 0; i < 121; i++) {
    const n = (start + i * 37) % 121;
    const x = cx * CHUNK_SIZE + 10 + n % 11 * 4;
    const z = cz * CHUNK_SIZE + 10 + Math.floor(n / 11) * 4;
    if (!onLand(map, x, z)) continue;
    const y = map.surfaceHeightAt(x, z);
    if ([[1,0],[-1,0],[0,1],[0,-1]].some(([a,b]) =>
      !onLand(map,x+a,z+b) || Math.abs(map.surfaceHeightAt(x+a,z+b) - y) > .75)) continue;
    const p={x,y,z};
    if (reject?.(p)) continue;
    return p;
  }
  return null;
}
