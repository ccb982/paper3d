import type { Stage0State } from './pipelineTypes';
import type { SupportTarget } from './pipelineTypes';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildSupportTarget(st: Stage0State, mass: number): SupportTarget {
  const g = 9.81;
  const total = Math.max(0, mass * g);
  const [l, r] = st.feet;
  const activeL = l.contact || l.anchorActive;
  const activeR = r.contact || r.anchorActive;
  const loadL = activeL ? Math.max(0, l.load) : 0;
  const loadR = activeR ? Math.max(0, r.load) : 0;
  const loadSum = loadL + loadR;
  const shareL = !activeL ? 0 : !activeR ? 1 : loadSum > 1e-6 ? loadL / loadSum : 0.5;
  const fzL = total * shareL;
  const fzR = total - fzL;
  const omega = Math.sqrt(g / Math.max(0.3, st.comY));
  const xcp = st.comX + st.comVX / omega;
  const copFor = (f: typeof l, fz: number): number => {
    if (!f.contact || fz <= 1e-6) return f.footX;
    return clamp(xcp, f.footX - Math.abs(0.5 * (f.copX - f.footX)) - 0.02, f.footX + Math.abs(0.5 * (f.copX - f.footX)) + 0.02);
  };
  return {
    fzL, fzR,
    copL: copFor(l, fzL),
    copR: copFor(r, fzR),
    wrenches: [[0, fzL, 0, 0, 0, 0], [0, fzR, 0, 0, 0, 0]],
    feasible: activeL || activeR,
  };
}
