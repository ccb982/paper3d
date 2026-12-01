import type { World } from '../world';
import type { Stage2State } from './stage2Detect';

export interface Stage2Feasibility {
  ok: boolean;
  ik: boolean;
  tau: boolean;
  cop: boolean;
  fz: boolean;
  ikErr: number;
  tauUtil: number;
  copMargin: number;
  fzTotal: number;
  reason: string;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function checkStage2Feasibility(w: World, st: Stage2State): Stage2Feasibility {
  const names = ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r'];
  let tauUtil = 0;
  for (const n of names) {
    const i = w.body.dofByName(n, 2);
    if (i < 0) continue;
    const d = w.body.dofs[i]!;
    tauUtil = Math.max(tauUtil, Math.abs(w.executor.ledger[i]?.applied ?? 0) / Math.max(1, d.tauMax));
  }
  const ikErr = Math.max(
    Math.abs(st.l.hip.err), Math.abs(st.r.hip.err),
    Math.abs(st.l.knee.err), Math.abs(st.r.knee.err),
  );
  const fzTotal = Math.max(0, w.body.footNormalForce('l', w.dt)) + Math.max(0, w.body.footNormalForce('r', w.dt));
  const ik = ikErr <= Math.abs(num('SQC_S2_FEAS_IK', 0.35));
  const tau = tauUtil <= Math.abs(num('SQC_S2_FEAS_TAU', 0.90));
  const cop = st.copMargin >= Math.abs(num('SQC_S2_FEAS_COP', 0.002));
  const fz = fzTotal >= Math.abs(num('SQC_S2_FEAS_FZ', 300));
  const reasons: string[] = [];
  if (!ik) reasons.push('ik');
  if (!tau) reasons.push('tau');
  if (!cop) reasons.push('cop');
  if (!fz) reasons.push('fz');
  return { ok: ik && tau && cop && fz, ik, tau, cop, fz, ikErr, tauUtil, copMargin: st.copMargin, fzTotal, reason: reasons.join(',') || 'ok' };
}
