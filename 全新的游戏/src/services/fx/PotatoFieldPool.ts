import type * as THREE from 'three';
import type {FxPoint,FxRuntime,FxStudioHandle} from '../../fx';
import type {Visibility} from '../visibility';
import type {EntityBase} from '../../entity/EntityBase';
import type {SwarmSystem} from '../../systems/swarm/SwarmSystem';
import {applyDamage} from '../combat/DamagePipeline';
import {DEPLOY_ITEM_RADIUS} from './DeployItemArc';
import {SpellCastPresentation,makeCastVisual,sampleCastVisual,cancelCastVisual,type SpellCastVisual} from './SpellCastPresentation';
import {POTATO_ITEM} from '../../systems/inventory/GardenHarvest';

export const POTATO=Object.freeze({itemId:POTATO_ITEM,growSeconds:120,radius:6,attackRatio:.5,slow:.55,tickSeconds:.5});
type Plant={pos:FxPoint;age:number;damage:number;cast:SpellCastVisual;handle:FxStudioHandle|null};
const MAX_PLANTS=32;
/** Day-local timed hazard, not a permanent ally. Logic ticks independently of FX visibility. */
export class PotatoFieldPool{
  private readonly plants:Plant[]=[];
  private readonly flights=new Set<SpellCastVisual>();
  private presentation:SpellCastPresentation|null=null;
  private clock=0;
  private seed=0;
  get count(){return this.plants.length;}
  get canPlace(){return this.count<MAX_PLANTS;}
  get castReady(){return this.presentation?.ready??false;}
  get matureCount(){return this.plants.filter(p=>p.age>=POTATO.growSeconds).length;}
  preloadPresentation(fx:FxRuntime|null,scene:THREE.Scene|null){
    if(fx&&scene&&!this.presentation)this.presentation=new SpellCastPresentation(scene,fx,()=>this.flights,POTATO.itemId,true);
  }
  cast(from:FxPoint,to:FxPoint,attackPower:number):boolean{
    if(!this.canPlace||![from.x,from.y,from.z,to.x,to.y,to.z,attackPower].every(Number.isFinite)||Math.hypot(to.x-from.x,to.z-from.z)>DEPLOY_ITEM_RADIUS+1e-5)return false;
    const cast=makeCastVisual(from,{x:to.x,y:to.y+.35,z:to.z},++this.seed);
    this.plants.push({pos:{...to},age:-cast.arc.duration,damage:Math.max(1,Math.round(attackPower*POTATO.attackRatio)),cast,handle:null});
    this.flights.add(cast);return true;
  }
  advance(dt:number){
    const delta=Math.max(0,Number.isFinite(dt)?dt:0);
    for(const p of this.plants){
      const was=p.age;p.age+=delta;
      if(was<0){
        sampleCastVisual(p.cast,1+p.age/p.cast.arc.duration);
        if(p.age>=0){this.flights.delete(p.cast);p.cast.planted=true;}
      }
      if(p.age>=POTATO.growSeconds)p.cast.planted=false;
    }
  }
  damageAt(x:number,y:number,z:number){
    let damage=0;
    for(const p of this.plants){
      if(p.age<POTATO.growSeconds||Math.abs(y-p.pos.y)>3.2)continue;
      if((x-p.pos.x)**2+(z-p.pos.z)**2<=POTATO.radius**2)damage=Math.max(damage,p.damage);
    }
    return damage;
  }
  speedScale=(x:number,y:number,z:number)=>this.damageAt(x,y,z)>0?POTATO.slow:1;
  tickDamage(dt:number,enemies:readonly EntityBase[],swarm:SwarmSystem){
    if(!this.plants.some(p=>p.age>=POTATO.growSeconds)){this.clock=0;return;}
    this.clock+=Math.max(0,Number.isFinite(dt)?dt:0);
    if(this.clock+1e-8<POTATO.tickSeconds)return;
    this.clock%=POTATO.tickSeconds;
    for(const e of enemies){
      if(e.camp!=='enemy'||e.dead||e.hp<=0||e.tierStashed||e.lifeState!=='active')continue;
      const p=e.position,d=this.damageAt(p.x,p.y,p.z);
      if(d)applyDamage(d,null,e,{type:'spell_fire',ignoreDefense:true});
    }
    for(let i=0;i<swarm.count;i++)if(swarm.agentAlive(i)){
      const d=this.damageAt(swarm.agentX(i),swarm.agentY(i),swarm.agentZ(i));
      if(d)swarm.damageAgent(i,d,true);
    }
  }
  present(fx:FxRuntime|null,view:Visibility|null,scene:THREE.Scene|null){
    if(this.plants.length)this.preloadPresentation(fx,scene);
    for(const p of this.plants){
      this.presentation?.present(p.cast,view);
      if(p.age<POTATO.growSeconds)continue;
      const {x,y,z}=p.pos;
      if(!fx){p.handle?.dispose();p.handle=null;continue;}
      if(!p.handle?.active)p.handle=fx.spawn({kind:'studio',groupId:'potato-vortex',space:'ground',sustain:true,x,y:y+.32,z,scale:POTATO.radius,seed:p.cast.seed});
      p.handle.setAngle?.((p.age-POTATO.growSeconds)*-72);
      p.handle.setStrength(Math.min(1,(p.age-POTATO.growSeconds)/.7));
    }
  }
  clear(){
    for(const p of this.plants){cancelCastVisual(p.cast);p.cast.planted=false;p.handle?.dispose();}
    this.plants.length=0;this.flights.clear();this.presentation?.hide();this.clock=0;
  }
  dispose(){this.clear();this.presentation?.dispose();this.presentation=null;}
}
