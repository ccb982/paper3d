/** 验证状态：几何/目标函数；力链输入验证未通过，默认关闭。 */
/**
 * 动态小腿 IK：实际脚踝 A(t) + 目标髋位置 H* → 目标腿链。
 *
 * 只消费关节几何/脚位置，不消费 CoM/CoP。
 * 目标每帧重算，不能缓存成释放角。
 */
import type { World } from '../world';
import { buildKneeForceChain, type KneeForceChain } from './forceChain';
import { buildIkEquilibrium, type IkEquilibrium } from './ikEquilibrium';
import { qRotateVec } from '../quat';

export interface ShankLegRef {
  side: 'l' | 'r';
  hip: { x: number; y: number; z: number };
  knee: { x: number; y: number; z: number };
  ankle: { x: number; y: number; z: number };
  l1: number;
  l2: number;
  hipGeo: number;
  hipGeoZ: number;
  kneeBend: number;
  qHip0: number;
  qHip2: number;
  qKnee0: number;
  qKnee2: number;
  hip2Offset: number;
  knee2Offset: number;
  qFoot0: number;
  qFoot2: number;
}

export interface ShankIKSolution {
  hip0: number;
  hip2: number;
  knee0: number;
  knee2: number;
  foot0: number;
  foot2: number;
}

export interface HipTarget {
  x: number;
  y: number;
  z: number;
}

const v3 = (a: Float64Array): { x: number; y: number; z: number } => ({ x: a[0]!, y: a[1]!, z: a[2]! });
const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function kneeBendOf(d: number, l1: number, l2: number): number {
  const c = clamp((l1 * l1 + l2 * l2 - d * d) / Math.max(1e-9, 2 * l1 * l2), -1, 1);
  return Math.PI - Math.acos(c);
}

export function captureShankLeg(w: World, side: 'l' | 'r'): ShankLegRef {
  const hipD = w.body.dofs[w.body.dofByName(`hip_${side}`, 2)]!;
  const hip0D = w.body.dofs[w.body.dofByName(`hip_${side}`, 0)]!;
  const kneeD = w.body.dofs[w.body.dofByName(`knee_${side}`, 2)]!;
  const knee0D = w.body.dofs[w.body.dofByName(`knee_${side}`, 0)]!;
  const ankleD = w.body.dofs[w.body.dofByName(`foot_${side}`, 2)]!;
  const foot0D = w.body.dofs[w.body.dofByName(`foot_${side}`, 0)]!;
  const hip = v3(hipD.anchorWorld);
  const knee = v3(kneeD.anchorWorld);
  const ankle = v3(ankleD.anchorWorld);
  const l1 = dist(hip, knee);
  const l2 = dist(knee, ankle);
  const d = dist(hip, ankle);
  return {
    side, hip, knee, ankle, l1, l2,
    hipGeo: Math.atan2(ankle.x - hip.x, hip.y - ankle.y),
    hipGeoZ: Math.atan2(ankle.z - hip.z, hip.y - ankle.y),
    kneeBend: kneeBendOf(d, l1, l2),
    qHip0: hip0D.angle, qHip2: hipD.angle,
    qKnee0: knee0D.angle, qKnee2: kneeD.angle,
    hip2Offset: hipD.angle - Math.atan2(ankle.x - hip.x, hip.y - ankle.y),
    knee2Offset: kneeD.angle + kneeBendOf(d, l1, l2),
    qFoot0: foot0D.angle, qFoot2: ankleD.angle,
  };
}

/** 髋侧向目标 H*：由髋自身角度误差给出，不用 CoM/CoP。 */
export function hipLateralTarget(w: World, ref: ShankLegRef): HipTarget {
  const h0 = w.body.dofs[w.body.dofByName(`hip_${ref.side}`, 0)];
  const err = h0 ? ref.qHip0 - h0.angle : 0;
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const k = Math.abs(Number(env.SQC_HIP_LAT_K ?? 0.25));
  const cap = Math.abs(Number(env.SQC_HIP_LAT_CAP ?? 0.05));
  return { x: ref.hip.x, y: ref.hip.y, z: ref.hip.z + Math.max(-cap, Math.min(cap, k * err)) };
}

function flatFoot2(w: World, ref: ShankLegRef, ankle: {x:number;y:number;z:number}): number {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  if (String(env.SQC_FLAT_FOOT ?? '1') !== '1') return ref.qFoot2;
  const kneeD = w.body.dofs[w.body.dofByName(`knee_${ref.side}`, 2)]!;
  const k = { x: kneeD.anchorWorld[0]!, y: kneeD.anchorWorld[1]!, z: kneeD.anchorWorld[2]! };
  const now = Math.atan2(ankle.x - k.x, k.y - ankle.y);
  const was = Math.atan2(ref.ankle.x - ref.knee.x, ref.knee.y - ref.ankle.y);
  return ref.qFoot2 + (now - was);
}
export function solveShankIK(w: World, ref: ShankLegRef, hipTarget: HipTarget = ref.hip): ShankIKSolution {
  const ankleD = w.body.dofs[w.body.dofByName(`foot_${ref.side}`, 2)]!;
  const hipD = w.body.dofs[w.body.dofByName(`hip_${ref.side}`, 2)]!;
  const kneeD = w.body.dofs[w.body.dofByName(`knee_${ref.side}`, 2)]!;
  const ankle = v3(ankleD.anchorWorld);
  const d = clamp(dist(ref.hip, ankle), Math.abs(ref.l1 - ref.l2) + 1e-4, ref.l1 + ref.l2 - 1e-4);
  const bend = kneeBendOf(d, ref.l1, ref.l2);
  const hipGeo = Math.atan2(ankle.x - ref.hip.x, ref.hip.y - ankle.y);
  // 膝矢状角在屈膝时为负；髋角随腿链前倾。释放姿势只做一次标定。
  const knee2 = -bend + ref.knee2Offset;
  const hip2 = hipGeo + ref.hip2Offset;
  // 侧向：脚踝相对目标髋的外翻/内收，每帧重新解出 hip/knee/foot 目标。
  const hipGeoZ = Math.atan2(ankle.z - hipTarget.z, hipTarget.y - ankle.y);
  const dz = hipGeoZ - ref.hipGeoZ;
  const sign = ref.side === 'l' ? 1 : -1;
  const hip0 = ref.qHip0 + 1.0 * dz * sign;
  const knee0 = ref.qKnee0 + 1.0 * dz * sign;
  const foot0 = ref.qFoot0 + 0.5 * dz * sign;
  return { hip0, hip2, knee0, knee2, foot0, foot2: flatFoot2(w, ref, ankle) };
}


/** 到膝的力链 IK：目标小腿线 + 膝处大腿力约束。 */
export interface ShankIK2Result {
  ik: ShankIKSolution;
  targetKnee: { x: number; y: number; z: number };
  chain: KneeForceChain;
  equilibrium: IkEquilibrium;
  feasible: boolean;
}
/** 由目标 H* 和实际踝反解 q_ref；不读释放角，不用竖直占位。 */
export function solveShankIKTarget(w: World, ref: ShankLegRef, hipTarget: HipTarget): ShankIKSolution {
  const ankleD = w.body.dofs[w.body.dofByName(`foot_${ref.side}`, 2)]!;
  const ankle = v3(ankleD.anchorWorld);
  const d = clamp(dist(hipTarget, ankle), Math.abs(ref.l1 - ref.l2) + 1e-4, ref.l1 + ref.l2 - 1e-4);
  const bend = kneeBendOf(d, ref.l1, ref.l2);
  const hipGeo = Math.atan2(ankle.x - hipTarget.x, hipTarget.y - ankle.y);
  const knee2 = -bend + ref.knee2Offset;
  const hip2 = hipGeo + ref.hip2Offset;
  const hipGeoZ = Math.atan2(ankle.z - hipTarget.z, hipTarget.y - ankle.y);
  const dz = hipGeoZ - ref.hipGeoZ;
  const sign = ref.side === 'l' ? 1 : -1;
  return {
    hip0: ref.qHip0 + dz * sign,
    hip2,
    knee0: ref.qKnee0 + dz * sign,
    knee2,
    foot0: ref.qFoot0 + 0.5 * dz * sign,
    foot2: flatFoot2(w, ref, ankle),
  };
}

export function solveShankIKToFoot(
  w: World, ref: ShankLegRef, hipTarget: HipTarget, footTarget: { x: number; y: number; z: number },
): ShankIKSolution {
  const d = clamp(dist(hipTarget, footTarget), Math.abs(ref.l1 - ref.l2) + 1e-4, ref.l1 + ref.l2 - 1e-4);
  const bend = kneeBendOf(d, ref.l1, ref.l2);
  const hipGeo = Math.atan2(footTarget.x - hipTarget.x, hipTarget.y - footTarget.y);
  const knee2 = -bend + ref.knee2Offset;
  const hip2 = hipGeo + ref.hip2Offset;
  return {
    hip0: 0,
    hip2,
    knee0: 0,
    knee2,
    foot0: 0,
    foot2: ref.qFoot2,
  };
}



/**
 * 小腿轴向目标：只由 IK 的腿平面决定，不用世界 yaw 约束。
 *
 * 取当前膝1轴为小腿长轴 u；用 hipTarget→knee→ankle 定义腿平面法向 n；
 * 让小腿局部 X（侧向轴）对齐 n，返回需要绕 u 转的角度。
 * 调用方只把该角度加到现有 knee1 PD 目标上；不改支撑链。
 */
export function shankTwistError(
  w: World,
  side: 'l' | 'r',
  hipTarget: { x: number; y: number; z: number },
): number | null {
  const kneeD = w.body.dofs[w.body.dofByName(`knee_${side}`, 2)];
  const ankleD = w.body.dofs[w.body.dofByName(`foot_${side}`, 2)];
  const knee1 = w.body.dofByName(`knee_${side}`, 1);
  const shin = w.body.indexByKey.get(`shin_${side}`);
  if (!kneeD || !ankleD || knee1 < 0 || shin === undefined) return null;
  const k = { x: kneeD.anchorWorld[0]!, y: kneeD.anchorWorld[1]!, z: kneeD.anchorWorld[2]! };
  const a = { x: ankleD.anchorWorld[0]!, y: ankleD.anchorWorld[1]!, z: ankleD.anchorWorld[2]! };
  const axis = w.body.dofs[knee1]!.axisWorld;
  let ux = axis[0]!, uy = axis[1]!, uz = axis[2]!;
  let un = Math.hypot(ux, uy, uz);
  if (un < 1e-8) {
    ux = a.x - k.x; uy = a.y - k.y; uz = a.z - k.z;
    un = Math.hypot(ux, uy, uz);
    if (un < 1e-8) return null;
  }
  ux /= un; uy /= un; uz /= un;

  // 腿平面法向：目标髋 → 当前膝 → 当前踝。
  let nx = (hipTarget.y - k.y) * (a.z - k.z) - (hipTarget.z - k.z) * (a.y - k.y);
  let ny = (hipTarget.z - k.z) * (a.x - k.x) - (hipTarget.x - k.x) * (a.z - k.z);
  let nz = (hipTarget.x - k.x) * (a.y - k.y) - (hipTarget.y - k.y) * (a.x - k.x);
  const nd = nx * ux + ny * uy + nz * uz;
  nx -= nd * ux; ny -= nd * uy; nz -= nd * uz;
  const nn = Math.hypot(nx, ny, nz);
  if (nn < 1e-8) return null;
  nx /= nn; ny /= nn; nz /= nn;

  const q = w.body.bodies[shin]!.rotation();
  const lx = new Float64Array(3);
  qRotateVec(q, 1, 0, 0, lx);
  const xd = lx[0]! * ux + lx[1]! * uy + lx[2]! * uz;
  let xx = lx[0]! - xd * ux, xy = lx[1]! - xd * uy, xz = lx[2]! - xd * uz;
  const xn = Math.hypot(xx, xy, xz);
  if (xn < 1e-8) return null;
  xx /= xn; xy /= xn; xz /= xn;

  // 选与当前局部 X 同侧的腿平面法向，避免 180° 翻转。
  if (xx * nx + xy * ny + xz * nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const cross = new Float64Array(3);
  cross[0] = xy * nz - xz * ny;
  cross[1] = xz * nx - xx * nz;
  cross[2] = xx * ny - xy * nx;
  const sin = cross[0]! * ux + cross[1]! * uy + cross[2]! * uz;
  const cos = xx * nx + xy * ny + xz * nz;
  return Math.atan2(sin, cos);
}

/**
 * 小腿轴向目标：让膝关节侧向轴对齐世界 z（矢状面），而不是跟随腿平面。
 * 膝盖始终朝前，蹲下/起立共用。
 */
export function shankTwistErrorSagittal(w: World, side: 'l' | 'r'): number | null {
  const kneeD = w.body.dofs[w.body.dofByName(`knee_${side}`, 2)];
  const ankleD = w.body.dofs[w.body.dofByName(`foot_${side}`, 2)];
  const knee1 = w.body.dofByName(`knee_${side}`, 1);
  const shin = w.body.indexByKey.get(`shin_${side}`);
  if (!kneeD || !ankleD || knee1 < 0 || shin === undefined) return null;
  const k = { x: kneeD.anchorWorld[0]!, y: kneeD.anchorWorld[1]!, z: kneeD.anchorWorld[2]! };
  const a = { x: ankleD.anchorWorld[0]!, y: ankleD.anchorWorld[1]!, z: ankleD.anchorWorld[2]! };
  const axis = w.body.dofs[knee1]!.axisWorld;
  let ux = axis[0]!, uy = axis[1]!, uz = axis[2]!;
  let un = Math.hypot(ux, uy, uz);
  if (un < 1e-8) {
    ux = a.x - k.x; uy = a.y - k.y; uz = a.z - k.z;
    un = Math.hypot(ux, uy, uz);
    if (un < 1e-8) return null;
  }
  ux /= un; uy /= un; uz /= un;

  // 期望膝侧向轴 = 世界 z 在垂直于小腿长轴平面内的投影。
  let nx = -ux * uz;
  let ny = -uy * uz;
  let nz = 1 - uz * uz;
  const nn = Math.hypot(nx, ny, nz);
  if (nn < 1e-8) return null;
  nx /= nn; ny /= nn; nz /= nn;

  const q = w.body.bodies[shin]!.rotation();
  const lx = new Float64Array(3);
  qRotateVec(q, 1, 0, 0, lx);
  const xd = lx[0]! * ux + lx[1]! * uy + lx[2]! * uz;
  let xx = lx[0]! - xd * ux, xy = lx[1]! - xd * uy, xz = lx[2]! - xd * uz;
  const xn = Math.hypot(xx, xy, xz);
  if (xn < 1e-8) return null;
  xx /= xn; xy /= xn; xz /= xn;

  if (xx * nx + xy * ny + xz * nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const cross = new Float64Array(3);
  cross[0] = xy * nz - xz * ny;
  cross[1] = xz * nx - xx * nz;
  cross[2] = xx * ny - xy * nx;
  const sin = cross[0]! * ux + cross[1]! * uy + cross[2]! * uz;
  const cos = xx * nx + xy * ny + xz * nz;
  return Math.atan2(sin, cos);
}

export function solveShankIK2(
  w: World,
  ref: ShankLegRef,
  hipTarget: HipTarget,
  fShankAxial: number,
  tauKnee: number,
  uShank?: { x: number; y: number; z: number },
  copXOffset = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_COP_X ?? 0.04),
  copZOffset = 0,
): ShankIK2Result {
  const ankleD = w.body.dofs[w.body.dofByName(`foot_${ref.side}`, 2)]!;
  const A = { x: ankleD.anchorWorld[0]!, y: ankleD.anchorWorld[1]!, z: ankleD.anchorWorld[2]! };
  // 目标小腿线由调用方给当前动力学方向；缺省用当前踝→膝，不再用竖直占位。
  const raw = uShank ?? { x: ref.knee.x - A.x, y: ref.knee.y - A.y, z: ref.knee.z - A.z };
  const n = Math.hypot(raw.x, raw.y, raw.z) || 1;
  const u = { x: raw.x / n, y: raw.y / n, z: raw.z / n };
  const targetKnee = { x: A.x + ref.l2 * u.x, y: A.y + ref.l2 * u.y, z: A.z + ref.l2 * u.z };
  const ik = solveShankIKTarget(w, ref, hipTarget);
  const chain = buildKneeForceChain(A, targetKnee, fShankAxial, tauKnee);
  const equilibrium = buildIkEquilibrium(hipTarget, targetKnee, A, fShankAxial * 2, 0.12, 0.06, copXOffset, copZOffset);
  const hLen = Math.hypot(hipTarget.x - targetKnee.x, hipTarget.y - targetKnee.y, hipTarget.z - targetKnee.z);
  const hFeasible = Math.abs(hLen - ref.l1) <= 0.03;   // H* 必须落在 |H-K|=L1 上
  return { ik, targetKnee, chain, equilibrium, feasible: chain.feasible && hFeasible };
}
