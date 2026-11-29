import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { buildSupportTarget } from './stage1';
import { applyStage1Ext } from './stage1Ext';

export interface Stage1FrameOutput {
  target: SupportTarget;
  applied: boolean;
}

export function stage1Frame(w: World, st: Stage0State, mass: number, applyExt = true): Stage1FrameOutput {
  const target = buildSupportTarget(st, mass);
  (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = target;
  if (applyExt) applyStage1Ext(w, st, target);
  return { target, applied: applyExt && target.feasible };
}
