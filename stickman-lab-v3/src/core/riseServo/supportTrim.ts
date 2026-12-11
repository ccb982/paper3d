import type { World } from '../world';

interface TrimState { tau: number; t: number; }
const _state = new WeakMap<World, Map<string, TrimState>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function trimSupportTau(w: World, name: string, cmd: number): number {
  const on = num('SQC_SUPPORT_TRIM', 0) !== 0;
  if (!on || !/^(hip_|knee_)/.test(name)) return cmd;
  const m = _state.get(w) ?? new Map<string, TrimState>();
  let s = m.get(name);
  if (!s) { s = { tau: cmd, t: w.clock }; m.set(name, s); _state.set(w, m); return cmd; }
  const dt = Math.max(1e-4, w.clock - s.t);
  s.t = w.clock;
  const tau = Math.max(0.005, Math.abs(num('SQC_SUPPORT_TRIM_TAU', 0.06)));
  const a = 1 - Math.exp(-dt / tau);
  s.tau += (cmd - s.tau) * a;
  return s.tau;
}
