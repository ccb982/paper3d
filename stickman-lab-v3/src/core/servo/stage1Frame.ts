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
  else {
    const prev = _lastFeasible.get(w);
    if (prev && String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_FALLBACK ?? '1') !== '0') {
      target = { ...prev, feasible: true };
      (globalThis as { __SQC_STAGE1_FALLBACK?: unknown }).__SQC_STAGE1_FALLBACK = { active: 1, fzL: prev.fzL, fzR: prev.fzR };
    }
  }
  (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = target;
  (globalThis as { __SQC_SUPPORT_BUDGET?: unknown }).__SQC_SUPPORT_BUDGET = buildSupportBudget(st, target, mass);
  if (pressureOn) (globalThis as { __SQC_STAGE1_LEGACY?: unknown }).__SQC_STAGE1_LEGACY = buildSupportTarget(st, mass);
  if (applyExt) applyStage1Ext(w, st, target);
  return { target, applied: applyExt && target.feasible };
}
