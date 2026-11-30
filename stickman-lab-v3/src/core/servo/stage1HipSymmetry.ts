import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function applyHipSymmetry(w: World, frame: FrameCommand): void {
  if (num('SQC_HIP_SYMMETRY', 1) === 0) return;
  const l = w.body.dofByName('hip_l', 2);
  const r = w.body.dofByName('hip_r', 2);
  if (l < 0 || r < 0) return;
  const tl = frame.joints[l]!.tau;
  const tr = frame.joints[r]!.tau;
  const common = 0.5 * (tl + tr);
  const diff = 0.5 * (tl - tr);
  const maxDiff = Math.abs(num('SQC_HIP_SYMMETRY_DIFF', 5));
  const d = clamp(diff, -maxDiff, maxDiff);
  frame.joints[l]!.tau = common + d;
  frame.joints[r]!.tau = common - d;
  (globalThis as { __SQC_HIP_SYMMETRY?: unknown }).__SQC_HIP_SYMMETRY = { tl: +tl.toFixed(2), tr: +tr.toFixed(2), outL: +(common+d).toFixed(2), outR: +(common-d).toFixed(2) };
}
