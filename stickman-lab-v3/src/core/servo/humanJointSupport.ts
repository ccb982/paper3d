import type { World } from '../world';
import { buildLegJacobian6 } from './contact6d';

export interface HumanJointSupportInput {
  w: World;
  side: 'l' | 'r';
  foot: { x: number; y: number; z: number };
  mass: number;
  hipAngle: number;
  fzTarget: number;
  copX: number;
  copMin: number;
  copMax: number;
  depthTop?: number;
  depthBottom?: number;
  blend?: number;
  wHuman?: number;
  wContact?: number;
}

export interface HumanJointSupportOutput {
  tau: [number, number, number];
  wrench: [number, number, number];
  feasible: boolean;
  depth: number;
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

export function solveHumanJointSupport(i: HumanJointSupportInput): HumanJointSupportOutput {
  const jac = buildLegJacobian6(i.w, i.side, i.foot.x, i.foot.y, i.foot.z);
  const names = [`hip_${i.side}/2`, `knee_${i.side}/2`, `foot_${i.side}/2`];
  const cols = names.map((n) => jac.names.indexOf(n));
  if (cols.some((c) => c < 0)) return { tau: [0, 0, 0], wrench: [0, 0, 0], feasible: false, depth: 0, reason: 'jac' };
  const sign = [-1, -1, 1];
  const J = [
    [0, 1, 2].map((k) => sign[k]! * jac.J[0]![cols[k]!]!),
    [0, 1, 2].map((k) => sign[k]! * jac.J[1]![cols[k]!]!),
    [0, 1, 2].map((k) => sign[k]! * jac.J[5]![cols[k]!]!),
  ];
  const JT = [
    [J[0]![0]!, J[1]![0]!, J[2]![0]!],
    [J[0]![1]!, J[1]![1]!, J[2]![1]!],
    [J[0]![2]!, J[1]![2]!, J[2]![2]!],
  ];
  const Ji = inv3(JT);
  if (!Ji) return { tau: [0, 0, 0], wrench: [0, 0, 0], feasible: false, depth: 0, reason: 'singular' };
  const top = Math.abs(i.depthTop ?? 1.65);
  const bottom = Math.abs(i.depthBottom ?? 2.05);
  const depth = clamp((Math.abs(i.hipAngle) - top) / Math.max(1e-6, bottom - top), 0, 1);
  const s = depth * depth;
  const tauH: [number, number, number] = [
    -0.77 * i.mass * s,
    0.85 * i.mass * s,
    0.20 * i.mass * s,
  ];
  const raw = [
    Ji[0]![0]! * tauH[0] + Ji[1]![0]! * tauH[1] + Ji[2]![0]! * tauH[2],
    Ji[0]![1]! * tauH[0] + Ji[1]![1]! * tauH[1] + Ji[2]![1]! * tauH[2],
    Ji[0]![2]! * tauH[0] + Ji[1]![2]! * tauH[1] + Ji[2]![2]! * tauH[2],
  ];
  const w0 = [0, i.fzTarget, (i.copX - i.foot.x) * i.fzTarget];
  const wh = Math.max(0, i.wHuman ?? 0.2);
  const wc = Math.max(1e-6, i.wContact ?? 1);
  const G = [
    [wh * (J[0]![0]! * J[0]![0]! + J[0]![1]! * J[0]![1]! + J[0]![2]! * J[0]![2]!) + wc, wh * (J[0]![0]! * J[1]![0]! + J[0]![1]! * J[1]![1]! + J[0]![2]! * J[1]![2]!), wh * (J[0]![0]! * J[2]![0]! + J[0]![1]! * J[2]![1]! + J[0]![2]! * J[2]![2]!)],
    [wh * (J[1]![0]! * J[0]![0]! + J[1]![1]! * J[0]![1]! + J[1]![2]! * J[0]![2]!), wh * (J[1]![0]! * J[1]![0]! + J[1]![1]! * J[1]![1]! + J[1]![2]! * J[1]![2]!) + wc, wh * (J[1]![0]! * J[2]![0]! + J[1]![1]! * J[2]![1]! + J[1]![2]! * J[2]![2]!)],
    [wh * (J[2]![0]! * J[0]![0]! + J[2]![1]! * J[0]![1]! + J[2]![2]! * J[0]![2]!), wh * (J[2]![0]! * J[1]![0]! + J[2]![1]! * J[1]![1]! + J[2]![2]! * J[1]![2]!), wh * (J[2]![0]! * J[2]![0]! + J[2]![1]! * J[2]![1]! + J[2]![2]! * J[2]![2]!) + wc],
  ];
  const rhs = [
    wh * (J[0]![0]! * tauH[0] + J[0]![1]! * tauH[1] + J[0]![2]! * tauH[2]) + wc * w0[0]!,
    wh * (J[1]![0]! * tauH[0] + J[1]![1]! * tauH[1] + J[1]![2]! * tauH[2]) + wc * w0[1]!,
    wh * (J[2]![0]! * tauH[0] + J[2]![1]! * tauH[1] + J[2]![2]! * tauH[2]) + wc * w0[2]!,
  ];
  const Gi = inv3(G);
  const W = Gi ? [
    Gi[0]![0]! * rhs[0] + Gi[0]![1]! * rhs[1] + Gi[0]![2]! * rhs[2],
    Gi[1]![0]! * rhs[0] + Gi[1]![1]! * rhs[1] + Gi[1]![2]! * rhs[2],
    Gi[2]![0]! * rhs[0] + Gi[2]![1]! * rhs[1] + Gi[2]![2]! * rhs[2],
  ] : raw;
  let feasible = true;
  let reason = 'ok';
  if (W[1]! < 1) { W[1] = Math.max(1, i.fzTarget); feasible = false; reason = 'fy'; }
  const cop = W[1]! > 1e-6 ? i.foot.x + W[2]! / W[1]! : i.copX;
  const copC = clamp(cop, i.copMin, i.copMax);
  if (Math.abs(copC - cop) > 1e-6) { W[2] = (copC - i.foot.x) * W[1]!; feasible = false; reason = 'cop'; }
  const fx = W[0]!;
  const friction = 0.7 * Math.abs(W[1]!);
  if (Math.abs(fx) > friction) { W[0] = clamp(fx, -friction, friction); feasible = false; reason = 'fx'; }
  const tau: [number, number, number] = [
    J[0]![0]! * W[0]! + J[1]![0]! * W[1]! + J[2]![0]! * W[2]!,
    J[0]![1]! * W[0]! + J[1]![1]! * W[1]! + J[2]![1]! * W[2]!,
    J[0]![2]! * W[0]! + J[1]![2]! * W[1]! + J[2]![2]! * W[2]!,
  ];
  return { tau, wrench: [W[0]!, W[1]!, W[2]!], feasible, depth, reason };
}
