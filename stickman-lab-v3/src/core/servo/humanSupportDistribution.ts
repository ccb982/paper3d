import type { World } from '../world';
import { buildLegJacobian6 } from './contact6d';

export interface HumanSupportDistributionInput {
  w: World;
  side: 'l' | 'r';
  foot: { x: number; y: number; z: number };
  tau: [number, number, number];
  hipRatio: number;
  kneeRatio: number;
  ankleRatio: number;
  blend: number;
  lambda?: number;
}

export interface HumanSupportDistributionOutput {
  tau: [number, number, number];
  target: [number, number, number];
  correction: [number, number, number];
  feasible: boolean;
}

function inv2(m: number[][]): number[][] | null {
  const det = m[0]![0]! * m[1]![1]! - m[0]![1]! * m[1]![0]!;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [
    [m[1]![1]! / det, -m[0]![1]! / det],
    [-m[1]![0]! / det, m[0]![0]! / det],
  ];
}

export function distributeHumanSupportTau(i: HumanSupportDistributionInput): HumanSupportDistributionOutput {
  const jac = buildLegJacobian6(i.w, i.side, i.foot.x, i.foot.y, i.foot.z);
  const names = [`hip_${i.side}/2`, `knee_${i.side}/2`, `foot_${i.side}/2`];
  const cols = names.map((n) => jac.names.indexOf(n));
  if (cols.some((c) => c < 0)) return { tau: i.tau, target: i.tau, correction: [0, 0, 0], feasible: false };
  const J2 = [
    cols.map((c) => jac.J[1]![c]!),
    cols.map((c) => jac.J[5]![c]!),
  ];
  const G = [
    [J2[0]![0]! * J2[0]![0]! + J2[0]![1]! * J2[0]![1]! + J2[0]![2]! * J2[0]![2]!, J2[0]![0]! * J2[1]![0]! + J2[0]![1]! * J2[1]![1]! + J2[0]![2]! * J2[1]![2]!],
    [J2[1]![0]! * J2[0]![0]! + J2[1]![1]! * J2[0]![1]! + J2[1]![2]! * J2[0]![2]!, J2[1]![0]! * J2[1]![0]! + J2[1]![1]! * J2[1]![1]! + J2[1]![2]! * J2[1]![2]!],
  ];
  const tr = 0.5 * (G[0]![0]! + G[1]![1]!);
  const lam = Math.max(1e-9, (i.lambda ?? 1e-3) * Math.max(1e-6, tr));
  G[0]![0]! += lam; G[1]![1]! += lam;
  const Gi = inv2(G);
  if (!Gi) return { tau: i.tau, target: i.tau, correction: [0, 0, 0], feasible: false };
  const r0 = Math.hypot(i.hipRatio, i.kneeRatio, i.ankleRatio);
  const t0 = Math.hypot(i.tau[0], i.tau[1], i.tau[2]);
  const scale = r0 > 1e-9 ? t0 / r0 : 0;
  const dir: [number, number, number] = [i.hipRatio * scale, i.kneeRatio * scale, i.ankleRatio * scale];
  const target: [number, number, number] = [
    i.tau[0] + (dir[0] - i.tau[0]) * i.blend,
    i.tau[1] + (dir[1] - i.tau[1]) * i.blend,
    i.tau[2] + (dir[2] - i.tau[2]) * i.blend,
  ];
  const Jt0 = [
    J2[0]![0]! * i.tau[0] + J2[0]![1]! * i.tau[1] + J2[0]![2]! * i.tau[2],
    J2[1]![0]! * i.tau[0] + J2[1]![1]! * i.tau[1] + J2[1]![2]! * i.tau[2],
  ];
  const Jtt = [
    J2[0]![0]! * target[0] + J2[0]![1]! * target[1] + J2[0]![2]! * target[2],
    J2[1]![0]! * target[0] + J2[1]![1]! * target[1] + J2[1]![2]! * target[2],
  ];
  const delta = [Jt0[0]! - Jtt[0]!, Jt0[1]! - Jtt[1]!];
  const y = [Gi[0]![0]! * delta[0]! + Gi[0]![1]! * delta[1]!, Gi[1]![0]! * delta[0]! + Gi[1]![1]! * delta[1]!];
  const correction: [number, number, number] = [
    J2[0]![0]! * y[0]! + J2[1]![0]! * y[1]!,
    J2[0]![1]! * y[0]! + J2[1]![1]! * y[1]!,
    J2[0]![2]! * y[0]! + J2[1]![2]! * y[1]!,
  ];
  const tau: [number, number, number] = [target[0] + correction[0], target[1] + correction[1], target[2] + correction[2]];
  return {
    tau,
    target,
    correction,
    feasible: tau.every((v) => Number.isFinite(v)),
  };
}
