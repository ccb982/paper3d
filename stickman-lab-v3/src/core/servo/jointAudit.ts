import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

interface JointStat {
  n: number;
  tauPeak: number;
  tauSum2: number;
  kpPeak: number;
  kdPeak: number;
  changes: number;
  absDelta: number;
  lastTau: number;
  lastKp: number;
  lastKd: number;
  lastT: number;
}

const _stats = new WeakMap<World, Map<number, JointStat>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function auditJointCommands(w: World, frame: FrameCommand): void {
  const m = _stats.get(w) ?? new Map<number, JointStat>();
  const tau = (c: FrameCommand['joints'][number]): number => c.tau + c.muscleTau;
  for (let i = 0; i < frame.joints.length; i++) {
    const d = w.body.dofs[i]!;
    if (!/^(hip|knee|foot|ankle)_/.test(d.name)) continue;
    const c = frame.joints[i]!;
    const t = tau(c);
    let s = m.get(i);
    if (!s) {
      s = { n: 0, tauPeak: 0, tauSum2: 0, kpPeak: 0, kdPeak: 0, changes: 0, absDelta: 0, lastTau: t, lastKp: c.kp, lastKd: c.kd, lastT: w.clock };
      m.set(i, s);
    }
    s.n++;
    s.tauPeak = Math.max(s.tauPeak, Math.abs(t));
    s.tauSum2 += t * t;
    s.kpPeak = Math.max(s.kpPeak, Math.abs(c.kp));
    s.kdPeak = Math.max(s.kdPeak, Math.abs(c.kd));
    const dt = Math.max(1e-4, w.clock - s.lastT);
    if (Math.abs(t - s.lastTau) > Math.abs(num('SQC_AUDIT_TAU_DELTA', 0.5))) {
      s.changes++;
      s.absDelta += Math.abs(t - s.lastTau) / dt;
    }
    s.lastTau = t; s.lastKp = c.kp; s.lastKd = c.kd; s.lastT = w.clock;
  }
  _stats.set(w, m);
}

export function snapshotJointAudit(w: World): unknown {
  const m = _stats.get(w);
  if (!m) return {};
  const out: Record<string, unknown> = {};
  for (const [i, s] of m) {
    const d = w.body.dofs[i]!;
    out[`${d.name}/${d.axis}`] = {
      n: s.n,
      tauPeak: +s.tauPeak.toFixed(2),
      tauRms: +Math.sqrt(s.tauSum2 / Math.max(1, s.n)).toFixed(2),
      kpPeak: +s.kpPeak.toFixed(1),
      kdPeak: +s.kdPeak.toFixed(1),
      changes: s.changes,
      rate: +(s.absDelta / Math.max(1, s.n)).toFixed(2),
    };
  }
  return out;
}
