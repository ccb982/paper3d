import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';

export type PostureState = 'hold' | 'hip' | 'knee' | 'recover';

export interface PostureContext {
  state: PostureState;
  reserve: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function stage2PostureState(st: Stage2State, budget: SupportBudget | null): PostureContext {
  const dead = Math.abs(num('SQC_S2_POSTURE_DEAD', 0.03));
  const reserve = budget ? clamp(budget.copReserve / 0.05, 0.2, 1) : 0.5;
  const legErr = Math.max(Math.abs(st.l.hip.err), Math.abs(st.r.hip.err), Math.abs(st.l.knee.err), Math.abs(st.r.knee.err));
  let state: PostureState = legErr > Math.abs(num('SQC_S2_RECOVER_ERR', 0.20))
    ? 'recover'
    : Math.abs(st.trunkPitch) > Math.abs(num('SQC_S2_HIP_TRUNK', 0.08))
      ? 'hip'
      : Math.max(Math.abs(st.l.knee.err), Math.abs(st.r.knee.err)) > dead ? 'knee' : 'hold';
  if (num('SQC_STAGE2_TRIGGER_STAGE1', 0) !== 0 && state === 'hold') {
    if (st.trigger === 'hip') state = 'hip';
    else if (st.trigger === 'ankle') state = 'knee';
  }
  const st1 = (globalThis as { __SQC_STAGE1_OUT?: { shankRequest?: number; cwcMargin?: number } }).__SQC_STAGE1_OUT;
  const shankReq = st1?.shankRequest ?? 0;
  if (num('SQC_STAGE2_SHANK_REQUEST', 0) !== 0 && shankReq > 0.5 && reserve >= 0.2 && state !== 'recover') {
    state = legErr > Math.abs(num('SQC_S2_RECOVER_ERR', 0.20)) ? 'recover' : 'hip';
  }
  (globalThis as { __SQC_STAGE2_SHANK?: unknown }).__SQC_STAGE2_SHANK = { request: shankReq, cwcMargin: st1?.cwcMargin ?? 0, state, reserve };
  return { state, reserve };
}
