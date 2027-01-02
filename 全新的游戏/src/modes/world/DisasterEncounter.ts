import type { Scene } from 'three';
import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import type { EntityManager } from '../../entity/EntityManager';
import type { Player } from '../../entity/player/Player';
import type { ShipEntity } from '../../entity/ShipEntity';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import { CHUNK_SIZE } from '../../services/map/ChunkGenerator';
import type { RasterMap } from '../../services/map/RasterMap';
import type { ChunkManager } from '../../services/map/ChunkManager';
import type { Visibility } from '../../services/visibility';
import { renderManager } from '../../services/render/RenderManager';
import { MeteorView, METEOR_NEAR } from '../../services/fx/MeteorView';
import type { SpellWallPool } from '../../services/fx/SpellWallPool';
import type { SceneFirePool } from '../../services/fx/SceneFirePool';
import { BLIZZARD, BLIZZARD_EVENT, blizzardAt } from '../../systems/world/Blizzard';
import { BlizzardEncounter } from './BlizzardEncounter';
import { CharacterBase } from '../../entity/CharacterBase';
import { GroundStationaryAlly } from '../../entity/ally/GroundStationaryAlly';
import { AllyBase } from '../../entity/ally/AllyBase';
import type { EntityBase } from '../../entity/EntityBase';
import { applyDamage } from '../../services/combat/DamagePipeline';
import { resolveMeteorImpact } from '../../services/combat/MeteorImpact';
import { playSfx } from '../../services/audio/Sfx';
import { ashDensity, DisasterDirector, METEOR_EVENT, meteorHazards, poisonTickDamage, type MeteorStrike } from '../../systems/world/DisasterDirector';

export interface DisasterWorld {
  session:GameSession; scene:Scene; player:Player; ship:ShipEntity; entities:EntityManager;
  swarm:SwarmSystem; raster:RasterMap; chunks:ChunkManager;
  fires:SceneFirePool; spellWalls:SpellWallPool;
  nearHeater?:(x:number,y:number,z:number)=>boolean;
  notice:(text:string,seconds:number)=>void;
  flash:(strength:number)=>void;
  saveWorld:()=>void;
}

/** No simulation or visual resources on quiet days. A completed strike survives same-day re-entry. */
export class DisasterEncounter {
  readonly director:DisasterDirector;
  private view?:MeteorView;
  private blizzard?:BlizzardEncounter;
  private vis:Visibility|null=null;
  private hazardTick=0;
  private hazardActors:EntityBase[]=[];
  private playerHazard='';

  constructor(private world:DisasterWorld) {
    const s=world.session;
    const occurred=[METEOR_EVENT,BLIZZARD_EVENT].some(id=>s.story.events[id]?.lastDay===s.meta.day);
    this.director=new DisasterDirector(s.meta.seed,s.meta.day,occurred);
  }
  private ground=(x:number,z:number)=>{
    const r=this.world.raster;
    const cx=Math.floor(x/CHUNK_SIZE),cz=Math.floor(z/CHUNK_SIZE);
    if(!r.getChunkData(cx,cz))r.ensureData(cx,cz);
    const bed=r.surfaceHeightAtFor(x,z,Infinity);
    return r.tileDefAt(x,z).genRole==='liquid'?Math.max(bed,r.getChunkData(cx,cz)?.waterDatum??0):bed;
  };
  // Cosmetic fog must never force terrain generation on the main thread.
  private fogGround=(x:number,z:number)=>{
    const r=this.world.raster,cx=Math.floor(x/CHUNK_SIZE),cz=Math.floor(z/CHUNK_SIZE);
    const data=r.getChunkData(cx,cz);
    if(!data)return NaN;
    const bed=r.surfaceHeightAtFor(x,z,Infinity);
    return r.tileDefAt(x,z).genRole==='liquid'?Math.max(bed,data.waterDatum??0):bed;
  };
  private site=()=>({observer:this.world.player.position,ground:this.ground});
  private warn=()=>{
    if(this.director.plan?.kind==='blizzard'){
      this.blizzard=new BlizzardEncounter(this.world);
      this.world.notice(`暴风雪预警 · ${BLIZZARD.warning} 秒后抵达，进洞或靠近火源取暖`,10);
      return;
    }
    this.view=new MeteorView(this.world.scene,this.ground,renderManager.fxRuntime,this.fogGround);
    this.world.notice('天灾预警 · 9 秒后陨石群抵达，远离落点、灼烧地面和毒雾',8);
  };
  private impact=(planned:MeteorStrike)=>{
    const w=this.world,d=this.director;
    // Keep horizontal targets fixed, but respect excavation since the warning.
    const s={...planned,y:this.ground(planned.x,planned.z)};
    planned.y=s.y;
    w.chunks.digMeteorCrater(s.x,s.z,s.radius);
    w.chunks.vegetation.blast(s,true,d.age-s.at);
    const damage=resolveMeteorImpact(s,w.session,w.ship,w.entities,w.swarm);
    if(d.impacted===1){
      const events=w.session.story.events;
      events[METEOR_EVENT]={lastDay:w.session.meta.day,count:1+(events[METEOR_EVENT]?.count??0)};
    }
    if(d.impacted===1||damage>0||d.impacted===d.strikes.length){
      w.saveWorld();
      SaveSystem.save(w.session);
    }
    const dist=this.vis?.distance(s.x,s.z)??Infinity;
    if(dist<METEOR_NEAR){
      // The authored Studio impact owns the flash. No second generic effect.
      playSfx('shipLand',500,.72);
      if(dist<53)w.flash(.37*(1-dist/53));
    }
  };
  /** 调试终止不推进时间，否则还未落地的陨石会在同一帧全部结算。 */
  stopActive():boolean {
    const d=this.director;
    if(!d.active||d.finished)return false;
    d.finished=true;
    d.active=false;
    this.dispose();
    return true;
  }
  force(kind:'meteor'|'blizzard'):boolean {
    const ok=this.director.force(kind,this.site,this.warn);
    if(ok){this.hazardTick=0;this.playerHazard='';}
    return ok;
  }
  get snowWind(){return this.blizzard?blizzardAt(this.director.age).wind:0;}
  update(dt:number,vis:Visibility|null){
    const d=this.director;
    if(d.finished)return;
    this.vis=vis;
    const before=d.age;
    d.advance(dt,renderManager.daylightProgress,this.site,this.warn,this.impact);
    if(this.blizzard && before<BLIZZARD.warning && d.age>=BLIZZARD.warning){
      const s=this.world.session, events=s.story.events;
      events[BLIZZARD_EVENT]={lastDay:s.meta.day,count:1+(events[BLIZZARD_EVENT]?.count??0)};
      SaveSystem.save(s);
    }
    if(d.plan?.kind==='meteor'&&d.impacted)this.tickHazards(before,d.age);
    if(d.finished){
      if(this.blizzard)this.world.notice('风雪已停 · 山下积雪逐渐融化',4);
      this.dispose();
      return;
    }
    if(this.blizzard){this.blizzard.update(d.age,vis);return;}
    if(!this.view)return;
    if(vis)this.view.update(d,vis,this.world.raster.underRoof(vis.camX,vis.camY,vis.camZ));
    const lead=Math.min(1,d.age/9)*.35*Math.max(0,1-d.smokeAge/18);
    renderManager.setImpactHaze(Math.max(lead,ashDensity(d.smokeAge)),d.smokeAge);
  }
  private tickHazards(before:number,age:number){
    const w=this.world,d=this.director;
    // One environmental tick per second; overlapping impact fields never multiply damage.
    this.hazardTick=Math.max(this.hazardTick,Math.floor(before));
    const target=Math.floor(age);
    if(this.hazardTick>=target)return;
    w.entities.fillBasesInto(this.hazardActors);
    for(;this.hazardTick<target;){
      const time=++this.hazardTick;
      for(const e of this.hazardActors){
        if(e.dead||e.hp<=0||e.tierStashed||e.lifeState!=='active'||(e instanceof GroundStationaryAlly&&e.dormant)||(!(e instanceof CharacterBase)&&!(e instanceof AllyBase)))continue;
        const {x,y,z}=e.position;
        const h=meteorHazards(d.strikes,time,x,y,z,this.ground);
        if(h.scorch)applyDamage(Math.max(2,e.maxHp*.025),null,e,{type:'meteor_scorch',ignoreDefense:true});
        if(h.poison&&!e.dead&&e.hp>0)applyDamage(poisonTickDamage(e.maxHp,h.poisonDensity),null,e,{type:'meteor_poison',ignoreDefense:true});
        if(e===w.player){
          const status=h.scorch&&h.poison?'地表灼烧 / 毒雾':h.scorch?'地表灼烧':h.poison?'毒雾':'';
          if(status!==this.playerHazard&&status)w.notice(status+' · 持续损失生命，尽快离开',4);
          this.playerHazard=status;
        }
      }
      const p=w.swarm.pool;
      for(let i=0;i<p.count;i++){
        if(!w.swarm.agentAlive(i))continue;
        const h=meteorHazards(d.strikes,time,p.x[i],p.y[i],p.z[i],this.ground);
        if(h.scorch||h.poison)w.swarm.damageAgent(i,(h.scorch?Math.max(2,p.maxHp[i]*.025):0)+poisonTickDamage(p.maxHp[i],h.poisonDensity),true);
      }
    }
  }
  /** Add only after normal camera placement, before the common visibility snapshot. */
  shake(camera:{position:{x:number;y:number;z:number}}){
    const d=this.director;
    if(!this.view||!d.impacted)return;
    const s=d.strikes[d.impacted-1],p=camera.position;
    const distance=Math.hypot(s.x-p.x,s.y-p.y,s.z-p.z);
    const t=d.age-s.at-distance/90;
    if(t<0||t>1.6||distance>68)return;
    const k=.24*(1-distance/68)*Math.exp(-t*3.5);
    p.y+=k*Math.sin(t*39);
    p.x+=k*.6*Math.sin(t*47);
    p.z+=k*.42*Math.sin(t*57);
  }
  shelter(){
    this.playerHazard='';
    this.blizzard?.shelter();
    this.view?.hide();
    renderManager.setImpactHaze();
  }
  dispose(){
    this.blizzard?.dispose();
    this.blizzard=undefined;
    renderManager.setImpactHaze();
    this.view?.dispose();
    this.view=undefined;
    this.vis=null;
  }
}
