import type * as THREE from 'three';
import {buildVisibility,type Visibility} from '../../services/visibility';

// One frame's visible rendering budget; idle and culled releases never charge it.
export type FxCost={calls:number;instances:number;coverage:number;reads:number;volume:number};
// Near visible effects keep authored quality. The shared limits are soft for
// near effects and remain strict for distant effects; record real cost either way.
export const FX_FULL_DISTANCE=50;
const LIMIT:FxCost={calls:48,instances:256,coverage:5,reads:12,volume:12};
const KEYS=Object.keys(LIMIT) as (keyof FxCost)[];
export class FxFrame {
  readonly view:Visibility|null;
  readonly used:FxCost={calls:0,instances:0,coverage:0,reads:0,volume:0};
  constructor(readonly camera?:THREE.Camera,readonly height=720,view?:Visibility|null){
    this.view=view??(camera?buildVisibility(camera):null);
  }
  visible(x:number,y:number,z:number,r:number){return !this.view||this.view.intersectsSphere(x,y,z,r*1.08+.10);}
  pixels(x:number,y:number,z:number,r:number){return this.view?.projectedDiameter(x,y,z,r,this.height)??Infinity;}
  near(x:number,y:number,z:number,r=0){
    const v=this.view;return !v||Math.hypot(x-v.camX,y-v.camY,z-v.camZ)<=FX_FULL_DISTANCE+Math.max(0,r);
  }
  // Coverage/read/ray budgets use a common 240px reference footprint.
  area(pixels:number){return Math.min(4,(Math.max(0,pixels)/240)**2); }
  claim(cost:FxCost,protectedNear=false){
    if(KEYS.some(k=>!Number.isFinite(cost[k])||cost[k]<0))return false;
    if(!protectedNear&&KEYS.some(k=>this.used[k]+cost[k]>LIMIT[k]))return false;
    for(const k of KEYS)this.used[k]+=cost[k];return true;
  }
  simple(calls:number,instances:number,pixels:number,reads=1,protectedNear=false){
    const coverage=this.area(pixels);
    return this.claim({calls,instances,coverage,reads:coverage*reads,volume:0},protectedNear);
  }
}
