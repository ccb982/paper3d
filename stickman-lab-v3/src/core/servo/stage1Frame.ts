import type { World } from '../world';
import type { Stage0State, Stage1Out, SupportTarget } from './pipelineTypes';
import { buildStage1Target } from './stage1Support';
import { buildSupportBudget } from './supportBudget';
import { setSupportBudget } from './supportBudgetContext';
import { allocateFootLoads, type FootLoadPlan } from './footLoadAllocator';
import { buildSupportFeasibleSet } from './supportFeasibleSet';
import { solveSupport6d } from './support6dSolve';
import { chooseHumanSagittalReference, solveSagittalWrench } from './supportSagittalSolve';
import { searchSagittalWrench } from './supportSagittalSearch';
import { buildCentroidalNet } from './centroidalSupport';
import { buildSquatSupportPlan } from './squatSupportPlan';
import { projectSupportWrench, rateLimitProject, type ProjectFoot } from './supportWrenchProject';
import { stage1BackwardGuard } from './stage1BackwardGuard';
import { classifyContactPhase } from './stage1ContactPhase';
import { solveStage1Support } from './stage1SupportSolution';
import { applyHorizontalFx, buildHorizontalFx, type HorizontalFxRef } from './horizontalFxFeedforward';

export interface Stage1FrameOutput {
  target: SupportTarget;
  out: Stage1Out;
  plan: FootLoadPlan;
}

const _p0Prev = new WeakMap<World, [ProjectFoot, ProjectFoot]>();
const _lastStage1Target = new WeakMap<World, SupportTarget>();
const _lastDoubleTarget = new WeakMap<World, SupportTarget>();
const _lastFeasibleSolverTarget = new WeakMap<World, SupportTarget>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function stage1Frame(w: World, st: Stage0State, mass: number, comRef?: HorizontalFxRef | null): Stage1FrameOutput {
  const contactPhase = classifyContactPhase(st);
  (globalThis as { __SQC_CONTACT_PHASE?: unknown }).__SQC_CONTACT_PHASE = contactPhase;
  const budget = buildSupportBudget(w, st, mass);
  const base = buildStage1Target(w, st, mass, budget);
  const plan = allocateFootLoads(w, st, base, mass);
  let target = plan.target;
  if (num('SQC_STAGE1_P0', 0) !== 0) {
    const hi = w.body.dofByName('hip_l', 2);
    const hipQ = hi >= 0 ? Math.abs(w.body.dofs[hi]!.angle) : 0;
    const hv = hi >= 0 ? w.body.dofs[hi]!.vel : 0;
    const plan = buildSquatSupportPlan(st, mass, hipQ, hv);
    const cur: [ProjectFoot, ProjectFoot] = [
      {
        side: 'l', active: st.feet[0].contact, footX: st.feet[0].footX,
        fx: target.wrenches[0]?.[0] ?? 0, fy: target.fzL, tz: target.wrenches[0]?.[5] ?? 0,
        copMin: st.feet[0].supportMinX, copMax: st.feet[0].supportMaxX, mu: 0.7,
      },
      {
        side: 'r', active: st.feet[1].contact, footX: st.feet[1].footX,
        fx: target.wrenches[1]?.[0] ?? 0, fy: target.fzR, tz: target.wrenches[1]?.[5] ?? 0,
        copMin: st.feet[1].supportMinX, copMax: st.feet[1].supportMaxX, mu: 0.7,
      },
    ];
    const sol = projectSupportWrench({
      feet: cur, fx: plan.fx, fy: plan.fy, mz: plan.mz,
      iterations: Math.abs(num('SQC_STAGE1_P0_ITERS', 4)),
    });
    let appliedFeet = sol.feet;
    const prev = _p0Prev.get(w);
    if (prev && num('SQC_STAGE1_P0_RATE', 1) !== 0) {
      appliedFeet = rateLimitProject(
        prev, sol.feet, w.dt,
        Math.abs(num('SQC_STAGE1_P0_FZ_RATE', 1500)),
        Math.abs(num('SQC_STAGE1_P0_FX_RATE', 400)),
        Math.abs(num('SQC_STAGE1_P0_COP_RATE', 0.08)),
      );
    }
    _p0Prev.set(w, appliedFeet);
    if (sol.feasible) {
      target = {
        ...target,
        fzL: appliedFeet[0].fy, fzR: appliedFeet[1].fy,
        copL: appliedFeet[0].footX + (appliedFeet[0].fy > 1e-6 ? appliedFeet[0].tz / appliedFeet[0].fy : 0),
        copR: appliedFeet[1].footX + (appliedFeet[1].fy > 1e-6 ? appliedFeet[1].tz / appliedFeet[1].fy : 0),
        wrenches: [
          [appliedFeet[0].fx, appliedFeet[0].fy, 0, 0, 0, appliedFeet[0].tz],
          [appliedFeet[1].fx, appliedFeet[1].fy, 0, 0, 0, appliedFeet[1].tz],
        ],
      };
    }
    (globalThis as { __SQC_STAGE1_P0?: unknown }).__SQC_STAGE1_P0 = { plan, sol, appliedFeet, applied: sol.feasible ? 1 : 0 };
  }
  if (num('SQC_STAGE1_CENTROIDAL', 0) !== 0) {
    const set = buildSupportFeasibleSet(w, st, mass, budget);
    const net = buildCentroidalNet(w, st, mass);
    const sol = searchSagittalWrench({
      feet: [
        { side: 'l', active: st.feet[0].contact, footX: st.feet[0].footX, fzMin: set.feet[0].fzMin, fzMax: set.feet[0].fzMax, fxMin: set.feet[0].fxMin, fxMax: set.feet[0].fxMax, copMin: set.feet[0].copMinX, copMax: set.feet[0].copMaxX, mu: set.feet[0].mu },
        { side: 'r', active: st.feet[1].contact, footX: st.feet[1].footX, fzMin: set.feet[1].fzMin, fzMax: set.feet[1].fzMax, fxMin: set.feet[1].fxMin, fxMax: set.feet[1].fxMax, copMin: set.feet[1].copMinX, copMax: set.feet[1].copMaxX, mu: set.feet[1].mu },
      ],
      totalFz: net.fy,
      netCopX: net.copX,
      fxTotal: net.fx,
      fzSteps: Math.abs(num('SQC_STAGE1_CENT_FZ_STEPS', 5)),
      copSteps: Math.abs(num('SQC_STAGE1_CENT_COP_STEPS', 5)),
      netCopTol: Math.abs(num('SQC_STAGE1_CENT_COP_TOL', 0.02)),
      refFzL: target.fzL,
      refCopL: target.copL,
      refCopR: target.copR,
      maxFzFrac: Math.abs(num('SQC_STAGE1_CENT_MAX_FZ_FRAC', 0.15)),
      maxCopDelta: Math.abs(num('SQC_STAGE1_CENT_MAX_COP_DELTA', 0.02)),
    });
    if (sol.feasible) {
      target = {
        ...target,
        fzL: sol.feet[0].fy, fzR: sol.feet[1].fy, copL: sol.feet[0].cop, copR: sol.feet[1].cop,
        wrenches: [
          [sol.feet[0].fx, sol.feet[0].fy, 0, 0, 0, sol.feet[0].tz],
          [sol.feet[1].fx, sol.feet[1].fy, 0, 0, 0, sol.feet[1].tz],
        ],
      };
    }
    (globalThis as { __SQC_STAGE1_CENTROIDAL?: unknown }).__SQC_STAGE1_CENTROIDAL = { net, sol, applied: sol.feasible ? 1 : 0, set };
  }
  if (num('SQC_STAGE1_SEARCH', 0) !== 0) {
    const set = buildSupportFeasibleSet(w, st, mass, budget);
    const netCopX = (target.copL * target.fzL + target.copR * target.fzR) / Math.max(1e-6, target.fzL + target.fzR);
    const fxTotal = (target.wrenches[0]?.[0] ?? 0) + (target.wrenches[1]?.[0] ?? 0);
    const sol = searchSagittalWrench({
      feet: [
        { side: 'l', active: st.feet[0].contact, footX: st.feet[0].footX, fzMin: set.feet[0].fzMin, fzMax: set.feet[0].fzMax, fxMin: set.feet[0].fxMin, fxMax: set.feet[0].fxMax, copMin: set.feet[0].copMinX, copMax: set.feet[0].copMaxX, mu: set.feet[0].mu },
        { side: 'r', active: st.feet[1].contact, footX: st.feet[1].footX, fzMin: set.feet[1].fzMin, fzMax: set.feet[1].fzMax, fxMin: set.feet[1].fxMin, fxMax: set.feet[1].fxMax, copMin: set.feet[1].copMinX, copMax: set.feet[1].copMaxX, mu: set.feet[1].mu },
      ],
      totalFz: target.fzL + target.fzR,
      netCopX,
      fxTotal,
      fzSteps: Math.abs(num('SQC_STAGE1_SEARCH_FZ_STEPS', 5)),
      copSteps: Math.abs(num('SQC_STAGE1_SEARCH_COP_STEPS', 5)),
      netCopTol: Math.abs(num('SQC_STAGE1_SEARCH_COP_TOL', 0.02)),
    });
    if (sol.feasible) {
      target = {
        ...target,
        fzL: sol.feet[0].fy, fzR: sol.feet[1].fy, copL: sol.feet[0].cop, copR: sol.feet[1].cop,
        wrenches: [
          [sol.feet[0].fx, sol.feet[0].fy, 0, 0, 0, sol.feet[0].tz],
          [sol.feet[1].fx, sol.feet[1].fy, 0, 0, 0, sol.feet[1].tz],
        ],
      };
    }
    (globalThis as { __SQC_STAGE1_SEARCH?: unknown }).__SQC_STAGE1_SEARCH = { sol, applied: sol.feasible ? 1 : 0, set };
  }
  if (num('SQC_STAGE1_SAGITTAL_HUMAN', 0) !== 0) {
    const set = buildSupportFeasibleSet(w, st, mass, budget);
    const fxTotal = (target.wrenches[0]?.[0] ?? 0) + (target.wrenches[1]?.[0] ?? 0);
    const netCopX = (target.copL * target.fzL + target.copR * target.fzR) / Math.max(1e-6, target.fzL + target.fzR);
    const refFeet = chooseHumanSagittalReference([
      { side: 'l', active: st.feet[0].contact, footX: st.feet[0].footX, fx: 0, fy: 0, tz: 0, copMin: set.feet[0].copMinX, copMax: set.feet[0].copMaxX, mu: set.feet[0].mu },
      { side: 'r', active: st.feet[1].contact, footX: st.feet[1].footX, fx: 0, fy: 0, tz: 0, copMin: set.feet[1].copMinX, copMax: set.feet[1].copMaxX, mu: set.feet[1].mu },
    ], target.fzL + target.fzR);
    const sol = solveSagittalWrench({
      feet: refFeet,
      fxTotal,
      fyTotal: target.fzL + target.fzR,
      tzTotal: target.copL * target.fzL + target.copR * target.fzR,
    });
    if (sol.feasible) {
      target = {
        ...target,
        fzL: sol.feet[0].fy, fzR: sol.feet[1].fy,
        copL: sol.feet[0].footX + (sol.feet[0].fy > 1e-6 ? sol.feet[0].tz / sol.feet[0].fy : 0),
        copR: sol.feet[1].footX + (sol.feet[1].fy > 1e-6 ? sol.feet[1].tz / sol.feet[1].fy : 0),
        wrenches: [
          [sol.feet[0].fx, sol.feet[0].fy, 0, 0, 0, sol.feet[0].tz],
          [sol.feet[1].fx, sol.feet[1].fy, 0, 0, 0, sol.feet[1].tz],
        ],
      };
    }
    (globalThis as { __SQC_STAGE1_SAGITTAL_HUMAN?: unknown }).__SQC_STAGE1_SAGITTAL_HUMAN = { sol, applied: sol.feasible ? 1 : 0, set };
  }
  if (num('SQC_STAGE1_SAGITTAL', 0) !== 0) {
    const tzL = (target.wrenches[0]?.[5] ?? 0);
    const tzR = (target.wrenches[1]?.[5] ?? 0);
    const sol = solveSagittalWrench({
      feet: [
        { side: 'l', active: st.feet[0].contact, footX: st.feet[0].footX, fx: target.wrenches[0]?.[0] ?? 0, fy: target.fzL, tz: tzL, copMin: st.feet[0].supportMinX, copMax: st.feet[0].supportMaxX, mu: 0.7 },
        { side: 'r', active: st.feet[1].contact, footX: st.feet[1].footX, fx: target.wrenches[1]?.[0] ?? 0, fy: target.fzR, tz: tzR, copMin: st.feet[1].supportMinX, copMax: st.feet[1].supportMaxX, mu: 0.7 },
      ],
      fxTotal: (target.wrenches[0]?.[0] ?? 0) + (target.wrenches[1]?.[0] ?? 0),
      fyTotal: target.fzL + target.fzR,
      tzTotal: tzL + st.feet[0].footX * target.fzL + tzR + st.feet[1].footX * target.fzR,
    });
    if (sol.feasible) {
      target = {
        ...target,
        fzL: sol.feet[0].fy, fzR: sol.feet[1].fy,
        copL: sol.feet[0].footX + (sol.feet[0].fy > 1e-6 ? sol.feet[0].tz / sol.feet[0].fy : 0),
        copR: sol.feet[1].footX + (sol.feet[1].fy > 1e-6 ? sol.feet[1].tz / sol.feet[1].fy : 0),
        wrenches: [
          [sol.feet[0].fx, sol.feet[0].fy, 0, 0, 0, sol.feet[0].tz],
          [sol.feet[1].fx, sol.feet[1].fy, 0, 0, 0, sol.feet[1].tz],
        ],
      };
    }
    (globalThis as { __SQC_STAGE1_SAGITTAL?: unknown }).__SQC_STAGE1_SAGITTAL = { sol, applied: sol.feasible ? 1 : 0 };
  }
  if (num('SQC_STAGE1_6D', 0) !== 0) {
    const set = buildSupportFeasibleSet(w, st, mass, budget);
    const sol = solveSupport6d({
      feasible: set,
      totalFz: target.fzL + target.fzR,
      netCopX: (target.copL * target.fzL + target.copR * target.fzR) / Math.max(1e-6, target.fzL + target.fzR),
      fxTotal: (target.wrenches[0]?.[0] ?? 0) + (target.wrenches[1]?.[0] ?? 0),
      copL: target.copL,
      copR: target.copR,
    });
    if (sol.feasible) {
      target = {
        ...target,
        fzL: sol.fz[0], fzR: sol.fz[1], copL: sol.cop[0], copR: sol.cop[1],
        wrenches: sol.wrenches,
      };
    }
    (globalThis as { __SQC_STAGE1_6D?: unknown }).__SQC_STAGE1_6D = {
      set, sol, applied: sol.feasible ? 1 : 0,
    };
  }
  if (num('SQC_STAGE1_NO_BACK', 0) !== 0) {
    const hi = w.body.dofByName('hip_l', 2);
    const hipAngle = hi >= 0 ? Math.abs(w.body.dofs[hi]!.angle) : 0;
    const hipVel = hi >= 0 ? w.body.dofs[hi]!.vel : 0;
    const guard = stage1BackwardGuard({
      hipAngle, hipVel, comVX: st.comVX,
      contact: !!st.feet[0].contact || !!st.feet[1].contact,
    });
    if (guard.risk) {
      if (num('SQC_STAGE1_RECOVER_FX', 0) !== 0) {
        const kp = Math.abs(num('SQC_STAGE1_RECOVER_KP', 20));
        const kd = Math.abs(num('SQC_STAGE1_RECOVER_KD', 4));
        const cap = Math.abs(num('SQC_STAGE1_RECOVER_CAP', 3));
        const ax = -kp * st.comX - kd * st.comVX;
        const fxTotal = Math.max(0, Math.min(cap, ax)) * mass;
        const half = fxTotal * 0.5;
        target.wrenches[0]![0] = (target.wrenches[0]?.[0] ?? 0) + half;
        target.wrenches[1]![0] = (target.wrenches[1]?.[0] ?? 0) + half;
        (globalThis as { __SQC_STAGE1_NO_BACK?: unknown }).__SQC_STAGE1_NO_BACK = { guard, recoverFx: fxTotal, held: false };
      } else {
        const prev = _lastStage1Target.get(w);
        if (prev) target = prev;
        (globalThis as { __SQC_STAGE1_NO_BACK?: unknown }).__SQC_STAGE1_NO_BACK = { guard, held: !!prev };
      }
    } else {
      _lastStage1Target.set(w, target);
      (globalThis as { __SQC_STAGE1_NO_BACK?: unknown }).__SQC_STAGE1_NO_BACK = { guard, held: false };
    }
  }
  if (num('SQC_STAGE1_SOLVER', 0) !== 0) {
    const solution = solveStage1Support(w, st, mass, budget, target);
    if (solution.feasible) {
      target = solution.target;
      _lastFeasibleSolverTarget.set(w, target);
    } else {
      const prev = _lastFeasibleSolverTarget.get(w);
      if (prev) target = prev;
    }
    (globalThis as { __SQC_STAGE1_SOLVER?: unknown }).__SQC_STAGE1_SOLVER = { solution, applied: solution.feasible ? 1 : 0 };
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
  // Horizontal fx is feedforward: it is not a vertical support target and does
  // not search fz/CoP. Apply it only after the final support target exists.
  const fx = buildHorizontalFx({ w, st, mass, target, ref: comRef });
  target = applyHorizontalFx(target, fx);
  (globalThis as { __SQC_STAGE1?: unknown }).__SQC_STAGE1 = { ...target, footLoadActive: plan.active ? 1 : 0, fxActive: fx.active ? 1 : 0 };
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
  const supportScale = !target.feasible
    ? 0
    : realBudget
      ? Math.max(0, Math.min(1, budget.supportScale))
      : Math.max(0, Math.min(1, minReserve / 0.15));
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
    feasible: target.feasible,
  };
  (globalThis as { __SQC_STAGE1_OUT?: unknown }).__SQC_STAGE1_OUT = out;
  return { target, out, plan };
}
