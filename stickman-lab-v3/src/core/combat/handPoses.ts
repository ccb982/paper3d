import { rotVecByQuat, type Vec3 } from '../skeleton';
import type { World } from '../world';

export interface ArmPose {
  shoulder0: number;
  shoulder1: number;
  shoulder2: number;
  elbow0: number;
  elbow1: number;
  elbow2: number;
  wrist0: number;
  wrist1: number;
  wrist2: number;
}

export type ArmPoseName = 'reach' | 'hold' | 'guard';

type Side = 'l' | 'r';
type Kind = 'knife' | 'bomb';
type Axis3 = [number, number, number];

// 掌骨局部 +Y 指向腕，+X 垂直掌面。掌心在腕至指尖约 36% 处。
export const BOMB_RADIUS = 0.115;
export const PALM_CENTER_FRACTION = 0.36;
export function palmPoint(world: World, side: Side, clearance = 0): Vec3 {
  const index = world.body.indexByKey.get(`palm_${side}`)!;
  const palm = world.bodies[index]!;
  const p = palm.translation(), q = palm.rotation();
  const dy = world.sk.bodies[index]!.length * (0.5 - PALM_CENTER_FRACTION);
  const offset = rotVecByQuat([q.x, q.y, q.z, q.w], [clearance, dy, 0]);
  return [p.x + offset[0], p.y + offset[1], p.z + offset[2]];
}

/** 网格和负载共享同一个握持点。球心沿掌面法线抬高一个半径。 */
export function propAnchor(world: World, kind: Kind, hand: Side): Vec3 {
  if (kind === 'bomb') return palmPoint(world, hand, BOMB_RADIUS);
  const l = palmPoint(world, 'l'), r = palmPoint(world, 'r');
  return [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2];
}

export function pose(shoulder: Axis3, elbow: Axis3, wrist: Axis3): ArmPose {
  return {
    shoulder0: shoulder[0], shoulder1: shoulder[1], shoulder2: shoulder[2],
    elbow0: elbow[0], elbow1: elbow[1], elbow2: elbow[2],
    wrist0: wrist[0], wrist1: wrist[1], wrist2: wrist[2],
  };
}

export const relaxedPose = pose([0, 0, 0], [0, 0, 0], [0, 0, 0]);

// 父关节局部旋转向量，单位 rad。左右素材的静倾角不同，目标按腕心到掌心的位置分别求解。
// 刀柄竖直，左手在上，右手在下。球形道具由单手向上托住。
export function holdPose(side: Side, kind: Kind = 'knife'): ArmPose {
  if (kind === 'bomb') {
    return side === 'l'
      ? pose([0.26, 0.29, 0.48], [0, 0.21, 1.45], [0.19, 0.04, -0.21])
      : pose([-0.315, -0.229, 0.408], [-0.203, -0.286, 1.414], [-0.256, 0.002, -0.17]);
  }
  return side === 'l'
    ? pose([0.195, 0.722, 1.149], [-0.372, 0.946, 0.857], [0.458, 0.583, -0.644])
    : pose([-0.077, -0.678, 0.723], [0.450, -0.943, 1.482], [-0.232, -0.703, -0.790]);
}

/** 躯干前倾下探时，肘部仍在体侧，避免两手随胸腔转到身后。 */
export function reachPose(side: Side, kind: Kind = 'knife'): ArmPose {
  if (kind === 'bomb') {
    return side === 'l'
      ? pose([0.23, 0.28, 0.72], [0.09, 0.20, 1.31], [0.27, 0.03, -0.17])
      : pose([-0.23, -0.26, 0.72], [-0.09, -0.19, 1.32], [-0.30, -0.02, -0.18]);
  }
  return side === 'l'
    ? pose([0.09, 0.62, 0.75], [-0.30, 0.88, 1.20], [0.21, 0.61, -0.31])
    : pose([-0.06, -0.65, 0.94], [-0.01, -0.77, 0.64], [0.15, -0.60, -0.11]);
}

/** 蹲姿伺服：掌心向下、攥拳（腕关节旋到掌面朝地；指区由 viewer.grip=1 卷成拳）。 */
export function crouchFistPose(side: Side): ArmPose {
  const base = reachPose(side, 'knife');
  return side === 'l'
    ? { ...base, wrist0: 0.47, wrist1: 1.92, wrist2: -1.55 }
    : { ...base, wrist0: 0.25, wrist1: -1.92, wrist2: -1.27 };
}

export function guardPose(side: Side): ArmPose {
  return side === 'l'
    ? pose([0.15, 0.38, 0.12], [-0.30, 0.53, 1.52], [0.48, 0.24, -0.18])
    : pose([-0.14, -0.36, 0.12], [0.30, -0.51, 1.55], [-0.51, -0.24, -0.20]);
}

export function mixPose(a: ArmPose, b: ArmPose, u: number): ArmPose {
  const t = Math.max(0, Math.min(1, u));
  return {
    shoulder0: a.shoulder0 + (b.shoulder0 - a.shoulder0) * t,
    shoulder1: a.shoulder1 + (b.shoulder1 - a.shoulder1) * t,
    shoulder2: a.shoulder2 + (b.shoulder2 - a.shoulder2) * t,
    elbow0: a.elbow0 + (b.elbow0 - a.elbow0) * t,
    elbow1: a.elbow1 + (b.elbow1 - a.elbow1) * t,
    elbow2: a.elbow2 + (b.elbow2 - a.elbow2) * t,
    wrist0: a.wrist0 + (b.wrist0 - a.wrist0) * t,
    wrist1: a.wrist1 + (b.wrist1 - a.wrist1) * t,
    wrist2: a.wrist2 + (b.wrist2 - a.wrist2) * t,
  };
}

export function applyArmPose(
  manual: { setAngle(joint: string, axis: number, rad: number, kp?: number, kd?: number): void },
  side: 'l' | 'r',
  pose: ArmPose,
): void {
  manual.setAngle(`shoulder_${side}`, 0, pose.shoulder0, 300, 30);
  manual.setAngle(`shoulder_${side}`, 1, pose.shoulder1, 300, 30);
  manual.setAngle(`shoulder_${side}`, 2, pose.shoulder2, 300, 30);
  manual.setAngle(`elbow_${side}`, 0, pose.elbow0, 220, 25);
  manual.setAngle(`elbow_${side}`, 1, pose.elbow1, 220, 25);
  manual.setAngle(`elbow_${side}`, 2, pose.elbow2, 220, 25);
  manual.setAngle(`wrist_${side}`, 0, pose.wrist0, 140, 14);
  manual.setAngle(`wrist_${side}`, 1, pose.wrist1, 140, 14);
  manual.setAngle(`wrist_${side}`, 2, pose.wrist2, 140, 14);
}

export function applyHandPose(
  manual: { setAngle(joint: string, axis: number, rad: number, kp?: number, kd?: number): void },
  kind: 'knife' | 'bomb',
  hand: 'l' | 'r',
  side: 'l' | 'r',
  name: ArmPoseName,
): void {
  if (name === 'hold') {
    applyArmPose(manual, side, kind === 'knife' || side === hand ? holdPose(side, kind) : guardPose(side));
    return;
  }
  if (name === 'guard') {
    applyArmPose(manual, side, guardPose(side));
    return;
  }
  // reach: 刀双手低位伸；炸弹只有持物手低位伸，另一手在灵活戒备位
  if (kind === 'bomb' && side !== hand) applyArmPose(manual, side, guardPose(side));
  else applyArmPose(manual, side, reachPose(side, kind));
}
