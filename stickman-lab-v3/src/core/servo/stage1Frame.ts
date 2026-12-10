import type { World } from '../world';
import type { Stage0State, Stage1Out, SupportTarget } from './pipelineTypes';
import type { FzBudgetOutput } from './fzBudget';
import { buildStage1Target } from './stage1Support';
import { buildSupportBudget } from './supportBudget';
import { setSupportBudget } from './supportBudgetContext';
import { allocateFootLoads, type FootLoadPlan } from './footLoadAllocator';
import { classifyContactPhase } from './stage1ContactPhase';
import { constrainStage1Support } from './stage1Constraints';
import { stage1DynamicTarget } from './stage1Dynamic';

export interface Stage1FrameOutput {
  target: SupportTarget;
  out: Stage1Out;
  plan: FootLoadPlan;
}

const _lastDoubleTarget = new WeakMap<World, SupportTarget>();
const _lastFeasibleTarget = new WeakMap<World, SupportTarget>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function stage1Frame(w: World, st: Stage0State, mass: number, fzb?: FzBudgetOutput | null): Stage1FrameOutput {
  const contactPhase = classifyContactPhase(st);
  (globalThis as { __SQC_CONTACT_PHASE?: unknown }).__SQC_CONTACT_PHASE = contactPhase;
  const budget = buildSupportBudget(w, st, mass);
  const riseCmd = (globalThis as { __SQC_RISE_CMD?: { p?: number } }).__SQC_RISE_CMD;
  const riseP = Number(riseCmd?.p);
  const dyn = Number.isFinite(riseP) ? stage1DynamicTarget(w, st, mass, Math.max(0, Math.min(1, riseP))) : null;
  const base = buildStage1Target(w, st, mass, budget, fzb, dyn);
  const plan = allocateFootLoads(w, st, base, mass);
  const constrained = constrainStage1Support(w, st, plan.target);
  let target = constrained.target;
  if (constrained.feasible) _lastFeasibleTarget.set(w, target);
  else target = { ...target, feasible: false };
  if (constrained.stepSide) {
    (globalThis as { __SQC_STEP_REQUEST?: unknown }).__SQC_STEP_REQUEST = {
      request: true, side: constrained.stepSide, reason: constrained.reason, t: w.clock,
    };
  }
  if (num('SQC_STAGE1_DOUBLE_ONLY', 0) !== 0) {
    if (contactPhase.phase === 'double') {
      _lastDoubleTarget.set(w, target);
      (globalThis as { __SQC_STAGE1_DOUBLE?: unknown }).__SQC_STAGE1_DOUBLE = { phase: contactPhase, held: false };
    } else {
      const prev = _lastDoubleTarget.get(w);
      if (prev) target = prev;
      (globalThis as { __SQC_STAGE1_DOUBLE?: unknown }).__SQC_STAGE1_DOUBLE = { phase: contactPhase, held: !!prev };
    }
  }
  (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = { ...target, footLoadActive: plan.active ? 1 : 0 };
  (globalThis as { __SQC_SUPPORT_BUDGET?: unknown }).__SQC_SUPPORT_BUDGET = budget;
  setSupportBudget(w, budget);
  const W = (k: number): { fx: number; fy: number; fz: number; mx: number; my: number; mz: number } => {
    const v = target.wrenches[k] ?? [0, 0, 0, 0, 0, 0];
    return { fx: v[0] ?? 0, fy: v[1] ?? 0, fz: v[2] ?? 0, mx: v[3] ?? 0, my: v[4] ?? 0, mz: v[5] ?? 0 };
  };
  const copResidual = Math.max(Math.abs(st.feet[0].copX - target.copL), Math.abs(st.feet[1].copX - target.copR));
  const minReserve = Math.min(st.feet[0].ankleReserve, st.feet[1].ankleReserve);
  const gripBudget = Math.max(0, Math.min(1, Math.min(st.feet[0].gripFootWeight, st.feet[1].gripFootWeight)));
  const footPoseBudget = Math.max(0, Math.min(1, Math.min(st.feet[0].cwcMargin, st.feet[1].cwcMargin)));
  const realBudget = num('SQC_SUPPORT_BUDGET_REAL', 1) !== 0;
  const baseSupportScale = !target.feasible
    ? 0
    : realBudget
      ? Math.max(0, Math.min(1, budget.supportScale))
      : Math.max(0, Math.min(1, minReserve / 0.15));
  const supportScale = constrained.feasible ? baseSupportScale : 0;
  const out: Stage1Out = {
    W_L: W(0),
    W_R: W(1),
    fzL: target.fzL,
    fzR: target.fzR,
    copL: target.copL,
    copR: target.copR,
    copZL: target.copZL,
    copZR: target.copZR,
    supportScale,
    copResidual,
    ankleReserveUsed: realBudget
      ? Math.max(0, Math.min(1, 1 - budget.ankleReserve))
      : Math.max(0, Math.min(1, 1 - minReserve)),
    gripBudget,
    footPoseBudget,
    hipTauReserveL: budget.hipTauReserveL,
    hipTauReserveR: budget.hipTauReserveR,
    kneeTauReserveL: budget.kneeTauReserveL,
    kneeTauReserveR: budget.kneeTauReserveR,
    hipScaleL: budget.hipScaleL,
    hipScaleR: budget.hipScaleR,
    kneeScaleL: budget.kneeScaleL,
    kneeScaleR: budget.kneeScaleR,
    feasible: target.feasible,
  };
  (globalThis as { __SQC_STAGE1_OUT?: unknown }).__SQC_STAGE1_OUT = out;
  {
    const riseCmd = (globalThis as { __SQC_RISE_CMD?: { p?: number; done?: number } }).__SQC_RISE_CMD;
    const p = Number(riseCmd?.p);
    if (riseCmd && riseCmd.done !== 1 && Number.isFinite(p)) {
      const auth = Math.max(0, Math.min(1, (1 - p) / 0.30));
      // 先保持当前躯干目标；真正起立目标要由关键帧提供，不能硬顶到 0。
      let torsoPitchTarget: number | undefined;
      let sum = 0, cnt = 0;
      for (const n of ['spine1', 'spine2', 'spine3'] as const) {
        const i = w.body.dofByName(n, 2);
        if (i >= 0) { sum += w.body.dofs[i]!.angle; cnt++; }
      }
      if (cnt > 0) torsoPitchTarget = sum / cnt;
      (globalThis as { __SQC_STAGE1_UPPER?: unknown }).__SQC_STAGE1_UPPER = {
        torsoPitchTarget,
        torsoPitchFF: 0,
        kp: Math.abs(num('SQC_STAGE1_UPPER_KP', 220)),
        kd: Math.abs(num('SQC_STAGE1_UPPER_KD', 36)),
        authority: 0,
      };
    } else {
      delete (globalThis as { __SQC_STAGE1_UPPER?: unknown }).__SQC_STAGE1_UPPER;
    }
  }
  return { target, out, plan };
}
