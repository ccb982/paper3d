import { CHUNK_SIZE, BLOCK_SIZE, BLOCKS_PER_SIDE } from './ChunkGenerator';
import type { RasterMap } from './RasterMap';

/** 探索物查询的单位为世界米。未加载返回 undefined，无法落地返回 null。
 * 更换地图生成器时，提供此接口即可。布点不读取材质名、颜色、贴图或地块编号。 */
export interface ExplorationTerrain {
  siteHeightAt(x: number, z: number): number | null | undefined;
  chestSiteHeightAt?(x:number,z:number):number|null|undefined;
}

type RasterSource = Pick<RasterMap, 'getChunkData'|'tileDefAt'|'surfaceHeightAt'|'isWalkable'|'canApproach'>;
export type ExplorationGround = ExplorationTerrain | RasterSource;

export function landHeight(map: ExplorationGround, x: number, z: number): number | null | undefined {
  if ('siteHeightAt' in map) {
    const height = map.siteHeightAt(x,z);
    return height === undefined || Number.isFinite(height) ? height : null;
  }
  const cx=Math.floor(x/CHUNK_SIZE),cz=Math.floor(z/CHUNK_SIZE),chunk=map.getChunkData(cx,cz);
  if(!chunk)return undefined;
  const i=(Math.floor(z/BLOCK_SIZE)-cz*BLOCKS_PER_SIDE)*BLOCKS_PER_SIDE+Math.floor(x/BLOCK_SIZE)-cx*BLOCKS_PER_SIDE;
  // A relay should not replace a home's chest or make the resident room a siege site.
  if(chunk.roofMaterial?.[i])return null;
  const tile = map.tileDefAt(x,z);
  if (tile.genRole !== 'ground' || tile.physics?.lethal || !map.isWalkable(x,z) ||
      map.canApproach?.(x,z,true) === false) return null;
  const height = map.surfaceHeightAt(x,z);
  return Number.isFinite(height) && height >= -1.2 ? height : null;
}

/** 专用探索地标落点：允许真实洞底/裂谷负高程；不放宽原有中继地面规则。 */
export function chestSiteHeight(map:ExplorationGround,x:number,z:number):number|null|undefined {
  if('siteHeightAt' in map)return map.chestSiteHeightAt?map.chestSiteHeightAt(x,z):null;
  const cx=Math.floor(x/CHUNK_SIZE),cz=Math.floor(z/CHUNK_SIZE),d=map.getChunkData(cx,cz);
  if(!d)return undefined;
  const bx=Math.floor(x/BLOCK_SIZE)-cx*BLOCKS_PER_SIDE,bz=Math.floor(z/BLOCK_SIZE)-cz*BLOCKS_PER_SIDE,i=bz*BLOCKS_PER_SIDE+bx;
  // 先检查便宜的生成语义，普通地形无须查询地表和通行掩码。
  if(d.landform&&!d.chestSites?.[i])return null;
  if(!d.landform){
    if(d.presetKey==='cave'){if(!Number.isFinite(d.caveCap?.[i]))return null;}
    else if(!['ruins','canyon','corridor'].includes(d.presetKey))return null;
  }
  const tile=map.tileDefAt(x,z);
  if(tile.genRole==='liquid'||tile.genRole==='pit'||tile.physics?.lethal||!map.isWalkable(x,z)||map.canApproach?.(x,z)===false)return null;
  const h=map.surfaceHeightAt(x,z);
  if(!Number.isFinite(h))return null;
  if(d.landform||d.presetKey==='cave')return h;
  return tile.genRole==='ground'?h:null;
}

/** 已加载且完全没有地标候选的120m区域无需扫描484个位置。 */
export function regionMayHaveChest(map:ExplorationGround,rx:number,rz:number,span:number):boolean {
  if('siteHeightAt' in map)return !!map.chestSiteHeightAt;
  const count=span/CHUNK_SIZE;
  for(let dz=0;dz<count;dz++)for(let dx=0;dx<count;dx++){
    const d=map.getChunkData(rx*count+dx,rz*count+dz);
    if(!d)return true; // 未加载时保留原有等待语义
    if(d.landform?!!d.chestSites:['ruins','cave','canyon','corridor'].includes(d.presetKey))return true;
  }
  return false;
}
