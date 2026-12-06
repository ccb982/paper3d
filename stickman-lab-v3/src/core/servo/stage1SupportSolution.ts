import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import type { SupportBudget } from './supportBudget';
import { buildCentroidalNet } from './centroidalSupport';
import { buildSupportFeasibleSet } from './supportFeasibleSet';
import { searchSagittalWrench, type SagittalSearchOutput } from './supportSagittalSearch';
import { classifyContactPhase } from './stage1ContactPhase';
import { buildLowerBodyDynamics } from './lowerBodyDynamics';
import { buildStage1Dynamics } from './stage1Dynamics';
import { support6dTau } from './support6dTau';
import { searchFeasibleW } from './stage1FeasibleW';

export interface Stage1SupportSolution {
  target: SupportTarget;
  phase: ReturnType<typeof classifyContactPhase>;
  set: ReturnType<typeof buildSupportFeasibleSet>;
  net: ReturnType<typeof buildCentroidalNet>;
  sol: SagittalSearchOutput | null;
  feasible: boolean;
  reason: string;
  tau?: { l: { hip: number; knee: number; ankle: number }; r: { hip: number; knee: number; ankle: number } };
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function solveStage1Support(
  w: World,
  st: Stage0State,
  mass: number,
  budget: SupportBudget | null,
  base: SupportTarget,
): Stage1SupportSolution {
  const phase = classifyContactPhase(st);
  const set = buildSupportFeasibleSet(w, st, mass, budget);
  const net = buildCentroidalNet(w, st, mass);
  const doubleOnly = num('SQC_STAGE1_DOUBLE_ONLY', 0) !== 0;
  if (doubleOnly && phase.phase !== 'double') {
    return { target: base, phase, set, net, sol: null, feasible: false, reason: 'not-double' };
  }
  const feasible = searchFeasibleW(w, st, set, net, base);
  if (feasible.feasible && feasible.best) {
    const b = feasible.best;
    (globalThis as { __SQC_STAGE1_FEASIBLE_W?: unknown }).__SQC_STAGE1_FEASIBLE_W = { feasible, applied: 1 };
    return { target: b.target, phase, set, net, sol: null, feasible: true, reason: 'feasible-w', tau: b.tau };
  }
  (globalThis as { __SQC_STAGE1_FEASIBLE_W?: unknown }).__SQC_STAGE1_FEASIBLE_W = { feasible, applied: 0 };
  const sol = searchSagittalWrench({
    feet: [
      { side: 'l', active: st.feet[0].contact, footX: st.feet[0].footX, fzMin: set.feet[0].fzMin, fzMax: set.feet[0].fzMax, fxMin: set.feet[0].fxMin, fxMax: set.feet[0].fxMax, copMin: set.feet[0].copMinX, copMax: set.feet[0].copMaxX, mu: set.feet[0].mu },
      { side: 'r', active: st.feet[1].contact, footX: st.feet[1].footX, fzMin: set.feet[1].fzMin, fzMax: set.feet[1].fzMax, fxMin: set.feet[1].fxMin, fxMax: set.feet[1].fxMax, copMin: set.feet[1].copMinX, copMax: set.feet[1].copMaxX, mu: set.feet[1].mu },
    ],
    totalFz: net.fy,
    netCopX: net.copX,
    fxTotal: net.fx,
    fzSteps: Math.abs(num('SQC_STAGE1_SOLVER_FZ_STEPS', 5)),
    copSteps: Math.abs(num('SQC_STAGE1_SOLVER_COP_STEPS', 5)),
    netCopTol: Math.abs(num('SQC_STAGE1_SOLVER_COP_TOL', 0.02)),
    refFzL: base.fzL,
    refCopL: base.copL,
    refCopR: base.copR,
    maxFzFrac: Math.abs(num('SQC_STAGE1_SOLVER_MAX_FZ_FRAC', 0.15)),
    maxCopDelta: Math.abs(num('SQC_STAGE1_SOLVER_MAX_COP_DELTA', 0.02)),
  });
  if (!sol.feasible) {
    return { target: base, phase, set, net, sol, feasible: false, reason: 'no-wrench' };
  }
  const target: SupportTarget = {
    ...base,
    fzL: sol.feet[0].fy,
    fzR: sol.feet[1].fy,
    copL: sol.feet[0].cop,
    copR: sol.feet[1].cop,
    wrenches: [
      [sol.feet[0].fx, sol.feet[0].fy, 0, 0, 0, sol.feet[0].tz],
      [sol.feet[1].fx, sol.feet[1].fy, 0, 0, 0, sol.feet[1].tz],
    ],
    feasible: true,
  };
  const dyn = buildLowerBodyDynamics(w);
  const contact = new Array<number>(dyn.dofs.length).fill(0);
  for (const sd of ['l', 'r'] as const) {
    const f = sd === 'l' ? st.feet[0] : st.feet[1];
    if (!f.contact) continue;
    const wr = target.wrenches[sd === 'l' ? 0 : 1] ?? [0, 0, 0, 0, 0, 0];
    const stau = support6dTau({ w, side: sd, x: f.footX, y: f.footY, z: f.footZ, wrench: [wr[0] ?? 0, wr[1] ?? 0, wr[2] ?? 0, wr[3] ?? 0, wr[4] ?? 0, wr[5] ?? 0] });
    for (let k = 0; k < stau.dofs.length; k++) {
      const di = dyn.dofs.indexOf(stau.dofs[k]!);
      if (di >= 0) contact[di]! += stau.tau[k]!;
    }
  }
  const d = buildStage1Dynamics(w);
  const fs = num('SQC_STAGE1_FULL_SIGN', -1);
  const pick = (side: 'l' | 'r', joint: string): number => {
    const k = dyn.names.indexOf(`${joint}_${side}/2`);
    return k >= 0 ? fs * (dyn.gravity[k]! - contact[k]! + (num('SQC_STAGE1_SOLUTION_DYN', 0) !== 0 ? d.total[k]! : 0)) : 0;
  };
  const tau = {
    l: { hip: pick('l', 'hip'), knee: pick('l', 'knee'), ankle: pick('l', 'foot') },
    r: { hip: pick('r', 'hip'), knee: pick('r', 'knee'), ankle: pick('r', 'foot') },
  };
  const capHip = Math.abs(num('SQC_STAGE1_SOLVER_HIP_CAP', 800));
  const capKnee = Math.abs(num('SQC_STAGE1_SOLVER_KNEE_CAP', 450));
  const capAnkle = Math.abs(num('SQC_STAGE1_SOLVER_ANKLE_CAP', 600));
  const tauOk = Math.abs(tau.l.hip) <= capHip && Math.abs(tau.r.hip) <= capHip
    && Math.abs(tau.l.knee) <= capKnee && Math.abs(tau.r.knee) <= capKnee
    && Math.abs(tau.l.ankle) <= capAnkle && Math.abs(tau.r.ankle) <= capAnkle;
  (globalThis as { __SQC_STAGE1_SOLUTION?: unknown }).__SQC_STAGE1_SOLUTION = {
    tau, target, phase, set, net, sol, applied: tauOk ? 1 : 0,
    tauOk, caps: { hip: capHip, knee: capKnee, ankle: capAnkle },
  };
  if (!tauOk) {
    return { target: base, phase, set, net, sol, feasible: false, reason: 'tau-limit', tau };
  }
  return { target, phase, set, net, sol, feasible: true, reason: 'ok', tau };
}
