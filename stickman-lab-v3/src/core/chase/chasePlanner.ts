import { planRoute, type RouteTerrain } from '../movement/routePlanner';
import { lookupArcSegment } from '../walkServo/arcSegmentTable';
import { canStand, distance, groundAt, heading, needsJump, pointAt, wrapYaw } from './groundSupport';
import type { ChaseAction, ChaseCapabilities, ChaseConfig, ChasePoint, ChaseRobotState, Intercept, TargetSnapshot } from './chaseTypes';
import { dashEta, dashInRange, jumpTiming, type JumpKind } from './skills';

const gait = lookupArcSegment(0.25)!;
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(x, limit));

/** 起跳、落地阶段先留出竖直净空。规划、预览和执行共用同一条曲线。 */
export function jumpPoint(a: ChasePoint, b: ChasePoint, arc: number, u: number): ChasePoint {
  const s = u * u * (3 - 2 * u);
  return { x: a.x + (b.x - a.x) * s, z: a.z + (b.z - a.z) * s,
    y: a.y + (b.y - a.y) * u + 4 * u * (1 - u) * arc };
}

export function jumpArc(terrain: RouteTerrain, a: ChasePoint, b: ChasePoint, kind: JumpKind = 'jump'): number {
  const d = distance(a, b);
  const n = Math.max(32, Math.ceil(d / Math.min(0.08, terrain.cell * 0.1)));
  let arc = kind === 'hop' ? 0.34 + 0.07 * d : 1.4;
  for (let i = 1; i < n; i++) {
    const u = i / n;
    const p = jumpPoint(a, b, 0, u);
    const r = 4 * u * (1 - u);
    const dx = (a.z - b.z) * 0.17 / Math.max(0.01, d), dz = (b.x - a.x) * 0.17 / Math.max(0.01, d);
    for (const side of [0, 1, -1]) {
      const h = groundAt(terrain, p.x + side * dx, p.z + side * dz);
      arc = Math.max(arc, (h - p.y) / r + 0.24);
    }
  }
  return arc;
}

/** 只有跳跃查落点。小跳最多 5m，跨单个障碍或登台只找障碍后/台面上的平地。 */
function jumpLanding(terrain: RouteTerrain, from: ChasePoint, goal: ChasePoint, cfg: ChaseConfig,
  kind: JumpKind, reserveDash: boolean, obstacle: boolean) {
  const dist = distance(from, goal);
  if (dist < 1e-5) return null;
  const small = kind === 'hop';
  const limit = small ? Math.min(cfg.hopMax, dist) : dist;
  const stops = reserveDash ? [dist - cfg.jumpStandOff, dist - cfg.jumpStandOff * 0.7, dist - cfg.dashMin] : [];
  // 落在攻击距离内，给玩家和海猫各自留出空间。
  if (!reserveDash && dist > 1.2) stops.push(Math.min(limit, dist - 0.78));
  stops.push(limit);
  for (let d = limit - 0.16; d >= 0.35; d -= 0.16) stops.push(d);
  for (const d of stops) {
    if (d < 0.05 || d > limit) continue;
    const u = d / dist;
    const to = pointAt(terrain, from.x + (goal.x - from.x) * u, from.z + (goal.z - from.z) * u);
    if (!canStand(terrain, to)) continue;
    if (obstacle && !needsJump(terrain, from, to)) continue;
    if (reserveDash && dist - d >= cfg.dashMin && needsJump(terrain, to, goal)) continue;
    const arcHeight = jumpArc(terrain, from, to, kind);
    if (arcHeight <= cfg.maxJumpArc) return { to, arcHeight };
  }
  return null;
}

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
  const align = (to: ChasePoint, attack: boolean) => {
    if (distance(from, to) < (attack ? 0.25 : 0.01)) return;
    const tol = attack ? cfg.faceTol : 0.35;
    const turnDelta = wrapYaw(heading(from, to) - yaw);
    if (caps.canTurn && Math.abs(turnDelta) > tol && actions.length < 64) {
      push({ kind: 'turn', reason: attack ? 'ATTACK_ALIGN' : 'WALK_ALIGN', from, to: from,
        turnDelta, distance: 0, endYaw: wrapYaw(yaw + turnDelta), duration: 0.28 + Math.abs(turnDelta) * 0.15 });
    }
  };
  const attack = () => {
    if (!caps.canAttack) return;
    align(goal, true);
    push({ kind: 'attack', reason: 'ATTACK', from, to: goal, distance: distance(from, goal),
      endYaw: yaw, duration: caps.attackDuration ?? cfg.attackDuration });
  };
  if (goal.attackNow) { attack(); return actions; }

  const walk = (to: ChasePoint, detour: boolean) => {
    const stop = !detour && caps.canAttack ? Math.min(0.84, caps.weaponReach * 0.82) : cfg.stopDist;
    align(to, false);
    while (distance(from, to) > stop && actions.length < 64) {
      const delta = wrapYaw(heading(from, to) - yaw);
      const stepYaw = clamp(Math.round(delta / gait.absDelta), 1) * gait.absDelta;
      const mid = yaw + stepYaw * 0.5;
      const p = pointAt(terrain, from.x + Math.cos(mid) * gait.stepLength, from.z - Math.sin(mid) * gait.stepLength);
      if (needsJump(terrain, from, p) || distance(p, to) >= distance(from, to)) return false;
      push({ kind: 'walk', from, to: p, stepYaw, endYaw: wrapYaw(yaw + stepYaw), distance: gait.stepLength,
        duration: gait.stepLength / cfg.predictWalkSpeed, reason: detour ? 'DETOUR' : 'WALK_NEAR' });
    }
    return distance(from, to) <= stop;
  };

  let usedHop = false, usedJump = false;
  while (actions.length < 64) {
    // 派发本拍只看真实距离和沿途高差。只有后续招式才用预测拦截点预排。
    const player = live && !actions.length ? { x: live.x, z: live.z, y: live.groundY } : goal;
    const d = distance(from, player);
    const blocked = needsJump(terrain, from, player);
    if (!blocked && d <= cfg.stopDist) break;

    if (!blocked && dashInRange(d, cfg, caps)) {
      actions.push({ kind: 'dash', from, distance: d, reason: 'DASH_MID', duration: dashEta(d) });
      return actions;
    }

    const far = d > cfg.farJumpDist;
    const canBig = caps.canJump && !usedJump;
    const canSmall = caps.canHop && !usedHop;
    const jump = (kind: JumpKind, target: ChasePoint, over: boolean): boolean => {
      const big = kind === 'jump';
      if (big ? !canBig : !canSmall) return false;
      const landing = jumpLanding(terrain, from, target, cfg, kind, big && far && caps.canDash, over);
      if (!landing) return false;
      const { to, arcHeight } = landing;
      const len = distance(from, to);
      if (big && len <= cfg.hopMax + 1e-6) return false;
      const reason = !big ? (over ? 'HOP_OBSTACLE' : 'HOP_NEAR')
        : over ? (to.y < from.y ? 'JUMP_HEIGHT_DOWN' : 'JUMP_HEIGHT_UP') : 'JUMP_FAR';
      push({ kind, from, to, reason, distance: len, endYaw: heading(from, to), arcHeight,
        duration: jumpTiming(kind, len, arcHeight).total + 0.1 });
      if (big) usedJump = true;
      else usedHop = true;
      return true;
    };

    if (blocked) {
      // 不为短台阶浪费大跳。小跳够不到障碍的另一侧时，才考虑长跳。
      if (jump('hop', player, true) || (d > cfg.hopMax && jump('jump', player, true))) continue;
      const detour = planRoute(terrain, from, player, { jumpAllowed: false, dashAllowed: false });
      for (const segment of detour.actions) if (!walk(segment.to, true)) return actions;
      if (!detour.actions.length) walk(player, true);
      break;
    }
    if (far && jump('jump', goal, false)) continue;
    // 冲刺冷却或远跳还没好时，可以用一段短跳拉近；近身最后几步仍然由步态闭环完成。
    if (d >= cfg.dashMin && jump('hop', goal, false)) continue;
    if (!walk(goal, false)) return actions;
    break;
  }
  // 攻击是末端候选，实际取出前还会用当时的距离、朝向、冷却等重新验收。
  if (distance(from, goal) <= caps.weaponReach && Math.abs(goal.y - from.y) <= terrain.stepHeight + 1e-6) attack();
  return actions;
}
