import {Vector4} from 'three';
import type {Visibility} from '../visibility';

// The meteor's original surface burn lifetime. Effects are transient terrain
// material inputs, not decals or saved terrain edits.
export const SCORCH_LIFETIME=145;
export const SCORCH_STRIP_CAP=16;
const RECORD_CAP=32;
const ROW_SAMPLES=6;
export const scorchUniforms={
  uScorchCount:{value:0},
  uScorchAxes:{value:Array.from({length:SCORCH_STRIP_CAP},()=>new Vector4())},
  // halfSpan between outside samples, row-center offset, radius, age.
  uScorchShape:{value:Array.from({length:SCORCH_STRIP_CAP},()=>new Vector4())},
  uScorchHeight:{value:Array.from({length:SCORCH_STRIP_CAP*3},()=>new Vector4())},
};
type Strip={x:number;z:number;cos:number;sin:number;span:number;offset:number;radius:number;age:number;height:Float32Array};
type Candidate={site:Strip;distance:number};
/** World-owned strip scorch records. Only actual ignition creates a record;
 * the same footprint remains when the gameplay wall transfers to ordinary fire.
 * Age advances in simulation even when the renderer cannot see the wall. */
export class GroundScorchStripPool {
  private readonly records:Strip[]=[];
  private readonly free:Strip[]=[];
  private readonly candidates:Candidate[]=[];
  get size(){return this.records.length;}
  ignite(x:number,z:number,cos:number,sin:number,span:number,offset:number,radius:number,nodes:readonly {y:number}[],age=0){
    if(nodes.length!==ROW_SAMPLES*2||age>=SCORCH_LIFETIME||
      ![x,z,cos,sin,span,offset,radius,age].every(Number.isFinite)||span<=0||offset<0||radius<=0||nodes.some(n=>!Number.isFinite(n.y)))return;
    const site=this.records.length>=RECORD_CAP?this.records.shift()!:this.free.pop()??{height:new Float32Array(ROW_SAMPLES*2)} as Strip;
    Object.assign(site,{x,z,cos,sin,span,offset,radius,age:Math.max(0,age)});
    for(let i=0;i<site.height.length;i++)site.height[i]=nodes[i].y;
    this.records.push(site);
  }
  advance(dt:number){
    const delta=Math.max(0,Number.isFinite(dt)?dt:0);
    for(let i=this.records.length-1;i>=0;i--){
      const s=this.records[i];s.age+=delta;
      if(s.age>=SCORCH_LIFETIME){this.free.push(s);this.records.splice(i,1);}
    }
  }
  present(view:Visibility|null){
    const u=scorchUniforms;
    u.uScorchCount.value=0;this.candidates.length=0;
    if(!view)return;
    for(const site of this.records){const distance=view.distance(site.x,site.z);
      if(distance<=110)this.candidates.push({site,distance});
    }
    // Prefer hot footprints over cooling history at the shared GPU limit.
    this.candidates.sort((a,b)=>Number(a.site.age>=30)-Number(b.site.age>=30)||a.distance-b.distance);
    for(const {site:s} of this.candidates){
      const i=u.uScorchCount.value;if(i>=SCORCH_STRIP_CAP)break;
      u.uScorchCount.value++;
      u.uScorchAxes.value[i].set(s.x,s.z,s.cos,s.sin);
      u.uScorchShape.value[i].set(s.span,s.offset,s.radius,s.age);
      for(let j=0;j<3;j++){const k=j*4;u.uScorchHeight.value[i*3+j].set(s.height[k],s.height[k+1],s.height[k+2],s.height[k+3]);}
    }
  }
  clear(){this.free.push(...this.records);this.records.length=0;this.candidates.length=0;scorchUniforms.uScorchCount.value=0;}
}
