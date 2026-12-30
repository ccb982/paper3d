// ============================================================
// conditions —— AI 条件注册表（名字 → 函数）
// ============================================================
// 条件返回 true → 状态转移。索敌在 seePlayer 内完成并写入 ctx.target。

import type { EnemyBase } from '../../entity/EnemyBase';
import { ENEMY_ENGAGE_FLOOR } from './aiconfig';
import {engagementRadius} from '../swarm/PostureFn';
import { pnum, pstr,targetDistance,targetAttackDistance } from './behaviors';
import type { BehaviorContext,TargetCandidate } from './behaviors';

export type ConditionFn = (entity: EnemyBase, ctx: BehaviorContext, params: Record<string, string | number>) => boolean;

/** 条件注册表 */
export const conditionTable: Record<string, ConditionFn> = {};

export function registerCondition(name: string, fn: ConditionFn): void {
  conditionTable[name] = fn;
}

/**
 * ★★ 索敌：视野半径内找到目标（camp 参数指定阵营，逗号分隔多选）→ 写入 ctx.target。
 *
 * ★ 若模式层提供 targetCandidates（优先级队列：城墙 > 祖宗 > 墙/玩家/舰船 > 无人机），
 *   按序取第一个"在有效半径内"的候选；候选自带 radius（如祖宗嘲讽半径）优先于通用视野半径。
 *
 * Selected actor identity is retained per enemy, not the shared candidate slot.
 * The actor position and hit anchor are refreshed before its next AI update.
 */
registerCondition('seePlayer', (entity, ctx, params) => {
  const radius = pnum(params, 'radius', 8);
  const ep = entity.entity.position;
  let t: TargetCandidate | null = null;
  // ★ 无命令自主交战保底：无指令时视野不低于 ENEMY_ENGAGE_FLOOR
  const floor = entity.directiveKind === 'none' ? ENEMY_ENGAGE_FLOOR : 0;

  const cands = ctx.targetCandidates?.(entity);
  if (cands && cands.length > 0) {
    for (const c of cands) {
      const r = c.radius!==undefined?Math.max(c.radius,floor):engagementRadius(Math.max(radius,floor),ctx.attackDesire?.(entity)??1);
      if (targetDistance(ep,c)<=r) { t={...c}; break; }
    }
  } else {
    const r=engagementRadius(radius,ctx.attackDesire?.(entity)??1);
    const r2 = r*r;
    const camps = pstr(params, 'camp', 'player').split(',');
    for (const c of camps) {
      t = ctx.findTarget(c);
      if (t) break;
    }
    if (t) {
      if (targetDistance(ep,t)**2 > r2) t = null;
    }
  }

  if (!t) {
    ctx.target = null;
    return false;
  }
  ctx.target = t;
  return true;
});

/** ★ 嘲讽重索敌（城墙/祖宗吸仇恨）：只认"自带 radius"的候选（城墙、祖宗）。
 *  在半径内 → 强制把目标切过去（即使正在追玩家）；否则保留当前目标（不丢仇）。
 *  挂到 chase / attack 的转移表首位：追人途中祖宗落地/城墙就位也能拉走仇恨 */
registerCondition('retarget', (entity, ctx) => {
  const cands = ctx.targetCandidates?.(entity);
  if (!cands || cands.length === 0) return false;
  const ep = entity.entity.position;
  for (const c of cands) {
    if (c.radius === undefined) continue;
    if (targetDistance(ep,c)>c.radius) continue;
    const cur = ctx.target;
    if (cur && (c.actor?cur.actor===c.actor:cur.x === c.x && cur.z === c.z && cur.y===c.y)) return false;
    ctx.target = {...c};
    return true;
  }
  return false;
});

/** 目标在攻击距离内 */
registerCondition('inRange', (_entity, ctx, params) => {
  const radius = pnum(params, 'radius', 1.5);
  const t = ctx.target;
  if (!t) return false;
  return targetAttackDistance(_entity,t) <= (t.radius!==undefined?radius:engagementRadius(radius,ctx.attackDesire?.(_entity)??1));
});

/** 目标超出攻击距离（脱战回追） */
registerCondition('outOfRange', (_entity, ctx, params) => {
  const radius = pnum(params, 'radius', 2);
  const t = ctx.target;
  if (!t) return true;
  return targetAttackDistance(_entity,t) > (t.radius!==undefined?radius:engagementRadius(radius,ctx.attackDesire?.(_entity)??1));
});

/** ★ 挥击播完（一次性攻击结束 → 回游走） */
registerCondition('attackFinished', (entity) => entity.aiSwingDone === true);

/** 目标丢失（超距/消失）→ 回巡逻 */
registerCondition('loseTarget', (_entity, ctx, params) => {
  const radius = pnum(params, 'radius', 12);
  const t = ctx.target;
  if (!t) return true;
  return targetDistance(_entity.position,t) > radius;
});
