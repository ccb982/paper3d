import type { RouteTerrain } from '../movement/routePlanner';
import { dashEta, dashInRange, jumpTiming } from './skills';
import { firingPosition, rangedIntercept } from './ranged';
import type { ChaseCapabilities, ChaseConfig, ChasePoint, Intercept, TargetSnapshot } from './chaseTypes';
import { canStand, distance, groundAt, needsJump, pointAt } from './groundSupport';

/** 只接收本拍可见的玩家位置、速度与存活状态。瞬移和重生不能被估算成高速奔跑。 */
export class TargetTracker {
  private last: TargetSnapshot | null = null;

  reset(): void { this.last = null; }

  update(obs: TargetSnapshot | null, dt: number): TargetSnapshot | null {
    if (!obs || obs.alive === false || ![obs.x, obs.z, obs.groundY].every(Number.isFinite)) {
      this.reset();
      return null;
    }
    const prev = this.last;
    const fresh = !prev || distance(prev, obs) > Math.max(0.8, dt * (prev.speed + 10));
    const measured = Number.isFinite(obs.vx) && Number.isFinite(obs.vz);
    const alpha = fresh ? 1 : 1 - Math.exp(-dt / 0.10);
    const velocity = (v: number, old: number, dx: number) =>
      old + alpha * ((measured ? v : fresh || !dt ? 0 : dx / dt) - old);
    const vx = velocity(obs.vx, prev?.vx ?? 0, obs.x - (prev?.x ?? obs.x));
    const vz = velocity(obs.vz, prev?.vz ?? 0, obs.z - (prev?.z ?? obs.z));
    return this.last = Object.freeze({
      x: obs.x, z: obs.z, groundY: obs.groundY, aimHeight:obs.aimHeight, vx, vz, speed: Math.hypot(vx, vz), alive: true,
    });
  }
}

export function inReach(terrain: RouteTerrain, from: ChasePoint, target: TargetSnapshot, caps: ChaseCapabilities): boolean {
  if (!caps.canAttack || distance(from, target) > caps.weaponReach) return false;
  if (caps.weaponReach < 2 && Math.abs(from.y - target.groundY) > terrain.stepHeight + 1e-6) return false;
  return terrain.lineOfSight({ ...from, y: from.y + 1.2 }, { ...target, y: target.groundY + 0.65 }, 0.05).visible;
}

function arrival(d: number, blocked: boolean, cfg: ChaseConfig, caps: ChaseCapabilities): number {
  if (d < cfg.stopDist && !blocked) return 0;
  // 粗估抵达窗口，只用于比较位置。实际动作与顺序由路线规划层确定。
  if (caps.canHop && blocked && d <= cfg.hopMax) return jumpTiming('hop', d, 0.58).total;
  if (caps.canJump && d > cfg.farJumpDist) {
    const advance = Math.min(cfg.jumpMax, d - cfg.jumpStandOff);
    return jumpTiming('jump', advance, 1.4).total + Math.max(0, d - advance - cfg.attackRange) / cfg.predictWalkSpeed;
  }
  if (!blocked && dashInRange(d, cfg, caps)) return dashEta(d);
  return d / cfg.predictWalkSpeed;
}

/** 玩家随时可能换向。分别估计继续前进、停下、左右改道的近身覆盖率。
 * 先选位置，不生成动作，不查看玩家未走的路线。wait 是当前一招预计剩余的时间。
 */
export function chooseIntercept(
  terrain: RouteTerrain, origin: ChasePoint, target: TargetSnapshot,
  cfg: ChaseConfig, caps: ChaseCapabilities, wait = 0,
): Intercept | null {
  const position = (t: number) => ({ x: target.x + target.vx * t, z: target.z + target.vz * t });
  // 已经拿到手的炸弹优先投出，避免取弹过程中玩家靠近就把它换掉。
  if (caps.canAttack && caps.ranged?.weapon === 'bomb') {
    const throwNow = rangedIntercept(terrain, origin, target, 'bombThrow', wait, true, cfg);
    if (throwNow) return throwNow;
  }
  const now = inReach(terrain, origin, target, caps);
  // 虽已能打中玩家，有通路时仍主动缩短距离；不改武器本身的真实触及与命中距离。
  const closeDistance = distance(origin, target);
  if (now && closeDistance > cfg.meleeWalkDistance
      && !needsJump(terrain, origin, {x:target.x,z:target.z,y:target.groundY})) {
    // 剑气可在步行中直接出手。进入原挥砍射程时也不中止压进过程中的远程攻击。
    if (caps.ranged?.weapon === 'knife' && caps.ranged.ready) {
      const shot = rangedIntercept(terrain,origin,target,'swordWave',wait,false,cfg);
      if (shot) return shot;
    }
    return { ...pointAt(terrain,target.x,target.z), lead:0, eta:closeDistance/cfg.predictWalkSpeed, score:0.95, reposition:true };
  }
  if (now && wait * target.speed < 0.15) {
    const lead = Math.min(cfg.maxLead, wait + (caps.attackLead ?? cfg.attackLead));
    const aim = position(lead);
    return { ...pointAt(terrain, aim.x, aim.z), lead, eta: wait, score: 1, attackNow: true };
  }

  // 冲刺可从平地接近玩家，拦截评分不要求在玩家脚下停稳。
  const currentDistance = distance(origin, target);
  const directJump = caps.canJump && currentDistance > cfg.farJumpDist;
  const directDash = !directJump && dashInRange(currentDistance, cfg, caps)
    && !needsJump(terrain, origin, { x: target.x, z: target.z, y: target.groundY });
  if (!directDash && caps.canAttack && caps.ranged && currentDistance >= cfg.rangedMin
      && currentDistance <= cfg.attackRange + 1e-6) {
    const preferred = caps.ranged.preferred;
    const needsWeapon = caps.ranged.weapon !== (preferred === 'swordWave' ? 'knife' : 'bomb');
    if (caps.ranged.ready || needsWeapon) {
      const shot = rangedIntercept(terrain, origin, target, preferred, wait, false, cfg)
        ?? rangedIntercept(terrain, origin, target, preferred === 'swordWave' ? 'bombThrow' : 'swordWave', wait, false, cfg);
      if (shot && (caps.ranged.ready || (shot.ranged === 'swordWave' ? 'knife' : 'bomb') !== caps.ranged.weapon)) return shot;
    }
    const position = firingPosition(terrain, origin, target, cfg, caps.canHop);
    if (position) return position;
  }
  const reach = Math.min(1.55, Math.max(0.4, caps.weaponReach));
  const moving = target.speed > 0.08;
  const fx = moving ? target.vx / target.speed : 1, fz = moving ? target.vz / target.speed : 0;
  const horizon = moving ? Math.min(cfg.maxLead, 14 / target.speed) : 0;
  let best: Intercept | null = null;
  const consider = (x: number, z: number, lead: number) => {
    const p = pointAt(terrain, x, z);
    if (!directDash && !canStand(terrain, p)) return;
    const d = distance(p, origin);
    const blocked = needsJump(terrain, origin, p);
    const eta = wait + (directDash ? dashEta(currentDistance) : arrival(d, blocked, cfg, caps));
    const t = Math.min(horizon, eta);
    const center = position(t);
    // 在途时间越长，玩家变向的不确定性越大；独立给左右两条逃逸线计分。
    const spread = Math.min(2 * reach, target.speed * t * 0.45);
    const straight = Math.max(0.42, 1 - 0.13 * t);
    const cover = (ax: number, az: number) => {
      const r = Math.hypot(x - ax, z - az);
      const sameLevel = Math.abs(p.y - groundAt(terrain, ax, az)) <= terrain.stepHeight + 1e-6;
      return (sameLevel ? 1 : 0.1) / (1 + (r / reach) ** 2);
    };
    const coverage = straight * cover(center.x, center.z) + (1 - straight) * (
      0.4 * cover(target.x, target.z)
      + 0.3 * cover(center.x - fz * spread, center.z + fx * spread)
      + 0.3 * cover(center.x + fz * spread, center.z - fx * spread));
    const score = coverage / (1 + 0.055 * eta) * (blocked && !caps.canHop && !directJump ? 0.15 : 1);
    if (!best || score > best.score) best = { ...p, lead, eta, score };
  };
  // 在预测线上和它的两侧、地块内侧找可站点，避免把拦截点定在高台棱边。
  const samples = Math.ceil(horizon / 0.2);
  for (let i = 0; i <= samples; i++) {
    const t = samples ? horizon * i / samples : 0;
    const { x, z } = position(t);
    consider(x, z, t);
    if (moving) {
      consider(x - fz * 0.45, z + fx * 0.45, t);
      consider(x + fz * 0.45, z - fx * 0.45, t);
    }
    if (!directDash && !canStand(terrain, pointAt(terrain, x, z))) {
      const interior = (v: number) => {
        const edge = Math.floor(v / terrain.cell) * terrain.cell;
        const inset=Math.min(.31,terrain.cell*.45);
        return Math.max(edge + inset, Math.min(edge + terrain.cell - inset, v));
      };
      consider(interior(x), interior(z), t);
      for (const dx of [-0.35, 0, 0.35]) for (const dz of [-0.35, 0, 0.35]) {
        if (dx || dz) consider(x + dx, z + dz, t);
      }
    }
  }
  // 角色脚下可能很窄，海猫只需向其靠近到射程内。每个实际落点仍须通过地面检查。
  if (!best && currentDistance > cfg.attackRange && caps.ranged) {
    return { ...pointAt(terrain,target.x,target.z), lead:0, eta:currentDistance/cfg.predictWalkSpeed,
      score:0, reposition:true };
  }
  return best;
}
