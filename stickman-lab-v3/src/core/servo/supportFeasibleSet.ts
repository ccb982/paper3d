import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';
import type { SupportBudget } from './supportBudget';

export interface FootFeasible {
  side: 'l' | 'r';
  active: boolean;
  footX: number;
  footZ: number;
  fzMin: number;
  fzMax: number;
  fxMin: number;
  fxMax: number;
  copMinX: number;
  copMaxX: number;
  copMinZ: number;
  copMaxZ: number;
  mu: number;
}

export interface SupportFeasibleSet {
  feet: [FootFeasible, FootFeasible];
  fzTotalMin: number;
  fzTotalMax: number;
  supportScale: number;
  feasible: boolean;
  reason: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildSupportFeasibleSet(
  _w: World,
  st: Stage0State,
  mass: number,
  budget: SupportBudget | null,
): SupportFeasibleSet {
  const mg = Math.max(1, mass * 9.81);
  const mu = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_SUPPORT_MU ?? 0.7));
  const foot = (side: 'l' | 'r'): FootFeasible => {
    const f = st.feet[side === 'l' ? 0 : 1];
    const cwc = f.cwc;
    const cwcOk = !!cwc && cwc.feasible;
    const fzMax = Math.max(1, cwcOk && cwc.fzMax > 0 ? cwc.fzMax : mg * 1.2);
    const fzMin = Math.max(0, cwcOk ? cwc.fzMin : 0);
    const copMinX = cwcOk && cwc.copMinX < cwc.copMaxX ? cwc.copMinX : f.supportMinX < f.supportMaxX ? f.supportMinX : f.footX - Math.abs(f.halfX);
    const copMaxX = cwcOk && cwc.copMinX < cwc.copMaxX ? cwc.copMaxX : f.supportMinX < f.supportMaxX ? f.supportMaxX : f.footX + Math.abs(f.halfX);
    const copMinZ = cwcOk && cwc.copMinZ < cwc.copMaxZ ? cwc.copMinZ : f.supportMinZ < f.supportMaxZ ? f.supportMinZ : f.footZ - Math.abs(f.halfZ);
    const copMaxZ = cwcOk && cwc.copMinZ < cwc.copMaxZ ? cwc.copMaxZ : f.supportMinZ < f.supportMaxZ ? f.supportMaxZ : f.footZ + Math.abs(f.halfZ);
    const muUse = cwcOk && cwc.mu > 0 ? cwc.mu : mu;
    return {
      side, active: f.active && f.contact && (!cwc || cwc.feasible), footX: f.footX, footZ: f.footZ,
      fzMin, fzMax,
      fxMin: -muUse * fzMax, fxMax: muUse * fzMax,
      copMinX, copMaxX, copMinZ, copMaxZ, mu: muUse,
    };
  };
  const l = foot('l');
  const r = foot('r');
  const active = (l.active ? 1 : 0) + (r.active ? 1 : 0);
  const fzTotalMax = (l.active ? l.fzMax : 0) + (r.active ? r.fzMax : 0);
  const supportScale = budget ? clamp(Math.min(budget.supportScale, budget.preLossScaleL, budget.preLossScaleR), 0, 1) : 1;
  return {
    feet: [l, r],
    fzTotalMin: l.fzMin + r.fzMin,
    fzTotalMax,
    supportScale,
    feasible: active > 0 && supportScale > 0.05,
    reason: active === 0 ? 'no-contact' : supportScale <= 0.05 ? 'budget' : 'ok',
  };
}
