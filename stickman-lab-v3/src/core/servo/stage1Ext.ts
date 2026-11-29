import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { sampleFootContact } from './footContact';
import { solveStaticLegTorques } from './legInverseDynamics';
import { ankleSupportCommand } from './ankleSupportCommand';
import { propose, PRI, PROPOSALS, PROPOSAL_BUS_ID } from '../proposalBus';
import { stage1PoseGuard } from './stage1PoseGuard';
import { buildLowerBodyDynamics } from './lowerBodyDynamics';
import { support6dTau } from './support6dTau';
import { buildLegJacobian6, legMassMatrix, projectContactNullM } from './contact6d';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function applyStage1Ext(w: World, st: Stage0State, target: SupportTarget): void {
  if (!target.feasible) { (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { feasible: 0 }; return; }
  const out: Record<string, unknown> = {};
  let nProposal = 0;
  const guardOn = num('SQC_STAGE1_POSE_GUARD', 0) !== 0;
  const guard = guardOn ? stage1PoseGuard({ w, st, margin: Math.abs(num('SQC_STAGE1_POSE_ERR', 0.12)) }) : { maxErr: 0, scale: 1, ok: true };
  (globalThis as { __SQC_STAGE1_POSE_GUARD?: unknown }).__SQC_STAGE1_POSE_GUARD = guard;
  for (const side of ['l', 'r'] as const) {
    const f = side === 'l' ? st.feet[0] : st.feet[1];
    if (!f.contact) continue;
    const fz = (side === 'l' ? target.fzL : target.fzR) * guard.scale;
    const cop = side === 'l' ? target.copL : target.copR;
    const copZ = side === 'l' ? target.copZL : target.copZR;
    const fc = sampleFootContact(w, side);
    let id = solveStaticLegTorques(w, side, { ...fc, copX: cop, copZ }, fz, {}, {}, [], 0);
    if (num('SQC_STAGE1_FULL_ID', 1) !== 0) {
      const staticId = { ...id };
      const dyn = buildLowerBodyDynamics(w);
      const contact = new Array<number>(dyn.dofs.length).fill(0);
      for (const sd of ['l', 'r'] as const) {
        const f2 = sd === 'l' ? st.feet[0] : st.feet[1];
        if (!f2.contact) continue;
        const fz2 = sd === 'l' ? target.fzL : target.fzR;
        const c2 = sd === 'l' ? target.copL : target.copR;
        const tz = (c2 - f2.footX) * fz2;
        const stau = support6dTau({ w, side: sd, x: f2.footX, y: f2.footY, z: f2.footZ, wrench: [0, fz2, 0, 0, 0, tz] });
        for (let k = 0; k < stau.dofs.length; k++) {
          const di = dyn.dofs.indexOf(stau.dofs[k]!);
          if (di >= 0) contact[di]! += stau.tau[k]!;
        }
      }
      const tauMap = new Map<string, number>();
      const ma = (globalThis as { __MOTION_ACC?: Record<string, number> }).__MOTION_ACC ?? {};
      const planOn = num('SQC_STAGE1_QDD_PLAN', 0) !== 0;
      const qddPlan = dyn.dofs.map((_, k) => {
        if (!planOn) return 0;
        const n = dyn.names[k] ?? '';
        if (n === `hip_${side}/2`) return ma.hip2Acc ?? 0;
        if (n === `knee_${side}/2`) return ma.knee2Acc ?? 0;
        if (n === `foot_${side}/2`) return ma.ankle2Acc ?? 0;
        return 0;
      });
      for (let k = 0; k < dyn.dofs.length; k++) {
        let mq = 0;
        for (let j = 0; j < dyn.dofs.length; j++) mq += dyn.M[k]![j]! * qddPlan[j]!;
        tauMap.set(dyn.names[k]!, mq + dyn.gravity[k]! - contact[k]!);
      }
      const fs = num('SQC_STAGE1_FULL_SIGN', -1);
      id = {
        ...id,
        hip: fs * (tauMap.get(`hip_${side}/2`) ?? id.hip),
        knee: fs * (tauMap.get(`knee_${side}/2`) ?? id.knee),
        ankle: fs * (tauMap.get(`foot_${side}/2`) ?? id.ankle),
      };
      const gdbg = globalThis as { __SQC_STAGE1_FULL_DEBUG?: Record<string, unknown> };
      gdbg.__SQC_STAGE1_FULL_DEBUG = gdbg.__SQC_STAGE1_FULL_DEBUG ?? {};
      gdbg.__SQC_STAGE1_FULL_DEBUG[side] = {
        staticHip: staticId.hip, staticKnee: staticId.knee, staticAnkle: staticId.ankle,
        fullHip: id.hip, fullKnee: id.knee, fullAnkle: id.ankle,
        gravHip: dyn.gravity[dyn.names.indexOf(`hip_${side}/2`)] ?? 0,
        gravKnee: dyn.gravity[dyn.names.indexOf(`knee_${side}/2`)] ?? 0,
        contactHip: contact[dyn.names.indexOf(`hip_${side}/2`)] ?? 0,
        contactKnee: contact[dyn.names.indexOf(`knee_${side}/2`)] ?? 0,
      };
    }
    if (num('SQC_STAGE1_NULL', 0) !== 0) {
      const jac = buildLegJacobian6(w, side, f.footX, f.footY, f.footZ);
      const mm = legMassMatrix(w, side);
      const tauJoint = new Array<number>(jac.dofs.length).fill(0);
      for (let k = 0; k < jac.dofs.length; k++) {
        const n = jac.names[k] ?? '';
        if (n === `hip_${side}/2`) tauJoint[k] = id.hip;
        else if (n === `knee_${side}/2`) tauJoint[k] = id.knee;
        else if (n === `foot_${side}/2`) tauJoint[k] = id.ankle;
      }
      const projected = projectContactNullM(jac, mm.M, tauJoint);
      const pick = (name: string): number => {
        const k = jac.names.findIndex((n) => n === name);
        return k >= 0 ? projected[k]! : 0;
      };
      id = { ...id, hip: pick(`hip_${side}/2`), knee: pick(`knee_${side}/2`), ankle: pick(`foot_${side}/2`) };
    }
    const ankle = ankleSupportCommand({
      fzDes: fz, fzAct: f.fz, copDes: cop, copAct: f.copX, copVel: 0,
      ankleX: f.footX, copMin: f.footX - Math.abs(fc.copHalfX), copMax: f.footX + Math.abs(fc.copHalfX),
      tauMax: Math.abs(num('SQC_STAGE1_ANKLE_CAP', 60)),
      kp: Math.abs(num('SQC_STAGE1_ANKLE_KP', 8)),
      kd: Math.abs(num('SQC_STAGE1_ANKLE_KD', 0.3)),
      sign: num('SQC_ANKLE_SUPPORT_CMD_SIGN', -1),
    });
    const put = (name: string, tau: number): void => {
      const j = w.body.dofByName(name, 2);
      if (j < 0) return;
      const cap = Math.max(1, w.body.dofs[j]!.tauMax);
      const t = Math.max(-cap, Math.min(cap, tau));
      if (Math.abs(t) > 1e-9) { propose({ dof: j, kind: 'ext', pri: PRI.direct, channel: 'support', tau: t, src: 'stage1.tau' }); nProposal++; }
    };
    put(`hip_${side}`, id.hip);
    put(`knee_${side}`, id.knee);
    put(`foot_${side}`, id.ankle + ankle.tau);
    out[side] = { fz, cop, copZ, id, ankle: ankle.tau, nullProj: num('SQC_STAGE1_NULL', 0), fullId: num('SQC_STAGE1_FULL_ID', 1) };
  }
  (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { ...out, proposals: nProposal };
  (globalThis as { __SQC_STAGE1_BUS?: unknown }).__SQC_STAGE1_BUS = { id: PROPOSAL_BUS_ID, len: PROPOSALS.length };
}
