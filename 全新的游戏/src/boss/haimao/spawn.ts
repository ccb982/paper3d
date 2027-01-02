import { HAIMAO_WALL_CLEARANCE_M, HAIMAO_BODY_HEIGHT_M, scanWallClear } from '@haimao/wallClearance';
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
  const clear=(px:number,pz:number)=>{
    const y=height(px,pz);
    // Ensure adjacent chunks exist before reading the exact terrain source.
    for(let cz=Math.floor((pz-6)/CHUNK_SIZE);cz<=Math.floor((pz+6)/CHUNK_SIZE);cz++)
      for(let cx=Math.floor((px-6)/CHUNK_SIZE);cx<=Math.floor((px+6)/CHUNK_SIZE);cx++)raster.ensureData(cx,cz);
    return scanWallClear(px,pz,HAIMAO_WALL_CLEARANCE_M+.75,.5,HAIMAO_BODY_HEIGHT_M,(a,b)=>
      typeof raster.surfaceHeightAtFor==='function'?raster.surfaceHeightAtFor(a,b,y):raster.surfaceHeightAt(a,b),y);
  };
  const normal=()=>layered(resolveDockSpawn(raster,x,z));

  // 先在玩家前方的安全环带选可达位置，避免停靠点的 24m 吸附半径将首领拉回贴脸。
  const allowed=(x:number,z:number)=>{
    raster.ensureData(Math.floor(x/CHUNK_SIZE),Math.floor(z/CHUNK_SIZE));
    return raster.tileDefAt(x,z).genRole!=='pit'&&raster.canApproach(x,z)&&clear(x,z);
  };
  if(!debug){
    const s=normal();
    if(allowed(s.x,s.z))return s;
    for(let r=1;r<=30;r+=1)for(let i=0;i<24;i++){
      const a=i*Math.PI/12,px=s.x+r*Math.cos(a),pz=s.z+r*Math.sin(a);
      if(allowed(px,pz))return {x:px,z:pz,y:height(px,pz),nudged:true};
    }
  }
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
  if(d>=DEBUG_MIN&&d<=DEBUG_MAX&&allowed(safe.x,safe.z))return layered(safe);
  // Rare enclosed landing zones: search a wider ring rather than spawning inside a wall.
  for(let r=8;r<=72;r+=4)for(let i=0;i<24;i++){
    const a=i*Math.PI/12,px=x+r*Math.cos(a),pz=z+r*Math.sin(a);
    if(allowed(px,pz))return {x:px,z:pz,y:height(px,pz),nudged:true};
  }
  throw Error('No Haimao spawn with 5m sidewall clearance');
}
