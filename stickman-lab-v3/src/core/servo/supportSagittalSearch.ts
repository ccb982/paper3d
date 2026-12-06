export interface SagittalSearchFoot {
  side: 'l' | 'r';
  active: boolean;
  footX: number;
  fzMin: number;
  fzMax: number;
  fxMin: number;
  fxMax: number;
  copMin: number;
  copMax: number;
  mu: number;
}

export interface SagittalSearchInput {
  feet: [SagittalSearchFoot, SagittalSearchFoot];
  totalFz: number;
  netCopX: number;
  fxTotal: number;
  fzSteps?: number;
  copSteps?: number;
  netCopTol?: number;
  refFzL?: number;
  refCopL?: number;
  refCopR?: number;
  maxFzFrac?: number;
  maxCopDelta?: number;
}

export interface SagittalSearchResultFoot {
  side: 'l' | 'r';
  active: boolean;
  footX: number;
  fx: number;
  fy: number;
  tz: number;
  cop: number;
}

export interface SagittalSearchOutput {
  feet: [SagittalSearchResultFoot, SagittalSearchResultFoot];
  feasible: boolean;
  cost: number;
  reason: string;
  candidates: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function searchSagittalWrench(i: SagittalSearchInput): SagittalSearchOutput {
  const [l, r] = i.feet;
  const total = Math.max(0, i.totalFz);
  const fzSteps = Math.max(2, Math.min(11, Math.round(i.fzSteps ?? 5)));
  const copSteps = Math.max(2, Math.min(11, Math.round(i.copSteps ?? 5)));
  const tol = Math.max(1e-4, Math.abs(i.netCopTol ?? 0.02));
  const maxFzFrac = Math.max(0, Math.min(1, Math.abs(i.maxFzFrac ?? 0.15)));
  const maxCopDelta = Math.max(0, Math.abs(i.maxCopDelta ?? 0.02));
  let best: SagittalSearchOutput | null = null;
  let candidates = 0;
  const midL = 0.5 * (l.copMin + l.copMax);
  const midR = 0.5 * (r.copMin + r.copMax);
  for (let a = 0; a <= fzSteps; a++) {
    const ratio = l.active && r.active ? a / fzSteps : l.active ? 1 : 0;
    const fzL = total * ratio;
    const fzR = total - fzL;
    if (!l.active && fzL > 1e-6) continue;
    if (!r.active && fzR > 1e-6) continue;
    if (fzL < l.fzMin - 1e-6 || fzL > l.fzMax + 1e-6) continue;
    if (fzR < r.fzMin - 1e-6 || fzR > r.fzMax + 1e-6) continue;
    if (Number.isFinite(i.refFzL) && Math.abs(fzL - i.refFzL!) > maxFzFrac * Math.max(1, total)) continue;
    for (let b = 0; b <= copSteps; b++) {
      const frac = b / copSteps;
      const copL = l.copMin + frac * (l.copMax - l.copMin);
      const copR = r.copMin + frac * (r.copMax - r.copMin);
      if (Number.isFinite(i.refCopL) && Math.abs(copL - i.refCopL!) > maxCopDelta) continue;
      if (Number.isFinite(i.refCopR) && Math.abs(copR - i.refCopR!) > maxCopDelta) continue;
      const netCop = total > 1e-6 ? (copL * fzL + copR * fzR) / total : i.netCopX;
      const netErr = Math.abs(netCop - i.netCopX);
      if (netErr > tol) continue;
      const tzL = (copL - l.footX) * fzL;
      const tzR = (copR - r.footX) * fzR;
      const fxL = clamp(i.fxTotal * (total > 1e-6 ? fzL / total : 0.5), l.fxMin, l.fxMax);
      const fxR = clamp(i.fxTotal * (total > 1e-6 ? fzR / total : 0.5), r.fxMin, r.fxMax);
      if (fzL > 1e-6 && Math.abs(copL - l.footX) > Math.abs(l.copMax - l.copMin) + 1e-9) continue;
      if (fzR > 1e-6 && Math.abs(copR - r.footX) > Math.abs(r.copMax - r.copMin) + 1e-9) continue;
      if (Math.abs(fxL) > l.mu * fzL + 1e-6 || Math.abs(fxR) > r.mu * fzR + 1e-6) continue;
      const cost = Math.abs(copL - midL) + Math.abs(copR - midR)
        + Math.abs(fzL - fzR) / Math.max(1, total)
        + 4 * netErr;
      candidates++;
      const out: SagittalSearchOutput = {
        feet: [
          { side: 'l', active: l.active, footX: l.footX, fx: fxL, fy: fzL, tz: tzL, cop: copL },
          { side: 'r', active: r.active, footX: r.footX, fx: fxR, fy: fzR, tz: tzR, cop: copR },
        ],
        feasible: true,
        cost,
        reason: 'ok',
        candidates,
      };
      if (!best || cost < best.cost) best = out;
    }
  }
  if (!best) {
    return {
      feet: [
        { side: 'l', active: l.active, footX: l.footX, fx: 0, fy: 0, tz: 0, cop: midL },
        { side: 'r', active: r.active, footX: r.footX, fx: 0, fy: 0, tz: 0, cop: midR },
      ],
      feasible: false, cost: Infinity, reason: 'no-feasible', candidates,
    };
  }
  return best;
}
