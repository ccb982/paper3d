import { EnemyBase } from '../../entity/EnemyBase';
import { VisitorNpcBase } from '../../entity/VisitorNpc';
import type { EntityBase } from '../../entity/EntityBase';
import { AllyBase } from '../../entity/ally/AllyBase';
import { GroundStationaryAlly } from '../../entity/ally/GroundStationaryAlly';
import { BlizzardView } from '../../services/fx/BlizzardView';
import {renderManager} from '../../services/render/RenderManager';
import { hash2 } from '../../services/map/TerrainNoise';
import { worldBlockKey } from '../../services/map/WaterSurface';
import type { Visibility } from '../../services/visibility';
import { applyDamage } from '../../services/combat/DamagePipeline';
import { BLIZZARD, blizzardAt, ColdState } from '../../systems/world/Blizzard';
import type { DisasterWorld } from './DisasterEncounter';

/** Only a running storm owns cold states. Enemy identity survives proxy/entity swaps. */
export class BlizzardEncounter {
  private readonly view:BlizzardView;
  private readonly enemies=new Map<number,ColdState>();
  private readonly actors:EntityBase[]=[];
  private readonly affected=new Set<EntityBase>();
  private tick=0;
  private solid=false;
  private warnedThaw=false;
  constructor(private world:DisasterWorld){
    this.view=new BlizzardView(world.scene,world.raster,world.chunks.vegetation,renderManager.fxRuntime);
  }
  private level=(bx:number,bz:number)=>this.world.chunks.water.blockLevelOf(worldBlockKey(bx,bz));
  private enemy(uid:number){
    let c=this.enemies.get(uid);
    if(!c){
      c=new ColdState('unit',hash2(uid,7,this.world.session.meta.seed));
      this.enemies.set(uid,c);
    }
    return c;
  }
  private chill(c:ColdState,wind:number,x:number,y:number,z:number){
    return c.step(BLIZZARD.sample,wind,this.world.raster.underRoof(x,y,z)||this.world.fires.warms(x,y,z)||
      this.world.spellWalls.warms(x,y,z)||!!this.world.nearHeater?.(x,y,z));
  }
  private inactive(e:EntityBase){
    return e.lifeState!=='active'||e.tierStashed||e.dead||e.hp<=0
      ||(e instanceof GroundStationaryAlly&&e.dormant)
      ||(e instanceof VisitorNpcBase&&(e.visitPhase==='entered'||e.visitPhase==='fled'));
  }
  private sample(wind:number){
    const w=this.world;
    w.entities.fillBasesInto(this.actors);
    for(const e of this.affected){
      if(this.inactive(e)){
        e.cold=undefined;
        this.affected.delete(e);
      }
    }
    for(const e of this.actors){
      if(e!==w.player && !(e instanceof EnemyBase) && !(e instanceof AllyBase) && !(e instanceof VisitorNpcBase))continue;
      if(this.inactive(e))continue;
      const stationary=e instanceof GroundStationaryAlly;
      const {x,y,z}=e.position;
      const uid=e instanceof EnemyBase?e.swarmUid:0;
      if(!e.cold){
        e.cold=uid>0?this.enemy(uid):e===w.player?new ColdState('player'):
          new ColdState(stationary?'stationary':'unit',hash2(Math.floor(x*8),Math.floor(z*8),w.session.meta.seed));
      }
      this.affected.add(e);
      const loss=this.chill(e.cold,wind,x,y,z);
      if(loss>0)applyDamage(e.maxHp*loss,null,e,{type:'frostbite',ignoreDefense:true});
    }
    const p=w.swarm.pool;
    for(let i=0;i<p.count;i++){
      if(!w.swarm.agentAlive(i))continue;
      const loss=this.chill(this.enemy(p.swarmUid[i]),wind,p.x[i],p.y[i],p.z[i]);
      if(loss>0)w.swarm.damageAgent(i,p.maxHp[i]*loss,true);
    }
  }
  update(age:number,vis:Visibility|null){
    const w=this.world,weather=blizzardAt(age);
    w.chunks.vegetation.setCold(weather.ice,true);
    if(age<BLIZZARD.warning){
      const p=w.player.position;
      this.view.update(age,weather,w.raster.underRoof(p.x,p.y,p.z),vis,w.player,w.ship,this.affected,w.swarm);
      return;
    }
    w.swarm.coldByUid=this.enemies;
    // Sample on the same clock as the weather, including skipped frames.
    const target=Math.floor(age/BLIZZARD.sample);
    this.tick=Math.max(this.tick,Math.floor(BLIZZARD.warning/BLIZZARD.sample));
    while(this.tick<target)this.sample(blizzardAt(++this.tick*BLIZZARD.sample).wind);
    if(weather.solid&&!this.solid)w.notice('河湖封冻 · 可以踏冰通行',4);
    if(this.solid&&!this.warnedThaw&&age>=119){
      this.warnedThaw=true;
      w.notice('冰面即将破裂 · 尽快上岸',6);
    }
    if(this.solid&&!weather.solid)w.notice('冰面已融化 · 恢复涉水',4);
    this.solid=weather.solid;
    w.raster.iceLevel=this.solid?this.level:undefined;
    const {x,y,z}=w.player.position;
    this.view.update(age,weather,w.raster.underRoof(x,y,z),vis,w.player,w.ship,this.affected,w.swarm);
  }
  shelter(){
    this.view.hide();
    this.world.chunks.vegetation.setCold(0);
    const w=this.world;
    if(w.raster.iceLevel===this.level)w.raster.iceLevel=undefined;
    if(w.swarm.coldByUid===this.enemies)w.swarm.coldByUid=undefined;
    // A proxy may have been promoted since our last 10 Hz sample.
    w.entities.fillBasesInto(this.actors);
    for(const e of this.actors)if(e.cold)e.cold=undefined;
    for(const e of this.affected)e.cold=undefined;
    this.affected.clear();
    this.actors.length=0;
    this.enemies.clear();
  }
  dispose(){
    this.shelter();
    this.view.dispose();
  }
}
