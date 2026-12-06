import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import type { SupportFeasibleSet } from './supportFeasibleSet';
import { buildLowerBodyDynamics } from './lowerBodyDynamics';
import { buildStage1Dynamics } from './stage1Dynamics';
import { support6dTau } from './support6dTau';

export interface FeasibleWVariant {
  target: SupportTarget;
  tau: { l: { hip: number; knee: number; ankle: number }; r: { hip: number; knee: number; ankle: number } };
  cost: number;
  fzL: number;
  fzR: number;
  copL: number;
  copR: number;
}

export interface FeasibleWResult {
  feasible: boolean;
  best: FeasibleWVariant | null;
  candidates: number;
  reason: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

function tauFor(
  w: World, st: Stage0State, target: SupportTarget,
): { ok: boolean; tau: FeasibleWVariant['tau'] } {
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
  const ok = Math.abs(tau.l.hip) <= capHip && Math.abs(tau.r.hip) <= capHip
    && Math.abs(tau.l.knee) <= capKnee && Math.abs(tau.r.knee) <= capKnee
    && Math.abs(tau.l.ankle) <= capAnkle && Math.abs(tau.r.ankle) <= capAnkle;
  return { ok, tau };
}

function dynamicResidual(
  w: World, st: Stage0State, fzL: number, fzR: number, fxL: number, fxR: number, total: number,
): { ok: boolean; residual: number; lift: number; xcom: number; supportMin: number; supportMax: number } {
  const mass = Math.max(1, w.sk.massTotal);
  const dt = Math.max(1e-4, w.dt);
  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const ax = (fxL + fxR) / mass;
  const vx1 = st.comVX + ax * dt;
  const x1 = st.comX + st.comVX * dt + 0.5 * ax * dt * dt;
  const xcom1 = x1 + vx1 / omega;
  const supportMin = Math.min(st.feet[0].supportMinX, st.feet[1].supportMinX);
  const supportMax = Math.max(st.feet[0].supportMaxX, st.feet[1].supportMaxX);
  const cop = (fzL * st.feet[0].supportCenterX + fzR * st.feet[1].supportCenterX) / Math.max(1, total);
  const zmpErr = Math.abs(xcom1 - cop);
  const margin = Math.min(xcom1 - supportMin, supportMax - xcom1);
  const liftTh = Math.abs(num('SQC_STAGE1_FEAS_LIFT_Y', 0.11));
  const lift = Math.max(
    st.feet[0].footY < liftTh && fzL < Math.abs(num('SQC_STAGE1_FEAS_LIFT_FZ', 0.12)) * mass * 9.81 ? 1 : 0,
    st.feet[1].footY < liftTh && fzR < Math.abs(num('SQC_STAGE1_FEAS_LIFT_FZ', 0.12)) * mass * 9.81 ? 1 : 0,
  );
  const residual = zmpErr + Math.max(0, -margin);
  return { ok: margin > -0.02 && lift === 0, residual, lift, xcom: xcom1, supportMin, supportMax };
}

export function searchFeasibleW(
  w: World, st: Stage0State, set: SupportFeasibleSet, net: { fy: number; copX: number; fx: number }, base: SupportTarget,
): FeasibleWResult {
  const [l, r] = set.feet;
  if (!l.active && !r.active) return { feasible: false, best: null, candidates: 0, reason: 'no-contact' };
  const total = Math.max(1, net.fy);
  const fzSteps = Math.max(2, Math.min(9, Math.round(Math.abs(num('SQC_STAGE1_FEAS_FZ_STEPS', 5)))));
  const copSteps = Math.max(2, Math.min(9, Math.round(Math.abs(num('SQC_STAGE1_FEAS_COP_STEPS', 5)))));
  const tol = Math.max(1e-4, Math.abs(num('SQC_STAGE1_FEAS_COP_TOL', 0.02)));
  const margin = Math.max(0, Math.abs(num('SQC_STAGE1_FEAS_COP_MARGIN', 0.003)));
  const tauMargin = Math.max(0, Math.abs(num('SQC_STAGE1_FEAS_TAU_MARGIN', 0)));
  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const xcom = st.comX + st.comVX / omega;
  let best: FeasibleWVariant | null = null;
  let count = 0;
  const midL = 0.5 * (l.copMinX + l.copMaxX);
  const midR = 0.5 * (r.copMinX + r.copMaxX);
  for (let a = 0; a <= fzSteps; a++) {
    const ratio = l.active && r.active ? a / fzSteps : l.active ? 1 : 0;
    const fzL = total * ratio;
    const fzR = total - fzL;
    if (!l.active && fzL > 1e-6) continue;
    if (!r.active && fzR > 1e-6) continue;
    if (fzL < l.fzMin - 1e-6 || fzL > l.fzMax + 1e-6 || fzR < r.fzMin - 1e-6 || fzR > r.fzMax + 1e-6) continue;
    for (let b = 0; b <= copSteps; b++) {
      const frac = b / copSteps;
      const copL = l.copMinX + margin + frac * Math.max(0, (l.copMaxX - l.copMinX) - 2 * margin);
      const copR = r.copMinX + margin + frac * Math.max(0, (r.copMaxX - r.copMinX) - 2 * margin);
      if (copL < l.copMinX || copL > l.copMaxX || copR < r.copMinX || copR > r.copMaxX) continue;
      const netCop = total > 1e-6 ? (copL * fzL + copR * fzR) / total : net.copX;
      const netErr = Math.abs(netCop - net.copX);
      if (netErr > tol) continue;
      const zmpErr = Math.abs(netCop - xcom);
      const tzL = (copL - l.footX) * fzL;
      const tzR = (copR - r.footX) * fzR;
      const fxL = clamp(net.fx * (total > 1e-6 ? fzL / total : 0.5), l.fxMin, l.fxMax);
      const fxR = clamp(net.fx * (total > 1e-6 ? fzR / total : 0.5), r.fxMin, r.fxMax);
      if (Math.abs(fxL) > l.mu * fzL + 1e-6 || Math.abs(fxR) > r.mu * fzR + 1e-6) continue;
      const dyn = num('SQC_STAGE1_FEAS_DYN', 0) !== 0
        ? dynamicResidual(w, st, fzL, fzR, fxL, fxR, total)
        : { ok: true, residual: 0, lift: 0, xcom: 0, supportMin: 0, supportMax: 0 };
      if (!dyn.ok) continue;
      const target: SupportTarget = {
        ...base, fzL, fzR, copL, copR,
        wrenches: [[fxL, fzL, 0, 0, 0, tzL], [fxR, fzR, 0, 0, 0, tzR]],
        feasible: true,
      };
      const t = tauFor(w, st, target);
      count++;
      if (!t.ok) continue;
      const hipCap = Math.abs(num('SQC_STAGE1_SOLVER_HIP_CAP', 800));
      const kneeCap = Math.abs(num('SQC_STAGE1_SOLVER_KNEE_CAP', 450));
      const ankleCap = Math.abs(num('SQC_STAGE1_SOLVER_ANKLE_CAP', 600));
      const hipMargin = Math.min(hipCap - Math.abs(t.tau.l.hip), hipCap - Math.abs(t.tau.r.hip));
      const kneeMargin = Math.min(kneeCap - Math.abs(t.tau.l.knee), kneeCap - Math.abs(t.tau.r.knee));
      const ankleMargin = Math.min(ankleCap - Math.abs(t.tau.l.ankle), ankleCap - Math.abs(t.tau.r.ankle));
      if (hipMargin < tauMargin || kneeMargin < tauMargin || ankleMargin < tauMargin) continue;
      const tauMarginNorm = Math.min(1, Math.min(hipMargin / Math.max(1, hipCap), Math.min(kneeMargin / Math.max(1, kneeCap), ankleMargin / Math.max(1, ankleCap))));
      const cost = Math.abs(copL - midL) + Math.abs(copR - midR)
        + Math.abs(fzL - fzR) / Math.max(1, total) + 4 * netErr
        + 0.5 * zmpErr + 0.5 * (1 - tauMarginNorm)
        + (num('SQC_STAGE1_FEAS_DYN_COST', 0) !== 0 ? 2 * dyn.residual : 0)
        + 0.5 * dyn.lift;
      if (!best || cost < best.cost) {
        best = { target, tau: t.tau, cost, fzL, fzR, copL, copR };
      }
    }
  }
  return best
    ? { feasible: true, best, candidates: count, reason: 'ok' }
    : { feasible: false, best: null, candidates: count, reason: 'no-tau-feasible' };
}
