// Game-only environmental damage, separate from the rendering/LOD path.
import type {SceneFirePool} from '../fx/SceneFirePool';
import type {EntityBase} from '../../entity/EntityBase';
import type {EntityManager} from '../../entity/EntityManager';
import type {SwarmSystem} from '../../systems/swarm/SwarmSystem';
import {CharacterBase} from '../../entity/CharacterBase';
import {AllyBase} from '../../entity/ally/AllyBase';
import {applyDamage} from './DamagePipeline';
import {fireImpact} from '../physics/BodyImpact';
// Balance values in one place. No attacker/attack stats, no dodge or crit, ward still applies.
export const SCENE_FIRE_DAMAGE=Object.freeze({playerContact:10,tickDamage:5,tickSeconds:.5});
const alive=(e:EntityBase)=>e.hp>0&&!e.dead&&!e.tierStashed&&e.lifeState==='active';
export class SceneFireHazards{
  private accum=0;
  private readonly actors:EntityBase[]=[];
  reset(){this.accum=0;this.actors.length=0;}
  update(dt:number,fires:SceneFirePool,player:EntityBase,entities:EntityManager,swarm:SwarmSystem){
    if(!fires.burningCount){this.reset();return;}
    if(alive(player)){
      const p=player.position;
      // Consume every overlapping fire atomically before health callbacks can reenter.
      const n=fires.touchActor(p.x,p.y,p.z,true);
      if(n)applyDamage(n*SCENE_FIRE_DAMAGE.playerContact,null,player,{type:'fire',ignoreDefense:true});
    }
    if(!fires.burningCount){this.reset();return;}
    this.accum+=Math.max(0,Number.isFinite(dt)?dt:0);
    if(this.accum+1e-8<SCENE_FIRE_DAMAGE.tickSeconds)return;
    this.accum=Math.max(0,this.accum-SCENE_FIRE_DAMAGE.tickSeconds)%SCENE_FIRE_DAMAGE.tickSeconds;
    // Visit each actor once per fixed damage tick, then query only neighboring fire cells.
    // Dialogue-only static entities, bullets, props and the ship are not combat characters.
    entities.fillBasesInto(this.actors);
    for(const e of this.actors){
      if(e===player||!alive(e))continue;
      if(e.footContacts && e.receiveImpact) {
        let hottest=0;
        for(const foot of e.footContacts()) {
          const n=fires.touchActor(foot.x,foot.y,foot.z);
          if(n) e.receiveImpact(fireImpact(foot,n));
          hottest=Math.max(hottest,n);
        }
        // 两只脚踩同一团火只扣一次血，受力仍按左右脚分别结算。
        if(hottest)applyDamage(hottest*SCENE_FIRE_DAMAGE.tickDamage,null,e,{type:'fire',ignoreDefense:true});
        continue;
      }
      if(!(e instanceof CharacterBase)&&!(e instanceof AllyBase))continue;
      const p=e.position,n=fires.touchActor(p.x,p.y,p.z);
      if(n)applyDamage(n*SCENE_FIRE_DAMAGE.tickDamage,null,e,{type:'fire',ignoreDefense:true});
    }
    this.actors.length=0;
    // The swarm's non-materialized characters use the same fire query and damage cadence.
    // Do not force promotion or depend on visual LOD; indices cannot be cached across ticks.
    for(let i=0;i<swarm.count;i++){
      if(!swarm.agentAlive(i))continue;
      const n=fires.touchActor(swarm.agentX(i),swarm.agentY(i),swarm.agentZ(i));
      if(n)swarm.damageAgent(i,n*SCENE_FIRE_DAMAGE.tickDamage,true);
    }
  }
}
