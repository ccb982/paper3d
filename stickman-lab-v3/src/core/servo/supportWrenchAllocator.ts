export interface DoubleSupportFoot {
  side: 'l' | 'r';
  active: boolean;
  x: number;
  fzMin: number;
  fzMax: number;
  weight: number;
}

export interface DoubleSupportAllocation {
  fz: [number, number];
  feasible: boolean;
  netCopX: number;
  reason: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function allocateDoubleSupportFz(
  totalFz: number,
  netCopX: number,
  feet: [DoubleSupportFoot, DoubleSupportFoot],
  lambda = 1e-6,
): DoubleSupportAllocation {
  const total = Math.max(0, Number.isFinite(totalFz) ? totalFz : 0);
  const l = feet[0];
  const r = feet[1];
  if (!l.active && !r.active) {
    return { fz: [0, 0], feasible: total <= 1e-6, netCopX, reason: 'no-contact' };
  }
  if (l.active && !r.active) {
    const f = clamp(total, Math.max(0, l.fzMin), Math.max(0, l.fzMax));
    return { fz: [f, 0], feasible: Math.abs(f - total) < 1e-6, netCopX, reason: 'left-only' };
  }
  if (!l.active && r.active) {
    const f = clamp(total, Math.max(0, r.fzMin), Math.max(0, r.fzMax));
    return { fz: [0, f], feasible: Math.abs(f - total) < 1e-6, netCopX, reason: 'right-only' };
  }
  const x0 = Number.isFinite(l.x) ? l.x : 0;
  const x1 = Number.isFinite(r.x) ? r.x : 0;
  const span = x1 - x0;
  const loCop = Math.min(x0, x1);
  const hiCop = Math.max(x0, x1);
  const cop = Number.isFinite(netCopX) ? clamp(netCopX, loCop, hiCop) : 0.5 * (x0 + x1);
  let f0 = 0;
  let f1 = 0;
  if (Math.abs(span) < 1e-9) {
    const w0 = Math.max(1e-6, Math.abs(l.weight));
    const w1 = Math.max(1e-6, Math.abs(r.weight));
    f0 = total * w0 / (w0 + w1);
    f1 = total - f0;
  } else {
    const w0 = Math.max(1e-6, Math.abs(l.weight));
    const w1 = Math.max(1e-6, Math.abs(r.weight));
    const a0 = 1 / w0;
    const a1 = 1 / w1;
    const g00 = a0 + a1;
    const g01 = a0 * x0 + a1 * x1;
    const g11 = a0 * x0 * x0 + a1 * x1 * x1;
    const det = g00 * g11 - g01 * g01;
    const y0 = total;
    const y1 = total * cop;
    let s0 = 0;
    let s1 = 0;
    if (Math.abs(det) > 1e-12) {
      s0 = (g11 * y0 - g01 * y1) / det;
      s1 = (-g01 * y0 + g00 * y1) / det;
    } else {
      s0 = y0 * 0.5;
      s1 = y1 * 0.5;
    }
    f0 = a0 * s0 + a0 * x0 * s1;
    f1 = a1 * s0 + a1 * x1 * s1;
  }
  const lo0 = Math.max(0, l.fzMin);
  const hi0 = Math.max(lo0, l.fzMax);
  const lo1 = Math.max(0, r.fzMin);
  const hi1 = Math.max(lo1, r.fzMax);
  let feasible = true;
  f0 = clamp(f0, lo0, hi0);
  f1 = total - f0;
  if (f1 < lo1 || f1 > hi1) {
    feasible = false;
    f1 = clamp(f1, lo1, hi1);
    f0 = clamp(total - f1, lo0, hi0);
  }
  return { fz: [f0, f1], feasible, netCopX: cop, reason: feasible ? 'ok' : 'limit' };
}
