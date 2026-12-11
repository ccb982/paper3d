import type { World } from '../world';
import { publishPoseRefs } from './poseLayer';

export function poseFrame(w: World): void {
  publishPoseRefs(w);
  (globalThis as { __SQC_POSE_FRAME?: unknown }).__SQC_POSE_FRAME = { active: 1, t: w.clock };
}
