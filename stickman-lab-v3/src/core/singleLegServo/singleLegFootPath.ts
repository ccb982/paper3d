import { qConj, qEulerXYZ, qFromRotVec, qMul, qRel, qRotateVec, qToRotVec, type Quat } from '../quat';
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { World } from '../world';
import type { SingleLegSide } from './singleLegPosture';

export type V3 = readonly [number, number, number];
export type LegAngles = [hip: V3, knee: V3, ankle: V3];
export type LegIndices = [hip: V3, knee: V3, ankle: V3];

export const clamp = (x: number, min: number, max: number): number => Math.max(min, Math.min(max, x));
export const smooth = (x: number): number => {
  const u = clamp(x, 0, 1);
  return u * u * u * (10 + u * (-15 + 6 * u));
};
export const mix = (a: number, b: number, u: number): number => a + (b - a) * u;
export const DEG = Math.PI / 180;
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number =>
  a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
export const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [
  a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!,
];
const unit = (v: V3): V3 => scale(v, 1 / Math.max(1e-8, Math.hypot(...v)));

export function worldAngles(q: Quat): V3 {
  return [
    Math.atan2(2 * (q.w * q.x + q.y * q.z), 1 - 2 * (q.x * q.x + q.z * q.z)),
    Math.atan2(2 * (q.y * q.w - q.z * q.x), 1 - 2 * (q.y * q.y + q.z * q.z)),
    Math.atan2(2 * (q.w * q.z - q.y * q.x), 1 - 2 * (q.x * q.x + q.z * q.z)),
  ];
}

export interface LandingFoot {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** Stage0 脚位使用足刚体原点，鞋底接地高度用同一次双支撑样本定义。 */
export function captureFoot(foot: Stage0FootState, rotation: Quat): LandingFoot {
  return { x: foot.footX, y: foot.footY, z: foot.footZ, yaw: worldAngles(rotation)[1] };
}

export function legIndices(w: World, side: SingleLegSide): LegIndices {
  const joint = (key: string): V3 => {
    const index = (axis: number) => w.body.dofByName(`${key}_${side}`, axis);
    return [index(0), index(1), index(2)];
  };
  return [joint('hip'), joint('knee'), joint('foot')];
}

/** 固定髋和脚掌，按真实髋、膝、踝锚点间距计算膝的位置，再分解关节目标。 */
export class SingleLegFootPath {
  private readonly v1: V3;
  private readonly v2: V3;
  private readonly l1: number;
  private readonly l2: number;
  private readonly hipParent: V3;
  private readonly ankleChild: V3;
  private readonly hipRest: Quat;
  private readonly kneeRest: Quat;
  private readonly ankleRest: V3;
  private readonly rtBase: Quat;
  private readonly sign: number;
  private readonly heading: number;
  private readonly scratch = new Float64Array(3);

  constructor(w: World, side: SingleLegSide, indices: LegIndices, private readonly foot: LandingFoot, headingYaw = 0) {
    const joint = (dof: number) => w.sk.joints[w.body.dofs[dof]!.joint]!;
    const hip = joint(indices[0][0]), knee = joint(indices[1][0]), ankle = joint(indices[2][0]);
    this.v1 = sub(knee.parentLocal, hip.childLocal);
    this.v2 = sub(ankle.parentLocal, knee.childLocal);
    this.l1 = Math.hypot(...this.v1);
    this.l2 = Math.hypot(...this.v2);
    this.hipParent = hip.parentLocal;
    this.ankleChild = ankle.childLocal;
    this.hipRest = qFromRotVec(...hip.restRad);
    this.kneeRest = qFromRotVec(...knee.restRad);
    const rest = (axis: number) => w.body.dofs[indices[2][axis]]!.rest;
    this.ankleRest = [rest(0), rest(1), rest(2)];
    this.sign = side === 'l' ? 1 : -1;
    this.heading = headingYaw;
    // 略向外转的股骨参考系，给膝轴和踝轴保留双向修正余量。
    this.rtBase = qMul(qFromRotVec(0, -this.sign * 0.21, 0), this.hipRest);
  }

  private rotate(q: Quat, v: V3): V3 {
    qRotateVec(q, ...v, this.scratch);
    return [this.scratch[0]!, this.scratch[1]!, this.scratch[2]!];
  }

  private rotationVector(q: Quat): V3 {
    qToRotVec(q, this.scratch);
    return [this.scratch[0]!, this.scratch[1]!, this.scratch[2]!];
  }

  private align(a: V3, b: V3): Quat {
    const from = unit(a), to = unit(b);
    const [x, y, z] = cross(from, to);
    const w = 1 + dot(from, to);
    const n = Math.hypot(w, x, y, z);
    if (n < 1e-8) {
      const axis = unit(cross(from, Math.abs(from[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
      return { x: axis[0], y: axis[1], z: axis[2], w: 0 };
    }
    return { x: x / n, y: y / n, z: z / n, w: w / n };
  }

  solve(pelvis: V3, rotation: Quat, footY: number, correctionX = 0, correctionZ = 0, headingOverride?: number,
        extensionReserve = 0): {
    angles: LegAngles;
    reachError: number;
  } {
    const heading = headingOverride !== undefined ? headingOverride : this.heading;
    const qYaw = Math.abs(heading) > 1e-9 ? qFromRotVec(0, heading, 0) : null;
    const rt = qYaw ? qMul(qYaw, this.rtBase) : this.rtBase;
    const qFoot = qFromRotVec(0, this.foot.yaw, 0);
    const hip = add(pelvis, this.rotate(rotation, this.hipParent));
    const pFoot: V3 = [this.foot.x + correctionX, footY, this.foot.z + correctionZ];
    const line = sub(add(pFoot, this.rotate(qFoot, this.ankleChild)), hip);
    const distance = Math.hypot(...line);
    // 仅限制接近伸直的腿。膝盖已经弯曲时不继续下压，也不逐帧扣减实测髋高。
    const maxReach = this.l1 + this.l2 - 0.0001 - Math.max(0, extensionReserve);
    const reach = clamp(distance, Math.abs(this.l1 - this.l2) + 0.001, maxReach);
    const along = (this.l1 ** 2 - this.l2 ** 2 + reach ** 2) / (2 * reach);
    const radius = Math.sqrt(Math.max(0, this.l1 ** 2 - along ** 2));
    const axis = unit(line);
    const fwdHead: V3 = Math.abs(heading) > 1e-9
      ? [Math.cos(heading), 0, -Math.sin(heading)]
      : [1, 0, 0];
    const lateral = unit(cross(fwdHead, axis));
    const forward = cross(axis, lateral);
    const outward = -this.sign * Math.min(0.018 + 0.32 * radius, 0.98 * radius);
    const thigh = add(scale(axis, along),
      add(scale(lateral, outward), scale(forward, Math.sqrt(radius ** 2 - outward ** 2))));
    const shin = sub(scale(axis, reach), thigh);

    const qThigh = qMul(this.align(this.rotate(rt, this.v1), thigh), rt);
    const rs = qMul(qThigh, this.kneeRest);
    const qShin = qMul(qMul(this.align(this.rotate(rs, this.v2), shin), rs),
      qFromRotVec(0, this.sign * 0.062, 0));
    return {
      angles: [
        this.rotationVector(qMul(qRel(rotation, qThigh), qConj(this.hipRest))),
        this.rotationVector(qMul(qRel(qThigh, qShin), qConj(this.kneeRest))),
        sub(qEulerXYZ(qRel(qShin, qFoot)), this.ankleRest),
      ],
      reachError: Math.abs(distance - reach),
    };
  }
}
