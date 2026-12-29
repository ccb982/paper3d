import type {FxRuntime,FxStudioHandle,FxPoint} from '../../fx';
import type {FxFrame} from '../../fx/runtime/FxFrame';
import {PERSISTENT_FX_MAX_DISTANCE} from '../../fx';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';

/** Gameplay supplies the very same support centers/radius used by ally stats.
 * Only presentation is handled here. No independent shader, noise, or clock. */
export interface SupportZone {id:string;position:FxPoint;radius:number}
type Lease={handle:FxStudioHandle;radius:number;position:{x:number;y:number;z:number}};
export class SupportZoneEffects {
  private leases=new Map<string,Lease>();
  private scanIn=0;
  private unregister:()=>void;
  constructor(private fx:FxRuntime,private zones:()=>SupportZone[]|null,
    private height:(x:number,z:number,referenceY:number)=>number){
    this.unregister=fx.registerWorldPresentation((dt,_cam,frame)=>this.update(dt,frame));
  }
  private update(dt:number,frame:FxFrame){
    this.scanIn-=dt;if(this.scanIn>0)return;this.scanIn=.25;
    const source=this.zones();
    if(!source){this.clear();return;}
    const camera=frame.view;
    const distance=(p:FxPoint)=>camera?Math.hypot(p.x-camera.camX,p.y-camera.camY,p.z-camera.camZ):0;
    const wanted=source.filter(c=>c.radius>0&&distance(c.position)<=PERSISTENT_FX_MAX_DISTANCE+c.radius&&
      frame.visible(c.position.x,c.position.y,c.position.z,c.radius*1.45))
      .sort((a,b)=>distance(a.position)-distance(b.position)).slice(0,MOBILE_RUNTIME?4:8);
    const ids=new Map(wanted.map(c=>[c.id,c.radius]));
    for(const [id,lease] of this.leases)if(!ids.has(id)||!lease.handle.active||lease.radius!==ids.get(id)){
      lease.handle.dispose();this.leases.delete(id);
    }
    for(const c of wanted){
      const radius=c.radius,p=c.position,existing=this.leases.get(c.id);
      if(existing){existing.position.x=p.x;existing.position.y=p.y;existing.position.z=p.z;existing.handle.setPosition(p.x,p.y,p.z);continue;}
      const pos={x:p.x,y:p.y,z:p.z};
      const handle=this.fx.spawn({kind:'studio',groupId:'support-zone',space:'ground',sustain:true,
        x:p.x,y:p.y,z:p.z,scale:radius,quality:MOBILE_RUNTIME?'mobile':undefined,groundSurface:(x,z)=>this.height(x,z,pos.y)});
      if(handle.active)this.leases.set(c.id,{handle,radius,position:pos});
    }
  }
  private clear(){for(const l of this.leases.values())l.handle.dispose();this.leases.clear();}
  dispose(){this.unregister();this.clear();}
}
