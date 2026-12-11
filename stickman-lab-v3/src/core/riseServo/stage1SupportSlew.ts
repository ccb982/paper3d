import type { World } from '../world';

interface SlewState { out: number; target: number; lastTarget: number; t: number; }
const _state = new WeakMap<World, Map<string, SlewState>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function slewSupportTau(w: World, name: string, cmd: number): number {
  if (num('SQC_SUPPORT_SLEW', 1) === 0) return cmd;
  let m = _state.get(w);
  if (!m) { m = new Map(); _state.set(w, m); }
  let s = m.get(name);
  if (!s) { s = { out: cmd, target: cmd, lastTarget: w.clock, t: w.clock }; m.set(name, s); return cmd; }
  const dt = Math.max(1e-4, w.clock - s.t);
  s.t = w.clock;
  const interval = Math.max(0.01, Math.abs(num('SQC_SUPPORT_UPDATE_DT', 0.05)));
  if (w.clock - s.lastTarget >= interval) {
    s.target = cmd;
    s.lastTarget = w.clock;
  }
  const up = Math.max(1, Math.abs(num('SQC_SUPPORT_SLEW_UP', 600)));
  const down = Math.max(1, Math.abs(num('SQC_SUPPORT_SLEW_DOWN', 8000)));
  const d = s.target - s.out;
  s.out += d > 0 ? Math.min(d, up * dt) : Math.max(d, -down * dt);
  return s.out;
}
