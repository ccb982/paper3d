import { guardPose, holdPose, reachPose, relaxedPose, mixPose, pose, type ArmPose } from './handPoses';
import type { AttackKind, AttackSpec } from './combatArena';

const smooth = (x: number): number => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

function shifted(base: ArmPose, d: Partial<Record<keyof ArmPose, number>>): ArmPose {
  return {
    shoulder0: base.shoulder0 + (d.shoulder0 ?? 0), shoulder1: base.shoulder1 + (d.shoulder1 ?? 0), shoulder2: base.shoulder2 + (d.shoulder2 ?? 0),
    elbow0: base.elbow0 + (d.elbow0 ?? 0), elbow1: base.elbow1 + (d.elbow1 ?? 0), elbow2: base.elbow2 + (d.elbow2 ?? 0),
    wrist0: base.wrist0 + (d.wrist0 ?? 0), wrist1: base.wrist1 + (d.wrist1 ?? 0), wrist2: base.wrist2 + (d.wrist2 ?? 0),
  };
}

/** 攻击动作的手臂目标：只写手臂，躯干/下肢仍由站立伺服保持。 */
export function combatArmPoses(kind: AttackKind, t: number, spec: AttackSpec): { l: ArmPose; r: ArmPose } {
  const wind = Math.max(0.01, spec.windup);
  const dur = Math.max(wind + 0.05, spec.duration);
  if (kind === 'punch') {
    const ext = smooth(clamp01((t - (wind - 0.03)) / 0.11)) * (1 - smooth(clamp01((t - (dur - 0.1)) / 0.1)));
    return {
      l: guardPose('l'),
      r: mixPose(guardPose('r'), reachPose('r', 'knife'), 0.92 * ext),
    };
  }
  if (kind === 'elbow') {
    const ext = smooth(clamp01((t - (wind - 0.02)) / 0.1)) * (1 - smooth(clamp01((t - (dur - 0.1)) / 0.1)));
    const elbowStrike = pose([-0.32, -0.08, 0.62], [0.26, -0.42, 2.02], [-0.32, -0.06, -0.18]);
    return {
      l: guardPose('l'),
      r: mixPose(guardPose('r'), elbowStrike, 0.95 * ext),
    };
  }
  if (kind === 'swordSlash') {
    const windupU = smooth(clamp01(t / (wind * 0.7)));
    const swing = smooth(clamp01((t - wind * 0.55) / (dur - wind * 0.55)));
    const sweep = Math.sin(Math.PI * clamp01(swing * 1.35));
    const lHold = holdPose('l', 'knife'), rHold = holdPose('r', 'knife');
    const lCut = shifted(lHold, { shoulder0: 0.3, shoulder1: 0.5, shoulder2: 0.35, elbow0: -0.25, elbow2: 0.4 });
    const rCut = shifted(rHold, { shoulder0: 0.35, shoulder1: 0.55, shoulder2: 0.3, elbow0: 0.3, elbow2: 0.45 });
    return {
      l: mixPose(mixPose(lHold, relaxedPose, 0.25 * windupU), lCut, 0.95 * sweep),
      r: mixPose(mixPose(rHold, relaxedPose, 0.25 * windupU), rCut, 0.95 * sweep),
    };
  }
  if (kind === 'swordWave') {
    const thrust = smooth(clamp01((t - (wind - 0.04)) / 0.12)) * (1 - smooth(clamp01((t - (dur - 0.14)) / 0.14)));
    return {
      l: mixPose(holdPose('l', 'knife'), reachPose('l', 'knife'), 0.9 * thrust),
      r: mixPose(holdPose('r', 'knife'), reachPose('r', 'knife'), 0.9 * thrust),
    };
  }
  if (kind === 'bombThrow') {
    const kick = smooth(clamp01((t - (wind - 0.03)) / 0.12)) * (1 - smooth(clamp01((t - (dur - 0.16)) / 0.16)));
    const windupU = smooth(clamp01(t / Math.max(0.05, wind * 0.65)));
    return {
      l: guardPose('l'),
      r: mixPose(mixPose(holdPose('r', 'bomb'), relaxedPose, 0.3 * windupU), reachPose('r', 'bomb'), 0.95 * kick),
    };
  }
  // dashImpact：双臂护住身前，身体前倾由站姿伺服给出
  const push = smooth(clamp01(t / wind)) * (1 - smooth(clamp01((t - (dur - 0.14)) / 0.14)));
  return {
    l: mixPose(guardPose('l'), reachPose('l', 'knife'), 0.8 * push),
    r: mixPose(guardPose('r'), reachPose('r', 'knife'), 0.8 * push),
  };
}
