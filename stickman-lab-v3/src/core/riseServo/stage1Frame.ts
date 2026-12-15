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
  (globalThis as { __SQC_STAGE1_COP_TRACE?: unknown }).__SQC_STAGE1_COP_TRACE = {
    t: +w.clock.toFixed(3), phase: contactPhase.phase,
    p: Number.isFinite(riseP) ? +riseP.toFixed(3) : null,
    base: { copL: +base.copL.toFixed(4), copR: +base.copR.toFixed(4), fzL: +base.fzL.toFixed(1), fzR: +base.fzR.toFixed(1) },
    plan: { copL: +plan.target.copL.toFixed(4), copR: +plan.target.copR.toFixed(4), fzL: +plan.target.fzL.toFixed(1), fzR: +plan.target.fzR.toFixed(1) },
    constrained: { copL: +constrained.target.copL.toFixed(4), copR: +constrained.target.copR.toFixed(4), feasible: constrained.feasible ? 1 : 0, reason: constrained.reason, stepSide: constrained.stepSide ?? null },
    final: { copL: +target.copL.toFixed(4), copR: +target.copR.toFixed(4), fzL: +target.fzL.toFixed(1), fzR: +target.fzR.toFixed(1) },
    dyn: dyn ? { copX: +dyn.copX.toFixed(4), copZ: +dyn.copZ.toFixed(4), phase: dyn.phase, gate: +dyn.gate.toFixed(3) } : null,
  };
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
  // Closed-loop support observation: CoP/friction/moment/anchor margins from the
  // same step's Stage0 snapshot. This is the support solve's acceptance layer;
  // it never writes torque and never replaces the per-leg PD.
  {
    const foot = (i: 0 | 1) => st.feet[i];
    // Handoff-continuity baseline: the anchor was captured before handoff and
    // must NOT be reset at handoff. Any anchor error already present in the
    // handoff snapshot is accepted as the baseline; only error growth beyond
    // that baseline is a support-quality degradation.
    const hFeet = (globalThis as { __SQC_RISE_HANDOFF?: { feet?: Array<{ anchorError?: number } | null> } }).__SQC_RISE_HANDOFF?.feet;
    const baseAnchorErr = Math.max(0, ...(hFeet ?? []).map((x) => Number(x?.anchorError ?? 0) || 0));
    const extraAnchorTol = Math.abs(num('SQR_RISE_ANCHOR_EXTRA_TOL', 0.015));
    const anchorTol = Math.max(0.02, baseAnchorErr + extraAnchorTol);
    const copMargin = Math.min(foot(0).copMarginNorm, foot(1).copMarginNorm);
    const frictionMargin = Math.min(foot(0).frictionMargin, foot(1).frictionMargin);
    const sensor = (i: 0 | 1) => st.feet[i].sensor;
    const rollMargin = Math.min(
      (sensor(0).copHalfZ - Math.abs(sensor(0).copZFiltered - foot(0).footZ)) / Math.max(1e-3, sensor(0).copHalfZ),
      (sensor(1).copHalfZ - Math.abs(sensor(1).copZFiltered - foot(1).footZ)) / Math.max(1e-3, sensor(1).copHalfZ),
    );
    const pitchMargin = Math.min(
      (sensor(0).copHalfX - Math.abs(sensor(0).copXFiltered - foot(0).footX)) / Math.max(1e-3, sensor(0).copHalfX),
      (sensor(1).copHalfX - Math.abs(sensor(1).copXFiltered - foot(1).footX)) / Math.max(1e-3, sensor(1).copHalfX),
    );
    const momentMargin = Math.min(rollMargin, pitchMargin);
    const anchorErr = Math.max(foot(0).anchorError, foot(1).anchorError);
    const contact = foot(0).contact && foot(1).contact;
    const reasons: string[] = [];
    if (!contact) reasons.push('contact');
    if (!target.feasible) reasons.push('target-infeasible');
    if (copMargin < 0.08) reasons.push('cop-margin');
    if (frictionMargin < 0.05) reasons.push('friction-margin');
    if (momentMargin < 0.10) reasons.push('moment-margin');
    if (anchorErr > anchorTol) reasons.push('anchor');
    const solveValid = contact && target.feasible && reasons.length === 0;
    (globalThis as { __SQC_SUPPORT_SOLVE?: unknown }).__SQC_SUPPORT_SOLVE = {
      t: +w.clock.toFixed(4), valid: solveValid ? 1 : 0, reasons,
      contact, copMargin: +copMargin.toFixed(4), frictionMargin: +frictionMargin.toFixed(4),
      momentMargin: +momentMargin.toFixed(4), rollMargin: +rollMargin.toFixed(4), pitchMargin: +pitchMargin.toFixed(4),
      anchorErr: +anchorErr.toFixed(4), anchorTol: +anchorTol.toFixed(4), baseAnchorErr: +baseAnchorErr.toFixed(4),
      fzShareL: +(target.fzL / Math.max(1, target.fzL + target.fzR)).toFixed(4),
    };
  }
  return { target, out, plan };
}
