import { simNow } from '../../services/SimClock';
import { EntityBase, type EntityHitPoint } from '../../entity/EntityBase';
import type { EntityManager } from '../../entity/EntityManager';
import type { EntityKind } from '../../entity/Entity';
import { CharacterBase } from '../../entity/CharacterBase';
import { AllyBase } from '../../entity/ally/AllyBase';
import { enemyStats, type DifficultyProfile } from '../../systems/difficulty';
import { characterImpact, type BodyImpact } from '../../services/physics/BodyImpact';
import { METRES_PER_GAME_UNIT as unit, PLAYER_RANGE_M, type Point, type Frame } from '@haimao/contract';
import { HaimaoBody } from './haimaoBody';
import type { SceneAdapter } from './sceneAdapter';

/** 一个敌方身份，一组随骨架更新的运动学碰撞体。伤害由游戏结算，动量由海猫求解。 */
export class HaimaoEntity extends EntityBase {
  readonly attackMultiplier:number;
  override readonly articulated=true;
  private readonly body=new HaimaoBody();
  private readonly lastTouch=new WeakMap<EntityBase,number>();
  private time=0;
  private aimY=0;
  private vx=0;
  private vz=0;
  onWound?:(bone:number,point:Point)=>void;

  constructor(entities:EntityManager,p:Point,difficulty:DifficultyProfile|null,private readonly player:EntityBase) {
    // 整体尺寸仅供小地图、范围技能等粗查。激活前换成真实分段体。
    const shape={type:'cuboid' as const,hx:.35/unit,hy:.9/unit,hz:.35/unit};
    super(entities,{kind:'enemy',x:p.x,y:p.y,z:p.z,physics:{type:'kinematic',options:{shape}}});
    this.physicsMode='kinematic';
    this.collisionVolume={shape,offsetY:shape.hy};
    this.proxyHitRadius=shape.hx;
    this.lodExempt=true;
    this.camp='enemy';
    const stats=enemyStats(difficulty);
    this.hp=this.maxHp=Math.max(1200,Math.round(2500*stats.hpMul));
    this.defense=8+stats.defBonus;
    this.attackMultiplier=stats.atkMul;
    this.setReady(false);
  }

  protected override physicsBodyOffsetY(){return 0;}
  setReady(value:boolean) {
    this.visible=value;
    this.setBodyActive(value);
  }
  syncPose(frame:Frame,adapter:SceneAdapter) {
    const {pose,rig,time}=frame,p=adapter.world(pose.center);
    const physics=this.em.physics,id=this.entity.rigidBody?.handle;
    if(!physics||id===undefined)throw Error('受击体未就绪');
    if(rig)this.body.bind(physics,id,rig);
    const dt=time-this.time;
    this.vx=dt>0?(p.x-this.position.x)/dt:0;
    this.vz=dt>0?(p.z-this.position.z)/dt:0;
    this.time=time;
    this.position.x=p.x;this.position.z=p.z;
    this.position.y=Math.max(pose.baseY/unit,p.y-.95/unit);
    this.aimY=p.y+.21/unit;
    this.body.update(pose,adapter,this.position);
    if(!this.visible)this.setReady(true);
    if(this.bodyActive !== (pose.scatter===0))this.setBodyActive(pose.scatter===0);
  }
  override canBeHitBy(source:EntityBase|null) {
    if (!this.visible||!this.bodyActive) return false;
    if (source?.camp !== 'player') return true;
    const a=this.player.position,b=this.position;
    return (a.x-b.x)**2 + (a.z-b.z)**2 <= PLAYER_RANGE_M**2;
  }
  override receiveImpact(hit:BodyImpact) {
    if(this.visible && this.bodyActive && !this.dead)this.body.receive(hit);
  }
  override footContacts(){return this.visible&&this.bodyActive?this.body.footContacts:[];}
  takeImpulses(){return this.body.take();}

  override onCollision(other:EntityBase|null,started:boolean,_kind?:EntityKind,contact?:Point) {
    if(!started||!other||other.dead||!(other instanceof CharacterBase||other instanceof AllyBase))return;
    const now=simNow();
    if(now-(this.lastTouch.get(other)??-Infinity)<.25)return;
    const physics=this.em.physics,rb=other.entity.rigidBody;
    if(!physics||!rb)return;
    const v=physics.getLinearVelocity(rb.handle),p=other.position;
    const point=contact??{x:this.position.x,y:p.y+other.bodyOffsetY,z:this.position.z};
    const hit=characterImpact(other,point,{x:v.x-this.vx,y:v.y,z:v.z-this.vz});
    if(!hit)return;
    this.lastTouch.set(other,now);
    this.receiveImpact(hit);
  }

  override onTakeDamage(damage:number,source:EntityBase|null,at?:EntityHitPoint) {
    if(at && damage>0 && this.hp>damage) {
      const point={x:at.x,y:at.y,z:at.z??this.position.z};
      const hit=this.body.contact(point);
      if(hit)this.onWound?.(hit.bone,point);
    }
    super.onTakeDamage(damage,source,at);
  }
  protected override createRenderer() { return null; }
  override hitAnchorY() { return this.aimY-.09/unit; }
  override aimAnchorY() { return this.aimY; }
}
