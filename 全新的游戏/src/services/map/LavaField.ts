import type {RasterMap} from './RasterMap';
import {hash2,vnoise} from './TerrainNoise';
import {queryStaticObstaclesInto,type StaticObstacle} from '../physics/StaticObstacleRegistry';

// One square metre per cell. Volume in m³ is also depth in metres.
// The GPU surface and contact damage both read these same temporary cells.
export const LAVA={
  layers:2, delay:.75, supply:4.5, rate:3, step:.125, cap:192, outlets:6,
  cool:13, maxDepth:.84, damage:9, tick:.5, hot:.24, edge:.515,
} as const;
export interface LavaProfile{fill:number;heat:number;volume:number;vx:number;vz:number}
export interface LavaCell extends LavaProfile{
  x:number;z:number;bed:number;roughness:number;
  incoming:number;outgoing:number;enthalpy:number;flowX:number;flowZ:number;meltedAt:number;
}
type Spring={x:number;z:number;bed:number;age:number};
type Pulse=(x:number,y:number,z:number,kind:'pressure'|'eruption'|'cooling')=>void;
const key=(x:number,z:number)=>x*1048576+z;
const axes=[0,1,0,-1,0];
const clamp=(a:number)=>Math.max(0,Math.min(1,a));

export class LavaField{
  readonly cells=new Map<number,LavaCell>();
  readonly springs:Spring[]=[];
  private obstacles:StaticObstacle[]=[];
  private reserved=0;
  private bucket=0;
  private sample={} as LavaProfile;
  private pending=new Map<number,LavaCell>();
  private dest:Array<LavaCell|undefined>=[];
  private weights=new Float32Array(4);
  revision=0;
  constructor(readonly map:RasterMap,private pulse:Pulse){}
  get active(){return !!(this.springs.length||this.cells.size);}
  clear(){
    this.springs.length=this.bucket=this.obstacles.length=this.dest.length=0;
    this.cells.clear();this.pending.clear();this.revision++;
  }
  cell(x:number,z:number){return this.cells.get(key(x,z));}
  // No generation on a stream boundary, no lava on a different biome, roof or water.
  bed(x:number,z:number){
    const cx=Math.floor(x/60),cz=Math.floor(z/60),c=this.map.getChunkData(cx,cz);
    if(!c?.landform||c.presetKey!=='impact'||c.groupKey!=='siesta')return NaN;
    const i=Math.floor((x-cx*60)/4)+15*Math.floor((z-cz*60)/4);
    const id=c.blockTypes[i];
    if((id!==11&&id!==13&&id!==19&&id!==20)||c.chestSites?.[i]||c.building?.reserved[i]||
      Number.isFinite(c.caveCap?.[i]))return NaN;
    const y=this.map.surfaceHeightAt(x,z);
    return this.map.underRoof(x,y+.04,z)?NaN:y;
  }
  // Test each channel where it crosses a possible wall. Static obstacle
  // rectangles use the same local axes as the collision registry.
  private blocked(x:number,z:number,y:number){
    queryStaticObstaclesInto(x,z,.25,this.obstacles);
    for(const o of this.obstacles){
      if(o.y+o.hy<y+.08||o.y-o.hy>y+.29)continue;
      const dx=x-o.x,dz=z-o.z;
      if(o.hw!==undefined&&o.hl!==undefined){
        const c=Math.cos(o.yaw??0),s=Math.sin(o.yaw??0);
        if(Math.abs(dx*c-dz*s)<=o.hw+.23&&Math.abs(dx*s+dz*c)<=o.hl+.23)return true;
      }else if(dx*dx+dz*dz<(o.r+.2)**2)return true;
    }
    return false;
  }
  open(x:number,z:number){
    const y=this.bed(x,z);
    return Number.isFinite(y)&&!this.blocked(x,z,y)?y:NaN;
  }
  /** Called only after a real player terrain hit committed the new crater. */
  breach(wx:number,wz:number,hitY?:number){
    const x=Math.floor(wx),z=Math.floor(wz),u=x+.5,v=z+.5;
    const y=this.bed(u,v);
    if(!Number.isFinite(y)||this.springs.length>=LAVA.outlets||this.cells.size>=LAVA.cap||
       (hitY!==undefined&&Math.abs(hitY-this.map.surfaceHeightAt(wx,wz))>.65)||
       this.map.levelAtWorld(x,z)<LAVA.layers||this.blocked(u,v,y))return false;
    if(this.cell(x,z))return false;
    let promised=this.cells.size;
    for(const s of this.springs){
      if((s.x-x)**2+(s.z-z)**2<9)return false;
      if(!this.cell(s.x,s.z))promised++;
    }
    if(promised>=LAVA.cap)return false;
    this.springs.push({x,z,bed:y,age:0});
    this.pulse(u,y,v,'pressure');return true;
  }
  private create(x:number,z:number,bed:number):LavaCell{
    // Cool rock and porous ash form broad lobes even on an exactly level table.
    const roughness=.28*hash2(x,z,this.map.worldSeed+833)+.72*vnoise(.46*x+.21*z,.46*z-.21*x,this.map.worldSeed+901);
    return {x,z,bed,roughness,volume:0,heat:0,vx:0,vz:0,incoming:0,outgoing:0,enthalpy:0,flowX:0,flowZ:0,fill:0,meltedAt:-1};
  }
  private feed(){
    const dt=LAVA.step;
    for(let j=this.springs.length-1;j>=0;j--){
      const s=this.springs[j],x=s.x+.5,z=s.z+.5;
      s.age+=dt;
      const y=s.bed=this.bed(x,z);
      if(!Number.isFinite(y)||s.age>=LAVA.delay+LAVA.supply){
        this.springs.splice(j,1);
        if(Number.isFinite(y))this.pulse(x,y,z,'cooling');
        continue;
      }
      if(s.age<LAVA.delay)continue;
      let a=this.cell(s.x,s.z);
      if(!a){
        if(this.cells.size>=LAVA.cap)continue;
        a=this.create(s.x,s.z,y);this.cells.set(key(s.x,s.z),a);
      }
      if(s.age===LAVA.delay)this.pulse(x,y,z,'eruption');
      a.volume=Math.min(LAVA.maxDepth,a.volume+LAVA.rate*dt);a.heat=1;
    }
  }
  // Two phases: every outgoing flux samples the old heads, then all cells
  // commit together. Iteration order cannot send lava across an entire map.
  private flux(a:LavaCell){
    if(a.volume<=.045||a.heat<=LAVA.hot)return;
    const x=a.x,z=a.z;
    let total=0;
    for(let i=0;i<4;i++){
      this.weights[i]=0;
      const dx=axes[i],dz=axes[i+1],tx=x+dx,tz=z+dz;
      const id=key(tx,tz);
      let b=this.cells.get(id)??this.pending.get(id);
      if(!b&&this.cells.size+this.pending.size+this.reserved>=LAVA.cap)continue;
      const bed=b?.bed??this.bed(tx+.5,tz+.5);
      if(!Number.isFinite(bed)||bed>a.bed+.48||bed<a.bed-1.25)continue;
      const head=a.bed+a.volume;
      const gap=head-bed-(b?.volume??0);
      if(gap<.028)continue;
      const u=x+.5+dx*.5,v=z+.5+dz*.5;
      const sill=this.map.surfaceHeightAt(u,v);
      if(sill>head+.015||this.blocked(u,v,Math.max(bed,a.bed)))continue;
      if(!b){
        if(this.blocked(tx+.5,tz+.5,bed))continue;
        b=this.create(tx,tz,bed);this.pending.set(id,b);
      }
      const rate=Math.min(.46,gap-.018,head-sill+.025)*(.2+1.45*b.roughness);
      this.weights[i]=rate;this.dest[i]=b;total+=rate;
    }
    if(total<=0)return;
    const split=Math.min(.19,(a.volume-.033)*.74/total);
    for(let i=0;i<4;i++){
      const amount=this.weights[i]*split;
      if(!amount)continue;
      const b=this.dest[i]!;
      a.outgoing+=amount;b.incoming+=amount;b.enthalpy+=amount*a.heat;
      const dx=axes[i]*amount,dz=axes[i+1]*amount;
      a.flowX+=dx;a.flowZ+=dz;b.flowX+=dx;b.flowZ+=dz;
    }
  }
  private step(){
    this.feed();
    for(const [id,a] of this.cells){
      a.bed=this.bed(a.x+.5,a.z+.5);
      if(!Number.isFinite(a.bed))this.cells.delete(id);
    }
    // Do not let an older tongue consume the slot promised to a warned outlet.
    this.reserved=0;
    for(const s of this.springs)if(!this.cell(s.x,s.z))this.reserved++;
    for(const a of this.cells.values())this.flux(a);
    for(const [id,a] of this.pending)this.cells.set(id,a);
    this.pending.clear();
    for(const [id,a] of this.cells){
      const held=a.volume-a.outgoing;
      a.volume=held+a.incoming;
      const t=(held*a.heat+a.enthalpy)/Math.max(.0001,a.volume);
      a.heat=clamp(t-LAVA.step/LAVA.cool*(1.31-.46*clamp(a.volume*5)+.39*(.5-a.roughness)));
      if(a.heat<=0||a.volume<.0001){this.cells.delete(id);continue;}
      a.vx=.67*a.vx+.33*Math.tanh(a.flowX*12);
      a.vz=.67*a.vz+.33*Math.tanh(a.flowZ*12);
      a.fill=clamp(a.volume/.067)*clamp(a.heat*3.48);
      const snow=this.map.snow;
      if(a.heat>LAVA.hot&&a.fill>=LAVA.edge&&snow?.lowland&&snow.refill(false)-a.meltedAt>.009){
        snow.meltVolcanicCell(a.x,a.z);a.meltedAt=snow.refill(false);
      }
      a.incoming=a.outgoing=a.enthalpy=a.flowX=a.flowZ=0;
    }
    this.revision++;
  }
  advance(dt:number,onStep?:()=>void){
    if(!this.active||dt<=0||!Number.isFinite(dt))return;
    this.bucket+=dt;
    while(this.bucket+1e-9>=LAVA.step&&this.active){
      this.bucket-=LAVA.step;this.step();onStep?.();
    }
    if(!this.active)this.bucket=0;
  }
  // Evaluate the same four samples for a foot contact and a mesh vertex.
  profile(a:LavaCell,u:number,v:number,out:LavaProfile){
    const du=Math.abs(u-.5),dv=Math.abs(v-.5);
    const bx=a.x+Math.sign(u-.5),bz=a.z+Math.sign(v-.5);
    const b=this.cell(bx,a.z),c=this.cell(a.x,bz),d=this.cell(bx,bz);
    const w=(1-du)*(1-dv),s=du*(1-dv),t=(1-du)*dv,q=du*dv;
    const A=w*a.fill,B=s*(b?.fill??0),C=t*(c?.fill??0),D=q*(d?.fill??0);
    out.fill=A+B+C+D;
    out.heat=(A*a.heat+B*(b?.heat??0)+C*(c?.heat??0)+D*(d?.heat??0))/Math.max(.0001,out.fill);
    out.volume=w*a.volume+s*(b?.volume??0)+t*(c?.volume??0)+q*(d?.volume??0);
    out.vx=w*a.vx+s*(b?.vx??0)+t*(c?.vx??0)+q*(d?.vx??0);
    out.vz=w*a.vz+s*(b?.vz??0)+t*(c?.vz??0)+q*(d?.vz??0);
  }
  hotAt(x:number,y:number,z:number){
    const ix=Math.floor(x),iz=Math.floor(z);
    const a=this.cell(ix,iz);
    if(!a)return false;
    this.profile(a,x-ix,z-iz,this.sample);
    if(this.sample.fill<LAVA.edge||this.sample.heat<LAVA.hot)return false;
    const bed=this.map.surfaceHeightAt(x,z);
    return y>=bed-.26&&y<=bed+Math.min(.55,this.sample.volume)+.18;
  }
}
