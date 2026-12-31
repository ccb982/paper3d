// 追击路径规划器：只负责把 ChaseDirector 已选定的优先级实现为具体路线，不再自行决定优先级。
import { planRoute, type RouteTerrain } from '../movement/routePlanner';
import type { ChaseAction, ChaseConfig, ChasePoint, ChaseReason } from './chaseTypes';

export interface ChaseCapsLite { canJump: boolean; canDash: boolean; }
export type MovePriority = 'jump' | 'dash' | 'walk' | 'detour';

export interface ChaseRoute {
  actions: ChaseAction[];
  directBlocked: boolean;
  occluded: boolean;
  distance: number;
  deltaH: number;
  rejectReason?: string;
}

export interface ChasePlanResult extends ChaseRoute {
  goal: ChasePoint;
}

const hyp = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const gp = (terrain: RouteTerrain, x: number, z: number): ChasePoint => ({ x, y: terrain.heightAt(x, z), z });

function jumpArcNeed(terrain: RouteTerrain, a: ChasePoint, b: ChasePoint): number {
  let arc = 0.4;
  const n = 32;
  for (let i = 1; i < n; i++) {
    const u = i / n;
    const x = a.x + (b.x - a.x) * u, z = a.z + (b.z - a.z) * u;
    const baseY = a.y + (b.y - a.y) * u;
    const need = (terrain.heightAt(x, z) + 0.35 - baseY) / Math.max(0.08, Math.sin(Math.PI * u));
    arc = Math.max(arc, need);
  }
  return arc;
}

function mkJump(terrain: RouteTerrain, a: ChasePoint, b: ChasePoint, cfg: ChaseConfig, reason: ChaseReason): ChaseAction {
  return { kind: 'jump', from: a, to: b, distance: hyp(a, b), reason, squats: cfg.jumpSquats, followTerrain: false, arcHeight: jumpArcNeed(terrain, a, b) };
}

function landingOk(terrain: RouteTerrain, landing: ChasePoint, start: ChasePoint, goal: ChasePoint, cfg: ChaseConfig): { ok: boolean; arc: number; why?: string } {
  if (!Number.isFinite(landing.y)) return { ok: false, arc: 0, why: 'no_ground' };
  const atGoal = hyp(landing, goal) < 0.05;
  if (!atGoal && terrain.kindAt(landing.x, landing.z) === 'cliff') return { ok: false, arc: 0, why: 'cliff_landing' };
  const arc = jumpArcNeed(terrain, start, landing);
  if (arc > cfg.maxJumpArc) return { ok: false, arc, why: 'jump_too_high' };
  return { ok: true, arc };
}

function findObstacleLanding(terrain: RouteTerrain, start: ChasePoint, goal: ChasePoint, cfg: ChaseConfig): ChasePoint | null {
  for (let u = 0.12; u < 0.985; u += 0.015) {
    const x = start.x + (goal.x - start.x) * u, z = start.z + (goal.z - start.z) * u;
    if (terrain.kindAt(x, z) === 'cliff') continue;
    const p = gp(terrain, x, z);
    if (terrain.segmentBlocked(p, goal).blocked) continue;
    if (landingOk(terrain, p, start, goal, cfg).ok) return p;
  }
  return null;
}

/** 跳后剩余路程的后续动作（跳 > 冲 > 走），仅用于跳跃路线已成立后的收尾。 */
function appendAfterJump(actions: ChaseAction[], terrain: RouteTerrain, from: ChasePoint, goal: ChasePoint, cfg: ChaseConfig, caps: ChaseCapsLite): void {
  const d = hyp(from, goal);
  if (d <= Math.max(0.05, cfg.stopDist)) return;
  if (d > cfg.farJumpDist && caps.canJump && landingOk(terrain, goal, from, goal, cfg).ok) {
    actions.push(mkJump(terrain, from, goal, cfg, 'JUMP_FAR'));
    return;
  }
  if (d >= cfg.dashMin && caps.canDash) {
    actions.push({ kind: 'dash', from, to: goal, distance: d, reason: 'DASH_MID', followTerrain: true });
    return;
  }
  actions.push({ kind: 'walk', from, to: goal, distance: d, reason: 'WALK_NEAR', followTerrain: true });
}

function detourRoute(terrain: RouteTerrain, start: ChasePoint, goalPos: { x: number; z: number }, base: Omit<ChasePlanResult, 'actions'>): ChasePlanResult {
  const detour = planRoute(terrain, { x: start.x, z: start.z }, goalPos, { jumpAllowed: false, dashAllowed: false });
  if (detour.actions.length > 0) {
    const actions: ChaseAction[] = detour.actions.map(a => ({
      kind: 'walk', from: { x: a.from.x, y: a.from.y, z: a.from.z }, to: { x: a.to.x, y: a.to.y, z: a.to.z },
      distance: a.distance, reason: 'DETOUR', followTerrain: true,
    }));
    return { ...base, goal: base.goal, actions };
  }
  return { ...base, goal: base.goal, actions: [], rejectReason: 'blocked_no_route' };
}

function planClearJump(terrain: RouteTerrain, start: ChasePoint, goal: ChasePoint, dist: number, cfg: ChaseConfig, caps: ChaseCapsLite): ChaseAction[] | null {
  const ux = (goal.x - start.x) / dist, uz = (goal.z - start.z) / dist;
  const adapt = Math.max(1.5, Math.min(cfg.jumpStandOff, dist - 1.8));
  const offs = [adapt, cfg.jumpStandOff, cfg.jumpStandOff * 0.7, cfg.jumpStandOff * 1.3, 0];
  for (const off of offs) {
    const jl = Math.max(0, dist - off);
    if (jl < 0.5) continue;
    const p = gp(terrain, start.x + ux * jl, start.z + uz * jl);
    if (landingOk(terrain, p, start, goal, cfg).ok) {
      const actions: ChaseAction[] = [mkJump(terrain, start, p, cfg, 'JUMP_FAR')];
      appendAfterJump(actions, terrain, p, goal, cfg, caps);
      return actions;
    }
  }
  return null;
}

function planBlockedJump(terrain: RouteTerrain, start: ChasePoint, goal: ChasePoint, dist: number, deltaH: number, cfg: ChaseConfig, caps: ChaseCapsLite): ChaseAction[] | null {
  const reason: ChaseReason = deltaH < 0 ? 'JUMP_HEIGHT_DOWN' : 'JUMP_HEIGHT_UP';
  let landing: ChasePoint | null = null;
  const ux = (goal.x - start.x) / Math.max(1e-6, dist), uz = (goal.z - start.z) / Math.max(1e-6, dist);
  for (const off of [cfg.jumpStandOff, cfg.jumpStandOff * 0.7, cfg.jumpStandOff * 1.3]) {
    const jl = dist - off;
    if (jl < 0.6) continue;
    const p = gp(terrain, start.x + ux * jl, start.z + uz * jl);
    if (terrain.segmentBlocked(p, goal).blocked) continue;
    if (terrain.kindAt(p.x, p.z) === 'cliff') continue;
    if (!landingOk(terrain, p, start, goal, cfg).ok) continue;
    landing = p; break;
  }
  if (!landing && dist > cfg.farJumpDist && landingOk(terrain, goal, start, goal, cfg).ok) landing = goal;
  if (!landing) {
    landing = findObstacleLanding(terrain, start, goal, cfg);
    if (!landing && landingOk(terrain, goal, start, goal, cfg).ok) landing = goal;
  }
  if (!landing) return null;
  const actions: ChaseAction[] = [mkJump(terrain, start, landing, cfg, reason)];
  if (hyp(landing, goal) > 0.05) appendAfterJump(actions, terrain, landing, goal, cfg, caps);
  return actions;
}

export function planChaseRoute(
  terrain: RouteTerrain,
  start: { x: number; z: number },
  goalPos: { x: number; z: number },
  target: { x: number; z: number },
  cfg: ChaseConfig,
  caps: ChaseCapsLite,
  priority: MovePriority,
): ChasePlanResult {
  const startP = gp(terrain, start.x, start.z);
  const goalP = gp(terrain, goalPos.x, goalPos.z);
  const dist = hyp(startP, goalP);
  const deltaH = goalP.y - startP.y;
  const direct = terrain.segmentBlocked(startP, goalP);
  const directBlocked = direct.blocked;
  const occluded = !terrain.lineOfSight(
    { x: startP.x, y: Math.max(startP.y + 1.4, 0.8), z: startP.z },
    { x: goalP.x, y: Math.max(goalP.y + 0.9, 0.5), z: goalP.z }, 0.12,
  ).visible;
  const base = { directBlocked, occluded, distance: dist, deltaH, goal: goalP, actions: [] as ChaseAction[] };
  if (dist <= Math.max(0.05, cfg.stopDist)) return { ...base, rejectReason: 'in_stop_dist' };
  void target;

  // 优先级已由 ChaseDirector 决定；这里只按选定优先级规划对应路径。
  if (priority === 'detour') return detourRoute(terrain, startP, goalPos, base);

  if (priority === 'jump' && caps.canJump) {
    const actions = directBlocked
      ? planBlockedJump(terrain, startP, goalP, dist, deltaH, cfg, caps)
      : planClearJump(terrain, startP, goalP, dist, cfg, caps);
    if (actions) return { ...base, actions };
  }

  if (directBlocked) return detourRoute(terrain, startP, goalPos, base);

  if ((priority === 'dash' || priority === 'jump') && caps.canDash && dist >= cfg.dashMin) {
    return { ...base, actions: [{ kind: 'dash', from: startP, to: goalP, distance: dist, reason: 'DASH_MID', followTerrain: true }] };
  }

  return { ...base, actions: [{ kind: 'walk', from: startP, to: goalP, distance: dist, reason: 'WALK_NEAR', followTerrain: true }] };
}
