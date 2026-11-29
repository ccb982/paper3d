import type { World } from '../world';
import { buildLegJacobian6 } from './contact6d';

export interface Stage2ProjectionInput {
  w: World;
  side: 'l' | 'r';
  footX: number;
  footY: number;
  footZ: number;
  halfX: number;
  halfZ: number;
  copX: number;
  copZ: number;
  tauHip: number;
  tauKnee: number;
  tauAnkle: number;
  fz: number;
}

export interface Stage2ProjectionOutput {
  tauHip: number;
  tauKnee: number;
  tauAnkle: number;
  scale: number;
  deltaW: number[];
  dCopX: number;
  dCopZ: number;
  dFz: number;
  dYaw: number;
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

function num(k: string, d: number): number {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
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
  const dCopX = dW[5]! / fz;
  const dCopZ = -dW[3]! / fz;
  const dFz = dW[1]!;
  const dYaw = dW[4]!;
  const lateral = Math.hypot(dW[0]!, dW[2]!);
  const reserveX = Math.max(0, Math.abs(i.halfX) * num('SQC_STAGE2_COP_X_FRAC', 0.7) - Math.abs(i.copX - i.footX));
  const reserveZ = Math.max(0, Math.abs(i.halfZ) * num('SQC_STAGE2_COP_Z_FRAC', 0.7) - Math.abs(i.copZ - i.footZ));
  const maxCopX = Math.max(0.001, reserveX);
  const maxCopZ = Math.max(0.001, reserveZ);
  const maxFz = Math.max(1, Math.abs(num('SQC_STAGE2_FZ_FRAC', 0.1)) * fz);
  const maxYaw = Math.max(0.001, Math.abs(num('SQC_STAGE2_YAW_FRAC', 0.2)) * fz * Math.max(0.01, i.halfX));
  const maxLat = Math.max(0.001, Math.abs(num('SQC_STAGE2_LAT_FRAC', 0.1)) * fz);
  const scale = Math.min(
    1,
    maxCopX / Math.max(1e-9, Math.abs(dCopX)),
    maxCopZ / Math.max(1e-9, Math.abs(dCopZ)),
    maxFz / Math.max(1e-9, Math.abs(dFz)),
    maxYaw / Math.max(1e-9, Math.abs(dYaw)),
    maxLat / Math.max(1e-9, lateral),
  );
  return {
    tauHip: i.tauHip * scale,
    tauKnee: i.tauKnee * scale,
    tauAnkle: i.tauAnkle * scale,
    scale, deltaW: dW, dCopX, dCopZ, dFz, dYaw,
  };
}
