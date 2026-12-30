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
import type { SceneFirePool } from '../../services/fx/SceneFirePool';
import { BLIZZARD, BLIZZARD_EVENT } from '../../systems/world/Blizzard';
import { BlizzardEncounter } from './BlizzardEncounter';
import { resolveMeteorImpact } from '../../services/combat/MeteorImpact';
import { playSfx } from '../../services/audio/Sfx';
import { ashDensity, DisasterDirector, METEOR_EVENT, type MeteorStrike } from '../../systems/world/DisasterDirector';

export interface DisasterWorld {
  session:GameSession; scene:Scene; player:Player; ship:ShipEntity; entities:EntityManager;
  swarm:SwarmSystem; raster:RasterMap; chunks:ChunkManager;
  fires:SceneFirePool;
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
  private site=()=>({observer:this.world.player.position,ground:this.ground});
  private warn=()=>{
    if(this.director.plan?.kind==='blizzard'){
      this.blizzard=new BlizzardEncounter(this.world);
      this.world.notice(`暴风雪预警 · ${BLIZZARD.warning} 秒后抵达，进洞或靠近火源取暖`,10);
      return;
    }
    this.view=new MeteorView(this.world.scene,this.ground);
    this.world.notice('天灾预警 · 陨石群将在 9 秒后抵达，远离橙色落点',8);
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
      // The dedicated plume owns this blast. No extra generic weapon effect.
      playSfx('shipLand',500,.72);
      if(dist<53)w.flash(.37*(1-dist/53));
    }
  };
  update(dt:number,vis:Visibility|null){
    const d=this.director;
    if(d.finished)return;
    this.vis=vis;
    const before=d.age;
    d.advance(dt,renderManager.expeditionProgress,this.site,this.warn,this.impact);
    if(this.blizzard && before<BLIZZARD.warning && d.age>=BLIZZARD.warning){
      const s=this.world.session, events=s.story.events;
      events[BLIZZARD_EVENT]={lastDay:s.meta.day,count:1+(events[BLIZZARD_EVENT]?.count??0)};
      SaveSystem.save(s);
    }
    if(d.finished){
      if(this.blizzard)this.world.notice('风雪已停 · 积雪消融',4);
      this.dispose();
      return;
    }
    if(this.blizzard){this.blizzard.update(d.age,vis);return;}
    if(!this.view)return;
    if(vis)this.view.update(d,vis,this.world.raster.underRoof(vis.camX,vis.camY,vis.camZ));
    const lead=Math.min(1,d.age/9)*.35*Math.max(0,1-d.smokeAge/18);
    renderManager.setImpactHaze(Math.max(lead,ashDensity(d.smokeAge)),d.smokeAge,this.view.plume.noise);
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
