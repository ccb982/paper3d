import type { World } from '../world';
import { buildLegJacobian6 } from './contact6d';

export interface SupportCandidateInput {
  w: World;
  side: 'l' | 'r';
  foot: { x: number; y: number; z: number };
  qBias: [number, number];
  kp: [number, number];
  fz: number;
  copX: number;
  copMin: number;
  copMax: number;
  lambda?: number;
}

export interface SupportCandidateOutput {
  copX: number;
  deltaCop: number;
  supportScale: number;
  tauHip: number;
  tauKnee: number;
  feasible: boolean;
  reason: string;
}

function inv2(m: number[][]): number[][] | null {
  const det = m[0]![0]! * m[1]![1]! - m[0]![1]! * m[1]![0]!;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [
    [m[1]![1]! / det, -m[0]![1]! / det],
    [-m[1]![0]! / det, m[0]![0]! / det],
  ];
}

export function evaluateSupportCandidate(i: SupportCandidateInput): SupportCandidateOutput {
  const jac = buildLegJacobian6(i.w, i.side, i.foot.x, i.foot.y, i.foot.z);
  const names = [`hip_${i.side}/2`, `knee_${i.side}/2`, `foot_${i.side}/2`];
  const cols = names.map((n) => jac.names.indexOf(n));
  const empty = { copX: i.copX, deltaCop: 0, supportScale: 0, tauHip: 0, tauKnee: 0 };
  if (cols.some((c) => c < 0)) return { ...empty, feasible: false, reason: 'jac' };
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
  if (!Gi) return { ...empty, feasible: false, reason: 'singular' };
  const tau = [i.kp[0] * i.qBias[0], i.kp[1] * i.qBias[1], 0];
  const a = [J2[0]![0]! * tau[0]! + J2[0]![1]! * tau[1]!, J2[1]![0]! * tau[0]! + J2[1]![1]! * tau[1]!];
  const w0 = Gi[0]![0]! * a[0]! + Gi[0]![1]! * a[1]!;
  const w1 = Gi[1]![0]! * a[0]! + Gi[1]![1]! * a[1]!;
  const fz = Math.max(1, Math.abs(i.fz));
  const deltaCop = w1 / fz;
  const copX = i.copX + deltaCop;
  const margin = Math.min(copX - i.copMin, i.copMax - copX);
  const req = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_FEASIBLE_COP_REQ ?? 0.01));
  const supportScale = req > 1e-9 ? Math.max(0, Math.min(1, margin / req)) : 1;
  const tauHip = tau[0]!;
  const tauKnee = tau[1]!;
  const hipCap = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_HUMAN_HIP_TAU_MAX ?? 800));
  const kneeCap = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_HUMAN_KNEE_TAU_MAX ?? 450));
  const sat = Math.abs(tauHip) > hipCap || Math.abs(tauKnee) > kneeCap;
  const feasible = margin > 0 && !sat;
  return { copX, deltaCop, supportScale, tauHip, tauKnee, feasible, reason: feasible ? 'ok' : sat ? 'tau' : 'cop' };
}
