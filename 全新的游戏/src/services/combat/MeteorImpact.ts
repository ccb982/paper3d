import { CharacterBase } from '../../entity/CharacterBase';
import { AllyBase } from '../../entity/ally/AllyBase';
import type { EntityManager } from '../../entity/EntityManager';
import type { EntityBase } from '../../entity/EntityBase';
import type { GameSession } from '../../core/Session';
import type { ShipEntity } from '../../entity/ShipEntity';
import { blastTouchesShip } from '../../entity/ship/hullShape';
import { meteorHitShip } from '../../systems/ship/ShipState';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import { meteorDamage, type MeteorStrike } from '../../systems/world/DisasterDirector';
import { applyDamage } from './DamagePipeline';

/** Environment damage has no attacker. The simulation runs even outside the camera frustum. */
export function resolveMeteorImpact(hit:MeteorStrike,session:GameSession,ship:ShipEntity,
  entities:EntityManager,swarm:SwarmSystem):number {
  const hull=blastTouchesShip(hit,ship.position,ship.headingValue)?meteorHitShip(session):0;
  if(hull)ship.hp=session.ship.hp;
  const actors:EntityBase[]=[];
  entities.fillBasesInto(actors);
  for(const e of actors){
    if(e.dead||e.hp<=0||e.tierStashed||e.lifeState!=='active'||
      (!(e instanceof CharacterBase)&&!(e instanceof AllyBase)))continue;
    const {x,y,z}=e.position;
    const damage=meteorDamage(hit,x,y,z);
    if(damage)applyDamage(damage,null,e,{type:'meteor',ignoreDefense:true});
  }
  for(let i=0;i<swarm.count;i++){
    if(!swarm.agentAlive(i))continue;
    const damage=meteorDamage(hit,swarm.agentX(i),swarm.agentY(i),swarm.agentZ(i));
    if(damage)swarm.damageAgent(i,damage,true);
  }
  return hull;
}
