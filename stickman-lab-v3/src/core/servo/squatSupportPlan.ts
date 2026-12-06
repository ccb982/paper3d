import type { Stage0State } from './pipelineTypes';

export interface SquatSupportPlan {
  fx: number;
  fy: number;
  mz: number;
  copX: number;
  ax: number;
  depth: number;
  phase: 'descent' | 'ascent' | 'hold';
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildSquatSupportPlan(
  st: Stage0State,
  mass: number,
  hipAngle: number,
  hipVel = 0,
): SquatSupportPlan {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const kp = Math.abs(Number(env.SQC_STAGE1_P0_KP ?? 12));
  const kd = Math.abs(Number(env.SQC_STAGE1_P0_KD ?? 3));
  const cap = Math.abs(Number(env.SQC_STAGE1_P0_ACC_CAP ?? 3));
  const top = Math.abs(Number(env.SQC_STAGE1_P0_TOP ?? 1.65));
  const bottom = Math.abs(Number(env.SQC_STAGE1_P0_BOTTOM ?? 2.05));
  const depth = clamp((Math.abs(hipAngle) - top) / Math.max(1e-6, bottom - top), 0, 1);
  const ax = clamp(-kp * st.comX - kd * st.comVX, -cap, cap);
  const fy = Math.max(1, mass * 9.81);
  const fx = mass * ax;
  const feet = st.feet.filter((f) => f.contact);
  const mid = feet.length > 0
    ? feet.reduce((s, f) => s + 0.5 * (f.supportMinX + f.supportMaxX), 0) / feet.length
    : st.comX;
  const phase: SquatSupportPlan['phase'] = Math.abs(hipVel) < 0.04 ? 'hold' : hipVel > 0 ? 'descent' : 'ascent';
  const phaseCop = Math.abs(Number(env.SQC_STAGE1_P0_PHASE_COP ?? 0));
  const copX = mid + (phase === 'descent' ? -phaseCop : phase === 'ascent' ? phaseCop : 0);
  return {
    fx, fy, mz: copX * fy, copX, ax, depth, phase,
  };
}
