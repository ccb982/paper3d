import type {Entity} from './Entity';
import type {EntityManager} from './EntityManager';

/** Simplified local upright boxes for a fixed interactive structure.
 * Register each part through the normal body lifecycle: collisions and character
 * support come from the same collider, never a separate heightfield override.
 * The view owns this handle; unloading the view destroys all of its bodies. */
export interface SiteBox {
  x:number;y:number;z:number;hx:number;hy:number;hz:number;
}
export class FixedSiteBody {
  private parts:readonly SiteBox[]|undefined;
  private bodies:Entity[]=[];
  private x=NaN;private y=NaN;private z=NaN;private yaw=NaN;
  constructor(private readonly em:EntityManager){}
  sync(x:number,y:number,z:number,yaw:number,parts:readonly SiteBox[]):void{
    const physics=this.em.physics;
    if(!physics)return; // pure logic/visual tests
    const replace=this.parts!==parts||this.yaw!==yaw;
    if(!replace&&x===this.x&&y===this.y&&z===this.z)return;
    if(replace)this.clear();
    this.parts=parts;this.x=x;this.y=y;this.z=z;this.yaw=yaw;
    const c=Math.cos(yaw),s=Math.sin(yaw);
    const rotation={x:0,y:Math.sin(yaw*.5),z:0,w:Math.cos(yaw*.5)};
    for(let i=0;i<parts.length;i++){
      const b=parts[i],px=x+b.x*c+b.z*s,py=y+b.y,pz=z-b.x*s+b.z*c;
      if(replace){
        const e=this.em.create({kind:'structure',x:px,y:py,z:pz,physics:{type:'fixed',options:{
          shape:{type:'cuboid',hx:b.hx,hy:b.hy,hz:b.hz},rotation,characterSurface:'step',
        }}});
        this.bodies.push(e);
      }else{
        const e=this.bodies[i];
        if(e.rigidBody)physics.setPosition(e.rigidBody.handle,px,py,pz);
        Object.assign(e.position,{x:px,y:py,z:pz});
      }
    }
  }
  clear():void{
    for(const e of this.bodies)this.em.destroy(e.id);
    this.bodies.length=0;this.parts=undefined;
  }
}
