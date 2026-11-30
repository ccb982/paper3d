import type { World } from '../world';

interface TauState { tau: number; t: number; }
const _state = new WeakMap<World, Map<string, TauState>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function governStage1Tau(w: World, name: string, cmd: number): number {
  const m = _state.get(w) ?? new Map<string, TauState>();
  let s = m.get(name);
  if (!s) { s = { tau: cmd, t: w.clock }; m.set(name, s); _state.set(w, m); return cmd; }
  const dt = Math.max(1e-4, w.clock - s.t);
  s.t = w.clock;
  const maxRate = Math.abs(num('SQC_STAGE1_TAU_RATE', 6000));
  const next = s.tau + Math.max(-maxRate * dt, Math.min(maxRate * dt, cmd - s.tau));
  s.tau = next;
  return next;
}
