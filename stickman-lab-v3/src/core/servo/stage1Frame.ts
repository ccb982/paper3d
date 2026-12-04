import type { World } from '../world';
import type { Stage0State, Stage1Out, SupportTarget } from './pipelineTypes';
import { buildStage1Target } from './stage1Support';
import { applyStage1Ext, getStage1MuscleCommand } from './stage1Ext';
import { buildSupportBudget } from './supportBudget';
import { setSupportBudget } from './supportBudgetContext';
import { allocateFootLoads, type FootLoadPlan } from './footLoadAllocator';

export interface Stage1FrameOutput {
  target: SupportTarget;
  applied: boolean;
  out: Stage1Out;
  plan: FootLoadPlan;
}

export function stage1Frame(w: World, st: Stage0State, mass: number, applyExt = false): Stage1FrameOutput {
  const base = buildStage1Target(w, st, mass);
  const plan = allocateFootLoads(w, st, base, mass);
  const target = plan.target;
  (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = { ...target, footLoadActive: plan.active ? 1 : 0 };
  const budget = buildSupportBudget(st, target, mass);
  (globalThis as { __SQC_SUPPORT_BUDGET?: unknown }).__SQC_SUPPORT_BUDGET = budget;
  setSupportBudget(w, budget);
  if (applyExt) applyStage1Ext(w, st, target, plan);
  const cmd = getStage1MuscleCommand(w);
  const W = (k: number): { fx: number; fy: number; fz: number; mx: number; my: number; mz: number } => {
    const v = target.wrenches[k] ?? [0, 0, 0, 0, 0, 0];
    return { fx: v[0] ?? 0, fy: v[1] ?? 0, fz: v[2] ?? 0, mx: v[3] ?? 0, my: v[4] ?? 0, mz: v[5] ?? 0 };
  };
  const copResidual = Math.max(Math.abs(st.feet[0].copX - target.copL), Math.abs(st.feet[1].copX - target.copR));
  const minReserve = Math.min(st.feet[0].ankleReserve, st.feet[1].ankleReserve);
  const gripBudget = Math.max(0, Math.min(1, Math.min(st.feet[0].gripFootWeight, st.feet[1].gripFootWeight)));
  const footPoseBudget = Math.max(0, Math.min(1, Math.min(st.feet[0].cwcMargin, st.feet[1].cwcMargin)));
  const supportScale = target.feasible ? Math.max(0, Math.min(1, minReserve / 0.15)) : 0;
  const out: Stage1Out = {
    W_L: W(0),
    W_R: W(1),
    fzL: target.fzL,
    fzR: target.fzR,
    copL: target.copL,
    copR: target.copR,
    copZL: target.copZL,
    copZR: target.copZR,
    tauSupport: {
      hipL: cmd?.hipL ?? 0,
      kneeL: cmd?.kneeL ?? 0,
      ankleL: cmd?.footL[2] ?? 0,
      hipR: cmd?.hipR ?? 0,
      kneeR: cmd?.kneeR ?? 0,
      ankleR: cmd?.footR[2] ?? 0,
    },
    supportScale,
    copResidual,
    ankleReserveUsed: Math.max(0, Math.min(1, 1 - minReserve)),
    gripBudget,
    footPoseBudget,
    feasible: target.feasible,
  };
  (globalThis as { __SQC_STAGE1_OUT?: unknown }).__SQC_STAGE1_OUT = out;
  return { target, applied: applyExt && target.feasible, out, plan };
}
