import type { World } from '../world';
import { buildLegJacobian6 } from './contact6d';

export interface Stage2ProjectionInput {
  w: World;
  side: 'l' | 'r';
  footX: number;
  footY: number;
  footZ: number;
  tauHip: number;
  tauKnee: number;
  tauAnkle: number;
  fz: number;
  halfX: number;
}

export interface Stage2ProjectionOutput {
  tauHip: number;
  tauKnee: number;
  tauAnkle: number;
  scale: number;
  deltaW: number[];
}

function solve6(A: number[][], b: number[]): number[] | null {
  const n = 6;
  const a = A.map((row, r) => [...row, b[r]!]);
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[p]![col]!)) p = r;
    if (Math.abs(a[p]![col]!) < 1e-10) return null;
    if (p !== col) { const t = a[col]!; a[col] = a[p]!; a[p] = t; }
    const d = a[col]![col]!;
    for (let c = col; c <= n; c++) a[col]![c]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r]![col]!;
      if (Math.abs(f) < 1e-14) continue;
      for (let c = col; c <= n; c++) a[r]![c]! -= f * a[col]![c]!;
    }
  }
  return a.map((row) => row[n]!);
}

export function projectStage2Torque(i: Stage2ProjectionInput): Stage2ProjectionOutput {
  const jac = buildLegJacobian6(i.w, i.side, i.footX, i.footY, i.footZ);
  const n = jac.dofs.length;
  const tau = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) {
    const name = jac.names[k] ?? '';
    if (name === `hip_${i.side}/2`) tau[k] = i.tauHip;
    else if (name === `knee_${i.side}/2`) tau[k] = i.tauKnee;
    else if (name === `foot_${i.side}/2`) tau[k] = i.tauAnkle;
  }
  const A = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
  const b = new Array<number>(6).fill(0);
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      let s = 0;
      for (let k = 0; k < n; k++) s += jac.J[r]![k]! * jac.J[c]![k]!;
      A[r]![c] = s + (r === c ? 1e-6 : 0);
    }
    let s = 0;
    for (let k = 0; k < n; k++) s += jac.J[r]![k]! * tau[k]!;
    b[r] = s;
  }
  const dW = solve6(A, b) ?? [0, 0, 0, 0, 0, 0];
  const fz = Math.max(1, i.fz);
  const lateral = Math.hypot(dW[0]!, dW[2]!);
  const normal = Math.abs(dW[1]!);
  const moment = Math.hypot(dW[3]!, dW[4]!);
  const lateralMax = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE2_DW_LAT ?? 0.05)) * fz;
  const normalMax = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE2_DW_N ?? 0.1)) * fz;
  const momentMax = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE2_DW_M ?? 0.15)) * fz * Math.abs(i.halfX);
  const scale = Math.min(1, lateralMax / Math.max(1e-6, lateral), normalMax / Math.max(1e-6, normal), momentMax / Math.max(1e-6, moment));
  return {
    tauHip: i.tauHip * scale,
    tauKnee: i.tauKnee * scale,
    tauAnkle: i.tauAnkle * scale,
    scale,
    deltaW: dW,
  };
}
