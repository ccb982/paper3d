import { METRES_PER_GAME_UNIT as unit, type Point, type Request, type HeightPatch } from '@haimao/contract';

type XZ = Pick<Point,'x'|'z'>;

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
  constructor(readonly origin: XZ, private readonly height: (x:number,z:number,y:number)=>number) {}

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
    const values = new Float32Array(size*size);
    for (let j=0; j<size; j++) for (let i=0; i<size; i++) {
      const h = this.height(x+(i+.5)*stride,z+(j+.5)*stride,p.y);
      values[j*size+i] = (Number.isFinite(h) ? h : 0)*unit;
    }
    return {x:(x-this.origin.x)*unit,z:(z-this.origin.z)*unit,size,spacing:stride*unit,values};
  }
  read(dt:number, boss:Point, player:Point, ship:Point, forward:XZ, alive:boolean, afloat:boolean):Request {
    this.age += dt;
    if (this.prev && dt > 0) {
      const vx = (player.x-this.prev.x)/dt, vz = (player.z-this.prev.z)/dt;
      // 复活换位和场景切换不产生虚假的超高速预判。
      const weight = 1-Math.exp(-dt/.1);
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
      req.near=this.sample(boss,40,.75);
    }
    if (!this.far || this.age-this.lastFar>=2 || Math.hypot(boss.x-this.far.x,boss.z-this.far.z)>=28) {
      this.lastFar=this.age;
      this.far={x:boss.x,z:boss.z};
      req.far=this.sample(boss,68,4);
    }
    return req;
  }
}
