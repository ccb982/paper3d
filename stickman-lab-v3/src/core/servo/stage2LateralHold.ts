import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

const _ref = new WeakMap<World, Map<number, number>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function applyStage2LateralHold(w: World, frame: FrameCommand): void {
  if (num('SQC_S2_LATERAL_HOLD', 0) === 0) return;
  let refs = _ref.get(w);
  if (!refs) { refs = new Map(); _ref.set(w, refs); }
  const out: Record<string, number> = {};
  for (let i = 0; i < frame.joints.length; i++) {
    const d = w.body.dofs[i]!;
    if (!(/^(hip_|knee_)/.test(d.name)) || (d.axis !== 0 && d.axis !== 1)) continue;
    if (!refs.has(i)) refs.set(i, d.angle);
    const target = refs.get(i)!;
    const kp = Math.abs(num(d.name.startsWith('hip_') ? 'SQC_S2_LAT_HIP_KP' : 'SQC_S2_LAT_KNEE_KP', d.name.startsWith('hip_') ? 220 : 160));
    const kd = Math.abs(num(d.name.startsWith('hip_') ? 'SQC_S2_LAT_HIP_KD' : 'SQC_S2_LAT_KNEE_KD', 24));
    const cap = Math.abs(num(d.name.startsWith('hip_') ? 'SQC_S2_LAT_HIP_CAP' : 'SQC_S2_LAT_KNEE_CAP', 35));
    const tau = Math.max(-cap, Math.min(cap, kp * (target - d.angle) - kd * d.vel));
    frame.joints[i]!.driveTau += tau;
    out[`${d.name}/${d.axis}`] = +tau.toFixed(2);
  }
  (globalThis as { __SQC_LATERAL_HOLD?: unknown }).__SQC_LATERAL_HOLD = out;
}
