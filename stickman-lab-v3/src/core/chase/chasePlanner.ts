import { ATTACK_SPECS } from '../combat/combatArena';
import { planRoute, type RouteTerrain } from '../movement/routePlanner';
import { lookupArcSegment } from '../walkServo/arcSegmentTable';
import { distance, heading, needsJump, pointAt, wrapYaw } from './groundSupport';
import { farJump, obstacleAhead, obstacleHop } from './jumpRoute';
import type { AttackAction, ChaseAction, ChaseCapabilities, ChaseConfig, ChasePoint, ChaseRobotState, Intercept, TargetSnapshot } from './chaseTypes';
import { dashEta, dashInRange } from './skills';

const gait = lookupArcSegment(0.25)!;
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(x, limit));

/** 输入必须是已经选定的拦截点。按执行顺序生成动作，队列方向只在 Director 中转换。
 * 直行也是单步查表。每个 walk 只有一个转角，绝不跨步骤锁定玩家。
 */
export function planChaseRoute(
  terrain: RouteTerrain, start: ChaseRobotState, goal: Intercept, cfg: ChaseConfig, caps: ChaseCapabilities,
  live?: TargetSnapshot,
): ChaseAction[] {
  const actions: ChaseAction[] = [];
  let from: ChasePoint = { x: start.x, y: start.y, z: start.z };
  let yaw = start.yaw;
  const push = (action: Exclude<ChaseAction, { kind: 'dash' }>) => {
    actions.push(action);
    from = action.to;
    yaw = action.endYaw;
  };
  const step = (stepYaw: number, reason: Extract<ChaseAction, { kind: 'walk' }>['reason']) => {
    if (actions.length >= 64 || (stepYaw && !caps.canTurn)) return false;
    const mid = yaw + stepYaw * 0.5;
    const p = pointAt(terrain, from.x + Math.cos(mid) * gait.stepLength, from.z - Math.sin(mid) * gait.stepLength);
    if (needsJump(terrain, from, p)) return false;
    // 远程优势区留出一步余量。背对玩家时仍可向安全的一侧走出转弯。
    if (live && caps.ranged && distance(start, live) > cfg.playerRange
      && distance(p, live) <= cfg.playerRange + 0.25 && distance(p, live) < distance(from, live)) return false;
    push({ kind: 'walk', from, to: p, stepYaw, endYaw: wrapYaw(yaw + stepYaw), distance: gait.stepLength,
      duration: gait.stepLength / cfg.predictWalkSpeed, reason });
    return true;
  };

  // 掉头需要先向外走弧线，前几步可能离玩家更远。优先短弧，受地形阻挡时试另一侧。
  const align = (to: ChasePoint, attack: boolean) => {
    const tolerance = attack ? cfg.faceTol : 0.35;
    const close = attack ? 0.25 : cfg.stopDist;
    const delta = () => wrapYaw(heading(from, to) - yaw);
    if (distance(from, to) < close || Math.abs(delta()) <= tolerance) return true;
    const origin = from, initial = yaw, count = actions.length;
    const side = Math.sign(delta());
    let partial = 0;
    for (const sign of [side, -side]) {
      from = origin; yaw = initial; actions.length = count;
      for (let k = 0; k < Math.ceil(Math.PI * 2 / gait.absDelta); k++) {
        if (!step(sign * gait.absDelta, attack ? 'ATTACK_ALIGN' : 'WALK_ALIGN')) break;
        if (distance(from, to) < close || Math.abs(delta()) <= tolerance) return true;
      }
      if (sign === side) partial = actions.length - count;
    }
    // 路线只够走一部分时，向可通行的一侧接近，到下一个闭步再重新查路。
    if (actions.length - count < partial) {
      from = origin; yaw = initial; actions.length = count;
      for (let i = 0; i < partial; i++) step(side * gait.absDelta, attack ? 'ATTACK_ALIGN' : 'WALK_ALIGN');
    }
    return false;
  };
  const strike = (): AttackAction => ({
    kind: 'attack', reason: 'ATTACK', from, to: goal, distance: distance(from, goal), endYaw: yaw,
    ranged: goal.ranged, lead: goal.attackNow ? goal.lead : caps.attackLead ?? cfg.attackLead,
    duration: goal.ranged ? ATTACK_SPECS[goal.ranged].duration : caps.attackDuration ?? cfg.attackDuration,
  });
  const attack = () => {
    if (!caps.canAttack) return;
    if (align(goal, true)) actions.push(strike());
  };
  // 远程的瞄准点含弹道提前量。脚下沿实际追击方向前进，侧向换位和近战则走向选定的拦截点。
  const player = live ? { x: live.x, z: live.z, y: live.groundY } : goal;
  const destination = goal.ranged ? player : goal;
  let hopped = false;
  const hop = () => {
    if (hopped || !caps.canHop || actions.length >= 64) return false;
    // 剑气仍在挥动或刚收招时，朝障碍再走近一些，避免提前收脚等上身结束。
    if (caps.ranged?.followingWave && !obstacleAhead(terrain, from, destination, cfg.hopWhileSwinging)) return false;
    const action = obstacleHop(terrain, from, destination, cfg);
    if (!action) return false;
    push(action);
    hopped = true;
    return true;
  };
  const walk = (to: ChasePoint, detour: boolean) => {
    const stop = !detour && caps.canAttack ? Math.min(0.84, cfg.meleeWalkDistance, caps.weaponReach * 0.82) : cfg.stopDist;
    if (distance(from, to) <= stop) return true;
    if (!align(to, goal.ranged === 'swordWave')) return false;
    const blocked = !detour && !hopped && caps.canHop && needsJump(terrain, from, to);
    while (distance(from, to) > stop && actions.length < 64) {
      // 只预测一次小跳。起跳点就是本批逐步查表得到的闭步位置，落地后仍按单步编排。
      if (blocked && actions[actions.length - 1]?.kind === 'walk' && hop()) {
        if (distance(from, to) > stop && !align(to, false)) return false;
        continue;
      }
      const delta = wrapYaw(heading(from, to) - yaw);
      const reason = goal.reposition ? 'REPOSITION' : detour ? 'DETOUR' : 'WALK_NEAR';
      const stepYaw = clamp(Math.round(delta / gait.absDelta), 1) * gait.absDelta;
      if (step(stepYaw, reason)) continue;
      // 台阶拐角处，四舍五入选出的直步可能擦到高边。只试同样朝目标前进的相邻表项。
      const bend = delta < 0 ? -gait.absDelta : gait.absDelta;
      const options = stepYaw === 0 ? [bend, -bend] : [0, -stepYaw];
      if (!options.some(a => Math.abs(delta - a * 0.5) <= 0.35 && step(a, reason))) return false;
    }
    return distance(from, to) <= stop;
  };

  const d = distance(from, player);
  // 已握住的炸弹先投出。大跳找不到安全落点时仍可尝试通畅的远冲或远程攻击。
  const throwing = caps.ranged?.weapon === 'bomb' && goal.ranged === 'bombThrow';
  if (!throwing && d > cfg.farJumpDist && caps.canJump) {
    const jump = farJump(terrain, from, player, cfg);
    if (jump) return [jump];
  }
  const blocked = needsJump(terrain, from, player);
  if (!throwing && !blocked && dashInRange(d, cfg, caps)) {
    actions.push({ kind: 'dash', from, distance: d, reason: d > cfg.farDashDist ? 'DASH_FAR' : 'DASH_MID', duration: dashEta(d) });
    return actions;
  }

  // 在取剑、换位等分支之前处理脚下的台阶，避免墙前反复取物。已握住的炸弹仍先投。
  if (!throwing && (!goal.attackNow || goal.ranged) && hop()) {
    walk(destination, false);
    return actions;
  }
  // 取物或投完后先走出一段。没有安全步时保留原本可出的招，不在墙前等步数。
  const ranged = caps.ranged;
  if (ranged?.advanceBeforeEquip && goal.ranged
    && ranged.weapon !== (goal.ranged === 'swordWave' ? 'knife' : 'bomb')) {
    walk(destination, false);
    if (actions.length) return actions;
  }
  // 近墙保持走跳衔接。远处的墙不能让空手追击一直压住投弹，优先走完一段再出手。
  const approaching = ranged?.walking && ranged.weapon === 'none' && (ranged.walkSteps ?? 0) < cfg.approachSteps;
  if (!throwing && blocked && goal.ranged === 'bombThrow' && caps.canHop
    && (!ranged?.ready || ranged.followingWave || approaching || obstacleAhead(terrain, start, player, cfg.hopMax))) {
    walk(destination, false);
    if (hopped || actions.length && (caps.ranged?.walking || !caps.ranged?.ready)) return actions;
    // 预览里没有可达的起跳点，保留抛射这个选择。
    actions.length = 0;
    from = { x: start.x, y: start.y, z: start.z };
    yaw = start.yaw;
  }
  if (goal.attackNow) {
    if (goal.ranged && !throwing) {
      if (goal.ranged === 'swordWave' && !align(goal, true)) return actions;
      const weapon = goal.ranged === 'swordWave' ? 'knife' : 'bomb';
      if (caps.ranged?.weapon !== weapon) {
        push({ kind: 'equip', weapon, from, to: from, distance: 0, endYaw: yaw, duration: 3.85, reason: 'EQUIP' });
      }
    }
    if (goal.ranged === 'swordWave') {
      // 只在首个可走的闭步里派发一次上身攻击。后续每步仍分别取队列。
      const wave = strike();
      const index = actions.length;
      walk(destination, false);
      const first = actions[index];
      if (first?.kind === 'walk') first.wave = wave;
      else actions.splice(index, 0, wave);
    } else {
      // 已拿出的炸弹可以向侧后方过肩投出。不能抱着炸弹走一圈才肯投。
      if (goal.ranged === 'bombThrow') actions.push(strike());
      else attack();
      if (goal.ranged === 'bombThrow' && blocked) walk(destination, false);
    }
    return actions;
  }
  if (!walk(destination, false)) {
    // 找不到可用落点时才绕路，不能把绕行拆成多个无条件跳跃。
    if (!actions.length && needsJump(terrain, from, destination)) {
      const detour = planRoute(terrain, from, destination, { jumpAllowed: false, dashAllowed: false });
      for (const segment of detour.actions) if (!walk(segment.to, true)) break;
    }
    return actions;
  }
  if (goal.reposition || hopped) return actions;
  // 攻击是末端候选，实际取出前还会用当时的距离、朝向、冷却等重新验收。
  if (distance(from, goal) <= caps.weaponReach && Math.abs(goal.y - from.y) <= terrain.stepHeight + 1e-6) attack();
  return actions;
}
