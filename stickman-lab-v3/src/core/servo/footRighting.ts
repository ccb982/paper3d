import type { World } from '../world';
import type { Stage0FootState, Stage0State } from './pipelineTypes';
import type { FootLoadPlan } from './footLoadAllocator';
import { handoffState } from '../squatHandoffContext';

export interface FootRightingOutput {
  side: 'l' | 'r';
  active: boolean;
  authority: number;
  rollError: number;
  tauRoll: number;
  reason: string;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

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
  const zero: FootRightingOutput = { side, active: false, authority: 0, rollError: 0, tauRoll: 0, reason: 'off' };
  if (Math.abs(num('SQC_FOOT_ARCH', 1)) <= 0 || !plan.active) return zero;
  if (!f.contact) return { ...zero, reason: 'no-contact' };
  const rollError = wrap(f.gripPose.roll - f.footWorldRoll);
  const minAuth = Math.abs(num('SQC_FOOT_RIGHTING_MIN_AUTH', 0.05));
  const authority = Math.max(p.authority, Math.min(1, p.archDeficit));
  if (authority < minAuth) return { ...zero, rollError, reason: 'low-authority' };
  const archGate = Math.abs(num('SQC_FOOT_RIGHT_ARCH_GATE', 0.10));
  if (p.archDeficit < archGate) return { ...zero, rollError, authority, reason: 'arch-ok' };
  const h = handoffState(w).handoff;
  const uEnd = Math.abs(num('SQC_FOOT_RIGHT_HANDOFF_END', 10));
  const u = h?.u ?? 0;
  if (h && u >= uEnd) return { ...zero, rollError, authority, reason: 'handoff-end' };
  const envelope = h ? Math.max(0, Math.min(1, 1 - u / Math.max(1e-6, uEnd))) : 1;
  const kRollT = Math.abs(num('SQC_FOOT_RIGHT_K_ROLL_TAU', 100));
  const capT = Math.abs(num('SQC_FOOT_RIGHT_TAU_CAP', 80));
  const tauRoll = envelope * clamp(-kRollT * rollError, -capT, capT);
  return {
    side,
    active: envelope > 1e-6,
    authority: authority * envelope,
    rollError,
    tauRoll,
    reason: p.archDeficit > 0.05 ? 'arch-deficit' : 'pose-error',
  };
}
