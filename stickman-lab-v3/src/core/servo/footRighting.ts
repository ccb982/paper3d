import type { World } from '../world';
import type { Stage0FootState, Stage0State } from './pipelineTypes';
import type { FootLoadPlan } from './footLoadAllocator';
import { handoffState } from '../squatHandoffContext';

export interface FootRightingOutput {
  side: 'l' | 'r';
  active: boolean;
  authority: number;
  rollError: number;
  pitchError: number;
  ankleRollOffset: number;
  anklePitchOffset: number;
  tauRoll: number;
  tauPitch: number;
  archTarget: number;
  reason: string;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const _pulse = new WeakMap<World, Record<'l' | 'r', { last: number; until: number }>>();

/**
 * Per-foot local righting loop.
 *
 * Input is the Stage0 grip pose plus the Stage1 load/CoP allocation. The foot
 * decides its own ankle offsets/torque; it is not a global qRef writer.
 */
export function footRighting(w: World, st: Stage0State, plan: FootLoadPlan, side: 'l' | 'r'): FootRightingOutput {
  const idx = side === 'l' ? 0 : 1;
  const f: Stage0FootState = st.feet[idx];
  const p = plan.feet[idx];
  const zero: FootRightingOutput = {
    side, active: false, authority: 0, rollError: 0, pitchError: 0,
    ankleRollOffset: 0, anklePitchOffset: 0, tauRoll: 0, tauPitch: 0,
    archTarget: 0, reason: 'off',
  };
  if (Math.abs(num('SQC_FOOT_ARCH', 1)) <= 0 || !plan.active) return zero;
  if (!f.contact) return { ...zero, reason: 'no-contact' };
  const rollError = wrap(f.gripPose.roll - f.footWorldRoll);
  const pitchError = wrap(f.gripPose.pitch - f.footWorldPitch);
  const minAuth = Math.abs(num('SQC_FOOT_RIGHTING_MIN_AUTH', 0.05));
  const authority = Math.max(p.authority, Math.min(1, p.archDeficit));
  if (authority < minAuth) return { ...zero, rollError, pitchError, reason: 'low-authority' };
  const archGate = Math.abs(num('SQC_FOOT_RIGHT_ARCH_GATE', 0.10));
  if (p.archDeficit < archGate) return { ...zero, rollError, pitchError, authority, reason: 'arch-ok' };
  if (Math.abs(num('SQC_FOOT_RIGHT_PULSE', 0)) > 0) {
    const pulseT = Math.abs(num('SQC_FOOT_RIGHT_PULSE_T', 0.08));
    const period = Math.max(pulseT + 1e-3, Math.abs(num('SQC_FOOT_RIGHT_PULSE_PERIOD', 0.18)));
    let map = _pulse.get(w);
    if (!map) { map = { l: { last: -1e9, until: -1e9 }, r: { last: -1e9, until: -1e9 } }; _pulse.set(w, map); }
    const ps = map[side];
    const now = w.clock;
    if (now >= ps.until && now - ps.last >= period) {
      ps.last = now;
      ps.until = now + pulseT;
    }
    if (now >= ps.until) return { ...zero, rollError, pitchError, authority, reason: 'pulse-rest' };
  }
  const h = handoffState(w).handoff;
  const uEnd = Math.abs(num('SQC_FOOT_RIGHT_HANDOFF_END', 10));
  const u = h?.u ?? 0;
  if (h && u >= uEnd) return { ...zero, rollError, pitchError, authority, reason: 'handoff-end' };
  const envelope = h ? Math.max(0, Math.min(1, 1 - u / Math.max(1e-6, uEnd))) : 1;

  const kRollA = Math.abs(num('SQC_FOOT_RIGHT_K_ROLL_ANGLE', 0.5));
  const kPitchA = Math.abs(num('SQC_FOOT_RIGHT_K_PITCH_ANGLE', 0.3));
  const maxRollA = Math.abs(num('SQC_FOOT_RIGHT_MAX_ROLL', 0.12));
  const maxPitchA = Math.abs(num('SQC_FOOT_RIGHT_MAX_PITCH', 0.10));
  const kRollT = Math.abs(num('SQC_FOOT_RIGHT_K_ROLL_TAU', 100));
  const kArchT = Math.abs(num('SQC_FOOT_RIGHT_ARCH_TAU', 0));
  const archSign = num('SQC_FOOT_RIGHT_ARCH_SIGN', 1) >= 0 ? 1 : -1;
  const kPitchT = Math.abs(num('SQC_FOOT_RIGHT_K_PITCH_TAU', 0));
  const capT = Math.abs(num('SQC_FOOT_RIGHT_TAU_CAP', 80));
  const ankleRollOffset = envelope * clamp(-kRollA * rollError, -maxRollA, maxRollA);
  const anklePitchOffset = envelope * clamp(-kPitchA * pitchError, -maxPitchA, maxPitchA);
  const tauArch = archSign * kArchT * p.archDeficit;
  const archScale = Math.max(0, Math.min(1, 1 - Math.abs(num('SQC_FOOT_RIGHT_ARCH_SCALE', 0)) * (1 - p.archDeficit)));
  const tauRoll = envelope * clamp((-kRollT * rollError + tauArch) * archScale, -capT, capT);
  const tauPitch = envelope * clamp(-kPitchT * pitchError, -capT, capT);
  const archTarget = 0;
  return {
    side,
    active: envelope > 1e-6,
    authority: authority * envelope,
    rollError,
    pitchError,
    ankleRollOffset,
    anklePitchOffset,
    tauRoll,
    tauPitch,
    archTarget,
    reason: p.archDeficit > 0.05 ? 'arch-deficit' : 'pose-error',
  };
}
