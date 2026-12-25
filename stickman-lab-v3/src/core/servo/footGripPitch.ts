import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function applyFootGripPitch(w: World, frame: FrameCommand): void {
  if (num('SQC_FOOT_GRIP_PITCH', 1) === 0) return;
  const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ footPitchTargetError: number; footWorldPitch: number; contact: boolean }> } }).__SQC_STAGE0;
  const kp = Math.abs(num('SQC_FOOT_GRIP_PITCH_KP', 80));
  const kd = Math.abs(num('SQC_FOOT_GRIP_PITCH_KD', 8));
  const cap = Math.abs(num('SQC_FOOT_GRIP_PITCH_CAP', 40));
  const sign = num('SQC_FOOT_GRIP_PITCH_SIGN', -1) >= 0 ? 1 : -1;
  const out: Record<string, unknown> = {};
  for (const side of ['l', 'r'] as const) {
    const f = st0?.feet?.[side === 'l' ? 0 : 1];
    if (!f || !f.contact) continue;
    const di = w.body.dofByName(`foot_${side}`, 2);
    if (di < 0) continue;
    const d = w.body.dofs[di]!;
    const bi = w.body.indexByKey.get(`foot_${side}`);
    const wz = bi === undefined ? 0 : w.body.bodies[bi]!.angvel().z;
    const tau = clamp(sign * (kp * f.footPitchTargetError - kd * wz), -cap, cap);
    frame.joints[di]!.driveTau += tau;
    out[side] = { err: +f.footPitchTargetError.toFixed(4), pitch: +f.footWorldPitch.toFixed(4), wz: +wz.toFixed(3), tau: +tau.toFixed(1) };
  }
  (globalThis as { __SQC_FOOT_GRIP_PITCH?: unknown }).__SQC_FOOT_GRIP_PITCH = out;
}
