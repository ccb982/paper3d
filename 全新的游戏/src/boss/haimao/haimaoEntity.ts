import { EntityBase } from '../../entity/EntityBase';
import type { EntityManager } from '../../entity/EntityManager';
import { enemyStats, type DifficultyProfile } from '../../systems/difficulty';
import { PLAYER_RANGE_M, type Point } from '@haimao/contract';

let nextLockUid = 0x7ffffffe;

/** 主世界只保留一个受击体。它和普通敌人同阵营，独立于蜂群、地形钳制和死亡掉落。 */
export class HaimaoEntity extends EntityBase {
  readonly attackMultiplier:number;
  readonly swarmUid = nextLockUid--; // 仅作在途锁定标识，不向蜂群分配名额。
  constructor(entities:EntityManager, p:Point, difficulty:DifficultyProfile|null, private readonly player:EntityBase) {
    const shape = {type:'cuboid' as const,hx:1.04,hy:2.55,hz:1.04};
    super(entities,{kind:'enemy',x:p.x,y:p.y,z:p.z,physics:{type:'kinematic',options:{shape}}});
    this.physicsMode = 'kinematic';
    this.collisionVolume = {shape, offsetY:shape.hy};
    this.proxyHitRadius = shape.hx;
    this.camp = 'enemy';
    const stats = enemyStats(difficulty);
    this.hp = this.maxHp = Math.max(1200, Math.round(2500 * stats.hpMul));
    this.defense = 8 + stats.defBonus;
    this.attackMultiplier = stats.atkMul;
    this.setReady(false);
  }
  setReady(value:boolean) {
    this.visible=value;
    this.setBodyActive(value);
  }
  override canBeHitBy(source:EntityBase|null) {
    if (!this.visible) return false;
    if (source?.camp !== 'player') return true;
    const a=this.player.position,b=this.position;
    return (a.x-b.x)**2 + (a.z-b.z)**2 <= PLAYER_RANGE_M**2;
  }
  protected override createRenderer() { return null; }
  override hitAnchorY() { return this.position.y + 3.1; }
  override aimAnchorY() { return this.position.y + 4.1; }
}
