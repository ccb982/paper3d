// ============================================================
// Attack —— 攻击抽象（服务层，架构 4.2 统一攻击管线）
// ============================================================
// ★ 三种攻击类型统一为"攻击意图"，执行器分派 → 命中 → 伤害管线：
//   projectile 弹道（子弹：飞行 → 接触命中）
//   melee      近战（范围瞬时：挥击时刻 querySphere 判定 → 立即结算）
//   aoe        范围（落点延迟结算；预留）
// AI 行为/玩家技能只发意图（ctx.attack / executeAttack），不碰实现细节。

import type { EntityBase } from '../../entity/EntityBase';
import type {ShipEntity} from '../../entity/ShipEntity';
import {blastTouchesShip} from '../../entity/ship/hullShape';
import type { EntityManager } from '../../entity/EntityManager';
import { applyDamage } from './DamagePipeline';
import { sameTeam } from './teams';
import { queryStaticObstaclesInto, type StaticObstacle } from '../physics/StaticObstacleRegistry';
import { segmentOBBHit } from '../physics/Collision';
import { BulletManager, type SpawnBulletOptions } from './BulletManager';

/** 阵营类型 */
export type Camp = 'player' | 'ally' | 'enemy';

/** ★ 攻击意图（联合类型） */
export type AttackOptions =
  | ({ type: 'projectile'; source: EntityBase } & SpawnBulletOptions)
  | {
      type: 'melee';
      source: EntityBase;
      /** Optional notification of this game's already-resolved hit event. */
      onResolved?:(target:EntityBase)=>void;
      /** Optional single actor for a fictional game hit; other melee area effects are unchanged. */
      onlyActor?:EntityBase;
      /** A targeted ship may overlap the swing while its center lies outside the 2D entity query. */
      targetActor?:EntityBase;
      /** 挥击中心（世界 xyz） */
      x: number;
      y: number;
      z: number;
      /** 攻击范围（米） */
      range: number;
      damage: number;
      camp: Camp;
      /** 伤害类型（元素后续） */
      dmgType?: string;
    }
  | {
      type: 'aoe';
      // 被打爆和代理引爆时本体已注销，使用已快照的总伤害。
      source: EntityBase | null;
      bomber?: 'fuse' | 'destroyed';
      x: number;
      y: number;
      z: number;
      radius: number;
      damage: number;
      camp: Camp;
      /** 延迟结算（秒；预留） */
      delay?: number;
      dmgType?: string;
    };

/** ★ 近战线段复用缓冲（零分配） */
const _meleeBuf: StaticObstacle[] = [];

/** ★ 墙挡近战：线段（挥击中心 → 目标）是否被"墙"截断（wall 标记的定向矩形）。
 *  高度判定：截断点低于墙顶才算挡住（站在墙顶上互殴不受影响）。 */
function meleeWallBlocked(
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
): boolean {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 1e-4) return false;
  queryStaticObstaclesInto((x0 + x1) / 2, (z0 + z1) / 2, len / 2 + 6, _meleeBuf);
  for (const o of _meleeBuf) {
    if (!o.wall || o.hw === undefined || o.hl === undefined || o.yaw === undefined) continue;
    const t = segmentOBBHit(x0, z0, x1, z1, o.x, o.z, o.hw, o.hl, o.yaw);
    if (t === null) continue;
    const yc = y0 + (y1 - y0) * t;
    if (yc < o.y + o.hy) return true;
  }
  return false;
}

/** ★ 攻击执行器：分派攻击意图 → 命中判定 → 伤害管线 */
export function executeAttack(
  em: EntityManager,
  bullets: BulletManager | null,
  opts: AttackOptions,
): void {
  switch (opts.type) {
    case 'projectile': {
      // ★ owner = 发射者：子弹命中时按主人实时最终攻击力现算（攻击公式）
      bullets?.spawn({ ...opts, owner: opts.source });
      break;
    }
    case 'melee': {
      // 范围瞬时判定（RasterMap 分块查询）→ 敌对目标 → 伤害管线
      const targets = em.querySphere(opts.x, opts.z, opts.range);
      const ship=opts.targetActor;
      if(ship?.entity.kind==='ship'&&!targets.includes(ship))targets.push(ship);
      for (const t of targets) {
        if(opts.onlyActor&&t!==opts.onlyActor)continue;
        if (t === opts.source || sameTeam(t.camp, opts.camp)) continue; // ★ 友军过滤（唯一真源）
        if(t.entity.kind==='ship'){
          if(!blastTouchesShip({x:opts.x,y:opts.y,z:opts.z,radius:opts.range},t.position,(t as ShipEntity).headingValue))continue;
        }else if (Math.abs(t.position.y - opts.y) > 2) continue; // 高度过滤（不同层）
        // ★ 墙挡近战（2026-09-19）：挥击中心 → 目标 的线段被城墙/墙截断 → 打不到
        if (meleeWallBlocked(opts.x, opts.y, opts.z, t.position.x, t.position.y + 1, t.position.z)) continue;
        // ★ 近战 = "AI 基础伤害 + 攻方攻击力"：显式开启叠加（事件由 applyDamage 统一发）
        // ★ 命中点：横向取挥击中心（决定染料落在身体哪一侧）；纵向问目标自己
        //   （★ 别写死 +1.0：挥击中心 y 是地面高度，且固定 1.0m 对 3.7m 敌人只有大腿高）
        applyDamage(opts.damage, opts.source, t, {
          type: opts.dmgType,
          includeSourceAttack: true,
          hitPoint: { x: opts.x, y: t.hitAnchorY(), z: opts.z },
        });
        opts.onResolved?.(t);
      }
      break;
    }
    case 'aoe': {
      // 范围结算（延迟效果后续：delay 到点再结算）
      const targets = em.querySphere(opts.x, opts.z, opts.radius);
      for (const t of targets) {
        if (t === opts.source) continue;
        if (opts.bomber) {
          if (t.hp <= 0 || t.dead || t.tierStashed || t.lifeState !== 'active') continue;
          // 舰船与玩家同阵营，构筑物可能与敌人同阵营。爆炸只结算战斗角色。
          const friendly = sameTeam(t.camp, 'player') && (t.entity.kind === 'player' || t.camp === 'ally');
          const enemy = opts.bomber === 'destroyed' && t.camp === 'enemy' && t.entity.kind === 'enemy';
          if (!friendly && !enemy) continue;
        } else if (sameTeam(t.camp, opts.camp)) continue;
        if (Math.abs(t.position.y - opts.y) > 3) continue;
        // ★ 命中点同上：横向取爆心，纵向问目标自己（染料落在"离爆心最近的那一侧"）
        applyDamage(opts.damage, opts.source, t, {
          type: opts.dmgType,
          includeSourceAttack: true,
          hitPoint: { x: opts.x, y: t.hitAnchorY(), z: opts.z },
        });
      }
      break;
    }
  }
}
