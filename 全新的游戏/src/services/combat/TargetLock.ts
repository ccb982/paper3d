// ============================================================
// TargetLock —— 准星锁定（每次开火只判定一次）
// ============================================================
// ★ 为什么单列一个模块（2026-11-28 架构收敛）：
//   · 旧实现把「实体射线」与「代理圆柱」拆在 WorldMode.crosshairPoint /
//     nearestSwarmOnRay 两处，各自只吐一个"点" ⇒ 开火后目标身份丢失，
//     子弹无法追人，只能每帧重新找"最近/偏角最小"的敌人。
//   · 现在一次判定同时产出：**稳定 uid**（跨 LOD 升降格不变）+ 命中点。
//   · 瞄准高度统一为 `aimAnchorY()` / `swarm.agentAimY()`（脖子），
//     不再混用 +0.8 / +0.9（那是"锁脚"的直接原因）。
// ============================================================

import type { EntityManager } from '../../entity/EntityManager';
import type { EntityBase } from '../../entity/EntityBase';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import type { Visibility } from '../visibility';
import { aimRaycast, raySphereHit } from './Targeting';
import { BULLET_HIT_RADIUS } from './BulletEntity';

export interface TargetLock {
  /** Existing game entity selected by the HUD; absent for a virtual swarm proxy. */
  entity?:EntityBase;
  /** 稳定身份（实体 / 代理通用；0 = 目标不可追踪，仅用于取命中点） */
  uid: number;
  /** 命中点（y = 脖子高度，非脚底） */
  x: number;
  y: number;
  z: number;
  /** 沿准星射线的距离（米） */
  distance: number;
}

export interface TargetLockRay {
  origin: { x: number; y: number; z: number };
  dir: { x: number; y: number; z: number };
}

/**
 * ★ 准星 → 敌人锁定（每次开火调用一次，不做每帧扫描）：
 *   ① 敌人实体：`aimRaycast`（实体球体 + 物理遮挡校验；墙后不锁）
 *   ② 蜂群代理：射线到"脖子球"的距离 ≤ BULLET_HIT_RADIUS，且必须比实体/地形落点更近
 *   两者取更近者。没有对准任何敌人 → null（子弹走纯直线弹道，不做吸附）。
 */
export function resolveTargetLock(
  em: EntityManager,
  swarm: SwarmSystem,
  ray: TargetLockRay,
  exclude: EntityBase,
  maxDist: number,
  skipPhysics: (e: EntityBase) => boolean,
  /** ★ 统一可见性：代理必须 renderable（≤140m ∧ 视锥内）才允许被锁定 */
  vis?: Visibility | null,
  actorMargin=0,
  actorRadiusCap=Infinity,
): TargetLock | null {
  const hit = aimRaycast(em, {
    origin: ray.origin, dir: ray.dir, maxDist, exclude,
    // ★★ 2026-12-08 修："只锁看得见的敌人"。
    //   L3→L2 只是 visible=false，实体仍留在 EntityManager 里（位置冻结）；
    //   只按 camp/kind 过滤会把**看不见的 L2 实体**锁进来 ⇒ 子弹追着冻结坐标飞，
    //   从可见代理身上穿过去。必须排除 !visible。
    filter: (e) => ((e.camp === 'enemy' && e.entity.kind === 'enemy') || e.playerTargetable === true) && e.visible
      && !e.dead && e.hp > 0 && !e.tierStashed && e.lifeState === 'active'
      && e.canBeHitBy?.(exclude) !== false
      && (!vis || vis.renderable(e.position.x, e.position.y + 1.0, e.position.z)),
    skipPhysics,actorMargin,actorRadiusCap,
  });

  let best: TargetLock | null = null;
  if (hit && hit.target) {
    const e = hit.target;
    const y = e.aimAnchorY();
    // 分段骨架保留准星所指的真实落点，不能自动把瞄腿的子弹扳回胸口。
    best = e.articulated ? {entity:e,uid:0,...hit.point,distance:hit.distance} : {
      entity:e,
      uid: (e as unknown as { swarmUid?: number }).swarmUid ?? 0,
      x: e.position.x, y, z: e.position.z,
      distance: hit.distance,
    };
  }

  // ★ 代理上限：实体/地形落点距离（防隔着地形抢锁）
  let bestT = Math.min(hit ? hit.distance : Infinity, maxDist);
  let bestIdx = -1;
  for (let i = 0; i < swarm.count; i++) {
    if (swarm.pool.hp[i] <= 0) continue;
    // ★ 只锁可渲染/可命中的 L2 代理（L1 冻结层不参与锁定）
    if (!swarm.agentTargetable(i, vis)) continue;
    const t = raySphereHit(
      ray.origin, ray.dir,
      { x: swarm.agentX(i), y: swarm.agentAimY(i), z: swarm.agentZ(i) },
      Math.min(actorRadiusCap,BULLET_HIT_RADIUS+actorMargin),
    );
    if (t !== null && t > 1 && t < bestT) { bestT = t; bestIdx = i; }
  }
  if (bestIdx >= 0 && bestT < (best ? best.distance : Infinity)) {
    best = {
      uid: swarm.agentUid(bestIdx),
      x: swarm.agentX(bestIdx), y: swarm.agentAimY(bestIdx), z: swarm.agentZ(bestIdx),
      distance: bestT,
    };
  }
  return best;
}
