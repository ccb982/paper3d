import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function applyStage2BilateralHip(w: World, frame: FrameCommand): void {
  if (num('SQC_S2_BILATERAL', 1) === 0) return;
  const st = (globalThis as {
    __SQC_STAGE2_STATE?: {
      l?: { hip?: { qd?: number } };
      r?: { hip?: { qd?: number } };
      xcomZ?: number;
      copZ?: number;
    };
  }).__SQC_STAGE2_STATE;
  if (!st?.l?.hip || !st?.r?.hip) return;
  const l = w.body.dofByName('hip_l', 2);
  const r = w.body.dofByName('hip_r', 2);
  if (l < 0 || r < 0) return;
  const kpLat = Math.abs(num('SQC_S2_BILAT_KP_LAT', 120));
  const kdDiff = Math.abs(num('SQC_S2_BILAT_KD_DIFF', 18));
  const cap = Math.abs(num('SQC_S2_BILAT_CAP', 15));
  const sign = Math.sign(num('SQC_S2_BILAT_SIGN', 1)) || 1;
  const lat = (st.xcomZ ?? 0) - (st.copZ ?? 0);
  const dq = (st.l.hip.qd ?? 0) - (st.r.hip.qd ?? 0);
  const diff = clamp(-sign * kpLat * lat - kdDiff * dq, -cap, cap);
  frame.joints[l]!.driveTau += diff;
  frame.joints[r]!.driveTau -= diff;
  (globalThis as { __SQC_BILATERAL_HIP?: unknown }).__SQC_BILATERAL_HIP = {
    lat: +lat.toFixed(4), dq: +dq.toFixed(3), diff: +diff.toFixed(2),
  };
}
