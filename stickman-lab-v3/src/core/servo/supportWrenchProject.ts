export interface ProjectFoot {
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

export interface ProjectInput {
  feet: [ProjectFoot, ProjectFoot];
  fx: number;
  fy: number;
  mz: number;
  iterations?: number;
}

export interface ProjectOutput {
  feet: [ProjectFoot, ProjectFoot];
  feasible: boolean;
  residual: [number, number, number];
  iterations: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function projectSupportWrench(i: ProjectInput): ProjectOutput {
  const l = { ...i.feet[0] };
  const r = { ...i.feet[1] };
  const iters = Math.max(1, Math.min(8, Math.round(i.iterations ?? 4)));
  let residual: [number, number, number] = [0, 0, 0];
  const A = [
    [1, 0, 0, 1, 0, 0],
    [0, 1, 0, 0, 1, 0],
    [0, l.footX, 1, 0, r.footX, 1],
  ];
  const G = Array.from({ length: 3 }, () => new Array<number>(3).fill(0));
  for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let k = 0; k < 6; k++) s += A[a]![k]! * A[c]![k]!;
    G[a]![c] = s + (a === c ? 1e-8 : 0);
  }
  const inv3 = (m: number[][]): number[][] | null => {
    const a = m[0]![0]!, b = m[0]![1]!, c = m[0]![2]!;
    const d = m[1]![0]!, e = m[1]![1]!, f = m[1]![2]!;
    const g = m[2]![0]!, h = m[2]![1]!, k = m[2]![2]!;
    const A0 = e * k - f * h, B0 = -(d * k - f * g), C0 = d * h - e * g;
    const det = a * A0 + b * B0 + c * C0;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
    return [
      [A0 / det, -(b * k - c * h) / det, (b * f - c * e) / det],
      [B0 / det, (a * k - c * g) / det, -(a * f - c * d) / det],
      [C0 / det, -(a * h - b * g) / det, (a * e - b * d) / det],
    ];
  };
  const Gi = inv3(G);
  if (!Gi) return { feet: [l, r], feasible: false, residual, iterations: 0 };
  for (let it = 0; it < iters; it++) {
    const now = [
      l.fx + r.fx,
      l.fy + r.fy,
      l.tz + l.footX * l.fy + r.tz + r.footX * r.fy,
    ];
    const d = [i.fx - now[0]!, i.fy - now[1]!, i.mz - now[2]!];
    const y = [0, 1, 2].map((a) => Gi[a]![0]! * d[0]! + Gi[a]![1]! * d[1]! + Gi[a]![2]! * d[2]!);
    const corr = new Array<number>(6).fill(0);
    for (let k = 0; k < 6; k++) corr[k] = A[0]![k]! * y[0]! + A[1]![k]! * y[1]! + A[2]![k]! * y[2]!;
    l.fx += corr[0]!; l.fy += corr[1]!; l.tz += corr[2]!;
    r.fx += corr[3]!; r.fy += corr[4]!; r.tz += corr[5]!;
    for (const f of [l, r]) {
      if (!f.active) { f.fx = 0; f.fy = 0; f.tz = 0; continue; }
      f.fy = Math.max(0, f.fy);
      const cop = f.footX + (f.fy > 1e-6 ? f.tz / f.fy : 0);
      const copC = clamp(cop, f.copMin, f.copMax);
      f.tz = (copC - f.footX) * f.fy;
      const fxLim = Math.abs(f.mu) * f.fy;
      f.fx = clamp(f.fx, -fxLim, fxLim);
    }
  }
  const now = [
    l.fx + r.fx,
    l.fy + r.fy,
    l.tz + l.footX * l.fy + r.tz + r.footX * r.fy,
  ];
  residual = [i.fx - now[0]!, i.fy - now[1]!, i.mz - now[2]!];
  const feasible = l.fy >= 0 && r.fy >= 0 && Math.hypot(residual[0]!, residual[1]!, residual[2]!) < 30;
  return { feet: [l, r], feasible, residual, iterations: iters };
}


export function rateLimitProject(
  prev: [ProjectFoot, ProjectFoot],
  next: [ProjectFoot, ProjectFoot],
  dt: number,
  fzRate: number,
  fxRate: number,
  copRate: number,
): [ProjectFoot, ProjectFoot] {
  const stepFz = Math.max(1, fzRate) * dt;
  const stepFx = Math.max(1, fxRate) * dt;
  const stepCop = Math.max(1e-4, copRate) * dt;
  const one = (p: ProjectFoot, n: ProjectFoot): ProjectFoot => {
    const fy = p.fy + Math.max(-stepFz, Math.min(stepFz, n.fy - p.fy));
    const fx = p.fx + Math.max(-stepFx, Math.min(stepFx, n.fx - p.fx));
    const copP = p.footX + (p.fy > 1e-6 ? p.tz / p.fy : 0);
    const copN = n.footX + (n.fy > 1e-6 ? n.tz / n.fy : 0);
    const cop = copP + Math.max(-stepCop, Math.min(stepCop, copN - copP));
    return { ...n, fy, fx, tz: (cop - n.footX) * fy };
  };
  return [one(prev[0], next[0]), one(prev[1], next[1])];
}
