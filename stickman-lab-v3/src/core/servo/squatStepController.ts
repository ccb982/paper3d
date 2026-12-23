import type { World } from '../world';
import type { ControlModule } from '../control';
import type { StepPlan } from './stepPlanner';

export type SquatStepPhase = 'idle' | 'transfer' | 'lift' | 'swing' | 'land' | 'settle';

export interface SquatStepState {
  phase: SquatStepPhase;
  side: 'l' | 'r' | null;
  support: 'l' | 'r' | null;
  t: number;
  cooldown: number;
  startX: number;
  startY: number;
  startZ: number;
  targetX: number;
  targetZ: number;
  supportX: number;
  supportZ: number;
  comX0: number;
  comZ0: number;
  relTargetX: number;
  relTargetZ: number;
  relComX0: number;
  relComZ0: number;
}

const _state = new WeakMap<World, SquatStepState>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const smooth = (u: number): number => u * u * (3 - 2 * u);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function stateOf(w: World): SquatStepState {
  let s = _state.get(w);
  if (!s) {
    s = { phase: 'idle', side: null, support: null, t: 0, cooldown: 0, startX: 0, startY: 0, startZ: 0, targetX: 0, targetZ: 0, supportX: 0, supportZ: 0, comX0: 0, comZ0: 0, relTargetX: 0, relTargetZ: 0, relComX0: 0, relComZ0: 0 };
    _state.set(w, s);
  }
  return s;
}

/**
 * Complete squat step phase machine:
 * transfer -> lift -> swing -> land -> settle
 *
 * It only moves the existing FootWorldTarget and CoM target; no new writer.
 * Papers: Pratt 2006 (CP), Wiedebach 2016 (fast swing / partial foothold),
 * Guadarrama-Olvera 2024 (support polygon/landing).
 */
export function updateSquatStep(w: World, ctl: ControlModule, plan: StepPlan | undefined): void {
  if (num('SQC_SQUAT_STEP', 0) === 0) return;
  const s = stateOf(w);
  if (s.cooldown > 0) s.cooldown = Math.max(0, s.cooldown - w.dt);
  const pose = ctl.footAnkle.world.pose;
  const warner = ctl.warner;
  const tTransfer = Math.max(0.05, Math.abs(num('SQC_STEP_TRANSFER_T', 0.25)));
  const tLift = Math.max(0.05, Math.abs(num('SQC_STEP_LIFT_T', 0.18)));
  const tSwing = Math.max(0.08, Math.abs(num('SQC_STEP_SWING_T', 0.30)));
  const tLand = Math.max(0.05, Math.abs(num('SQC_STEP_LAND_T', 0.16)));
  const tSettle = Math.max(0.05, Math.abs(num('SQC_STEP_SETTLE_T', 0.18)));
  const liftH = Math.abs(num('SQC_STEP_LIFT_H', 0.06));

  if (s.phase === 'idle') {
    if (s.cooldown > 0 || !plan?.request || !plan.side) return;
    const swing = pose.get(plan.side);
    const support = plan.side === 'l' ? 'r' : 'l';
    const sup = pose.get(support);
    if (!swing || !sup) return;
    s.phase = 'transfer';
    s.side = plan.side;
    s.support = support;
    s.t = 0;
    s.startX = swing.p.x; s.startY = swing.p.y; s.startZ = swing.p.z;
    s.targetX = plan.targetX; s.targetZ = plan.targetZ;
    s.supportX = sup.p.x; s.supportZ = sup.p.z;
    const c = warner.getComTarget();
    s.comX0 = c.x; s.comZ0 = c.z;
    s.relTargetX = plan.targetX - sup.p.x; s.relTargetZ = plan.targetZ - sup.p.z;
    s.relComX0 = c.x - sup.p.x; s.relComZ0 = c.z - sup.p.z;
  }
  if (!s.side) return;
  const swing = pose.get(s.side);
  if (!swing) { s.phase = 'idle'; s.side = null; return; }
  const supNow = s.support ? pose.get(s.support) : null;
  if (!supNow) { s.phase = 'idle'; s.side = null; return; }
  const anchorX = supNow.p.x, anchorZ = supNow.p.z;
  const targetWX = anchorX + s.relTargetX, targetWZ = anchorZ + s.relTargetZ;
  s.t += w.dt;

  if (s.phase === 'transfer') {
    const u = clamp(s.t / tTransfer, 0, 1);
    const k = 1 - smooth(u);
    warner.setComTarget(anchorX + s.relComX0 * k, anchorZ + s.relComZ0 * k);
    if (u >= 1) { s.phase = 'lift'; s.t = 0; }
    return;
  }
  if (s.phase === 'lift') {
    const u = clamp(s.t / tLift, 0, 1);
    swing.p.y = s.startY + liftH * smooth(u);
    warner.setComTarget(anchorX, anchorZ);
    if (u >= 1) { s.phase = 'swing'; s.t = 0; }
    return;
  }
  if (s.phase === 'swing') {
    const u = clamp(s.t / tSwing, 0, 1);
    swing.p.x = s.startX + (targetWX - s.startX) * smooth(u);
    swing.p.z = s.startZ + (targetWZ - s.startZ) * smooth(u);
    swing.p.y = s.startY + liftH;
    if (u >= 1) { s.phase = 'land'; s.t = 0; }
    return;
  }
  if (s.phase === 'land') {
    const u = clamp(s.t / tLand, 0, 1);
    swing.p.y = s.startY + liftH * (1 - smooth(u));
    if (u >= 1) { s.phase = 'settle'; s.t = 0; }
    return;
  }
  if (s.phase === 'settle') {
    const u = clamp(s.t / tSettle, 0, 1);
    swing.p.y = s.startY;
    warner.setComTarget(targetWX, targetWZ);
    if (u >= 1) {
      s.phase = 'idle';
      s.cooldown = Math.max(0, Math.abs(num('SQC_STEP_COOLDOWN', 0.5)));
      s.side = null;
      s.support = null;
    }
    (globalThis as { __SQC_SQUAT_STEP_STATE?: unknown }).__SQC_SQUAT_STEP_STATE = { phase: s.phase, side: s.side, targetX: targetWX, targetZ: targetWZ };
  }
}
