import type { World } from '../world';
import { carryKinematics } from '../servo/wholeBody';
import { clamp, cross, DEG, type V3 } from './singleLegFootPath';
import { worldAngles } from './singleLegFootPath';

export interface UpperBodyBalance {
  mass: number;
  position: V3;
  velocity: V3;
  relative: V3;
  relativeVelocity: V3;
  target: { x: number; z: number };
  rollMoment: number;
  pitchMoment: number;
}

/** 用世界轴测量骨盆以上的真实质量分布，控制上身相对骨盆的水平质心。 */
export class SingleLegUpperBody {
  private readonly indices: number[];
  private readonly pelvisIndex: number;
  private readonly neutral: V3;
  private readonly neutralLocal: V3;

  constructor(w: World) {
    this.pelvisIndex = w.body.indexByKey.get('torso')!;
    this.indices = w.sk.bodies.flatMap((part, i) =>
      /^(head|spine\d+|arm_[lr]|hand_[lr]|palm_[lr])$/.test(part.key) ? [i] : []);
    this.neutral = this.sample(w).relative;
    const yaw = worldAngles(w.body.bodies[this.pelvisIndex]!.rotation())[1];
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    this.neutralLocal = [
      c * this.neutral[0] - sn * this.neutral[2],
      this.neutral[1],
      sn * this.neutral[0] + c * this.neutral[2],
    ];
  }

  private sample(w: World): Omit<UpperBodyBalance, 'rollMoment' | 'pitchMoment' | 'target'> {
    let mass = 0, x = 0, y = 0, z = 0, vx = 0, vy = 0, vz = 0;
    for (const i of this.indices) {
      const body = w.body.bodies[i]!;
      const m = body.mass();
      const c = body.worldCom(), v = body.linvel();
      mass += m;
      x += m * c.x; y += m * c.y; z += m * c.z;
      vx += m * v.x; vy += m * v.y; vz += m * v.z;
    }
    const ck = carryKinematics(w);
    if (ck) {
      mass += ck.mass;
      x += ck.mass * ck.position.x; y += ck.mass * ck.position.y; z += ck.mass * ck.position.z;
      vx += ck.mass * ck.velocity.x; vy += ck.mass * ck.velocity.y; vz += ck.mass * ck.velocity.z;
    }
    const position: V3 = [x / mass, y / mass, z / mass];
    const velocity: V3 = [vx / mass, vy / mass, vz / mass];
    const pelvis = w.body.bodies[this.pelvisIndex]!;
    const base = pelvis.translation(), c = pelvis.worldCom(), v = pelvis.linvel(), omega = pelvis.angvel();
    const originOffsetVelocity = cross([omega.x, omega.y, omega.z], [base.x - c.x, base.y - c.y, base.z - c.z]);
    return {
      mass, position, velocity,
      relative: [position[0] - base.x, position[1] - base.y, position[2] - base.z],
      relativeVelocity: [
        velocity[0] - v.x - originOffsetVelocity[0],
        velocity[1] - v.y - originOffsetVelocity[1],
        velocity[2] - v.z - originOffsetVelocity[2],
      ],
    };
  }

  balance(w: World, forward: number, blend: number, headingYaw = 0, headingLocal = false): UpperBodyBalance {
    const ck = carryKinematics(w);
    if (!ck) {
      const sample = this.sample(w);
      const target = { x: this.neutral[0] + this.neutral[1] * Math.tan(6 * DEG) * forward, z: 0 };
      const [x, , z] = sample.relative, [vx, , vz] = sample.relativeVelocity;
      // 前倾绕世界 Z 轴为负，向左移重绕世界 X 轴为正。
      return {
        ...sample, target,
        rollMoment: blend * clamp(520 * (target.z - z) - 62 * vz, -24, 24),
        pitchMoment: blend * clamp(-520 * (target.x - x) + 62 * vx, -24, 24),
      };
    }
    const sample = this.sample(w);
    const c = Math.cos(headingYaw), sn = Math.sin(headingYaw);
    const relX = headingLocal ? c * sample.relative[0] - sn * sample.relative[2] : sample.relative[0];
    const relZ = headingLocal ? sn * sample.relative[0] + c * sample.relative[2] : sample.relative[2];
    const velX = headingLocal ? c * sample.relativeVelocity[0] - sn * sample.relativeVelocity[2] : sample.relativeVelocity[0];
    const velZ = headingLocal ? sn * sample.relativeVelocity[0] + c * sample.relativeVelocity[2] : sample.relativeVelocity[2];
    const baseNeutral = headingLocal ? this.neutralLocal : this.neutral;
    const target = { x: baseNeutral[0] + baseNeutral[1] * Math.tan(6 * DEG) * forward, z: 0 };
    const rollLocal = blend * clamp(520 * (target.z - relZ) - 62 * velZ, -24, 24);
    const pitchLocal = blend * clamp(-520 * (target.x - relX) + 62 * velX, -24, 24);
    let worldRoll = rollLocal, worldPitch = pitchLocal;
    if (headingLocal) {
      worldRoll = c * rollLocal + sn * pitchLocal;
      worldPitch = -sn * rollLocal + c * pitchLocal;
    }
    const pelvis = w.body.bodies[this.pelvisIndex]!.translation();
    const rx = ck.position.x - pelvis.x, rz = ck.position.z - pelvis.z;
    const fy = -ck.mass * 9.81;
    return {
      ...sample, target,
      rollMoment: worldRoll + rz * fy,
      pitchMoment: worldPitch - rx * fy,
    };
  }
}
