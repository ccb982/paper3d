import type { Stage2State } from './stage2Detect';
import type { PostureState } from './stage2PostureState';
import type { SupportBudget } from './supportBudget';
import { getStage2Baseline } from './stage2Baseline';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const _levelState = new WeakMap<object, { l: number; r: number }>();
export interface HipLevelBias {
  l: number;
  r: number;
  authority: number;
  rollError: number;
}

/**
 * 髋水平（roll）增量：只输出 hip0 bias，不直接发力。
 * authority 来自 Stage1 真实 budget/preLoss；支撑弱时冻结增量。
 */
export function hipLevelBias(st: Stage2State, budget: SupportBudget | null, world?: object): HipLevelBias {
  const hb = st.hipBalance;
  const balanceOn = num('SQC_HIP_BALANCE_STRATEGY', 0) !== 0 && !!hb && hb.valid && hb.strategy === 'hip';
  const on = num('SQC_STAGE2_HIP_LEVEL', 0) !== 0 || balanceOn;
  if (!on) return { l: 0, r: 0, authority: 0, rollError: 0 };
  const rollError = balanceOn && hb ? hb.rollDeviation : (Number.isFinite(st.frameRollError) ? st.frameRollError : st.trunkRoll);
  const authBase = budget
    ? clamp(Math.min(budget.supportScale, budget.preLossScaleL, budget.preLossScaleR), 0, 1)
    : 0;
  const auth = balanceOn && hb ? clamp(hb.authority, 0, 1) : authBase;
  const dead = Math.abs(num('SQC_STAGE2_HIP_LEVEL_DEAD', 0.02));
  if (auth <= 1e-6 || (!balanceOn && Math.abs(rollError) <= dead)) {
    (globalThis as { __SQC_STAGE2_HIP_LEVEL?: unknown }).__SQC_STAGE2_HIP_LEVEL = {
      on: 1, rollError, authority: auth, l: 0, r: 0,
      balance: balanceOn ? 1 : 0, strategy: hb?.strategy ?? 'hold', hipStrategy: hb?.hipStrategy ?? 0,
    };
    return { l: 0, r: 0, authority: auth, rollError };
  }
  const kp = Math.abs(num('SQC_STAGE2_HIP_LEVEL_KP', 0.5));
  const cap = Math.abs(num('SQC_STAGE2_HIP_LEVEL_CAP', 0.10));
  const slew = Math.abs(num('SQC_STAGE2_HIP_LEVEL_SLEW', 1.0));
  const sign = num('SQC_STAGE2_HIP_LEVEL_SIGN', 1) >= 0 ? 1 : -1;
  const mirror = num('SQC_STAGE2_HIP_LEVEL_MIRROR', 1) !== 0;
  let target = balanceOn && hb ? hb.hipBias : auth * clamp(sign * -kp * rollError, -cap, cap);
  const wObj = world as { clock?: number } | undefined;
  const handoff = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF;
  const rampT = Math.abs(num('SQC_STAGE2_HIP_LEVEL_HANDOFF_T', 0.35));
  if (!balanceOn && rampT > 1e-6 && Number.isFinite(Number(handoff?.t)) && Number.isFinite(Number(wObj?.clock))) {
    // Preserve handoff lateral posture first; ramp the Stage2 level correction in
    // continuously instead of kicking the hip0 target on the first rise frame.
    const ramp = clamp((Number(wObj!.clock) - Number(handoff!.t)) / rampT, 0, 1);
    target *= ramp;
  }
  const key = (world ?? st) as object;
  let s = _levelState.get(key);
  if (!s) { s = { l: 0, r: 0 }; _levelState.set(key, s); }
  const dt = Math.max(1e-4, Number((world as { dt?: number } | undefined)?.dt ?? 1 / 240));
  const step = slew * dt;
  let tL = target;
  let tR = mirror ? -target : target;
  const asym = balanceOn && hb ? num('SQC_HIP_BALANCE_ASYM', 0) !== 0 : false;
  if (balanceOn && hb) {
    if (asym) { tL = hb.hipBiasL; tR = hb.hipBiasR; }
    else { tL = hb.hipBias; tR = mirror ? -hb.hipBias : hb.hipBias; }
  }
  s.l += clamp(tL - s.l, -step, step);
  s.r += clamp(tR - s.r, -step, step);
  (globalThis as { __SQC_STAGE2_HIP_LEVEL?: unknown }).__SQC_STAGE2_HIP_LEVEL = {
    on: 1, rollError, authority: auth, target, l: s.l, r: s.r,
    balance: balanceOn ? 1 : 0, asym: asym ? 1 : 0, strategy: hb?.strategy ?? 'hold', hipStrategy: hb?.hipStrategy ?? 0,
    stance: hb?.stanceSide ?? 'none', biasL: hb?.hipBiasL ?? 0, biasR: hb?.hipBiasR ?? 0,
  };
  return { l: s.l, r: s.r, authority: auth, rollError };
}

export function hipBias(st: Stage2State, leg: Stage2State['l'], state: PostureState, world?: object): number {
  const b = getStage2Baseline(world);
  const gain = Math.abs(num('SQC_S2_HIP_BIAS_GAIN', b.hipBiasGain));
  const cap = Math.abs(num('SQC_S2_HIP_BIAS_CAP', b.hipBiasCap));
  const xK = Math.abs(num('SQC_STAGE2_HIP_XCOM_K', 0));
  const xCap = Math.abs(num('SQC_STAGE2_HIP_XCOM_CAP', 0.20));
  const xSign = num('SQC_STAGE2_HIP_XCOM_SIGN', -1) >= 0 ? 1 : -1;
  const xcomErr = st.xcomX - st.copX;
  const xcomBias = xK > 0 ? clamp(-xSign * xK * xcomErr, -xCap, xCap) : 0;
  if (state === 'hold' && xK <= 0) return 0;
  const dead = Math.abs(num('SQC_S2_POSTURE_DEAD', 0.03));
  if (Math.abs(leg.hip.err) <= dead && xK <= 0) return 0;
  const lim = xK > 0 ? cap + xCap : cap;
  return clamp(-gain * st.trunkPitch + xcomBias, -lim, lim);
}
