import type { World } from '../world';
import { getJumpHome, getSquatStanceIntent } from '../squatStance';
import { relocateStandHome } from '../standServo/standRighting';
import { resetFootAnchors } from '../servo/footGrip';
import { resetFootPoseRefs } from '../servo/stage0';
import { resetFootSensor } from '../servo/footContact';
import { wrapYaw } from './groundSupport';
import type { ChaseAction } from './chaseTypes';
import { jumpPoint } from './chasePlanner';

/** 原生下蹲/蹬伸负责起飞，落地仍用原有伺服。腾空期间移动整副骨架和它的世界坐标锚点。 */
export class Flight {
  private readonly gravity: number[];
  private readonly from: { x: number; y: number; z: number };
  private readonly yawDelta: number;
  private readonly com = new Float64Array(3);
  private elapsed = 0;
  private readonly startYaw: number;
  private restored = false;

  /** 双脚轻跳换向，避免脚钉在地上时反复拧髋。转身的目标同样只读取一次。 */
  static pivot(world: World, yaw: number, duration: number): Flight | null {
    const q = world.body.torso().rotation();
    const current = Math.atan2(2 * (q.w * q.y - q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
    if (Math.abs(wrapYaw(yaw - current)) < 0.08) return null;
    const com = new Float64Array(3);
    world.body.com(com);
    return new Flight(world, { kind: 'turn', endYaw: yaw, to: { x: com[0]!, y: 0, z: com[2]! } }, duration, 0.048);
  }

  constructor(private world: World, private action: Pick<ChaseAction, 'kind' | 'endYaw' | 'to'>, private duration: number, private lift: number) {
    world.body.com(this.com);
    this.from = { x: this.com[0]!, y: this.com[1]!, z: this.com[2]! };
    const q = world.body.torso().rotation();
    const yaw = Math.atan2(2 * (q.w * q.y - q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
    this.startYaw = yaw;
    this.yawDelta = wrapYaw(action.endYaw - yaw);
    world.controlledFlight = true;
    this.gravity = world.body.allBodies.map(rb => rb.gravityScale());
    for (const rb of world.body.allBodies) rb.setGravityScale(0, true);
  }

  get speed(): number {
    const u = Math.min(1, this.elapsed / this.duration);
    return 6 * u * (1 - u) * Math.hypot(this.action.to.x - this.from.x, this.action.to.z - this.from.z) / this.duration;
  }

  step(dt: number): number {
    this.elapsed += dt;
    const u = Math.min(1, this.elapsed / this.duration);
    const { body } = this.world;
    const p = jumpPoint(this.from, { ...this.action.to, y: this.from.y }, this.lift, u);
    const turn = this.action.kind === 'dash' ? Math.min(1, u * 2.2) : u;
    const desired = this.startYaw + this.yawDelta * turn * turn * (3 - 2 * turn);
    const q = body.torso().rotation();
    const yaw = Math.atan2(2 * (q.w * q.y - q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
    const angle = wrapYaw(desired - yaw);
    const sn = Math.sin(angle), cs = Math.cos(angle);
    const s = Math.sin(angle / 2), c = Math.cos(angle / 2);
    body.com(this.com);
    const [x, y, z] = this.com;
    const move = (px: number, pz: number) => ({
      x: p.x + (px - x) * cs + (pz - z) * sn,
      z: p.z - (px - x) * sn + (pz - z) * cs,
    });
    const zero = { x: 0, y: 0, z: 0 };
    for (const rb of body.allBodies) {
      const t = rb.translation(), q = rb.rotation();
      rb.setTranslation({ ...move(t.x, t.z), y: p.y + t.y - y }, true);
      rb.setRotation({ x: c*q.x + s*q.z, y: c*q.y + s*q.w, z: c*q.z - s*q.x, w: c*q.w - s*q.y }, true);
      rb.setLinvel(zero, true);
      rb.setAngvel(zero, true);
    }
    const stance = getSquatStanceIntent(this.world);
    for (const frame of [stance, getJumpHome(this.world)]) {
      if (!frame) continue;
      const mid = move(frame.midX, frame.midZ);
      frame.midX = mid.x;
      frame.midZ = mid.z;
      const { fwdX, fwdZ } = frame;
      frame.fwdX = fwdX * cs + fwdZ * sn;
      frame.fwdZ = -fwdX * sn + fwdZ * cs;
    }
    if (stance) {
      stance.yaw -= angle;
      for (const foot of [stance.footL, stance.footR]) Object.assign(foot, move(foot.x, foot.z));
    }
    return u;
  }

  dispose(): void {
    if (this.restored) return;
    this.restored = true;
    this.world.controlledFlight = false;
    this.world.body.allBodies.forEach((rb, i) => rb.setGravityScale(this.gravity[i]!, true));
    this.world.body.updateDofState();
    resetFootAnchors(this.world);
    resetFootPoseRefs(this.world);
    resetFootSensor(this.world);
    relocateStandHome(this.world, this.action.to.x, this.action.to.z, this.action.endYaw);
  }
}
