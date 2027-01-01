import { guardPose, holdPose, reachPose, mixPose, pose, type ArmPose } from './handPoses';
import type { AttackKind, AttackSpec } from './combatArena';

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const smooth = (x: number): number => { const u = clamp01(x); return u * u * (3 - 2 * u); };

function shifted(base: ArmPose, d: Partial<Record<keyof ArmPose, number>>): ArmPose {
  return {
    shoulder0: base.shoulder0 + (d.shoulder0 ?? 0), shoulder1: base.shoulder1 + (d.shoulder1 ?? 0), shoulder2: base.shoulder2 + (d.shoulder2 ?? 0),
    elbow0: base.elbow0 + (d.elbow0 ?? 0), elbow1: base.elbow1 + (d.elbow1 ?? 0), elbow2: base.elbow2 + (d.elbow2 ?? 0),
    wrist0: base.wrist0 + (d.wrist0 ?? 0), wrist1: base.wrist1 + (d.wrist1 ?? 0), wrist2: base.wrist2 + (d.wrist2 ?? 0),
  };
}

/** 躯干配合：转腰(axis1) + 俯仰/侧倾(axis2)，单位 rad，按脊柱三段均分。 */
export function combatTorsoPose(kind: AttackKind, t: number, spec: AttackSpec, aimYaw = 0): { twist: number; pitch: number } {
  const wind = Math.max(0.01, spec.windup);
  const dur = Math.max(wind + 0.05, spec.duration);
  if (kind === 'swordSlash') {
    const coil = smooth(clamp01(t / (wind * 0.88)));
    const cut = smooth(clamp01((t - (wind - 0.03)) / 0.22));
    const recover = smooth(clamp01((t - (dur - 0.24)) / 0.24));
    return {
      twist: (0.52 * coil - 0.78 * cut) * (1 - recover),
      pitch: (0.06 * coil - 0.14 * cut) * (1 - recover),
    };
  }
  if (kind === 'bombThrow') {
    const coil = smooth(clamp01(t / (wind * 0.9)));
    const whip = smooth(clamp01((t - (wind - 0.03)) / 0.24));
    const recover = smooth(clamp01((t - (dur - 0.28)) / 0.28));
    return {
      twist: ((0.64 * coil - 0.96 * whip) * (1 - 0.65 * clamp01(Math.abs(aimYaw)))
        + Math.max(-0.5, Math.min(0.5, aimYaw * 0.55)) * coil) * (1 - recover),
      pitch: (-0.08 * coil + 0.26 * whip) * (1 - recover),
    };
  }
  if (kind === 'punch' || kind === 'elbow') {
    const ext = smooth(clamp01((t - (wind - 0.03)) / 0.1)) * (1 - smooth(clamp01((t - (dur - 0.1)) / 0.1)));
    return { twist: 0.24 * ext, pitch: 0.08 * ext };
  }
  if (kind === 'swordWave') {
    const coil = smooth(clamp01(t / (wind * 0.72)));
    const cut = smooth(clamp01((t - (wind - 0.02)) / 0.24));
    const recover = smooth(clamp01((t - (dur - 0.4)) / 0.4));
    // 长蓄力期先缓慢转腰蓄势，释放瞬间大弧甩腰。
    return {
      twist: (0.42 * coil - 0.78 * cut) * (1 - recover),
      pitch: (-0.03 * coil + 0.14 * cut) * (1 - recover),
    };
  }
  const push = smooth(clamp01(t / wind)) * (1 - smooth(clamp01((t - (dur - 0.14)) / 0.14)));
  return { twist: 0.15 * push, pitch: 0.24 * push };
}

/** 攻击动作的手臂目标：动作大、有蓄力与随挥；躯干配合见 combatTorsoPose。 */
export function combatArmPoses(kind: AttackKind, t: number, spec: AttackSpec, hand: 'l' | 'r' = 'r', aimYaw = 0): { l: ArmPose; r: ArmPose } {
  const wind = Math.max(0.01, spec.windup);
  const dur = Math.max(wind + 0.05, spec.duration);
  if (kind === 'punch') {
    const ext = smooth(clamp01((t - (wind - 0.04)) / 0.1)) * (1 - smooth(clamp01((t - (dur - 0.1)) / 0.1)));
    return {
      l: guardPose('l'),
      r: mixPose(guardPose('r'), reachPose('r', 'knife'), 0.95 * ext),
    };
  }
  if (kind === 'elbow') {
    const ext = smooth(clamp01((t - (wind - 0.02)) / 0.09)) * (1 - smooth(clamp01((t - (dur - 0.1)) / 0.1)));
    const elbowStrike = pose([-0.5, -0.05, 0.92], [0.3, -0.55, 2.15], [-0.3, -0.08, -0.2]);
    return {
      l: guardPose('l'),
      r: mixPose(guardPose('r'), elbowStrike, 0.96 * ext),
    };
  }
  if (kind === 'swordSlash') {
    const lHold = holdPose('l', 'knife'), rHold = holdPose('r', 'knife');
    // 蓄力：双手举剑过肩、剑身向右后收；挥出：斜劈到左前下方；随挥：继续压剑并回正。
    const lHigh = shifted(lHold, { shoulder0: 0.45, shoulder1: 0.95, shoulder2: 0.75, elbow0: -0.4, elbow1: 0.35, elbow2: 0.35 });
    const rHigh = shifted(rHold, { shoulder0: 0.35, shoulder1: 0.9, shoulder2: 0.85, elbow0: 0.45, elbow1: 0.25, elbow2: 0.45 });
    const lSlash = shifted(lHold, { shoulder0: -0.5, shoulder1: -0.85, shoulder2: -0.55, elbow0: -0.2, elbow1: -0.25, elbow2: 0.85 });
    const rSlash = shifted(rHold, { shoulder0: -0.55, shoulder1: -0.95, shoulder2: -0.65, elbow0: -0.25, elbow1: -0.3, elbow2: 0.9 });
    const lFollow = shifted(lSlash, { shoulder2: -0.35, elbow0: 0.25, elbow2: 0.35 });
    const rFollow = shifted(rSlash, { shoulder2: -0.4, elbow0: 0.3, elbow2: 0.4 });
    const coil = smooth(clamp01(t / (wind * 0.85)));
    const cut = smooth(clamp01((t - (wind - 0.03)) / 0.22));
    const settle = smooth(clamp01((t - (dur - 0.24)) / 0.24));
    const lUp = mixPose(lHold, lHigh, coil);
    const rUp = mixPose(rHold, rHigh, coil);
    const lOut = mixPose(mixPose(lUp, lSlash, cut), lFollow, smooth(clamp01((t - (wind + 0.12)) / 0.14)));
    const rOut = mixPose(mixPose(rUp, rSlash, cut), rFollow, smooth(clamp01((t - (wind + 0.12)) / 0.14)));
    return { l: mixPose(lOut, lHold, settle), r: mixPose(rOut, rHold, settle) };
  }
  if (kind === 'swordWave') {
    const lHold = holdPose('l', 'knife'), rHold = holdPose('r', 'knife');
    // 数秒蓄力：双手举剑过肩、剑身颤动蓄光；释放：与斩击同款大弧斜劈 + 随挥。
    const lChargeBase = shifted(lHold, { shoulder0: 0.26, shoulder1: 0.48, shoulder2: 0.4, elbow0: -0.2, elbow1: 0.18, elbow2: 0.22 });
    const rChargeBase = shifted(rHold, { shoulder0: 0.22, shoulder1: 0.45, shoulder2: 0.42, elbow0: 0.22, elbow1: 0.14, elbow2: 0.24 });
    const tremble = Math.sin(t * 22) * 0.028;
    const lCharge = shifted(lChargeBase, { shoulder1: tremble, shoulder2: -tremble });
    const rCharge = shifted(rChargeBase, { shoulder1: -tremble, shoulder2: tremble });
    const lSlash = shifted(lHold, { shoulder0: -0.6, shoulder1: -0.95, shoulder2: -0.65, elbow0: -0.25, elbow1: -0.3, elbow2: 0.9 });
    const rSlash = shifted(rHold, { shoulder0: -0.65, shoulder1: -1.05, shoulder2: -0.75, elbow0: -0.3, elbow1: -0.35, elbow2: 0.95 });
    const lFollow = shifted(lSlash, { shoulder2: -0.4, elbow0: 0.3, elbow2: 0.4 });
    const rFollow = shifted(rSlash, { shoulder2: -0.45, elbow0: 0.35, elbow2: 0.45 });
    const coil = smooth(clamp01(t / (wind * 0.72)));
    const cut = smooth(clamp01((t - (wind - 0.04)) / 0.24));
    const settle = smooth(clamp01((t - (dur - 0.4)) / 0.4));
    const lUp = mixPose(lHold, lCharge, coil * (1 - cut));
    const rUp = mixPose(rHold, rCharge, coil * (1 - cut));
    const lOut = mixPose(mixPose(lUp, lSlash, cut), lFollow, smooth(clamp01((t - (wind + 0.12)) / 0.16)));
    const rOut = mixPose(mixPose(rUp, rSlash, cut), rFollow, smooth(clamp01((t - (wind + 0.12)) / 0.16)));
    return { l: mixPose(lOut, lHold, settle), r: mixPose(rOut, rHold, settle) };
  }
  if (kind === 'bombThrow') {
    const other: 'l' | 'r' = hand === 'l' ? 'r' : 'l';
    const s = hand === 'r' ? 1 : -1;
    const hold = holdPose(hand, 'bomb');
    const neutral = holdPose(other, 'bomb');
    const guardOther = guardPose(other);
    // 蓄力：投弹手举过头顶向后引，另一手前指瞄准；挥出：过肩前甩；随挥：手臂下压。
    // 目标在背后时改为过肩后抛，手沿投掷方向随挥，双脚始终留在原处。
    const side = Math.sin(aimYaw);
    const back = Math.max(0, -Math.cos(aimYaw));
    const windup = pose([-s * 0.92, s * 0.32 + side * 0.24, 1.72 + 0.42 * back],
      [s * 0.28, -s * 0.38, 1.05], [-s * 0.32, s * 0.02, -0.22]);
    const reach = shifted(reachPose(hand, 'bomb'), { shoulder1: side * 0.42, shoulder2: 0.55, elbow2: 0.15 });
    const release = mixPose(reach, shifted(windup, { shoulder2: 0.42, elbow2: -0.68 }), back);
    const follow = shifted(release, { shoulder0: -s * 0.25, shoulder2: -0.65, elbow2: 0.65 });
    const coil = smooth(clamp01(t / (wind * 0.82)));
    const whip = smooth(clamp01((t - (wind - 0.03)) / 0.24));
    const settle = smooth(clamp01((t - (dur - 0.28)) / 0.28));
    const threw = mixPose(mixPose(mixPose(hold, windup, coil), release, whip), follow, smooth(clamp01((t - (wind + 0.12)) / 0.15)));
    const point = mixPose(guardOther, reachPose(other, 'knife'), 0.7 * coil * (1 - settle));
    const result: { l: ArmPose; r: ArmPose } = { l: guardPose('l'), r: guardPose('r') };
    result[hand] = mixPose(threw, hold, settle);
    result[other] = mixPose(point, neutral, settle);
    return result;
  }
  // dashImpact：双臂向前顶出，上身前压
  const push = smooth(clamp01(t / wind)) * (1 - smooth(clamp01((t - (dur - 0.14)) / 0.14)));
  return {
    l: mixPose(guardPose('l'), reachPose('l', 'knife'), 0.95 * push),
    r: mixPose(guardPose('r'), reachPose('r', 'knife'), 0.95 * push),
  };
}
