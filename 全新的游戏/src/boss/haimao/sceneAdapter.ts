import { METRES_PER_GAME_UNIT as unit, type Point, type Request, type HeightPatch } from '@haimao/contract';

import type { RasterMap } from '../../services/map/RasterMap';
import { BLOCK_SIZE, BLOCKS_PER_SIDE, CHUNK_SIZE } from '../../services/map/ChunkGenerator';
import { caveUndersideY } from '../../services/map/decor/CaveCap';

type XZ = Pick<Point,'x'|'z'>;
type Layers={ground:number;roof?:number;ceiling?:number};
type LayerSource=(x:number,z:number)=>Layers;

/** 唯一的世界比例边界。局部求解避免大地图远离原点时 Rapier 单精度抖动。 */
export class SceneAdapter {
  private near?: XZ;
  private far?: XZ;
  private age = 0;
  private lastFar = -Infinity;
  private lastNear = -Infinity;
  private prev?: XZ;
  private vx = 0;
  private vz = 0;
  constructor(readonly origin: XZ, private readonly height: (x:number,z:number,y:number)=>number,
    private readonly layers?:LayerSource, private readonly prepare?:(x0:number,z0:number,x1:number,z1:number)=>void) {}

  static forRaster(origin:XZ,raster:RasterMap){
    return new SceneAdapter(origin,(x,z,y)=>raster.surfaceHeightAtFor(x,z,y),(x,z)=>{
      const ground=raster.surfaceHeightAtFor(x,z,-Infinity);
      const cx=Math.floor(x/CHUNK_SIZE),cz=Math.floor(z/CHUNK_SIZE),d=raster.getChunkData(cx,cz);
      const i=Math.floor((z-cz*CHUNK_SIZE)/BLOCK_SIZE)*BLOCKS_PER_SIDE+Math.floor((x-cx*CHUNK_SIZE)/BLOCK_SIZE);
      const roof=d?.caveCap?.[i];
      return roof!==undefined&&Number.isFinite(roof)&&roof>ground
        ? {ground,roof,ceiling:caveUndersideY(roof,x,z,raster.worldSeed,d?.caveCeil?.[i],d?.roofMaterial?.[i])}
        : {ground};
    },(x0,z0,x1,z1)=>{
      // 数据块必须存在，尤其是尚不在渲染环内的下一段坡/峡谷，不能把未加载区读成零。
      for(let cz=Math.floor(z0/CHUNK_SIZE);cz<=Math.floor(z1/CHUNK_SIZE);cz++)
        for(let cx=Math.floor(x0/CHUNK_SIZE);cx<=Math.floor(x1/CHUNK_SIZE);cx++)
          raster.ensureData(cx,cz);
    });
  }

  groundY(p:Point):number {
    const y=this.height(p.x,p.z,p.y);
    return Number.isFinite(y)?y:p.y;
  }

  world(p:Point):Point {
    return {x:p.x/unit + this.origin.x, y:p.y/unit, z:p.z/unit + this.origin.z};
  }
  private local(p:Point):Point {
    return {x:(p.x-this.origin.x)*unit, y:p.y*unit, z:(p.z-this.origin.z)*unit};
  }

  /** 高度块对齐主地图米格，跨块刷新时同一个地形点不会改变采样位置。 */
  private sample(p:Point, size:number, stride:number):HeightPatch {
    const x = (Math.floor(p.x/stride) - size/2)*stride;
    const z = (Math.floor(p.z/stride) - size/2)*stride;
    this.prepare?.(x,z,x+size*stride,z+size*stride);
    const values = new Float32Array(size*size);
    let roof:Float32Array|undefined,ceiling:Float32Array|undefined;
    for (let j=0; j<size; j++) for (let i=0; i<size; i++) {
      const sx=x+(i+.5)*stride,sz=z+(j+.5)*stride,k=j*size+i;
      const h=this.layers?.(sx,sz)??{ground:this.height(sx,sz,p.y)};
      values[k]=(Number.isFinite(h.ground)?h.ground:p.y)*unit;
      if(h.roof!==undefined&&Number.isFinite(h.roof)){
        roof??=new Float32Array(size*size).fill(NaN);
        ceiling??=new Float32Array(size*size).fill(NaN);
        roof[k]=h.roof*unit;
        ceiling[k]=(h.ceiling??h.roof-.6)*unit;
      }
    }
    return {x:(x-this.origin.x)*unit,z:(z-this.origin.z)*unit,size,spacing:stride*unit,values,roof,ceiling,referenceY:p.y*unit};
  }
  read(dt:number, boss:Point, player:Point, ship:Point, forward:XZ, alive:boolean, afloat:boolean, observationDt=dt):Request {
    this.age += dt;
    if (this.prev && observationDt > 0) {
      const vx = (player.x-this.prev.x)/observationDt, vz = (player.z-this.prev.z)/observationDt;
      // 复活换位和场景切换不产生虚假的超高速预判。
      const weight = 1-Math.exp(-observationDt/.1);
      if (Math.hypot(vx,vz)>40 || !alive) this.vx=this.vz=0;
      else { this.vx += (vx*unit-this.vx)*weight; this.vz += (vz*unit-this.vz)*weight; }
    }
    this.prev = {x:player.x,z:player.z};
    const len = Math.hypot(forward.x,forward.z);
    const req:Request = {
      dt,
      player:{...this.local(player),available:alive,vx:this.vx,vz:this.vz,
        viewX:len>1e-5?forward.x/len:1,viewZ:len>1e-5?forward.z/len:0},
      ship:{...this.local(ship),vx:0,vz:0,available:afloat},
    };
    if (!this.near || this.age-this.lastNear>=.65 || Math.hypot(boss.x-this.near.x,boss.z-this.near.z)>=6) {
      this.lastNear=this.age;
      this.near={x:boss.x,z:boss.z};
      req.near=this.sample(boss,60,.5);
    }
    if (!this.far || this.age-this.lastFar>=2 || Math.hypot(boss.x-this.far.x,boss.z-this.far.z)>=28) {
      this.lastFar=this.age;
      this.far={x:boss.x,z:boss.z};
      req.far=this.sample(boss,68,4);
    }
    return req;
  }
}
