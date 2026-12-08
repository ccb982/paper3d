// ============================================================
// LodAuthority —— LOD 载体权威审计（唯一不变量执行点）
// ============================================================
// 铁律（2026-12-08 收敛）：
//   ① 可见实体 ⇒ 刚体必须启用（否则"看得见、子弹打不中"）；
//   ② 隐藏实体 ∧ 同 uid 代理存在 ⇒ 刚体必须停用（代理是唯一命中权威，
//      否则留下"看不见的墙"挡子弹）；
//   ③ 隐藏实体 ∧ 无代理 ⇒ 刚体保持启用（此时实体是唯一权威，不能停）。
//
// 为什么要审计而不是靠调用方自觉：
//   L1/L2/L3 的搬家路径有 5 条以上（promote/demote/stash/unstash/hide/show），
//   任何一条漏了刚体同步都会变成"穿模"或"空气墙"。这里每 0.5s 把状态掰回不变量，
//   并在修复时打 `[LOD]` 警告，暴露还没收口的路径。
// ============================================================

import type { EnemyBase } from '../../entity/EnemyBase';
import type { SwarmSystem } from '../swarm/SwarmSystem';

/** 审计节拍（秒）——只在世界模式每帧调用 */
const AUDIT_INTERVAL = 0.5;
let acc = 0;

/**
 * 执行一次 LOD 载体权威审计（内部按 0.5s 节流）。
 * @param enemies 当前存活实体（WorldMode.enemies）
 * @param swarm   蜂群池（判"同 uid 代理是否存在"）
 */
export function auditLodBodies(
  enemies: readonly EnemyBase[],
  swarm: SwarmSystem,
  dt: number,
): void {
  acc += dt;
  if (acc < AUDIT_INTERVAL) return;
  acc = 0;

  for (const e of enemies) {
    if (e.dead) continue;

    if (e.visible) {
      // ① 可见 ⇒ 刚体启用
      if (!e.bodyActive) {
        e.setBodyActive(true);
        console.warn(`[LOD] 可见实体刚体未启用 → 已自动修复（${e.constructor.name}）`);
      }
      continue;
    }

    // ② 隐藏 + 有代理 ⇒ 让出刚体（代理是命中权威）
    if (e.bodyActive && e.swarmUid > 0 && swarm.agentIndexByUid(e.swarmUid) >= 0) {
      e.setBodyActive(false);
    }
    // ③ 隐藏 + 无代理 ⇒ 保持刚体（实体是唯一权威）
  }
}
