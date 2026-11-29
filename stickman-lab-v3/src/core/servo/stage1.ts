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
  let fzL = 0;
  let fzR = 0;
  if (activeL && activeR) {
    const dx = r.footX - l.footX;
    const t = Math.abs(dx) > 1e-6 ? (r.footX - xcp) / dx : 0.5;
    fzL = total * clamp(t, 0, 1);
    fzR = total - fzL;
  } else if (activeL) fzL = total;
  else if (activeR) fzR = total;
  const copFor = (f: typeof l, fz: number): number => {
    if (!f.contact || fz <= 1e-6) return f.footX;
    const lo = f.footX - Math.abs(f.halfX);
    const hi = f.footX + Math.abs(f.halfX);
    return clamp(xcp, lo, hi);
  };
  return {
    fzL, fzR,
    copL: copFor(l, fzL),
    copR: copFor(r, fzR),
    wrenches: [[0, fzL, 0, 0, 0, 0], [0, fzR, 0, 0, 0, 0]],
    feasible: activeL || activeR,
  };
}
