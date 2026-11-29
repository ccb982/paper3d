import type { World } from '../world';
import { publishPoseRefs, getLastPoseRefs, setPoseRef } from './poseLayer';
import { PRI } from '../proposalBus';

export function poseFrame(w: World): void {
  const refs = getLastPoseRefs(w);
  const anchors = (globalThis as { __SQC_FOOT_ANCHOR?: Record<string, { hip0?: number; hip2?: number; knee0?: number; knee2?: number }> }).__SQC_FOOT_ANCHOR;
  const kp = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_POSE_FALLBACK_KP ?? 300));
  const kd = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_POSE_FALLBACK_KD ?? 30));
  if (anchors) {
    for (const side of ['l', 'r'] as const) {
      const a = anchors[side];
      if (!a) continue;
      for (const [partial, rad] of [[`hip_${side}`, a.hip2], [`knee_${side}`, a.knee2]] as const) {
        if (rad === undefined) continue;
        const j = w.body.dofByName(partial, 2);
        if (j < 0 || refs.has(j)) continue;
        setPoseRef(w, { dof: j, rad, kp, kd, src: 'pose.anchor', pri: PRI.direct });
      }
    }
  }
  publishPoseRefs(w);
  (globalThis as { __SQC_POSE_FRAME?: unknown }).__SQC_POSE_FRAME = { active: 1, t: w.clock };
}
