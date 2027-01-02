import type { RouteTerrain } from '../movement/routePlanner';
import type { ChaseConfig, ChasePoint, JumpAction } from './chaseTypes';
import { canStand, distance, groundAt, heading, needsJump, pointAt } from './groundSupport';
import { jumpTiming, type JumpKind } from './skills';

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
  const dx = (a.z - b.z) * 0.17 / Math.max(0.01, d), dz = (b.x - a.x) * 0.17 / Math.max(0.01, d);
  for (let i = 1; i < n; i++) {
    const u = i / n;
    const p = jumpPoint(a, b, 0, u);
    const r = 4 * u * (1 - u);
    // 游戏侧实际占地半径会比中心射线更早碰到墙。依同一物理包络抬高飞行曲线，
    // 而不是先按中心规划、再因大范围净空校验把安全跳跃拒掉。
    if(terrain.bodyFloor){
      const h=terrain.bodyFloor(p.x,p.z,p.y)-terrain.stepHeight;
      arc=Math.max(arc,(h-p.y)/r+.05);
    }
    for (const side of [0, 1, -1]) {
      const h = groundAt(terrain, p.x + side * dx, p.z + side * dz);
      arc = Math.max(arc, (h - p.y) / r + 0.24);
    }
  }
  if(terrain.volumeClear){
    for(let i=1;i<n;i++){
      const p=jumpPoint(a,b,arc,i/n);
      if(terrain.bodyVolumeClear&&!terrain.bodyVolumeClear(p.x,p.z,p.y,p.y+1.8))return Infinity;
      for(const side of [0,1,-1]){
        if(!terrain.volumeClear(p.x+side*dx,p.z+side*dz,p.y,p.y+1.8))return Infinity;
      }
    }
  }
  return arc;
}

function jumpAction(kind: JumpKind, from: ChasePoint, to: ChasePoint, arcHeight: number): JumpAction {
  const d = distance(from, to);
  return { kind, from, to, reason: kind === 'hop' ? 'HOP_OBSTACLE' : 'JUMP_FAR',
    distance: d, endYaw: heading(from, to), arcHeight, duration: jumpTiming(kind, d, arcHeight).total + 0.1 };
}

/** 大跳只收回必要距离，留出远程作战空间。 */
export function farJump(terrain: RouteTerrain, from: ChasePoint, goal: ChasePoint, cfg: ChaseConfig): JumpAction | null {
  const dist = distance(from, goal);
  for (let d = Math.min(cfg.jumpMax, dist - cfg.jumpStandOff); d > cfg.hopMax; d -= 0.25) {
    const to = pointAt(terrain, from.x + (goal.x - from.x) * d / dist, from.z + (goal.z - from.z) * d / dist);
    if (!canStand(terrain, to)) continue;
    const arc = jumpArc(terrain, from, to);
    if (arc <= cfg.maxJumpArc) return jumpAction('jump', from, to, arc);
  }
  return null;
}

/** 从当前步或未来某个闭步向前看。只用近处的实际高差触发小跳，远处的墙不提前消耗技能。 */
export function obstacleAhead(terrain: RouteTerrain, from: ChasePoint, goal: ChasePoint, range: number): boolean {
  const dist = distance(from, goal);
  if (dist < 1e-5) return false;
  const u = Math.min(1, range / dist);
  const ahead = pointAt(terrain, from.x + (goal.x - from.x) * u, from.z + (goal.z - from.z) * u);
  return needsJump(terrain, from, ahead);
}

/** 在前进方向的两侧一起找落点。窄墙优先一次跨过，连续高台选能接着走的台面。
 * 玩家可能站在棱边，允许落在玩家稍后方的同层平地上。横向偏移计入 5m 上限。
 */
export function obstacleHop(terrain: RouteTerrain, from: ChasePoint, goal: ChasePoint, cfg: ChaseConfig): JumpAction | null {
  if (!obstacleAhead(terrain, from, goal, cfg.hopApproach)) return null;
  const d = distance(from, goal);
  const ux = (goal.x - from.x) / d, uz = (goal.z - from.z) / d;
  let best: JumpAction | null = null, cost = Infinity;
  for (const side of [0, 0.36, -0.36, 0.72, -0.72, 1.08, -1.08, 1.44, -1.44]) {
    const end = Math.min(d + 0.55, Math.sqrt(cfg.hopMax ** 2 - side ** 2));
    const steps = Math.ceil(end / 0.14);
    for (let i = 1; i <= steps; i++) {
      const advance = end * i / steps;
      const base = Math.hypot(advance, side) + Math.abs(side) * 1.5;
      if (base >= cost) break;
      if (advance < Math.max(0.35, Math.abs(side))) continue;
      const to = pointAt(terrain, from.x + ux * advance - uz * side, from.z + uz * advance + ux * side);
      const sameLevel = Math.abs(to.y - goal.y) <= terrain.stepHeight + 1e-6;
      if (advance > d && !sameLevel) continue;
      if (Math.abs(to.y - from.y) > cfg.maxJumpArc || !canStand(terrain, to) || !needsJump(terrain, from, to)) continue;
      const exitBlocked = obstacleAhead(terrain, to, goal, cfg.hopApproach);
      const score = base + (sameLevel ? 0 : cfg.hopMax) + (exitBlocked ? cfg.hopMax : 0);
      if (score >= cost) continue;
      const arc = jumpArc(terrain, from, to, 'hop');
      if (arc > cfg.maxJumpArc) continue;
      best = jumpAction('hop', from, to, arc);
      cost = score;
    }
  }
  return best;
}
