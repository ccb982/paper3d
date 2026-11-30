import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function applyIkHardConstraint(w: World, frame: FrameCommand): void {
  if (num('SQC_IK_HARD', 1) === 0) return;
  const ik = (globalThis as { __SQC_WORLD_IK?: Record<string, { qRef?: { hip2?: number; knee2?: number } }> }).__SQC_WORLD_IK;
  if (!ik) return;
  const kp = Math.abs(num('SQC_IK_HARD_KP', 20000));
  const kd = Math.abs(num('SQC_IK_HARD_KD', 500));
  const out: Record<string, number> = {};
  for (const side of ['l', 'r'] as const) {
    const q = ik[side]?.qRef;
    if (!q) continue;
    for (const key of ['hip', 'knee'] as const) {
      const target = key === 'hip' ? q.hip2 : q.knee2;
      if (!Number.isFinite(target)) continue;
      const i = w.body.dofByName(`${key}_${side}`, 2);
      if (i < 0) continue;
      const c = frame.joints[i]!;
      c.qRef = target!;
      c.kp = kp;
      c.kd = kd;
      c.hasAngle = true;
      out[`${key}_${side}`] = 1;
    }
  }
  (globalThis as { __SQC_IK_HARD_STATE?: unknown }).__SQC_IK_HARD_STATE = out;
}
