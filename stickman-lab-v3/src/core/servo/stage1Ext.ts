import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { solveStaticLegTorques } from './legInverseDynamics';
import { ankleSupportCommand } from './ankleSupportCommand';
import { propose, PRI, PROPOSALS, PROPOSAL_BUS_ID } from '../proposalBus';
import { stage1PoseGuard } from './stage1PoseGuard';
import { buildLowerBodyDynamics } from './lowerBodyDynamics';
import { support6dTau } from './support6dTau';
import { limitJointTorque } from './humanLimits';
import { trimSupportTau } from './supportTrim';
import { slewSupportTau } from './stage1SupportSlew';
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
    const fzTarget = (side === 'l' ? target.fzL : target.fzR) * guard.scale;
    const fzErr = fzTarget - f.fz;
    const fzFb = Math.abs(num('SQC_STAGE1_FZ_FEEDBACK', 0.2));
    const fz = fzTarget * (1 + fzFb * Math.max(-0.5, Math.min(0.5, fzErr / Math.max(1, fzTarget))));
    const cop = side === 'l' ? target.copL : target.copR;
    const copZ = side === 'l' ? target.copZL : target.copZR;
    const fc = st.feet[side === 'l' ? 0 : 1].sensor;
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
      for (let k = 0; k < dyn.dofs.length; k++) tauMap.set(dyn.names[k]!, dyn.gravity[k]! - contact[k]!);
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
    const forceErr = fzTarget - f.fz;
    const forceScale = Math.max(
      Math.abs(num('SQC_STAGE1_FORCE_SCALE_MIN', 0.5)),
      Math.min(Math.abs(num('SQC_STAGE1_FORCE_SCALE_MAX', 1.5)),
        1 + Math.abs(num('SQC_STAGE1_FORCE_KP', 0.4)) * Math.max(-0.5, Math.min(0.5, forceErr / Math.max(1, fzTarget)))));
    id = { ...id, hip: id.hip * forceScale, knee: id.knee * forceScale, ankle: id.ankle * forceScale };
    (globalThis as { __SQC_STAGE1_FORCE?: Record<string, number> }).__SQC_STAGE1_FORCE = {
      ...((globalThis as { __SQC_STAGE1_FORCE?: Record<string, number> }).__SQC_STAGE1_FORCE ?? {}),
      [side]: +forceScale.toFixed(3),
    };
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
      tauMax: Math.abs(num('SQC_STAGE1_ANKLE_CAP', 320)),
      kp: Math.abs(num('SQC_STAGE1_ANKLE_KP', 8)),
      kd: Math.abs(num('SQC_STAGE1_ANKLE_KD', 0.3)),
      sign: num('SQC_ANKLE_SUPPORT_CMD_SIGN', -1),
    });
    const put = (name: string, tau: number): void => {
      const j = w.body.dofByName(name, 2);
      if (j < 0) return;
      const cap = Math.max(1, w.body.dofs[j]!.tauMax);
      const dampK = name.startsWith('hip_') ? Math.abs(num('SQC_STAGE1_HIP_DAMP', 2)) : name.startsWith('knee_') ? Math.abs(num('SQC_STAGE1_KNEE_DAMP', 2)) : Math.abs(num('SQC_STAGE1_ANKLE_DAMP', 0.5));
      tau -= dampK * w.body.dofs[j]!.vel;
      let t = trimSupportTau(w, name, Math.max(-cap, Math.min(cap, limitJointTorque(name, tau))));
      if (/^(hip_|knee_)/.test(name)) t = slewSupportTau(w, name, t);
      let authorityScale = 1;
      if (/^(hip_|knee_)/.test(name) && num('SQC_POSTURE_AUTHORITY', 0) !== 0) {
        const s2 = (globalThis as { __SQC_STAGE2_STATE?: { l?: Record<string, { err?: number }>; r?: Record<string, { err?: number }> } }).__SQC_STAGE2_STATE;
        const leg = s2?.[name.endsWith('_l') ? 'l' : 'r'];
        const key = name.startsWith('hip_') ? 'hip' : 'knee';
        const err = Math.abs(leg?.[key]?.err ?? 0);
        const dead = Math.abs(num('SQC_POSTURE_AUTHORITY_DEAD', 0.03));
        const gain = Math.abs(num('SQC_POSTURE_AUTHORITY_GAIN', 3));
        const minScale = Math.abs(num('SQC_POSTURE_AUTHORITY_MIN', 0.5));
        authorityScale = Math.max(minScale, Math.min(1, 1 - gain * Math.max(0, err - dead)));
        t *= authorityScale;
        const g = globalThis as { __SQC_POSTURE_AUTHORITY?: Record<string, number> };
        g.__SQC_POSTURE_AUTHORITY = g.__SQC_POSTURE_AUTHORITY ?? {};
        g.__SQC_POSTURE_AUTHORITY[`${name}`] = +authorityScale.toFixed(3);
      }
      if (/^(hip_|knee_)/.test(name) && num('SQC_POSTURE_PROJECT', 0) !== 0) {
        const s2 = (globalThis as { __SQC_STAGE2_STATE?: { l?: Record<string, { err?: number }>; r?: Record<string, { err?: number }> } }).__SQC_STAGE2_STATE;
        const leg = s2?.[name.endsWith('_l') ? 'l' : 'r'];
        const key = name.startsWith('hip_') ? 'hip' : 'knee';
        const err = leg?.[key]?.err ?? 0;
        if (t * err < 0) t = 0;
      }
      if (Math.abs(t) > 1e-9) { propose({ dof: j, kind: 'ext', pri: PRI.direct, channel: 'support', tau: t, src: 'stage1.tau' }); nProposal++; }
    };
    const feasibleGate = num('SQC_STAGE1_FEASIBLE_GATE', 1) !== 0;
    const sideOk = !feasibleGate || (fc.contact && id.feasible !== false);
    (globalThis as { __SQC_STAGE1_GATE?: Record<string, unknown> }).__SQC_STAGE1_GATE = {
      ...((globalThis as { __SQC_STAGE1_GATE?: Record<string, unknown> }).__SQC_STAGE1_GATE ?? {}),
      [side]: { contact: fc.contact, idFeasible: id.feasible, sideOk },
    };
    if (sideOk) {
      put(`hip_${side}`, id.hip);
      put(`knee_${side}`, id.knee);
      put(`foot_${side}`, id.ankle + ankle.tau);
    }
    out[side] = { fz, cop, copZ, id, ankle: ankle.tau, nullProj: num('SQC_STAGE1_NULL', 0), fullId: num('SQC_STAGE1_FULL_ID', 1), sideOk };
  }
  (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { ...out, proposals: nProposal };
  (globalThis as { __SQC_STAGE1_BUS?: unknown }).__SQC_STAGE1_BUS = { id: PROPOSAL_BUS_ID, len: PROPOSALS.length };
}
