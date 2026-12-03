import type { Stage0FootState } from './pipelineTypes';

export interface ShankHoldOutput {
  active: boolean;
  hip: number;
  knee: number;
  scale: number;
  saturated: boolean;
  requestShank: boolean;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** Joint-space shank hold, budgeted by the remaining CWC/contact margin. */
export function shankHoldTask(
  f: Stage0FootState,
  pitchRate: number,
  hipCap: number,
  kneeCap: number,
): ShankHoldOutput {
  if (num('SQC_SHANK_HOLD', 0) === 0 || !f.contact || !f.shankRefReady) {
    return { active: false, hip: 0, knee: 0, scale: 0, saturated: false, requestShank: false };
  }
  if (Math.abs(f.shankPitchError) < Math.abs(num('SQC_SHANK_HOLD_ERR', 0.02))) {
    return { active: false, hip: 0, knee: 0, scale: 0, saturated: false, requestShank: false };
  }
  const kp = Math.abs(num('SQC_SHANK_HOLD_KP', 40));
  const kd = Math.abs(num('SQC_SHANK_HOLD_KD', 2));
  const hipK = num('SQC_SHANK_HOLD_HIP_K', 1);
  const kneeK = num('SQC_SHANK_HOLD_KNEE_K', -1);
  const cwcNeed = Math.max(1e-6, Math.abs(num('SQC_SHANK_HOLD_CWC', 0.3)));
  const budget = Math.max(0, Math.min(1, f.cwcMargin / cwcNeed)) * Math.max(0, Math.min(1, f.contactConfidence));
  const raw = kp * f.shankPitchError - kd * pitchRate;
  const hipRaw = hipK * raw * budget;
  const kneeRaw = kneeK * raw * budget;
  const hip = Math.max(-Math.abs(hipCap), Math.min(Math.abs(hipCap), hipRaw));
  const knee = Math.max(-Math.abs(kneeCap), Math.min(Math.abs(kneeCap), kneeRaw));
  const saturated = Math.abs(hipRaw - hip) > 1e-6 || Math.abs(kneeRaw - knee) > 1e-6;
  return {
    active: true,
    hip,
    knee,
    scale: budget,
    saturated,
    requestShank: budget < Math.abs(num('SQC_SHANK_HOLD_MIN_BUDGET', 0.2)) || saturated,
  };
}
