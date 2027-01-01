import { planRoute, type RouteTerrain } from '../movement/routePlanner';
import { lookupArcSegment } from '../walkServo/arcSegmentTable';
import { canStand, distance, groundAt, heading, needsJump, pointAt, wrapYaw } from './groundSupport';
import type { ChaseAction, ChaseCapabilities, ChaseConfig, ChasePoint, ChaseRobotState, Intercept } from './chaseTypes';

const gait = lookupArcSegment(0.25)!;
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(x, limit));

/** 起跳、落地阶段先留出竖直净空。规划、预览和执行共用同一条曲线。 */
export function jumpPoint(a: ChasePoint, b: ChasePoint, arc: number, u: number): ChasePoint {
  const s = u * u * (3 - 2 * u);
  return { x: a.x + (b.x - a.x) * s, z: a.z + (b.z - a.z) * s,
    y: a.y + (b.y - a.y) * u + 4 * u * (1 - u) * arc };
}

export function jumpArc(terrain: RouteTerrain, a: ChasePoint, b: ChasePoint): number {
  const d = distance(a, b);
  const n = Math.max(32, Math.ceil(d / Math.min(0.08, terrain.cell * 0.1)));
  let arc = 1.4;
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

/** 远跳为冲刺留出距离。若收尾仍隔着台阶，优先把落点移到障碍之后。 */
function jumpLanding(terrain: RouteTerrain, start: ChasePoint, goal: ChasePoint, cfg: ChaseConfig, reserveDash: boolean) {
  const dist = distance(start, goal);
  if (dist < 1e-5) return null;
  const stops = reserveDash ? [cfg.jumpStandOff, cfg.jumpStandOff * 0.7, cfg.dashMin] : [];
  stops.push(0);
  // 直接飞越所需净空不足时，先找沿途能站稳的平台，下一段继续检查高差。
  for (let off = 0.4; off < dist - 0.4; off += 0.35) stops.push(off);
  for (const off of stops) {
    if (off >= dist) continue;
    const u = off / dist;
    const to = pointAt(terrain, goal.x + (start.x - goal.x) * u, goal.z + (start.z - goal.z) * u);
    if (!canStand(terrain, to)) continue;
    if (reserveDash && off >= cfg.dashMin && needsJump(terrain, to, goal) && stops.indexOf(off) < 3) continue;
    const arcHeight = jumpArc(terrain, start, to);
    if (arcHeight <= cfg.maxJumpArc) return { to, arcHeight };
  }
  return null;
}

/** 输入必须是已经选定的拦截点。按执行顺序生成动作，队列方向只在 Director 中转换。
 * 直行也是单步查表。每个 walk 只有一个转角，绝不跨步骤锁定玩家。
 */
export function planChaseRoute(
  terrain: RouteTerrain, start: ChaseRobotState, goal: Intercept, cfg: ChaseConfig, caps: ChaseCapabilities,
): ChaseAction[] {
  const actions: ChaseAction[] = [];
  let from: ChasePoint = { x: start.x, y: start.y, z: start.z };
  let yaw = start.yaw;
  const push = (action: ChaseAction) => {
    actions.push(action);
    from = action.to;
    yaw = action.endYaw;
  };
  const align = (to: ChasePoint, attack: boolean) => {
    if (distance(from, to) < (attack ? 0.25 : 0.01)) return;
    const tol = attack ? cfg.faceTol : 0.35;
    let delta = wrapYaw(heading(from, to) - yaw);
    while (caps.canTurn && Math.abs(delta) > tol && actions.length < 64) {
      const turnDelta = clamp(delta, cfg.turnStep);
      push({ kind: 'turn', reason: attack ? 'ATTACK_ALIGN' : 'WALK_ALIGN', from, to: from,
        turnDelta, distance: 0, endYaw: wrapYaw(yaw + turnDelta), duration: 0.45 });
      delta = wrapYaw(heading(from, to) - yaw);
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
        duration: gait.stepLength / cfg.predictWalkSpeed, followTerrain: true, reason: detour ? 'DETOUR' : 'WALK_NEAR' });
    }
    return distance(from, to) <= stop;
  };

  while (actions.length < 64) {
    const d = distance(from, goal);
    const blocked = needsJump(terrain, from, goal);
    if (!blocked && d <= cfg.stopDist) break;
    // 高差优先于距离。即使同一格边界就在攻击距离内也不能平移穿上去。
    if (caps.canJump && (blocked || d > cfg.farJumpDist)) {
      const landing = jumpLanding(terrain, from, goal, cfg, caps.canDash && d > cfg.farJumpDist);
      if (landing) {
        const { to, arcHeight } = landing;
        push({ kind: 'jump', from, to, distance: distance(from, to), endYaw: heading(from, to),
          reason: blocked ? (to.y < from.y ? 'JUMP_HEIGHT_DOWN' : 'JUMP_HEIGHT_UP') : 'JUMP_FAR',
          duration: 3.2 + Math.max(2 * Math.sqrt(2 * arcHeight / 9.81), distance(from, to) / cfg.predictJumpSpeed),
          arcHeight, followTerrain: false });
        continue;
      }
    }
    if (blocked) {
      const detour = planRoute(terrain, from, goal, { jumpAllowed: false, dashAllowed: false });
      if (!detour.actions.length) return actions;
      for (const segment of detour.actions) if (!walk(segment.to, true)) return actions;
      break;
    }
    if (caps.canDash && d >= cfg.dashMin) {
      const len = Math.min(cfg.dashMax, d);
      const to = pointAt(terrain, from.x + (goal.x - from.x) * len / d, from.z + (goal.z - from.z) * len / d);
      if (canStand(terrain, to) && !needsJump(terrain, from, to)) {
        push({ kind: 'dash', from, to, endYaw: heading(from, to), distance: len, reason: 'DASH_MID',
          followTerrain: true, duration: cfg.dashWindup + Math.max(0.36, len / cfg.predictDashSpeed) + 0.4 });
        // 冲撞本身就是攻击。命中立刻重组，冲空由下一轮按实测落点再规划。
        return actions;
      }
    }
    if (!walk(goal, false)) return actions;
    break;
  }
  // 攻击是末端候选，实际取出前还会用当时的距离、朝向、冷却等重新验收。
  if (distance(from, goal) <= caps.weaponReach && Math.abs(goal.y - from.y) <= terrain.stepHeight + 1e-6) attack();
  return actions;
}
