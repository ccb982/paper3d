import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';

export type PostureState = 'hold' | 'hip' | 'knee' | 'recover';
export interface Stage2LegCmd {
  hipBias: number;
  kneeBias: number;
  hipKpScale: number;
  hipKdScale: number;
  kneeKpScale: number;
  kneeKdScale: number;
  authority: number;
}
export interface Stage2PostureCmd {
  l: Stage2LegCmd;
  r: Stage2LegCmd;
  state: PostureState;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function stage2PostureController(st: Stage2State, budget: SupportBudget | null): Stage2PostureCmd {
  const errDead = Math.abs(num('SQC_S2_POSTURE_DEAD', 0.03));
  const hipGain = Math.abs(num('SQC_S2_HIP_BIAS_GAIN', 0.10));
  const hipCap = Math.abs(num('SQC_S2_HIP_BIAS_CAP', 0.04));
  const kneeGain = Math.abs(num('SQC_S2_KNEE_BIAS_GAIN', 0.04));
  const kneeCap = Math.abs(num('SQC_S2_KNEE_BIAS_CAP', 0.02));
  const gainMax = Math.abs(num('SQC_S2_GAIN_MAX', 0.6));
  const reserve = budget ? clamp(budget.copReserve / 0.05, 0.2, 1) : 0.5;
  const make = (leg: Stage2State['l']): Stage2LegCmd => {
    const hipErr = Math.abs(leg.hip.err);
    const kneeErr = Math.abs(leg.knee.err);
    const hipVel = Math.abs(leg.hip.qd);
    const kneeVel = Math.abs(leg.knee.qd);
    const authority = clamp(Math.max(hipErr, kneeErr) / Math.max(0.01, errDead * 3), 0, 1) * reserve;
    const hipBias = clamp(-hipGain * st.trunkPitch, -hipCap, hipCap);
    const kneeBias = clamp(-kneeGain * st.trunkPitch, -kneeCap, kneeCap);
    return {
      hipBias: hipErr > errDead ? hipBias : 0,
      kneeBias: kneeErr > errDead ? kneeBias : 0,
      hipKpScale: 1 + gainMax * clamp(hipErr / 0.12 + authority, 0, 1),
      hipKdScale: 1 + gainMax * clamp(hipVel / 1.5 + authority, 0, 1),
      kneeKpScale: 1 + gainMax * clamp(kneeErr / 0.08 + authority, 0, 1),
      kneeKdScale: 1 + gainMax * clamp(kneeVel / 1.5 + authority, 0, 1),
      authority,
    };
  };
  const l = make(st.l); const r = make(st.r);
  const state: PostureState = st.poseErrMax > Math.abs(num('SQC_S2_RECOVER_ERR', 0.12))
    ? 'recover'
    : Math.abs(st.trunkPitch) > Math.abs(num('SQC_S2_HIP_TRUNK', 0.08))
      ? 'hip'
      : Math.max(Math.abs(st.l.knee.err), Math.abs(st.r.knee.err)) > errDead ? 'knee' : 'hold';
  return { l, r, state };
}
