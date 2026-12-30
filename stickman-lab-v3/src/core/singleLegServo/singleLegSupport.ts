import type { Stage0FootState, Stage0State } from '../servo/pipelineTypes';
import type { World } from '../world';
import { wholeWeight } from '../servo/wholeBody';
import { clamp, cross, dot, mix, type LandingFoot, type LegIndices, type V3 } from './singleLegFootPath';

interface SupportRequest {
  stance: Stage0FootState;
  swing: Stage0FootState;
  stanceRef: LandingFoot;
  swingRef: LandingFoot;
  stanceJoints: LegIndices;
  swingJoints: LegIndices;
  /** 先由姿态目标确定髋的参考位置和速度，再求接触支撑。 */
  hipRef: { x: number; z: number; vx: number; vz: number; roll: number; yaw: number };
  hip: V3;
  hipAngle: V3;
  hipOmega: V3;
  blend: number;
  swingAllowed: boolean;
  swingLimit: number;
  swingProbeShare?: number;
  singleBlend: number;
  returnU: number;
  balanceTarget?: { x: number; z: number };
  doubleBlend: number;
  /** hold 交接进下一相的首拍目标，按准备时长连续退场。 */
  carry?: { weight: number; cpX: number; cpZ: number; swingShare: number };
  /** Stage2 bounded CoP demand into the feasible support solver. */
  stage2?: { x: number; z: number };
}

export interface SingleLegSupport {
  copRef: { x: number; z: number };
  copRequested: { x: number; z: number };
  swingShare: number;
  hipFF: number;
}

/** 把世界力矩写到三个执行器轴。踝链的轴会随两个中间体转动。 */
export function addWorldMoment(w: World, out: Float64Array, joints: V3, moment: V3, gain = 1): void {
  const [i, j, k] = joints;
  const a = w.body.dofs[i]!.axisWorld, b = w.body.dofs[j]!.axisWorld, c = w.body.dofs[k]!.axisWorld;
  const bc = cross(b, c), ca = cross(c, a), ab = cross(a, b);
  const det = dot(a, bc);
  if (Math.abs(det) < 1e-4) return;
  out[i] = out[i]! + gain * dot(moment, bc) / det;
  out[j] = out[j]! + gain * dot(moment, ca) / det;
  out[k] = out[k]! + gain * dot(moment, ab) / det;
}

/**
 * Stage1 只给已接触的脚分配支撑。以质心误差和髋参考反算所需压力中心，
 * 再把支撑力和髋回正矩映射成关节前馈，由原执行器在两刚体间施加。
 */
export function solveSingleLegSupport(
  w: World, st: Stage0State, req: SupportRequest, ff: Float64Array,
): SingleLegSupport {
  const { stance, swing, stanceRef, swingRef, hip, hipRef, hipAngle, hipOmega, blend } = req;
  const weight = st.whole ? wholeWeight(w, st) : w.sk.massTotal * 9.81;
  ff.fill(0);
  w.body.gravityComp(ff, -9.81);
  const singleX = st.comX + 1.6 * (hip[0] - hipRef.x) + 0.72 * (st.comVX - hipRef.vx);
  // During weight transfer track the moving pelvis reference. Once the swing
  // foot is up, give COM position more weight so a moving pelvis alone cannot
  // keep asking for pressure on the edge of the stance foot.
  const transferZ = st.comZ + 3.5 * (hip[2] - hipRef.z)
    + 0.8 * (st.comVZ - (req.returnU > 0 ? 0.72 : 0.85) * hipRef.vz);
  const stanceZ = st.comZ + 2 * (st.comZ - stanceRef.z)
    + 1.5 * (hip[2] - hipRef.z) + 0.5 * st.comVZ;
  const singleZ = mix(transferZ, stanceZ, req.singleBlend);
  const { balanceTarget, doubleBlend } = req;
  const carryWeight = req.carry ? clamp(req.carry.weight, 0, 1) : 0;
  let cpX = balanceTarget ? mix(singleX, st.comX + 2.0 * (st.comX - balanceTarget.x) + 0.70 * st.comVX, doubleBlend)
    : singleX;
  let cpZ = balanceTarget ? mix(singleZ, st.comZ + 2.2 * (st.comZ - balanceTarget.z) + 0.82 * st.comVZ, doubleBlend)
    : singleZ;
  if (carryWeight > 0) {
    cpX = mix(cpX, req.carry!.cpX, carryWeight);
    cpZ = mix(cpZ, req.carry!.cpZ, carryWeight);
  }
  if (req.stage2) {
    cpX += req.stage2.x;
    cpZ += req.stage2.z;
  }
  let swingShare = 0;
  if (req.swingAllowed && swing.contact) {
    const width = swingRef.z - stanceRef.z;
    if (balanceTarget) {
      const length = swingRef.x - stanceRef.x;
      // 错步时两脚同时有纵向与横向距离，按压力中心在连线上的投影分配垂直载荷。
      const span2 = Math.max(1e-5, length * length + width * width);
      swingShare = clamp(((cpX - stanceRef.x) * length + (cpZ - stanceRef.z) * width) / span2, 0, 1);
    } else if (Math.abs(width) > 1e-5) swingShare = clamp((cpZ - stanceRef.z) / width, 0, 1);
    if (carryWeight > 0) swingShare = mix(swingShare, req.carry!.swingShare, carryWeight);
    // 接触有效时至少给新脚一个小试探载荷，避免“等实测承重、但没人下令加载”的死锁。
    swingShare = clamp(Math.max(swingShare, req.swingProbeShare ?? 0), 0, 1);
    swingShare = Math.min(swingShare, req.swingLimit);
    if (!stance.contact) swingShare = 1;
  }
  const stanceShare = stance.contact ? 1 - swingShare : 0;
  const midX = stanceRef.x * (1 - swingShare) + swingRef.x * swingShare;
  const midZ = stanceRef.z * (1 - swingShare) + swingRef.z * swingShare;
  // 先约束 CoP 再分力矩。两脚各自的力臂仍受传感器的鞋底区间约束。
  const maxZ = req.returnU > 0 ? 0.028 : 0.037;
  const dx = clamp(cpX - midX, -0.06, 0.085);
  const dz = clamp(cpZ - midZ, -maxZ, maxZ);
  const height = Math.max(0.6, st.comY);
  const reactionX = weight * (st.comX - midX - dx) / height;
  const reactionZ = weight * (st.comZ - midZ - dz) / height;
  const contactYaw = clamp(105 * (hipAngle[1] - hipRef.yaw) + 17 * hipOmega[1], -36, 36);
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const kComZ = Math.abs(Number(env.SQC_SLS_HIP_COM_KP ?? 900));
  const dComZ = Math.abs(Number(env.SQC_SLS_HIP_COM_KD ?? 180));
  // 横向质心回正随实际单脚承重进入和退出；双支撑时由压力中心和载荷分配回中。
  const hipRoll = 420 * (hipAngle[0] - hipRef.roll) + 34 * hipOmega[0]
    + req.singleBlend * clamp(-kComZ * (st.comZ - stanceRef.z) - dComZ * st.comVZ, -55, 55);
  const hipPitch = 420 * hipAngle[2] + 34 * hipOmega[2];
  let copX = 0, copZ = 0, supportedShare = 0;
  for (const [foot, ref, joints, share] of [
    [stance, stanceRef, req.stanceJoints, stanceShare],
    [swing, swingRef, req.swingJoints, swingShare],
  ] as const) {
    if (share <= 0) continue;
    const x = clamp(ref.x + dx, foot.supportMinX, foot.supportMaxX);
    const z = clamp(ref.z + dz, foot.supportMinZ, foot.supportMaxZ);
    copX += share * x; copZ += share * z; supportedShare += share;
    const gain = blend * share;
    for (const axes of joints) {
      const anchor = w.body.dofs[axes[0]]!.anchorWorld;
      const rx = x - anchor[0]!, ry = -anchor[1]!, rz = z - anchor[2]!;
      addWorldMoment(w, ff, axes, [
        rz * weight - ry * reactionZ,
        rx * reactionZ - rz * reactionX + contactYaw,
        ry * reactionX - rx * weight,
      ], gain);
    }
    const hipAxes = joints[0];
    ff[hipAxes[0]] = ff[hipAxes[0]]! + gain * hipRoll;
    ff[hipAxes[2]] = ff[hipAxes[2]]! + gain * hipPitch;
  }
  const copRef = supportedShare > 0
    ? { x: copX / supportedShare, z: copZ / supportedShare }
    : { x: st.comX, z: st.comZ };
  return { copRef, copRequested: { x: cpX, z: cpZ }, swingShare, hipFF: blend * stanceShare * hipRoll };
}
