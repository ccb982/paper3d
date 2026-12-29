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

const mirror = (side: 'l' | 'r', v: number): number => (side === 'l' ? v : -v);

/** 蹲下低位伸手（双手靠拢到身前偏下） */
export function reachPose(side: 'l' | 'r'): ArmPose {
  return {
    shoulder0: mirror(side, 0.36),
    shoulder1: 0,
    shoulder2: 0.55,
    elbow0: 0,
    elbow1: 0,
    elbow2: 0.45,
    wrist0: 0,
    wrist1: 0,
    wrist2: 0.35,
  };
}

/** 站立双手/单手前举持物（手在胸前、左右各 ~9cm） */
export function holdPose(side: 'l' | 'r'): ArmPose {
  return {
    shoulder0: mirror(side, 0.60),
    shoulder1: mirror(side, 0.35),
    shoulder2: 1.25,
    elbow0: 0,
    elbow1: -0.35,
    elbow2: 0.55,
    wrist0: 0,
    wrist1: -0.40,
    wrist2: 0.15,
  };
}

/** 非持物手：屈肘内收的灵活戒备位（不锁死） */
export function guardPose(side: 'l' | 'r'): ArmPose {
  return {
    shoulder0: mirror(side, 0.45),
    shoulder1: mirror(side, 0.15),
    shoulder2: 0.90,
    elbow0: 0,
    elbow1: -0.25,
    elbow2: 0.50,
    wrist0: 0,
    wrist1: -0.20,
    wrist2: 0.25,
  };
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
  manual.setAngle(`wrist_${side}`, 0, pose.wrist0, 90, 10);
  manual.setAngle(`wrist_${side}`, 1, pose.wrist1, 90, 10);
  manual.setAngle(`wrist_${side}`, 2, pose.wrist2, 90, 10);
}

export function applyHandPose(
  manual: { setAngle(joint: string, axis: number, rad: number, kp?: number, kd?: number): void },
  kind: 'knife' | 'bomb',
  hand: 'l' | 'r',
  side: 'l' | 'r',
  name: ArmPoseName,
): void {
  if (name === 'hold') {
    applyArmPose(manual, side, kind === 'knife' || side === hand ? holdPose(side) : guardPose(side));
    return;
  }
  if (name === 'guard') {
    applyArmPose(manual, side, guardPose(side));
    return;
  }
  // reach: 刀双手低位伸；炸弹只有持物手低位伸，另一手在灵活戒备位
  if (kind === 'bomb' && side !== hand) applyArmPose(manual, side, guardPose(side));
  else applyArmPose(manual, side, reachPose(side));
}
