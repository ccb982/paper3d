// Game-world fire trigger entities. Logical state is independent of visual leases.
// No rigid body, mesh, material, shader, texture or separate update loop per fire.
import {type FxPoint,type FxRuntime,type FxStudioHandle} from '../../fx';
import type {Visibility} from '../visibility';
const CELL=16,MAX_LOGICAL=1024,MAX_SCALE=8,FADE_SECONDS=1.6;
const smooth=(t:number)=>{const k=Math.max(0,Math.min(1,t));return k*k*(3-2*k);};
type Fire={x:number;y:number;z:number;scale:number;seed:number;age:number;fade:number;from:number;strength:number;key:string;handle:FxStudioHandle|null;remaining:number};
export class SceneFirePool{
  private readonly live=new Set<Fire>();
  private readonly free:Fire[]=[];
  private readonly grid=new Map<string,Set<Fire>>();
  private nextSeed=1;
  private day:number|null=null;
  private burning=0;
  // Only changes to the logical footprint affect stationary vegetation.
  private revision=0;
  get heatRevision(){return this.revision;}
  get burningCount(){return this.burning;}
  /** Day-scoped transient world state. Fire records are deliberately never serialized. */
  beginDay(day:number){if(this.day!==day){this.clear();this.day=day;}}
  get size(){return this.live.size;}
  get allocated(){return this.live.size+this.free.length;}
  get visualCount(){let n=0;for(const f of this.live)if(f.handle?.visible??f.handle?.active)n++;return n;}
  ignite(x:number,groundY:number,z:number,scale=1,seed=this.nextSeed++,initialAge=0,duration=Infinity):boolean{
    if(this.live.size>=MAX_LOGICAL||![x,groundY,z,scale,seed,initialAge].every(Number.isFinite)||scale<=0||scale>MAX_SCALE)return false;
    const key=Math.floor(x/CELL)+','+Math.floor(z/CELL);
    const f=this.free.pop()??{} as Fire;
    Object.assign(f,{x,y:groundY,z,scale,seed,age:Math.max(0,initialAge),fade:-1,from:1,strength:0,key,handle:null,remaining:duration});
    this.live.add(f);this.burning++;this.revision++;let bucket=this.grid.get(key);if(!bucket)this.grid.set(key,bucket=new Set());bucket.add(f);return true;
  }
  // Contact with a virtual projectile is a non-solid environmental trigger only.
  // No damage, steering, projectile physics, targeting or terrain changes here.
  touch(from:FxPoint,to:FxPoint):boolean{
    if(!this.burning||![from.x,from.y,from.z,to.x,to.y,to.z].every(Number.isFinite))return false;
    const dx=to.x-from.x,dy=to.y-from.y,dz=to.z-from.z,l2=dx*dx+dy*dy+dz*dz;
    const margin=MAX_SCALE*.92;
    let best:Fire|null=null,bestT=Infinity;
    for(let cx=Math.floor((Math.min(from.x,to.x)-margin)/CELL);cx<=Math.floor((Math.max(from.x,to.x)+margin)/CELL);cx++){
      for(let cz=Math.floor((Math.min(from.z,to.z)-margin)/CELL);cz<=Math.floor((Math.max(from.z,to.z)+margin)/CELL);cz++){
        const bucket=this.grid.get(cx+','+cz);if(!bucket)continue;
        for(const f of bucket){if(f.fade>=0)continue;
          const y=f.y+.94*f.scale,r=.92*f.scale;
          const t=l2>0?Math.max(0,Math.min(1,((f.x-from.x)*dx+(y-from.y)*dy+(f.z-from.z)*dz)/l2)):0;
          const ex=from.x+t*dx-f.x,ey=from.y+t*dy-y,ez=from.z+t*dz-f.z;
          if(ex*ex+ey*ey+ez*ez<=r*r&&t<bestT){best=f;bestT=t;}
        }
      }
    }
    if(!best)return false;
    this.extinguish(best);return true;
  }
  private extinguish(f:Fire){if(f.fade>=0)return;f.fade=0;f.from=f.strength;this.burning--;this.revision++;}
  /** Gameplay query only: feet/actor position inside a flame volume. No camera or GPU data. */
  /** Close to a flame without requiring direct contact with the damage volume. */
  warms(x:number,y:number,z:number):boolean{
    if(!this.burning)return false;
    for(let cx=Math.floor((x-6)/CELL);cx<=Math.floor((x+6)/CELL);cx++){
      for(let cz=Math.floor((z-6)/CELL);cz<=Math.floor((z+6)/CELL);cz++){
        const bucket=this.grid.get(cx+','+cz);
        if(!bucket)continue;
        for(const f of bucket){
          if(f.fade<0&&Math.abs(y-f.y)<4&&(x-f.x)**2+(z-f.z)**2<36)return true;
        }
      }
    }
    return false;
  }
  touchActor(x:number,y:number,z:number,extinguish=false):number{
    if(!this.burning||!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z))return 0;
    const margin=.78*MAX_SCALE+.35;let count=0;
    for(let cx=Math.floor((x-margin)/CELL);cx<=Math.floor((x+margin)/CELL);cx++){
      for(let cz=Math.floor((z-margin)/CELL);cz<=Math.floor((z+margin)/CELL);cz++){
        const bucket=this.grid.get(cx+','+cz);if(!bucket)continue;
        for(const f of bucket){
          if(f.fade>=0||y<f.y-.45||y>f.y+1.8*f.scale)continue;
          const dx=x-f.x,dz=z-f.z,r=.78*f.scale+.35;
          if(dx*dx+dz*dz>r*r)continue;
          count++;if(extinguish)this.extinguish(f);
        }
      }
    }
    return count;
  }
  update(dt:number,fx:FxRuntime|null,_view:Visibility|null=null){
    dt=Math.max(0,Number.isFinite(dt)?dt:0);
    for(const f of this.live){
      if(f.fade<0 && f.remaining!==Infinity && (f.remaining-=dt)<=0)this.extinguish(f);
      if(f.age<.35)f.age+=dt;
      if(f.fade>=0){f.fade+=dt;f.strength=f.from*(1-smooth(f.fade/FADE_SECONDS));if(f.fade>=FADE_SECONDS){this.retire(f);continue;}}
      else if(f.strength<1)f.strength=smooth(f.age/.35);
      // The shared player owns all visual culling and LOD. No nearest-N limit.
      if(!fx){this.releaseVisual(f);continue;}
      if(!f.handle?.active)f.handle=fx.spawn({kind:'studio',groupId:'volume-fire-demo',x:f.x,y:f.y+.78*f.scale+.04,z:f.z,scale:f.scale,space:'upright',seed:f.seed,sustain:true});
      f.handle.setStrength(f.strength);
    }
  }
  private releaseVisual(f:Fire){f.handle?.dispose();f.handle=null;}
  private retire(f:Fire){if(f.fade<0){this.burning--;this.revision++;}this.releaseVisual(f);this.live.delete(f);const b=this.grid.get(f.key);b?.delete(f);if(!b?.size)this.grid.delete(f.key);this.free.push(f);}
  clear(){for(const f of this.live)this.retire(f);}
}
