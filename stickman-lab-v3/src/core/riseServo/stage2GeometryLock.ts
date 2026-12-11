import type { World } from '../world';

const _ref = new WeakMap<World, Map<number, number>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function lockHipKneeGeometry(w: World, dof: number, rad: number): number {
  if (num('SQC_GEOMETRY_LOCK', 0) === 0) return rad;
  const d = w.body.dofs[dof];
  if (!d || !(/^(hip_|knee_)/.test(d.name)) || d.axis !== 2) return rad;
  let m = _ref.get(w);
  if (!m) { m = new Map(); _ref.set(w, m); }
  if (!m.has(dof)) m.set(dof, rad);
  return m.get(dof)!;
}
