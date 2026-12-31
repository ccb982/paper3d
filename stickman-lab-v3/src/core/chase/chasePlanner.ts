// 追击专用路线规划：实现架构文档 §4/§5 的移动优先级（不改变旧 planRoute 行为）。
import { planRoute, type RouteTerrain } from '../movement/routePlanner';
import type { ChaseAction, ChaseConfig, ChasePoint, ChaseReason } from './chaseTypes';

export interface ChaseCapsLite { canJump: boolean; canDash: boolean; }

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

function gp(terrain: RouteTerrain, x: number, z: number): ChasePoint {
  return { x, y: terrain.heightAt(x, z), z };
}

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
  // 中间落点不能选在陡壁上；直接落目标点允许站到高台/岩顶。
  if (!atGoal && terrain.kindAt(landing.x, landing.z) === 'cliff') return { ok: false, arc: 0, why: 'cliff_landing' };
  const arc = jumpArcNeed(terrain, start, landing);
  if (arc > cfg.maxJumpArc) return { ok: false, why: 'jump_too_high', arc };
  return { ok: true, arc };
}

/** 在受阻时沿指向目标的方向找第一个可站的越障落点。 */
function findObstacleLanding(terrain: RouteTerrain, start: ChasePoint, goal: ChasePoint, cfg: ChaseConfig): ChasePoint | null {
  for (let u = 0.12; u < 0.985; u += 0.015) {
    const x = start.x + (goal.x - start.x) * u, z = start.z + (goal.z - start.z) * u;
    if (terrain.kindAt(x, z) === 'cliff') continue;
    const p = gp(terrain, x, z);
    if (terrain.segmentBlocked(p, goal).blocked) continue;
    const chk = landingOk(terrain, p, start, goal, cfg);
    if (chk.ok) return p;
  }
  return null;
}

function appendClear(
  actions: ChaseAction[], terrain: RouteTerrain,
  from: ChasePoint, goal: ChasePoint, cfg: ChaseConfig, caps: ChaseCapsLite,
): void {
  const d = hyp(from, goal);
  if (d <= Math.max(0.05, cfg.stopDist)) return;
  if (d > cfg.farJumpDist && caps.canJump) {
    const chk = landingOk(terrain, goal, from, goal, cfg);
    if (chk.ok) {
      actions.push(mkJump(terrain, from, goal, cfg, 'JUMP_FAR'));
      return;
    }
  }
  if (d >= cfg.dashMin && caps.canDash) {
    actions.push({ kind: 'dash', from, to: goal, distance: d, reason: 'DASH_MID', followTerrain: true });
    return;
  }
  actions.push({ kind: 'walk', from, to: goal, distance: d, reason: 'WALK_NEAR', followTerrain: true });
}

/**
 * 追击移动路线（优先级：高差跳 > 远距跳 > 中距冲 > 近距走 > 禁跳绕行）。
 * goal 应由 ChaseDirector 用预测拦截点给出。
 */
export function planChaseRoute(
  terrain: RouteTerrain,
  start: { x: number; z: number },
  goalPos: { x: number; z: number },
  target: { x: number; z: number },
  cfg: ChaseConfig,
  caps: ChaseCapsLite,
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
  const base = {
    directBlocked, occluded, distance: dist, deltaH, goal: goalP,
    actions: [] as ChaseAction[],
  };
  if (dist <= Math.max(0.05, cfg.stopDist)) return { ...base, rejectReason: 'in_stop_dist' };
  void target;

  if (directBlocked) {
    const reason: ChaseReason = direct.blockedDir === 'down' ? 'JUMP_HEIGHT_DOWN' : 'JUMP_HEIGHT_UP';
    if (caps.canJump) {
      // 远距受阻：直接跳过障碍到预测点；近距：先找可站越障落点再收尾。
      let landing: ChasePoint | null = null;
      // 优先选“越过障碍后再留 jumpStandOff 给冲刺/走”的落点；不稳定则回落终点/越障点。
      const ux = (goalP.x - startP.x) / Math.max(1e-6, dist), uz = (goalP.z - startP.z) / Math.max(1e-6, dist);
      for (const off of [cfg.jumpStandOff, cfg.jumpStandOff * 0.7, cfg.jumpStandOff * 1.3]) {
        const jl = dist - off;
        if (jl < 0.6) continue;
        const p = gp(terrain, startP.x + ux * jl, startP.z + uz * jl);
        if (terrain.segmentBlocked(p, goalP).blocked) continue;
        if (terrain.kindAt(p.x, p.z) === 'cliff') continue;
        if (!landingOk(terrain, p, startP, goalP, cfg).ok) continue;
        landing = p; break;
      }
      if (!landing && dist > cfg.farJumpDist) {
        const chk = landingOk(terrain, goalP, startP, goalP, cfg);
        if (chk.ok) landing = goalP;
      }
      if (!landing) {
        landing = findObstacleLanding(terrain, startP, goalP, cfg);
        if (!landing) {
          const chk = landingOk(terrain, goalP, startP, goalP, cfg);
          if (chk.ok) landing = goalP;
        }
      }
      if (landing) {
        const actions: ChaseAction[] = [mkJump(terrain, startP, landing, cfg, reason)];
        if (hyp(landing, goalP) > 0.05) appendClear(actions, terrain, landing, goalP, cfg, caps);
        return { ...base, actions };
      }
    }
    // 跳不可用/无落点：A* 绕行（禁跳且仅步行；冲刺不越障）
    const detour = planRoute(terrain, { x: start.x, z: start.z }, goalPos, { jumpAllowed: false, dashAllowed: false });
    if (detour.actions.length > 0) {
      const actions: ChaseAction[] = detour.actions.map(a => ({
        kind: 'walk', from: { x: a.from.x, y: a.from.y, z: a.from.z }, to: { x: a.to.x, y: a.to.y, z: a.to.z },
        distance: a.distance, reason: 'DETOUR', followTerrain: true,
      }));
      return { ...base, actions };
    }
    return { ...base, rejectReason: 'blocked_no_route' };
  }

  // 直线畅通：优先级 JUMP > DASH > WALK。
  // 远距，或 DASH 执行器不可用时（中距也先跳），都优先跳到离目标合适距离的落点。
  if ((dist > cfg.farJumpDist || (!caps.canDash && dist > 1.8)) && caps.canJump) {
    const ux = (goalP.x - startP.x) / dist, uz = (goalP.z - startP.z) / dist;
    let landing: ChasePoint | null = null;
    const adapt = Math.max(1.5, Math.min(cfg.jumpStandOff, dist - 1.8));
    const offs = [adapt, cfg.jumpStandOff, cfg.jumpStandOff * 0.7, cfg.jumpStandOff * 1.3, 0];
    for (const off of offs) {
      const jl = Math.max(0, dist - off);
      if (jl < 0.5) continue;
      const p = gp(terrain, startP.x + ux * jl, startP.z + uz * jl);
      if (landingOk(terrain, p, startP, goalP, cfg).ok) { landing = p; break; }
    }
    if (landing) {
      const actions: ChaseAction[] = [mkJump(terrain, startP, landing, cfg, 'JUMP_FAR')];
      if (hyp(landing, goalP) > 0.05) appendClear(actions, terrain, landing, goalP, cfg, caps);
      return { ...base, actions };
    }
  }
  const actions: ChaseAction[] = [];
  appendClear(actions, terrain, startP, goalP, cfg, caps);
  return { ...base, actions, rejectReason: actions.length ? undefined : 'no_action' };
}

