import type { ChaseConfig, TargetSnapshot } from './chaseTypes';

export interface TargetObs { x: number; z: number; groundY: number; vx: number; vz: number; alive?: boolean; }

/** 目标速度低通滤波：直接消费观测速度 + 位置变化兜底，减少瞬时抖动。 */
export class TargetTracker {
  x = 0; z = 0; groundY = 0; vx = 0; vz = 0;
  private init = false;
  private lastX = 0; private lastZ = 0;

  reset(): void { this.init = false; this.vx = 0; this.vz = 0; }

  update(obs: TargetObs | null, dt: number, tau = 0.12): TargetSnapshot | null {
    if (!obs || obs.alive === false) return null;
    if (!this.init) {
      this.init = true; this.x = obs.x; this.z = obs.z; this.groundY = obs.groundY;
      this.vx = obs.vx; this.vz = obs.vz; this.lastX = obs.x; this.lastZ = obs.z;
    } else {
      const alpha = 1 - Math.exp(-Math.max(0, dt) / Math.max(0.02, tau));
      const fdx = dt > 1e-4 ? (obs.x - this.lastX) / dt : obs.vx;
      const fdz = dt > 1e-4 ? (obs.z - this.lastZ) / dt : obs.vz;
      const rawVx = Number.isFinite(obs.vx) && Math.hypot(obs.vx, obs.vz) > 0.01 ? obs.vx : fdx;
      const rawVz = Number.isFinite(obs.vz) && Math.hypot(obs.vx, obs.vz) > 0.01 ? obs.vz : fdz;
      this.vx += (rawVx - this.vx) * alpha;
      this.vz += (rawVz - this.vz) * alpha;
      this.x = obs.x; this.z = obs.z; this.groundY = obs.groundY;
      this.lastX = obs.x; this.lastZ = obs.z;
    }
    return { x: this.x, z: this.z, groundY: this.groundY, vx: this.vx, vz: this.vz, speed: Math.hypot(this.vx, this.vz), alive: true };
  }
}

/** 移动目标拦截点：lead = clamp((d - stopDist)/vClose, 0, maxLead)。 */
export function predictTarget(
  target: TargetSnapshot,
  dist: number,
  closingSpeed: number,
  cfg: Pick<ChaseConfig, 'stopDist' | 'maxLead'>,
): { x: number; z: number; lead: number } {
  const sp = Math.max(0.05, closingSpeed);
  const lead = Math.max(0, Math.min(cfg.maxLead, (dist - cfg.stopDist) / sp));
  return { x: target.x + target.vx * lead, z: target.z + target.vz * lead, lead };
}
