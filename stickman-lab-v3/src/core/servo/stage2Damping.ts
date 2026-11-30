import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

interface DampState { v: number; t: number; tau: number; }
const _state = new WeakMap<World, Map<string, DampState>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function applyStage2Damping(w: World, frame: FrameCommand): void {
  if (num('SQC_STAGE2_DAMP', 1) === 0) return;
  let m = _state.get(w); if (!m) { m = new Map(); _state.set(w, m); }
  const hipGain = Math.abs(num('SQC_S2_DAMP_HIP', 18));
  const kneeGain = Math.abs(num('SQC_S2_DAMP_KNEE', 10));
  const capHip = Math.abs(num('SQC_S2_DAMP_HIP_CAP', 30));
  const capKnee = Math.abs(num('SQC_S2_DAMP_KNEE_CAP', 25));
  const dt = Math.max(1e-4, w.dt);
  const alpha = 1 - Math.exp(-dt / Math.max(0.005, Math.abs(num('SQC_S2_DAMP_TAU', 0.04))));
  const out: Record<string, number> = {};
  for (let i = 0; i < frame.joints.length; i++) {
    const d = w.body.dofs[i]!;
    if (!(/^(hip_|knee_)/.test(d.name)) || d.axis !== 2) continue;
    const key = `${d.name}/${d.axis}`;
    let s = m.get(key);
    if (!s) { s = { v: d.vel, t: w.clock, tau: 0 }; m.set(key, s); }
    s.v += (d.vel - s.v) * alpha;
    s.t = w.clock;
    const gain = d.name.startsWith('hip_') ? hipGain : kneeGain;
    const cap = d.name.startsWith('hip_') ? capHip : capKnee;
    s.tau = Math.max(-cap, Math.min(cap, -gain * s.v));
    frame.joints[i]!.driveTau += s.tau;
    out[key] = +s.tau.toFixed(2);
  }
  (globalThis as { __SQC_STAGE2_DAMPING?: unknown }).__SQC_STAGE2_DAMPING = out;
}
