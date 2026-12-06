export interface SagittalFootRef {
  side: 'l' | 'r';
  active: boolean;
  footX: number;
  fx: number;
  fy: number;
  tz: number;
  copMin: number;
  copMax: number;
  mu: number;
}

export interface SagittalInput {
  feet: [SagittalFootRef, SagittalFootRef];
  fxTotal: number;
  fyTotal: number;
  tzTotal: number;
}

export interface SagittalOutput {
  feet: [SagittalFootRef, SagittalFootRef];
  feasible: boolean;
  residual: [number, number, number];
  reason: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function inv3(m: number[][]): number[][] | null {
  const a = m[0]![0]!, b = m[0]![1]!, c = m[0]![2]!;
  const d = m[1]![0]!, e = m[1]![1]!, f = m[1]![2]!;
  const g = m[2]![0]!, h = m[2]![1]!, i = m[2]![2]!;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const D = -(b * i - c * h), E = a * i - c * g, F = -(a * h - b * g);
  const G = b * f - c * e, H = -(a * f - c * d), I = a * e - b * d;
  return [
    [A / det, D / det, G / det],
    [B / det, E / det, H / det],
    [C / det, F / det, I / det],
  ];
}

export function solveSagittalWrench(i: SagittalInput): SagittalOutput {
  const l = i.feet[0];
  const r = i.feet[1];
  const x: number[] = [l.fx, l.fy, l.tz, r.fx, r.fy, r.tz];
  const A = [
    [1, 0, 0, 1, 0, 0],
    [0, 1, 0, 0, 1, 0],
    [0, l.footX, 1, 0, r.footX, 1],
  ];
  const b = [i.fxTotal, i.fyTotal, i.tzTotal];
  const AW = [
    A[0]!.reduce((s, a, k) => s + a * x[k]!, 0),
    A[1]!.reduce((s, a, k) => s + a * x[k]!, 0),
    A[2]!.reduce((s, a, k) => s + a * x[k]!, 0),
  ];
  const delta = [b[0]! - AW[0]!, b[1]! - AW[1]!, b[2]! - AW[2]!];
  const G = Array.from({ length: 3 }, () => new Array<number>(3).fill(0));
  for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let k = 0; k < 6; k++) s += A[a]![k]! * A[c]![k]!;
    G[a]![c] = s + (a === c ? 1e-8 : 0);
  }
  const Gi = inv3(G);
  if (!Gi) return { feet: i.feet, feasible: false, residual: delta as [number, number, number], reason: 'singular' };
  const y = [0, 1, 2].map((a) => Gi[a]![0]! * delta[0]! + Gi[a]![1]! * delta[1]! + Gi[a]![2]! * delta[2]!);
  const corr = new Array<number>(6).fill(0);
  for (let k = 0; k < 6; k++) corr[k] = A[0]![k]! * y[0]! + A[1]![k]! * y[1]! + A[2]![k]! * y[2]!;
  const out: [SagittalFootRef, SagittalFootRef] = [
    { ...l, fx: x[0]! + corr[0]!, fy: x[1]! + corr[1]!, tz: x[2]! + corr[2]! },
    { ...r, fx: x[3]! + corr[3]!, fy: x[4]! + corr[4]!, tz: x[5]! + corr[5]! },
  ];
  let feasible = true;
  for (const f of out) {
    if (!f.active) continue;
    if (f.fy < 0) { f.fy = 0; feasible = false; }
    const fxLim = Math.abs(f.mu) * f.fy;
    if (Math.abs(f.fx) > fxLim) { f.fx = clamp(f.fx, -fxLim, fxLim); feasible = false; }
    const cop = f.footX + (f.fy > 1e-6 ? f.tz / f.fy : 0);
    const copC = clamp(cop, f.copMin, f.copMax);
    if (Math.abs(copC - cop) > 1e-6) { f.tz = (copC - f.footX) * f.fy; feasible = false; }
  }
  const res: [number, number, number] = [
    b[0]! - (out[0].fx + out[1].fx),
    b[1]! - (out[0].fy + out[1].fy),
    b[2]! - (out[0].tz + out[0].footX * out[0].fy + out[1].tz + out[1].footX * out[1].fy),
  ];
  return { feet: out, feasible, residual: res, reason: feasible ? 'ok' : 'clamp' };
}


export function chooseHumanSagittalReference(
  feet: [SagittalFootRef, SagittalFootRef],
  totalFz: number,
): [SagittalFootRef, SagittalFootRef] {
  const active = feet.filter((f) => f.active).length;
  const share = active > 0 ? 1 / active : 0;
  return feet.map((f) => {
    if (!f.active) return { ...f, fx: 0, fy: 0, tz: 0 };
    const fy = Math.max(0, totalFz * share);
    const cop = 0.5 * (f.copMin + f.copMax);
    return { ...f, fx: 0, fy, tz: (cop - f.footX) * fy };
  }) as [SagittalFootRef, SagittalFootRef];
}
