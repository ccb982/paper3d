import type { SupportFeasibleSet } from './supportFeasibleSet';
import { allocateDoubleSupportFz } from './supportWrenchAllocator';

export interface Support6dInput {
  feasible: SupportFeasibleSet;
  totalFz: number;
  netCopX: number;
  fxTotal: number;
  copL: number;
  copR: number;
}

export interface Support6dOutput {
  fz: [number, number];
  fx: [number, number];
  cop: [number, number];
  wrenches: number[][];
  feasible: boolean;
  reason: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function solveSupport6d(i: Support6dInput): Support6dOutput {
  const [l, r] = i.feasible.feet;
  const alloc = allocateDoubleSupportFz(i.totalFz, i.netCopX, [
    { side: 'l', active: l.active, x: l.footX, fzMin: l.fzMin, fzMax: l.fzMax, weight: 1 },
    { side: 'r', active: r.active, x: r.footX, fzMin: r.fzMin, fzMax: r.fzMax, weight: 1 },
  ]);
  const fz: [number, number] = alloc.fz;
  const total = Math.max(1e-6, fz[0] + fz[1]);
  const share = fz[0] / total;
  const fx: [number, number] = [
    clamp(i.fxTotal * share, l.fxMin, l.fxMax),
    clamp(i.fxTotal * (1 - share), r.fxMin, r.fxMax),
  ];
  const cop: [number, number] = [
    clamp(i.copL, l.copMinX, l.copMaxX),
    clamp(i.copR, r.copMinX, r.copMaxX),
  ];
  const wrenches = [
    [fx[0], fz[0], 0, 0, 0, (cop[0] - l.footX) * fz[0]],
    [fx[1], fz[1], 0, 0, 0, (cop[1] - r.footX) * fz[1]],
  ];
  const feasible = alloc.feasible && fz[0] >= 0 && fz[1] >= 0;
  return { fz, fx, cop, wrenches, feasible, reason: feasible ? 'ok' : alloc.reason };
}
