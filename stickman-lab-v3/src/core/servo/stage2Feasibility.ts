import type { World } from '../world';
import type { Stage2State } from './stage2Detect';
import { getStage0IfCurrent } from './stage0Frame';

export interface Stage2Feasibility {
  ok: boolean;
  ik: boolean;
  acc: boolean;
  tau: boolean;
  cop: boolean;
  fz: boolean;
  ikErr: number;
  accMax: number;
  tauUtil: number;
  tauReq: number;
  tauReqUtil: number;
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
  const hipKp = Math.abs(num('SQC_S2_FEAS_HIP_KP', 1200));
  const hipKd = Math.abs(num('SQC_S2_FEAS_HIP_KD', 20));
  const kneeKp = Math.abs(num('SQC_S2_FEAS_KNEE_KP', 170));
  const kneeKd = Math.abs(num('SQC_S2_FEAS_KNEE_KD', 8));
  const reqHip = Math.max(
    hipKp * Math.abs(st.l.hip.err) + hipKd * Math.abs(st.l.hip.qd),
    hipKp * Math.abs(st.r.hip.err) + hipKd * Math.abs(st.r.hip.qd),
  );
  const reqKnee = Math.max(
    kneeKp * Math.abs(st.l.knee.err) + kneeKd * Math.abs(st.l.knee.qd),
    kneeKp * Math.abs(st.r.knee.err) + kneeKd * Math.abs(st.r.knee.qd),
  );
  const tauReq = Math.max(reqHip, reqKnee);
  const tauReqUtil = Math.max(reqHip / 800, reqKnee / 450);
  const ikErr = Math.max(
    Math.abs(st.l.hip.err), Math.abs(st.r.hip.err),
    Math.abs(st.l.knee.err), Math.abs(st.r.knee.err),
  );
  const accMax = Math.max(
    Math.abs(st.l.hip.qdd), Math.abs(st.r.hip.qdd),
    Math.abs(st.l.knee.qdd), Math.abs(st.r.knee.qdd),
  );
  const st0g = getStage0IfCurrent(w);
  const fzTotal = Math.max(0, st0g.feet[0]!.sensor.fz) + Math.max(0, st0g.feet[1]!.sensor.fz);
  const acc = accMax <= Math.abs(num('SQC_S2_FEAS_ACC', 80));
  const ik = ikErr <= Math.abs(num('SQC_S2_FEAS_IK', 0.35));
  const tau = tauUtil <= Math.abs(num('SQC_S2_FEAS_TAU', 0.90)) && tauReqUtil <= Math.abs(num('SQC_S2_FEAS_REQ_TAU', 0.90));
  const cop = st.copMargin >= Math.abs(num('SQC_S2_FEAS_COP', 0.002));
  const fz = fzTotal >= Math.abs(num('SQC_S2_FEAS_FZ', 300));
  const reasons: string[] = [];
  if (!acc) reasons.push('acc');
  if (!ik) reasons.push('ik');
  if (!tau) reasons.push('tau');
  if (!cop) reasons.push('cop');
  if (!fz) reasons.push('fz');
  return { ok: acc && ik && tau && cop && fz, ik, acc, tau, cop, fz, ikErr, accMax, tauUtil, tauReq, tauReqUtil, copMargin: st.copMargin, fzTotal, reason: reasons.join(',') || 'ok' };
}
