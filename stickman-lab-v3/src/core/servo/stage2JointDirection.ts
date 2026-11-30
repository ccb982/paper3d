import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

interface JointDir {
  name: string;
  axis: [number, number, number];
  q: number;
  qd: number;
  qRef: number;
  err: number;
  tau: number;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function applyStage2JointTorque(w: World, frame: FrameCommand): void {
  if (num('SQC_S2_JOINT_TORQUE', 1) === 0) return;
  const st = (globalThis as { __SQC_STAGE2_STATE?: { l?: Record<string, { qRef?: number; err?: number }>; r?: Record<string, { qRef?: number; err?: number }> } }).__SQC_STAGE2_STATE;
  if (!st) return;
  const out: Record<string, JointDir> = {};
  for (let i = 0; i < frame.joints.length; i++) {
    const d = w.body.dofs[i]!;
    if (!/^(hip_|knee_)/.test(d.name) || d.axis !== 2) continue;
    const side = d.name.endsWith('_l') ? 'l' : 'r';
    const key = d.name.startsWith('hip_') ? 'hip' : 'knee';
    const j = st[side]?.[key];
    if (!j) continue;
    const isHip = key === 'hip';
    const kp = Math.abs(num(isHip ? 'SQC_S2_HIP_FF_KP' : 'SQC_S2_KNEE_FF_KP', isHip ? 80 : 100));
    const kd = Math.abs(num(isHip ? 'SQC_S2_HIP_FF_KD' : 'SQC_S2_KNEE_FF_KD', isHip ? 20 : 20));
    const cap = Math.abs(num(isHip ? 'SQC_S2_HIP_FF_CAP' : 'SQC_S2_KNEE_FF_CAP', 45));
    const axis = d.axisWorld;
    const qRef = Number.isFinite(j.qRef) ? j.qRef! : d.angle;
    const err = qRef - d.angle;
    const raw = kp * err - kd * d.vel;
    const tau = clamp(raw, -cap, cap);
    frame.joints[i]!.driveTau += tau;
    out[`${d.name}/${d.axis}`] = {
      name: d.name, axis: [axis[0]!, axis[1]!, axis[2]!],
      q: d.angle, qd: d.vel, qRef, err, tau,
    };
  }
  (globalThis as { __SQC_JOINT_DIRECTION?: unknown }).__SQC_JOINT_DIRECTION = out;
}
