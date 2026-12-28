// ============================================================
// DockResolver —— 停靠落点安全判定（服务层）
// ============================================================
// 原预设只拒绝坑。连续地貌还要避开无法从地面到达的孤峰、断柱等；
// 水/水边/地面/高台全部合法（雪地、水里出生由入水管线正常处理）。
// 被拒 → 环带就近搜索第一个非坑点（1→24m、16 方向）；
// 连续地貌若在宽峭壁中央，按地块中心补查邻近山道。

import type { RasterMap } from '../map/RasterMap';
import { BLOCK_SIZE, CHUNK_SIZE } from '../map/ChunkGenerator';
import { SHIP_HULL_SEGMENTS } from '../../entity/ship/hullShape';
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
  const allowed = (px: number, pz: number) => {
    raster.ensureData(Math.floor(px / CHUNK_SIZE), Math.floor(pz / CHUNK_SIZE));
    return raster.tileDefAt(px, pz).genRole !== 'pit' && raster.canApproach(px,pz);
  };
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


/** 船体净空以水平船底实际分段为准，而非单点高度。所有落稳、停靠及进近共用。
 *  每段按至多 2m 取样，含轮廓边缘和中线；地形为 1m 网格、4m 地块。 */
export function shipGroundSupport(raster: RasterMap, x: number, z: number, heading: number) {
  const c = Math.cos(heading), s = Math.sin(heading);
  const center = raster.surfaceHeightAt(x, z);
  let min = center, max = center, y = center + 2;
  for (const seg of SHIP_HULL_SEGMENTS) {
    const nx = Math.max(2, Math.ceil(seg.hw * 2 / 2));
    const nz = Math.max(2, Math.ceil(seg.hz * 2 / 2));
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const lx = -seg.hw + 2 * seg.hw * i / nx;
      const lz = seg.cz - seg.hz + 2 * seg.hz * j / nz;
      const h = raster.surfaceHeightAt(x + lx * c + lz * s, z - lx * s + lz * c);
      min = Math.min(min,h); max = Math.max(max,h);
      y = Math.max(y, h + seg.hy - seg.cy + .05);
    }
  }
  // 舰体重心附近的承托区必须平稳；舰首/舰尾允许合理悬挑（山顶比舰身短并不等于不能停靠）。
  let coreMin=center,coreMax=center;
  for(let lz=-4;lz<=4;lz+=2)for(let lx=-3;lx<=3;lx+=1.5){
    const h=raster.surfaceHeightAt(x+lx*c+lz*s,z-lx*s+lz*c);
    coreMin=Math.min(coreMin,h);coreMax=Math.max(coreMax,h);
  }
  const stable=coreMax-coreMin<=2.5 && y-center<=3.25;
  return { y, center, relief: max - min, stable };
}

/** 船与角色的落点不是一回事：保持原有角色点判定，舰船另查整段船底。
 *  优先原处及近旁可达平台，不改变生成地貌；若附近全是崖面，扩大搜索至邻区。
 *  高处平台与低地等价，不按绝对海拔拒绝。 */
export function resolveShipDockSpawn(raster: RasterMap, x: number, z: number, heading: number): DockSpawn {
  let best: DockSpawn | undefined, bestScore = Infinity;
  const inspect = (px: number, pz: number): DockSpawn | undefined => {
    raster.ensureData(Math.floor(px / CHUNK_SIZE), Math.floor(pz / CHUNK_SIZE));
    if (raster.tileDefAt(px,pz).genRole === 'pit' || !raster.canApproach(px,pz)) return;
    const g = shipGroundSupport(raster,px,pz,heading);
    const point = { x:px, z:pz, y:g.y, nudged:px!==x || pz!==z };
    const score = Math.max(0,g.y-g.center-2)*12 + g.relief*2 + Math.hypot(px-x,pz-z);
    if(score<bestScore){bestScore=score;best=point;}
    if(g.stable) return point;
  };
  const here = inspect(x,z);
  if(here) return here;
  for(const r of [...travelConfig.dockSearchRings,32,40,48,60,72,90,120,150,180,240]){
    for(let i=0;i<travelConfig.dockSearchDirs;i++){
      const a=2*Math.PI*i/travelConfig.dockSearchDirs;
      const p=inspect(x+Math.cos(a)*r,z+Math.sin(a)*r);
      if(p)return p;
    }
  }
  if(best)return best;
  const p=resolveDockSpawn(raster,x,z);
  return {...p,y:shipGroundSupport(raster,p.x,p.z,heading).y};
}
