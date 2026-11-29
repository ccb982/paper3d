import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { sampleFootContact } from './footContact';
import { solveStaticLegTorques } from './legInverseDynamics';
import { ankleSupportCommand } from './ankleSupportCommand';
import { propose, PRI, PROPOSALS, PROPOSAL_BUS_ID } from '../proposalBus';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function applyStage1Ext(w: World, st: Stage0State, target: SupportTarget): void {
  const out: Record<string, unknown> = {};
  let nProposal = 0;
  for (const side of ['l', 'r'] as const) {
    const f = side === 'l' ? st.feet[0] : st.feet[1];
    if (!f.contact) continue;
    const fz = side === 'l' ? target.fzL : target.fzR;
    const cop = side === 'l' ? target.copL : target.copR;
    const copZ = side === 'l' ? target.copZL : target.copZR;
    const fc = sampleFootContact(w, side);
    const id = solveStaticLegTorques(w, side, { ...fc, copX: cop, copZ }, fz, {}, {}, [], 0);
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
    out[side] = { fz, cop, copZ, id, ankle: ankle.tau };
  }
  (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { ...out, proposals: nProposal };
  (globalThis as { __SQC_STAGE1_BUS?: unknown }).__SQC_STAGE1_BUS = { id: PROPOSAL_BUS_ID, len: PROPOSALS.length };
}
