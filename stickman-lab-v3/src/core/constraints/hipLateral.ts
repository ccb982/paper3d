import type { World } from '../world';
import type { Sensors } from '../sensors';
import { baseState } from '../servo/baseTable';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** 锁定下蹲入口时角色的侧轴。主动腾空释放锚点，落地后以新的朝向和位置重新捕获。 */
export class HipLateralConstraint {
  readonly id = 'hip-lateral';
  readonly priority = 20;
  private ref = 0;
  private lateralX = 0;
  private lateralZ = 1;
  private init = false;

  reset(): void {
    this.ref = 0;
    this.init = false;
  }

  step(w: World, _sensors: Sensors, _dt: number): void {
    const active = baseState() === 'squat' || (globalThis as { __SQC_SQUAT_DOWN?: boolean }).__SQC_SQUAT_DOWN === true;
    if (w.controlledFlight || num('SQC_HIP_LATERAL', 1) !== 1 || !active) {
      this.reset();
      return;
    }
    if (this.init) return;
    const ti = w.body.indexByKey.get('torso');
    if (ti === undefined) return;
    const rb = w.body.bodies[ti]!;
    const q = rb.rotation(), p = rb.translation();
    const yaw = Math.atan2(2 * (q.w*q.y - q.x*q.z), 1 - 2 * (q.y*q.y + q.z*q.z));
    this.lateralX = Math.sin(yaw);
    this.lateralZ = Math.cos(yaw);
    this.ref = p.x * this.lateralX + p.z * this.lateralZ;
    this.init = true;
  }

  project(w: World): void {
    const active = baseState() === 'squat' || (globalThis as { __SQC_SQUAT_DOWN?: boolean }).__SQC_SQUAT_DOWN === true;
    if (w.controlledFlight || !this.init || !active) return;
    const ti = w.body.indexByKey.get('torso');
    if (ti === undefined) return;
    const rb = w.body.bodies[ti]!;
    const p = rb.translation();
    const down = (globalThis as { __SQC_SQUAT_DOWN?: boolean }).__SQC_SQUAT_DOWN === true;
    const range = Math.abs(down ? num('SQC_HIP_LATERAL_DOWN_RANGE', 0.003) : num('SQC_HIP_LATERAL_RANGE', 0.04));
    const lx = this.lateralX, lz = this.lateralZ;
    const offset = p.x * lx + p.z * lz - this.ref;
    const correction = Math.max(-range, Math.min(range, offset)) - offset;
    if (correction === 0) return;
    rb.setTranslation({ x: p.x + correction * lx, y: p.y, z: p.z + correction * lz }, true);
    const v = rb.linvel(), lateral = v.x * lx + v.z * lz;
    rb.setLinvel({ x: v.x - lateral * lx, y: v.y, z: v.z - lateral * lz }, true);
  }
}
