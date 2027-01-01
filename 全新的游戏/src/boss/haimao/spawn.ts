import { PLAYER_RANGE_M, type Point } from '@haimao/contract';
import { CHUNK_SIZE } from '../../services/map/ChunkGenerator';
import type { RasterMap } from '../../services/map/RasterMap';
import { resolveDockSpawn, type DockSpawn } from '../../services/ship/DockResolver';

type XZ=Pick<Point,'x'|'z'>;

/** 调试在射程内留出起手、瞄准和行走测试距离，正常夜战仍按原位置生成。 */
const DEBUG_DISTANCE=42;
const DEBUG_MIN=36;
const DEBUG_MAX=PLAYER_RANGE_M-3;

export function resolveHaimaoSpawn(raster:RasterMap,p:XZ & Partial<Pick<Point,'y'>>,forward:XZ,debug=false):DockSpawn {
  const len=Math.hypot(forward.x,forward.z);
  const dx=len>.01?forward.x/len:1,dz=len>.01?forward.z/len:0;
  const distance=debug?DEBUG_DISTANCE:18;
  const x=p.x+dx*distance,z=p.z+dz*distance;
  const height=(x:number,z:number)=>Number.isFinite(p.y)?raster.surfaceHeightAtFor(x,z,p.y!):raster.surfaceHeightAt(x,z);
  const layered=(s:DockSpawn):DockSpawn=>({...s,y:height(s.x,s.z)});
  if(!debug)return layered(resolveDockSpawn(raster,x,z));

  // 先在玩家前方的安全环带选可达位置，避免停靠点的 24m 吸附半径将首领拉回贴脸。
  const allowed=(x:number,z:number)=>{
    raster.ensureData(Math.floor(x/CHUNK_SIZE),Math.floor(z/CHUNK_SIZE));
    return raster.tileDefAt(x,z).genRole!=='pit'&&raster.canApproach(x,z);
  };
  for(let i=0;i<=12;i++){
    for(const sign of i===0||i===12?[1]:[1,-1]){
      const a=sign*i*Math.PI/12,c=Math.cos(a),s=Math.sin(a);
      const rx=dx*c-dz*s,rz=dx*s+dz*c;
      for(const r of [DEBUG_DISTANCE,40,44,38,46,DEBUG_MIN]){
        const px=p.x+rx*r,pz=p.z+rz*r;
        if(allowed(px,pz))return {x:px,z:pz,y:height(px,pz),nudged:i!==0||r!==DEBUG_DISTANCE};
      }
    }
  }
  // 极端地形没有可达环带时使用原安全解析，但不接受把出生点拉回到玩家身边。
  const safe=resolveDockSpawn(raster,x,z);
  const d=Math.hypot(safe.x-p.x,safe.z-p.z);
  if(d>=DEBUG_MIN&&d<=DEBUG_MAX)return layered(safe);
  return {x,z,y:height(x,z),nudged:false};
}
