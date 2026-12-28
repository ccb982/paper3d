import * as THREE from 'three';
import { BLOCKS_PER_SIDE, CHUNK_SIZE } from './ChunkGenerator';
import { circleCells } from './FaceBuild';
import { chunkKeyOf, type RasterMap } from './RasterMap';
import { worldBlockKey } from './WaterSurface';

type DigGroup={
  cx:number;cz:number;cells:{lx:number;lz:number;layers:number}[];dirty:Set<number>;
};

/** One circular edit across all affected chunks. Landings have a flat pad, meteor strikes a bowl. */
export function stageCrater(raster:RasterMap,x:number,z:number,radius:number,maxLayers:number,meteor:boolean){
  const breached=new Set<number>(),byChunk=new Map<number,DigGroup>();
  for(const cell of circleCells(x,z,radius,CHUNK_SIZE)){
    const wx=cell.cx*CHUNK_SIZE+cell.lx+.5,wz=cell.cz*CHUNK_SIZE+cell.lz+.5;
    const rho=Math.hypot(wx-x,wz-z)/radius;
    if(rho>=1)continue;
    if(!meteor && raster.tileDefAt(wx,wz).genRole==='liquid')continue;
    const layers=Math.ceil(maxLayers*(1-THREE.MathUtils.smoothstep(rho,meteor?0:.38,1)));
    if(layers<=0)continue;
    const key=chunkKeyOf(cell.cx,cell.cz);
    let rec=byChunk.get(key);
    if(!rec){
      // A distant target may have streamed out since the warning. No scene or physics load.
      if(meteor)raster.ensureData(cell.cx,cell.cz);
      rec={cx:cell.cx,cz:cell.cz,cells:[],dirty:new Set()};
      byChunk.set(key,rec);
    }
    const bx=cell.lx>>2,bz=cell.lz>>2;
    // All surfaces are eligible, including the bed under water and the rock above caves.
    if(meteor&&rho<.8&&raster.breachRoof(cell.cx,cell.cz,bz*BLOCKS_PER_SIDE+bx))breached.add(key);
    rec.cells.push({lx:cell.lx,lz:cell.lz,layers});
    rec.dirty.add(worldBlockKey(cell.cx*BLOCKS_PER_SIDE+bx,cell.cz*BLOCKS_PER_SIDE+bz));
  }
  return {byChunk,breached};
}

// The coarse worker emits unexcavated terrain. Update just the existing vertices, both sides of
// every cliff included. Keep a baseline only on affected meshes so repeated edits never double-dip.
const bases=new WeakMap<THREE.BufferGeometry,Float32Array>();
export function syncCoarseDepth(group:THREE.Group,raster:RasterMap,key:number){
  if(!raster.hasExcavation(key))return;
  for(const mesh of group.children){
    if(!(mesh instanceof THREE.Mesh))continue;
    const geometry=mesh.geometry as THREE.BufferGeometry;
    const pos=geometry.getAttribute('position');
    if(!pos)continue;
    let base=bases.get(geometry);
    if(!base){
      base=new Float32Array(pos.count);
      for(let i=0;i<pos.count;i++)base[i]=pos.getY(i);
      bases.set(geometry,base);
    }
    let changed=false;
    for(let i=0;i<pos.count;i++){
      const x=group.position.x+pos.getX(i),z=group.position.z+pos.getZ(i);
      const depth=raster.levelAtWorld(Math.floor(x),Math.floor(z))?raster.levelDepthAt(x,z):0;
      const y=Math.fround(base[i]-depth);
      if(pos.getY(i)!==y){pos.setY(i,y);changed=true;}
    }
    if(changed){pos.needsUpdate=true;geometry.computeBoundingSphere();}
  }
}
