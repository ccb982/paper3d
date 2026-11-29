import type { Stage0State } from './pipelineTypes';
import type { SupportTarget } from './pipelineTypes';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildSupportTarget(st: Stage0State, mass: number): SupportTarget {
  const g = 9.81;
  const total = Math.max(0, mass * g);
  const [l, r] = st.feet;
  const activeL = l.contact || l.anchorActive;
  const activeR = r.contact || r.anchorActive;
  const omega = Math.sqrt(g / Math.max(0.3, st.comY));
  const xcp = st.comX + st.comVX / omega;
  const zcp = st.comZ + st.comVZ / omega;
  let fzL = 0;
  let fzR = 0;
  if (activeL && activeR) {
    const dz = r.footZ - l.footZ;
    const t = Math.abs(dz) > 1e-6 ? (r.footZ - zcp) / dz : 0.5;
    fzL = total * clamp(t, 0, 1);
    fzR = total - fzL;
  } else if (activeL) fzL = total;
  else if (activeR) fzR = total;
  const copFor = (f: typeof l, fz: number, want: number, axis: 'x' | 'z'): number => {
    if (!f.contact || fz <= 1e-6) return axis === 'x' ? f.footX : f.footZ;
    const center = axis === 'x' ? f.footX : f.footZ;
    const half = axis === 'x' ? f.halfX : f.halfZ;
    const frac = Math.max(0.1, Math.min(1, Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_COP_SUPPORT_FRAC ?? 0.7)));
    return clamp(want, center - Math.abs(half) * frac, center + Math.abs(half) * frac);
  };
  const sum = fzL + fzR;
  const sumOk = Math.abs(sum - total) <= 1e-6 * Math.max(1, total);
  const copOk = (f: typeof l, cop: number, axis: 'x' | 'z'): boolean => {
    const center = axis === 'x' ? f.footX : f.footZ;
    const half = axis === 'x' ? f.halfX : f.halfZ;
    return Math.abs(cop - center) <= Math.abs(half) + 1e-6;
  };
  const feasible = (activeL || activeR) && sumOk && copOk(l, copFor(l, fzL, xcp, 'x'), 'x') && copOk(r, copFor(r, fzR, xcp, 'x'), 'x');
  return {
    fzL, fzR,
    copL: copFor(l, fzL, xcp, 'x'),
    copR: copFor(r, fzR, xcp, 'x'),
    copZL: copFor(l, fzL, zcp, 'z'),
    copZR: copFor(r, fzR, zcp, 'z'),
    wrenches: [[0, fzL, 0, 0, 0, 0], [0, fzR, 0, 0, 0, 0]],
    feasible,
  };
}
