import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';
import { stage2PostureState, type PostureState } from './stage2PostureState';
import { stage2Impedance } from './stage2Impedance';
import { hipBias } from './stage2HipStrategy';
import { kneeBias } from './stage2KneeStrategy';
import { stage2Policy } from './stage2Policy';
import { getStage2PhaseTable, stage2PhaseOf } from './stage2PhaseTable';
import { projectFlex, projectFlexBlend } from './bilateralModal';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export interface Stage2LegCmd {
  hipBias: number;
  kneeBias: number;
  hipKpScale: number;
  hipKdScale: number;
  kneeKpScale: number;
  kneeKdScale: number;
  hipAccDamp: number;
  kneeAccDamp: number;
  hip0Bias: number;
  hip1Bias: number;
  authority: number;
}
export interface Stage2PostureCmd {
  l: Stage2LegCmd;
  r: Stage2LegCmd;
  state: PostureState;
}

export function stage2Arbitration(st: Stage2State, budget: SupportBudget | null, world?: object): Stage2PostureCmd {
  const ctx = stage2PostureState(st, budget);
  const st1 = (globalThis as { __SQC_STAGE1_OUT?: { shankRequest?: number } }).__SQC_STAGE1_OUT;
  const shankReq = st1?.shankRequest ?? 0;
  const shankTaskOn = num('SQC_STAGE2_SHANK_TASK', 0) !== 0 && shankReq > 0.5;
  const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ contact: boolean; flat: boolean; cwcMargin: number; footRollTargetError: number; footPitchTargetError: number; rightingMode: string }> } }).__SQC_STAGE0;
  const imp = stage2Impedance(st, ctx.reserve, world);
  const learned = stage2Policy(st, ctx.reserve, ctx.state);
  const phase = getStage2PhaseTable(world)[stage2PhaseOf(ctx.state)];
  const make = (leg: Stage2State['l'], g: typeof imp.l): Stage2LegCmd => {
    const side = leg === st.l ? 'l' : 'r';
    const lr = learned?.[side];
    const ikErr = Math.max(Math.abs(st.l.hip.err), Math.abs(st.r.hip.err), Math.abs(st.l.knee.err), Math.abs(st.r.knee.err));
    const accMax = Math.max(Math.abs(st.l.hip.qdd), Math.abs(st.r.hip.qdd), Math.abs(st.l.knee.qdd), Math.abs(st.r.knee.qdd));
    const ikPriority = ikErr > Math.abs(num('SQC_STAGE2_IK_PRIORITY_ERR', 0.10));
    const kneeIkErr = Math.max(Math.abs(st.l.knee.err), Math.abs(st.r.knee.err));
    const kneeIkPriority = kneeIkErr > Math.abs(num('SQC_STAGE2_KNEE_IK_ERR', 0.08));
    const accBase = Math.abs(num('SQC_STAGE2_ACC_DAMP', 0.20));
    const frameRollKp = Math.abs(num('SQC_STAGE2_FRAME_ROLL_KP', 0.0));
    const framePitchKp = Math.abs(num('SQC_STAGE2_FRAME_PITCH_KP', 0.0));
    const frameCap = Math.abs(num('SQC_STAGE2_FRAME_CAP', 0.10));
    const rollSign = Math.sign(num('SQC_STAGE2_FRAME_ROLL_SIGN', 1));
    const frameAllowed = !!st0?.feet?.[0]?.contact && !!st0?.feet?.[1]?.contact && !!st0?.feet?.[0]?.flat && !!st0?.feet?.[1]?.flat;
    const hip0Bias = frameAllowed ? Math.max(-frameCap, Math.min(frameCap, rollSign * -frameRollKp * st.frameRollError)) : 0;
    const hip1Bias = frameAllowed ? Math.max(-frameCap, Math.min(frameCap, -framePitchKp * st.framePitchError)) : 0;
    const sf = st0?.feet?.[side === 'l' ? 0 : 1];
    const shankCwcScale = shankTaskOn && sf?.rightingMode === 'shank'
      ? Math.max(0, Math.min(1, (sf.cwcMargin ?? 0) / Math.max(1e-6, Math.abs(num('SQC_STAGE2_SHANK_CWC', 0.3)))))
      : 0;
    const shankRoll = shankCwcScale * (sf?.footRollTargetError ?? 0);
    const shankPitch = shankCwcScale * (sf?.footPitchTargetError ?? 0);
    const shankHip0 = shankRoll * num('SQC_STAGE2_SHANK_HIP0_K', 0.1);
    const shankHip1 = shankRoll * num('SQC_STAGE2_SHANK_HIP1_K', 0.1);
    const shankHip2 = shankPitch * num('SQC_STAGE2_SHANK_HIP2_K', -0.1);
    const shankKnee2 = shankPitch * num('SQC_STAGE2_SHANK_KNEE2_K', -0.1);
    const accScale = ikPriority ? Math.abs(num('SQC_STAGE2_ACC_DAMP_IK_SCALE', 0.2)) : 1;
    return {
      hipBias: hipBias(st, leg, ctx.state, world) + phase.hip.bias + (lr?.hipBias ?? 0) + shankHip2,
      kneeBias: kneeBias(st, leg, ctx.state, world) + phase.knee.bias + (lr?.kneeBias ?? 0) + shankKnee2,
      hipKpScale: g.hipKpScale * phase.hip.kpScale + (lr?.hipKpScale ?? 0),
      hipKdScale: g.hipKdScale * phase.hip.kdScale + (lr?.hipKdScale ?? 0),
      kneeKpScale: (g.kneeKpScale * phase.knee.kpScale + (lr?.kneeKpScale ?? 0)) * (kneeIkPriority ? Math.abs(num('SQC_STAGE2_KNEE_IK_KP_BOOST', 1.0)) : 1),
      kneeKdScale: (g.kneeKdScale * phase.knee.kdScale + (lr?.kneeKdScale ?? 0)) * (kneeIkPriority ? Math.abs(num('SQC_STAGE2_KNEE_IK_KD_BOOST', 1.0)) : 1),
      hipAccDamp: accBase * accScale,
      kneeAccDamp: accBase * accScale * (kneeIkPriority ? Math.abs(num('SQC_STAGE2_KNEE_ACC_IK_SCALE', 1.0)) : 1),
      hip0Bias: hip0Bias + shankHip0,
      hip1Bias: hip1Bias + shankHip1,
      authority: ctx.reserve,
    };
  };
  const outL = make(st.l, imp.l);
  const outR = make(st.r, imp.r);
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  if (String(env.SQC_STAGE2_BILATERAL ?? '1') !== '0') {
    const diffScale = Number(env.SQC_STAGE2_GAIN_DIFF_SCALE ?? '0.25');
    const hip = projectFlexBlend(outL.hipBias, outR.hipBias, diffScale);
    outL.hipBias = hip.l; outR.hipBias = hip.r;
    if (String(env.SQC_STAGE2_BILATERAL_GAIN ?? '1') !== '0') {
      const hkp = projectFlexBlend(outL.hipKpScale, outR.hipKpScale, diffScale);
      const hkd = projectFlexBlend(outL.hipKdScale, outR.hipKdScale, diffScale);
      outL.hipKpScale = hkp.l; outR.hipKpScale = hkp.r;
      outL.hipKdScale = hkd.l; outR.hipKdScale = hkd.r;
    }
    const auth = 0.5 * (outL.authority + outR.authority);
    outL.authority = auth; outR.authority = auth;
  }
  (globalThis as { __SQC_STAGE2_SHANK_TASK?: unknown }).__SQC_STAGE2_SHANK_TASK = { req: shankReq, on: shankTaskOn, feet: st0?.feet?.map((f) => ({ mode: f.rightingMode, cwc: f.cwcMargin, roll: f.footRollTargetError, pitch: f.footPitchTargetError })) };
  (globalThis as { __SQC_STAGE2_DETECT?: unknown }).__SQC_STAGE2_DETECT = {
    ikErr: Math.max(Math.abs(st.l.hip.err), Math.abs(st.r.hip.err), Math.abs(st.l.knee.err), Math.abs(st.r.knee.err)),
    accMax: Math.max(Math.abs(st.l.hip.qdd), Math.abs(st.r.hip.qdd), Math.abs(st.l.knee.qdd), Math.abs(st.r.knee.qdd)),
    state: ctx.state,
  };
  return { l: outL, r: outR, state: ctx.state };
}
