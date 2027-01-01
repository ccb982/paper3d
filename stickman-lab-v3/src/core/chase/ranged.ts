import { ATTACK_SPECS, MAX_BOMB_ARC, bombArc, projectileTime, type CombatWeapon, type RangedKind } from '../combat/combatArena';
import type { RouteTerrain } from '../movement/routePlanner';
import { DEFAULT_CHASE_CONFIG, type ChaseConfig, type ChasePoint, type Intercept, type TargetSnapshot } from './chaseTypes';
import { distance, groundAt, needsJump, pointAt } from './groundSupport';

/** 刚拔剑要先出手，挥剑和收招后的走步继续占用下肢。只在射程内推迟主动换招，越障仍可小跳。 */
export function keepSwordMoving(weapon: CombatWeapon, waves: number, swinging: boolean, stepsAfterWave: number,
  d: number, cfg: ChaseConfig): boolean {
  return weapon === 'knife' && d >= ATTACK_SPECS.swordWave.minRange && d <= cfg.attackRange
    && (waves === 0 || swinging || stepsAfterWave < cfg.swordFollowSteps);
}

/** 仅决定两种远程招式都可用时的偏好。剑气被遮挡时仍可直接用抛射。
 * 进入玩家射程后要边打边走，距离安全时可以停下来多用炸弹。
 */
export function preferredRanged(weapon: CombatWeapon, waves: number, steps: number,
  d: number, cfg: ChaseConfig): RangedKind {
  if (weapon === 'bomb') return 'bombThrow';
  if (weapon === 'knife' && waves >= 2 && (d > cfg.playerRange || steps >= cfg.swordWalkSteps)) return 'bombThrow';
  return 'swordWave';
}

/** 只根据已观测的速度迭代求解前摇 + 飞行时间。起手前可重算，出手后不再追踪。 */
export function rangedIntercept(terrain: RouteTerrain, origin: ChasePoint, target: TargetSnapshot,
  kind: RangedKind, wait = 0, bombInHand = false, cfg: ChaseConfig = DEFAULT_CHASE_CONFIG): Intercept | null {
  const spec = ATTACK_SPECS[kind], d = distance(origin, target);
  const limit = Math.min(cfg.attackRange, spec.maxRange);
  if (d < spec.minRange || d > limit + 1e-6) return null;
  const delay = Math.min(cfg.aimLockTime, wait + spec.windup);
  let lead = delay + projectileTime(kind, d, cfg.projectileScale);
  for (let i = 0; i < 6; i++) {
    const length = Math.hypot(target.x + target.vx * lead - origin.x, target.z + target.vz * lead - origin.z);
    const next = delay + projectileTime(kind, Math.min(length, limit), cfg.projectileScale);
    if (Math.abs(next - lead) < 0.001) break;
    lead = next;
  }
  const dx = target.x + target.vx * lead - origin.x, dz = target.z + target.vz * lead - origin.z;
  const scale = Math.min(1, limit / Math.max(1e-6, Math.hypot(dx, dz)));
  const aim = pointAt(terrain, origin.x + dx * scale, origin.z + dz * scale);
  if(terrain.heightAtFor)aim.y=terrain.heightAtFor(aim.x,aim.z,target.groundY);
  const from = { ...origin, y: origin.y + 1.2 };
  if (kind === 'swordWave') {
    const height=target.aimHeight??.95;
    if (!terrain.lineOfSight(from, { ...aim, y: aim.y + height }, Math.min(.12,height*.5)).visible) return null;
  // 取弹前检查净空。取到手后玩家若绕入掩体，照常投出，由弹道层在首次碰地时引爆。
  } else if (!bombInHand && bombArc(from, { ...aim, y: aim.y + 0.16 * cfg.projectileScale }, (x,z)=>terrain.heightAtFor?.(x,z,target.groundY)??groundAt(terrain,x,z), .16 * cfg.projectileScale) > MAX_BOMB_ARC) return null;
  return { ...aim, lead, eta: lead, score: 1 / (1 + 0.05 * lead), attackNow: true, ranged: kind };
}

/** 走位也保持面向玩家，让下一发剑气可以接在步行周期内。 */
export function firingPosition(terrain: RouteTerrain, origin: ChasePoint, target: TargetSnapshot,
  cfg: ChaseConfig, canHop: boolean): Intercept | null {
  const d = distance(origin, target);
  if (d < cfg.rangedMin || d > cfg.attackRange) return null;
  // 可跨障时保留完整前进方向，让路线层排出走近、越障、续走。不要把换位点截在墙前。
  const forward = pointAt(terrain, target.x, target.z);
  if (canHop && needsJump(terrain, origin, forward)) {
    return { ...forward, lead: 0, eta: d / cfg.predictWalkSpeed, score: 0.5, reposition: true };
  }
  const ux = (target.x - origin.x) / d, uz = (target.z - origin.z) / d;
  for (const side of [0, 1, -1]) {
    for (const step of [Math.min(2, d), 1, 0.45]) {
      const p = pointAt(terrain, origin.x + step * (ux - uz * side),
        origin.z + step * (uz + ux * side));
      if (distance(p, target) > cfg.attackRange || needsJump(terrain, origin, p)) continue;
      return { ...p, lead: 0, eta: distance(origin, p) / cfg.predictWalkSpeed, score: 0.5, reposition: true };
    }
  }
  return null;
}
