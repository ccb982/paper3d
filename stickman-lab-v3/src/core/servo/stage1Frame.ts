import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { allocateStage1Pressure } from './stage1Pressure';
import { buildSupportTarget } from './stage1';
import { applyStage1Ext } from './stage1Ext';
import { buildSupportBudget } from './supportBudget';

const _lastFeasible = new WeakMap<World, SupportTarget>();

export interface Stage1FrameOutput {
  target: SupportTarget;
  applied: boolean;
}

export function stage1Frame(w: World, st: Stage0State, mass: number, applyExt = true): Stage1FrameOutput {
  const pressureOn = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_PRESSURE ?? '1') !== '0';
  let target = pressureOn ? allocateStage1Pressure(w, st, mass) : buildSupportTarget(st, mass);
  if (target.feasible) _lastFeasible.set(w, target);
  const prev = _lastFeasible.get(w);
  if (prev && String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_FALLBACK ?? '1') !== '0') {
    const yMax = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_FOOT_FALLBACK_Y ?? 0.15));
    if (st.feet[0].footY < yMax && target.fzL < 1 && prev.fzL > 1) target = { ...target, fzL: prev.fzL, feasible: true };
    if (st.feet[1].footY < yMax && target.fzR < 1 && prev.fzR > 1) target = { ...target, fzR: prev.fzR, feasible: true };
  }
  if (!target.feasible && prev) {
    const body = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    if (String(body.SQC_STAGE1_FALLBACK ?? '1') !== '0') target = { ...prev, feasible: true };
  }
  (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = target;
  (globalThis as { __SQC_SUPPORT_BUDGET?: unknown }).__SQC_SUPPORT_BUDGET = buildSupportBudget(st, target, mass);
  if (pressureOn) (globalThis as { __SQC_STAGE1_LEGACY?: unknown }).__SQC_STAGE1_LEGACY = buildSupportTarget(st, mass);
  if (applyExt) applyStage1Ext(w, st, target);
  return { target, applied: applyExt && target.feasible };
}
