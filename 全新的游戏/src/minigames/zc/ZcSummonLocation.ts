import type { RasterMap } from '../../services/map/RasterMap';
import { CHUNK_SIZE } from '../../services/map/ChunkGenerator';

/** Read the actual generated terrain, including the forced-test and special-map overrides.
 * No additional terrain generation, global search, or coordinate heuristic. */
export function isZcSummonField(raster:Pick<RasterMap,'getChunkData'>,x:number,z:number):boolean{
  return raster.getChunkData(Math.floor(x/CHUNK_SIZE),Math.floor(z/CHUNK_SIZE))?.presetKey==='field325';
}
