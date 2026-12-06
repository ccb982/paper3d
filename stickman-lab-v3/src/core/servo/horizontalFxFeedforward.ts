import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';

/**
 * Dynamic horizontal force feedforward.
 *
 * This is not vertical support. It cancels the backward CoM acceleration that
 * appears during a squat by injecting a forward contact force fx into the
 * support wrench. Vertical support remains fz + CoP + leg ID.
 *
 * Reference:
 *   m * a_com,x = sum(fx_i)
 *   fx_ff = m * max(0, -a_ref,x + Kp(x_ref - x) + Kd(v_ref - v))
 *
 * stage1Support used to generate fx from a static CoM PD. This module owns the
 * dynamic reference/derivative path instead; stage1Frame applies it to the final
 * support target.
 */
export interface HorizontalFxRef {
  x: number;
  z?: number;
}

export interface HorizontalFxInput {
  w: World;
  st: Stage0State;
  mass: number;
  target: SupportTarget;
  ref?: HorizontalFxRef | null;
}

export interface HorizontalFxOutput {
  active: boolean;
  fxL: number;
  fxR: number;
  fxTotal: number;
  fxForward: number;
  fxFeedback: number;
  refX: number;
  refVX: number;
  refAX: number;
  aCmd: number;
  clamped: boolean;
}

const _state = new WeakMap<World, {
  t: number;
  x: number;
  v: number;
  a: number;
  vObs: number;
  aObs: number;
  fx: number;
  init: boolean;
}>();

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const lowpass = (prev: number, next: number, dt: number, tau: number): number => {
  if (tau <= 1e-6) return next;
  const a = 1 - Math.exp(-Math.max(0, dt) / tau);
  return prev + (next - prev) * a;
};

export function buildHorizontalFx(i: HorizontalFxInput): HorizontalFxOutput {
  const disabled: HorizontalFxOutput = {
    active: false,
    fxL: 0, fxR: 0, fxTotal: 0, fxForward: 0, fxFeedback: 0,
    refX: i.ref?.x ?? i.st.comX, refVX: 0, refAX: 0, aCmd: 0, clamped: false,
  };
  const on = num('SQC_STAGE1_FX_FF', num('SQC_STAGE1_FX', 1)) !== 0;
  if (!on || !i.target.feasible) return disabled;

  const refX = Number.isFinite(i.ref?.x) ? i.ref!.x : i.st.comX;
  const now = i.w.clock;
  let s = _state.get(i.w);
  if (!s) {
    s = { t: now, x: refX, v: 0, a: 0, vObs: i.st.comVX, aObs: 0, fx: 0, init: false };
    _state.set(i.w, s);
  }
  const dt = Math.max(1e-4, Math.min(0.05, now - s.t));
  s.t = now;
  if (!s.init) {
    s.x = refX;
    s.v = 0;
    s.a = 0;
    s.init = true;
  }

  const jump = Math.abs(refX - s.x);
  const resetT = Math.abs(num('SQC_STAGE1_FX_FF_REF_JUMP', 0.05));
  if (jump > resetT) {
    // A task switch / target reset must not produce a derivative spike.
    s.x = refX;
    s.v = 0;
    s.a = 0;
  } else {
    const rawV = (refX - s.x) / dt;
    const tauV = Math.abs(num('SQC_STAGE1_FX_FF_VEL_LP', 0.08));
    const v = lowpass(s.v, rawV, dt, tauV);
    const rawA = (v - s.v) / dt;
    const tauA = Math.abs(num('SQC_STAGE1_FX_FF_ACC_LP', 0.08));
    s.a = lowpass(s.a, rawA, dt, tauA);
    s.v = v;
    s.x = refX;
  }

  const kp = Math.abs(num('SQC_STAGE1_FX_FF_KP', 10));
  const kd = Math.abs(num('SQC_STAGE1_FX_FF_KD', 3));
  const backOnly = num('SQC_STAGE1_FX_FF_BACK_ONLY', 1) !== 0;
  const sign = num('SQC_STAGE1_FX_FF_SIGN', 1) < 0 ? -1 : 1;
  const accCap = Math.abs(num('SQC_STAGE1_FX_FF_ACC_CAP', 8));

  // Dynamic term: cancel the measured backward CoM acceleration.
  const rawObs = (i.st.comVX - s.vObs) / dt;
  const tauObs = Math.abs(num('SQC_STAGE1_FX_FF_OBS_LP', 0.04));
  s.aObs = lowpass(s.aObs, rawObs, dt, tauObs);
  s.vObs = i.st.comVX;
  const aBack = Math.max(0, -s.aObs);
  const fxForward = i.mass * aBack;
  const fxFeedback = i.mass * (kp * (refX - i.st.comX) + kd * (s.v - i.st.comVX));
  let aCmd = sign * (aBack + kp * (refX - i.st.comX) + kd * (s.v - i.st.comVX));
  if (backOnly) aCmd = Math.max(0, aCmd);
  aCmd = clamp(aCmd, -accCap, accCap);
  const want = i.mass * aCmd;
  const rate = Math.max(0, Math.abs(num('SQC_STAGE1_FX_FF_RATE', 2500)));
  const fxTotal = s.fx + clamp(want - s.fx, -rate * dt, rate * dt);
  s.fx = fxTotal;

  const fzL = Math.max(0, i.target.fzL);
  const fzR = Math.max(0, i.target.fzR);
  const fzSum = fzL + fzR;
  if (fzSum <= 1e-6) {
    return { ...disabled, active: false, refX, refVX: s.v, refAX: s.a, aCmd };
  }
  const share = fzL / fzSum;
  const mu = Math.abs(num('SQC_SUPPORT_MU', 0.7));
  const rawL = fxTotal * share;
  const rawR = fxTotal - rawL;
  const fxL = clamp(rawL, backOnly ? 0 : -mu * fzL, mu * fzL);
  const fxR = clamp(rawR, backOnly ? 0 : -mu * fzR, mu * fzR);
  const clamped = Math.abs(fxL - rawL) > 1e-6 || Math.abs(fxR - rawR) > 1e-6;

  const out: HorizontalFxOutput = {
    active: true, fxL, fxR, fxTotal: fxL + fxR,
    fxForward, fxFeedback, refX, refVX: s.v, refAX: s.a, aCmd, clamped,
  };
  (globalThis as { __SQC_STAGE1_FX_FF?: unknown }).__SQC_STAGE1_FX_FF = {
    t: now,
    active: 1,
    refX: +refX.toFixed(4),
    refVX: +s.v.toFixed(4),
    refAX: +s.a.toFixed(4),
    aObs: +s.aObs.toFixed(4),
    vx: +i.st.comVX.toFixed(4),
    aCmd: +aCmd.toFixed(3),
    aBack: +aBack.toFixed(3),
    fxForward: +fxForward.toFixed(1),
    fxFeedback: +fxFeedback.toFixed(1),
    fxTotal: +out.fxTotal.toFixed(1),
    fxL: +fxL.toFixed(1),
    fxR: +fxR.toFixed(1),
    fzL: +fzL.toFixed(1),
    fzR: +fzR.toFixed(1),
    mu,
    backOnly: backOnly ? 1 : 0,
    sign,
    clamped: clamped ? 1 : 0,
  };
  return out;
}

export function applyHorizontalFx(target: SupportTarget, fx: HorizontalFxOutput): SupportTarget {
  if (!fx.active) return target;
  const w0 = target.wrenches[0] ?? [0, 0, 0, 0, 0, 0];
  const w1 = target.wrenches[1] ?? [0, 0, 0, 0, 0, 0];
  return {
    ...target,
    wrenches: [
      [fx.fxL, w0[1] ?? 0, w0[2] ?? 0, w0[3] ?? 0, w0[4] ?? 0, w0[5] ?? 0],
      [fx.fxR, w1[1] ?? 0, w1[2] ?? 0, w1[3] ?? 0, w1[4] ?? 0, w1[5] ?? 0],
    ],
  };
}
