import { EntityBase } from '../../entity/EntityBase';
import type { EntityManager } from '../../entity/EntityManager';
import { enemyStats, type DifficultyProfile } from '../../systems/difficulty';
import type { Point } from '@haimao/contract';

/** 主世界只保留一个受击体。它和普通敌人同阵营，独立于蜂群、地形钳制和死亡掉落。 */
export class HaimaoEntity extends EntityBase {
  readonly attackMultiplier:number;
  readonly swarmUid = 0x7ffffffe; // 仅作在途锁定标识，不向蜂群分配名额。
  constructor(entities:EntityManager, p:Point, difficulty:DifficultyProfile|null) {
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
    this.setBodyActive(true);
  }
  protected override createRenderer() { return null; }
  override hitAnchorY() { return this.position.y + 3.1; }
  override aimAnchorY() { return this.position.y + 4.1; }
}
