import type * as THREE from 'three';
import {buildVisibility,type Visibility} from '../../services/visibility';

// One frame's visible rendering budget; idle and culled releases never charge it.
export type FxCost={calls:number;instances:number;coverage:number;reads:number;volume:number};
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
  // Coverage/read/ray budgets use a common 240px reference footprint.
  area(pixels:number){return Math.min(4,(Math.max(0,pixels)/240)**2); }
  claim(cost:FxCost){
    if(KEYS.some(k=>!Number.isFinite(cost[k])||this.used[k]+cost[k]>LIMIT[k]))return false;
    for(const k of KEYS)this.used[k]+=cost[k];return true;
  }
  simple(calls:number,instances:number,pixels:number,reads=1){
    const coverage=this.area(pixels);
    return this.claim({calls,instances,coverage,reads:coverage*reads,volume:0});
  }
}
