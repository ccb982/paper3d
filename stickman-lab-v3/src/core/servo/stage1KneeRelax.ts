import type { World } from '../world';

interface RelaxState { a: number; t: number; }
const _state = new WeakMap<World, Map<string, RelaxState>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function relaxKneeSupport(w: World, name: string, cmd: number): number {
  if (num('SQC_KNEE_RELAX', 1) === 0 || !name.startsWith('knee_')) return cmd;
  let m = _state.get(w);
  if (!m) { m = new Map(); _state.set(w, m); }
  let s = m.get(name);
  if (!s) { s = { a: 1, t: w.clock }; m.set(name, s); return cmd; }
  const dt = Math.max(1e-4, w.clock - s.t);
  s.t = w.clock;
  const st = (globalThis as { __SQC_STAGE2_STATE?: { [k: string]: { knee?: { err?: number; qd?: number } } } }).__SQC_STAGE2_STATE;
  const side = name.endsWith('_l') ? 'l' : 'r';
  const leg = st?.[side]?.knee;
  const err = Math.abs(leg?.err ?? 0);
  const qd = Math.abs(leg?.qd ?? 0);
  const stable = err < Math.abs(num('SQC_KNEE_RELAX_ERR', 0.06)) && qd < Math.abs(num('SQC_KNEE_RELAX_QD', 1.0));
  const target = stable ? Math.abs(num('SQC_KNEE_RELAX_MIN', 0.35)) : 1;
  const up = Math.max(0.01, Math.abs(num('SQC_KNEE_RELAX_RISE', 0.8)));
  const down = Math.max(0.01, Math.abs(num('SQC_KNEE_RELAX_DOWN', 4.0)));
  if (target > s.a) s.a = Math.min(target, s.a + up * dt);
  else s.a = Math.max(target, s.a - down * dt);
  s.a = clamp(s.a, 0.1, 1);
  return cmd * s.a;
}
