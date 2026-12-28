import { BLOCKS_PER_SIDE, BLOCK_SIZE, CHUNK_SIZE } from '../../../services/map/ChunkGenerator';
import { landformForChunk, REGION_CHUNKS } from '../../../services/map/WorldLandforms';
import type { RasterMap } from '../../../services/map/RasterMap';
import type { PassTable } from '../nav/PassTable';

type Point = {x:number; z:number};

/** 舰船停在高地时，地面增援在山脚集结。小队之后只读常规通行表，
 * 选择上山、驻守、侧击和火力位置。飞行单位和局部维修事件不走此入口。 */
export function highlandDeployment(map: RasterMap | null, t: PassTable, sx:number, sz:number) {
  if (!map || !t.ready || t.heightAt(sx,sz)<1) return;
  const cx=Math.floor(sx/CHUNK_SIZE), cz=Math.floor(sz/CHUNK_SIZE);
  if (!map.getChunkData(cx,cz)?.landform) return;
  const span=REGION_CHUNKS*CHUNK_SIZE;
  const x0=Math.floor(sx/span)*span, z0=Math.floor(sz/span)*span;
  const region=landformForChunk(map.worldSeed,cx,cz,BLOCKS_PER_SIDE);
  const foot=region?.foot;
  const fx=foot ? (foot.x+.5)*BLOCK_SIZE : sx;
  const fz=foot ? (foot.z+.5)*BLOCK_SIZE : sz;
  const pads: Point[]=[];
  const rally: Point[]=[];
  let found=0;
  const goal=t.heightAt(sx,sz);
  const stage=!!foot && goal>=36;
  // 选山口附近的一片低地，地面兵不能被扇区出生点直接放到半山腰。
  // 其他地貌从外围选择朝向原部署点的一侧，保留各自的进攻方向。
  for (let i=0; i<span; i+=BLOCK_SIZE) for (let j=0; j<span; j+=BLOCK_SIZE) {
    const x=x0+i+BLOCK_SIZE/2, z=z0+j+BLOCK_SIZE/2;
    if (stage && region && found<3) {
      const h=t.heightAt(x,z);
      for (let wave=0; wave<3; wave++) {
        if (rally[wave] || h!==goal-4-3*wave) continue;
        const m=region.sample(Math.floor(x/BLOCK_SIZE),Math.floor(z/BLOCK_SIZE)).surface;
        if ((m==='trail'||m==='frost') && t.regionAt(x,z)===t.regionAt(sx,sz)) {
          rally[wave]={x,z};
          found++;
        }
      }
    }
    if (foot ? (x-fx)**2+(z-fz)**2>24**2 : Math.min(i,j,span-i-BLOCK_SIZE,span-j-BLOCK_SIZE)>BLOCK_SIZE) continue;
    if (Math.abs(t.heightAt(x,z))>.5 || t.waterAt(x,z) || !t.reachable(x,z,sx,sz)) continue;
    pads.push({x,z});
  }
  if (!pads.length) return;
  function place(p: Point): Point {
    if (p.x<x0 || p.z<z0 || p.x>=x0+span || p.z>=z0+span || t.heightAt(p.x,p.z)<=.5) return p;
    let best=pads[0], score=Infinity;
    for (const pad of pads) {
      const d=(pad.x-p.x)**2+(pad.z-p.z)**2;
      if (d<score) { best=pad; score=d; }
    }
    // 保留同窝成员的格内散布，避免叠在一点。
    return { x:best.x+(p.x/BLOCK_SIZE-Math.floor(p.x/BLOCK_SIZE)-.5)*3,
      z:best.z+(p.z/BLOCK_SIZE-Math.floor(p.z/BLOCK_SIZE)-.5)*3 };
  }
  return {place,rally};
}
