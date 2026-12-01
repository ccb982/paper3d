import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { buildStage1Demand } from './stage1Demand';
import { applyStage1Ext } from './stage1Ext';
import { buildSupportBudget } from './supportBudget';
import { setSupportBudget } from './supportBudgetContext';


export interface Stage1FrameOutput {
  target: SupportTarget;
  applied: boolean;
}

export function stage1Frame(w: World, st: Stage0State, mass: number, applyExt = true): Stage1FrameOutput {
  const target = buildStage1Demand(w, st, mass);
  (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = target;
  const budget = buildSupportBudget(st, target, mass);
  (globalThis as { __SQC_SUPPORT_BUDGET?: unknown }).__SQC_SUPPORT_BUDGET = budget;
  setSupportBudget(w, budget);
  if (applyExt) applyStage1Ext(w, st, target);
  return { target, applied: applyExt && target.feasible };
}
