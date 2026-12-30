import * as THREE from 'three';
import type { FxPoint, FxRuntime, FxStudioHandle } from '../../fx';
import type { FxFrame } from '../../fx/runtime/FxFrame';
import { BallisticTrails } from '../../fx/channels/studio/BallisticTrails';
import type {ItemSource} from '../../systems/inventory/ItemManager';

const guns={
  player:   {color:new THREE.Color(0xffb535),radius:.075,length:2.2,flash:.67,hit:.83},
  arrow:    {color:new THREE.Color(0xb5df81),radius:.041,length:1.2,flash:.47,hit:.68},
  fireball: {color:new THREE.Color(0xff4b15),radius:.102,length:1.35,flash:.76,hit:1.06},
  turret:   {color:new THREE.Color(0xc676ff),radius:.065,length:1.8,flash:.53,hit:.77},
};
export type GunKind=keyof typeof guns;
// The outer forks in the reference span about one viewport height. The
// authored quad is wider because the corners and tapered tips are transparent.
export const DAWN_GROUP='dawn-burst-demo';
const DAWN_MAX_SCALE=7.35;
const DAWN_HALF_SPAN=1.08*(.6+.65*.92);
export function dawnBurstScale(frame:FxFrame|undefined,p:FxPoint){
  const view=frame?.view;
  if(!view)return DAWN_MAX_SCALE;
  // A billboard lies at a single depth. Using a sphere's near face here
  // would shrink exactly the large close impacts we want to preserve.
  const m=view.viewMatrix.elements;
  const depth=view.perspective?-(m[2]*p.x+m[6]*p.y+m[10]*p.z+m[14]):1;
  const projectionX=Math.abs(frame?.camera?.projectionMatrix.elements[0]??view.projectionY);
  const span=1.18*Math.max(.05,depth)/Math.max(projectionX,view.projectionY);
  return Math.min(DAWN_MAX_SCALE,span/DAWN_HALF_SPAN);
}
type ShotSource={readonly position:FxPoint;readonly isActive:boolean};
type Shot={bullet:ShotSource;gun:GunKind;tail:THREE.Vector3;lastHit:number};
type Anchor={handle:FxStudioHandle;at:FxPoint;lift:number};
type Direction={dirX:number;dirY:number;dirZ:number};
export interface ShotEffects {
  fired(b:ShotSource,direction:Direction):void;
  hit(b:ShotSource,p:FxPoint,dawnBurst?:boolean):boolean;
  recycle(b:ShotSource):void;
}

export const materialFx=['raw_rock','polyester','sugar','iron_grain','ketone','device','herb','flower','berry','wood'];
export const consumableFx=['monster_cat','gummy_honey_candy','frostnova_spicy_candy'];
export const equipFx=['shu_jie_xx','yuandeng','yusheng_mengmengxiang'];
export const deployFx=['kaltsit_drone','zuzong','cover','tumu_laojie','washing_machine','hair_dryer','ifrit_residual_flame'];

/** Game events choose editor groups. FxRuntime still owns timing, sorting, LOD and the draw budget. */
export class FieldEffects {
  private readonly trails:BallisticTrails;
  private readonly shots=new Map<ShotSource,Shot>();
  private readonly pool:Shot[]=[];
  private readonly following:Anchor[]=[];
  private readonly nextPickup=new Map<string,number>();
  private readonly unregister:()=>void;
  private clock=0;
  private nextPickupCleanup=0;
  private frame?:FxFrame;
  constructor(private fx:FxRuntime,scene:THREE.Scene,private exploring:()=>boolean){
    this.trails=new BallisticTrails(scene,0,68); // shared across non-player projectile pools
    this.unregister=fx.registerWorldPresentation((dt,_cam,frame)=>this.update(dt,frame));
  }
  private play(groupId:string,p:FxPoint,lift:number,scale:number,angle=0,follow=false){
    if(!this.exploring()||!groupId)return;
    const y=p.y+lift;
    // When disembarking, the previous frame can still have the ship camera.
    // Let Studio cull moving attachments against the current camera instead.
    if(!follow&&this.frame&&!this.frame.visible(p.x,y,p.z,scale*1.8))return;
    return this.fx.spawn({kind:'studio',groupId,x:p.x,y,z:p.z,scale,angle});
  }
  private attach(id:string,p:FxPoint,lift:number,scale:number){
    const handle=this.play('field-'+id,p,lift,scale,0,true);
    if(handle?.active)this.following.push({handle,at:p,lift});
  }
  item(event:'use'|'grant',id:string,p:FxPoint){
    if(event==='use'){
      if(consumableFx.includes(id))this.attach(id,p,1.04,1.02);
    }else if(materialFx.includes(id)&&this.clock>=(this.nextPickup.get(id)??0)){
      // Several stacks from the same mining pulse share one glint.
      this.nextPickup.set(id,this.clock+.23);
      this.attach(id,p,1.18,.83);
    }
  }
  feedback(event:'use'|'grant',id:string,actor:FxPoint,source?:ItemSource,point?:FxPoint){
    if(event==='grant'&&(source==='gather'||source==='enemy_drop')){
      if(point)this.worldGrant(id,point);
      return; // Never substitute the player's position for a remote resource.
    }
    this.item(event,id,actor);
  }
  /** World resource rewards are independent of who mined them. A completed
   * hit stays in its original world position, even when the player moves. */
  worldGrant(id:string,p:FxPoint){
    if(!materialFx.includes(id)||![p.x,p.y,p.z].every(Number.isFinite))return;
    const key=id+':'+Math.floor(p.x/2)+','+Math.floor(p.y/2)+','+Math.floor(p.z/2);
    if(this.clock<(this.nextPickup.get(key)??0))return;
    const h=this.play('field-'+id,p,.25,.83);
    if(h?.active)this.nextPickup.set(key,this.clock+.23);
  }
  equipped(id:string,p:FxPoint){
    if(equipFx.includes(id))this.attach(id,p,id==='yuandeng'?.18:.92,1.02);
  }
  deploy(id:string,p:FxPoint){
    if(id==='floor_slab')id='tumu_laojie';
    if(id!=='merge'&&!deployFx.includes(id))return;
    const onGround=id==='cover'||id==='tumu_laojie'||id==='zuzong';
    this.play('field-'+id,p,onGround?.17:id==='kaltsit_drone'?0:.48,id==='merge'?1.45:1);
  }
  private direction(x:number,y:number,z:number){
    const e=this.frame?.camera?.matrixWorldInverse.elements;
    if(!e)return 0;
    const dx=x*e[0]+y*e[4]+z*e[8],dy=x*e[1]+y*e[5]+z*e[9];
    return dx*dx+dy*dy<1e-6?0:Math.atan2(-dx,dy)*180/Math.PI;
  }
  gun(gun:GunKind):ShotEffects {
    const settings=guns[gun];
    const recycle=(bullet:ShotSource)=>{
      const shot=this.shots.get(bullet);
      if(shot){this.shots.delete(bullet);this.pool.push(shot);}
    };
    return {
      fired:(bullet,d)=>{
        const p=bullet.position;
        recycle(bullet);
        const shot=this.pool.pop()??{bullet,gun,tail:new THREE.Vector3(),lastHit:0};
        shot.bullet=bullet;shot.gun=gun;shot.tail.copy(p);shot.lastHit=-Infinity;
        this.shots.set(bullet,shot);
        // Player projectiles use the authored FTX body only; their real impacts remain separate.
        if(gun!=='player')this.play('field-fire-'+gun,p,0,settings.flash,this.direction(d.dirX,d.dirY,d.dirZ));
      },
      hit:(bullet,p,dawnBurst=false)=>{
        const shot=this.shots.get(bullet);
        if(!shot)return false;
        const a=shot.tail,angle=this.direction(a.x-p.x,a.y-p.y,a.z-p.z);
        // Start a new segment at the actual impact. Never draw across a bounce.
        a.copy(p);
        // The first enemy contact can follow a ground bounce in the same step.
        // Keep the authored thorns upright. Later contacts only play ricochets.
        const burst=gun==='player'&&dawnBurst;
        if(!burst&&this.clock-shot.lastHit<.045)return true;
        shot.lastHit=this.clock;
        if(burst){
          const handle=this.play(DAWN_GROUP,p,0,dawnBurstScale(this.frame,p));
          if(!handle||handle.active)return true;
          // An older installed package can still provide the regular hit.
        }
        // A culled hit is already handled. Only a rejected Studio request needs the legacy effect.
        return this.play('field-hit-'+gun,p,.055,settings.hit,angle)?.active??true;
      },
      recycle,
    };
  }
  private update(dt:number,frame:FxFrame){
    this.clock+=dt;
    if(this.clock>=this.nextPickupCleanup){
      this.nextPickupCleanup=this.clock+1;
      for(const [key,until] of this.nextPickup)if(until<=this.clock)this.nextPickup.delete(key);
    }
    this.frame=frame;
    this.trails.clear();
    for(let i=this.following.length-1;i>=0;i--){
      const {handle,at,lift}=this.following[i];
      if(!handle.active){this.following.splice(i,1);continue;}
      handle.setPosition(at.x,at.y+lift,at.z);
    }
    if(!this.exploring())return;
    for(const shot of this.shots.values()){
      const {bullet,tail,gun}=shot;
      if(!bullet.isActive)continue;
      const p=bullet.position,look=guns[gun];
      const x=p.x-tail.x,y=p.y-tail.y,z=p.z-tail.z;
      const k=Math.min(1,look.length/Math.max(.001,Math.hypot(x,y,z)));
      tail.set(p.x-x*k,p.y-y*k,p.z-z*k);
      if(gun!=='player')this.trails.tracer(frame,p,x*k,y*k,z*k,look.radius,look.color);
    }
    this.trails.flush();
  }
  dispose(){
    this.unregister();
    this.trails.dispose();
    for(const a of this.following)a.handle.dispose();
    this.shots.clear();this.following.length=this.pool.length=0;
    this.nextPickup.clear();
  }
}
