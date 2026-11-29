import { solveSupport6d, type Support6dFootOut, type Support6dOutput } from './support6dQp';
import { copControlV2 } from './copControlV2';
import { checkCwcV2, type CwcV2Output } from './cwcV2';

export interface SupportChainV2Foot {
  active: boolean;
  footX: number;
  footZ: number;
  halfX: number;
  halfZ: number;
  copX: number;
  copVelX: number;
  copValid: boolean;
  fzRef: number;
  tauMax: number;
}

export interface SupportChainV2Input {
  mass: number;
  comX: number;
  comVX: number;
  comY: number;
  fzScale: number;
  copBlend: number;
  copKp: number;
  copKd: number;
  copFeedback: boolean;
  mu: number;
  fzMax: number;
  feet: [SupportChainV2Foot, SupportChainV2Foot];
}

export interface SupportChainV2FootOut extends Support6dFootOut {
  auth: number;
  copErr: number;
}

export interface SupportChainV2Output extends Omit<Support6dOutput, 'feet'> {
  feet: [SupportChainV2FootOut, SupportChainV2FootOut];
  fzTotal: number;
  cwc: [CwcV2Output, CwcV2Output];
}

export function solveSupportChainV2(i: SupportChainV2Input): SupportChainV2Output {
  const gravity = 9.81 * Math.max(0.5, Math.min(1.5, i.fzScale));
  const fzTotal = Math.max(1, i.mass * gravity);
  const omega = Math.sqrt(9.81 / Math.max(0.3, i.comY));
  const xcp = i.comX + i.comVX / omega;
  const blend = Math.max(0, Math.min(1, i.copBlend));
  const targetCop = (f: SupportChainV2Foot): number => {
    const want = f.footX + (xcp - f.footX) * blend;
    return Math.max(f.footX - f.halfX, Math.min(f.footX + f.halfX, want));
  };
  const cop = (f: SupportChainV2Foot): { cmd: number; auth: number; err: number } => {
    const out = copControlV2({
      target: targetCop(f),
      actual: f.copValid ? f.copX : targetCop(f),
      actualVel: f.copValid ? f.copVelX : 0,
      footX: f.footX,
      halfX: f.halfX,
      fzEst: 0.5 * fzTotal,
      tauMax: f.tauMax,
      kp: i.copKp,
      kd: i.copKd,
      enabled: i.copFeedback,
    });
    return { cmd: out.command, auth: out.authority, err: out.error };
  };
  const cl = cop(i.feet[0]);
  const cr = cop(i.feet[1]);
  const out = solveSupport6d({
    mass: i.mass,
    gravity,
    aY: 0,
    aZ: 0,
    feet: [
      { active: i.feet[0].active, x: i.feet[0].footX, z: i.feet[0].footZ, halfX: i.feet[0].halfX, halfZ: i.feet[0].halfZ, fyRef: i.feet[0].fzRef, fxRef: 0, copXRef: cl.cmd, copZRef: i.feet[0].footZ, fzMin: 5, fzMax: i.fzMax, mu: i.mu },
      { active: i.feet[1].active, x: i.feet[1].footX, z: i.feet[1].footZ, halfX: i.feet[1].halfX, halfZ: i.feet[1].halfZ, fyRef: i.feet[1].fzRef, fxRef: 0, copXRef: cr.cmd, copZRef: i.feet[1].footZ, fzMin: 5, fzMax: i.fzMax, mu: i.mu },
    ],
  });
  const mk = (f: Support6dFootOut, c: { auth: number; err: number }): SupportChainV2FootOut => ({ ...f, auth: c.auth, copErr: c.err });
  const cwcL = checkCwcV2({ fz: out.feet[0].fy, fx: out.feet[0].fx, copX: out.feet[0].copX, footX: i.feet[0].footX, halfX: i.feet[0].halfX, mu: i.mu, yaw: 0 });
  const cwcR = checkCwcV2({ fz: out.feet[1].fy, fx: out.feet[1].fx, copX: out.feet[1].copX, footX: i.feet[1].footX, halfX: i.feet[1].halfX, mu: i.mu, yaw: 0 });
  return { ...out, feet: [mk(out.feet[0], cl), mk(out.feet[1], cr)], fzTotal, cwc: [cwcL, cwcR] };
}

import type { World } from '../world';
import { sampleFootContact } from './footContact';
import { computeFzBudget } from './fzBudget';
import { solveStaticLegTorques } from './legInverseDynamics';
import { ankleSupportCommand } from './ankleSupportCommand';
import { captureShankLeg, solveShankIKToFoot } from './shankIK';
import { updateFootAnchor, publishFootAnchors } from './footGrip';
import { propose, PRI } from '../proposalBus';

export interface SupportChainV2Ctl {
  sensors: { com: Float64Array; comVel: Float64Array };
  footAnkle: { world: { pose: Map<'l' | 'r', { p: { x: number; y: number; z: number } }> } };
  warner: { getComTarget(): { z: number } };
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function supportChainV2Frame(w: World, ctl: SupportChainV2Ctl, legacy?: boolean): boolean {
  if (legacy) return false;
  const fcL = sampleFootContact(w, 'l');
  const fcR = sampleFootContact(w, 'r');
  const fzBudget = computeFzBudget(w, {
    fzTotal: fcL.fzFiltered + fcR.fzFiltered,
    fzNominal: w.sk.massTotal * 9.81,
    comZ: ctl.sensors.com[2]!, comVZ: ctl.sensors.comVel[2]!,
    comTargetZ: ctl.warner.getComTarget().z, comY: ctl.sensors.com[1]!,
    zL: fcL.footZ, zR: fcR.footZ,
    contactL: fcL.contact, contactR: fcR.contact,
    copValidL: fcL.copValid, copValidR: fcR.copValid,
    dt: w.dt,
  });
  updateFootAnchor(w, 'l', fcL.contact, true);
  updateFootAnchor(w, 'r', fcR.contact, true);
  publishFootAnchors(w);
  const aiL = w.body.dofByName('foot_l', 2);
  const aiR = w.body.dofByName('foot_r', 2);
  const v2 = solveSupportChainV2({
    mass: w.sk.massTotal,
    comX: ctl.sensors.com[0]!, comVX: ctl.sensors.comVel[0]!, comY: ctl.sensors.com[1]!,
    fzScale: Math.abs(num('SQC_V2_FZ_SCALE', 1)),
    copBlend: Math.max(0, Math.min(1, num('SQC_V2_COP_BLEND', 0))),
    copKp: Math.abs(num('SQC_V2_COP_KP', 0.8)),
    copKd: Math.abs(num('SQC_V2_COP_KD', 0.05)),
    copFeedback: num('SQC_V2_COP_FB', 0) !== 0,
    mu: Math.abs(num('SQC_SUPPORT_MU', 0.7)),
    fzMax: w.sk.massTotal * 9.81,
    feet: [
      { active: fcL.contact, footX: fcL.footX, footZ: fcL.footZ, halfX: fcL.copHalfX, halfZ: fcL.copHalfZ, copX: fcL.copXFiltered, copVelX: fcL.copVelX, copValid: fcL.copValid, fzRef: fzBudget.fzLTarget, tauMax: Math.max(1, aiL >= 0 ? w.body.dofs[aiL]!.tauMax : 1) },
      { active: fcR.contact, footX: fcR.footX, footZ: fcR.footZ, halfX: fcR.copHalfX, halfZ: fcR.copHalfZ, copX: fcR.copXFiltered, copVelX: fcR.copVelX, copValid: fcR.copValid, fzRef: fzBudget.fzRTarget, tauMax: Math.max(1, aiR >= 0 ? w.body.dofs[aiR]!.tauMax : 1) },
    ],
  });
  (globalThis as { __SQC_SUPPORT_CHAIN_V2?: unknown }).__SQC_SUPPORT_CHAIN_V2 = { t: w.clock, feasible: v2.feasible ? 1 : 0, fzL: v2.feet[0].fy, fzR: v2.feet[1].fy, copL: v2.feet[0].copX, copR: v2.feet[1].copX, fzTotal: v2.fzTotal };
  (globalThis as { __SQC_CWC_V2?: unknown }).__SQC_CWC_V2 = v2.cwc;
  if (!v2.feasible) return true;
  for (const side of ['l', 'r'] as const) {
    const fc = side === 'l' ? fcL : fcR;
    const sf = side === 'l' ? v2.feet[0] : v2.feet[1];
    const id = solveStaticLegTorques(w, side, { ...fc, copX: sf.copX, copZ: sf.copZ }, sf.fy, {}, {}, [], sf.fx);
    const fp = ctl.footAnkle.world.pose.get(side);
    const h = w.body.dofByName(`hip_${side}`, 2);
    if (fp && h >= 0) {
      const ref = captureShankLeg(w, side);
      const ha = w.body.dofs[h]!.anchorWorld;
      const ik = solveShankIKToFoot(w, ref, { x: ha[0]!, y: ha[1]!, z: ha[2]! }, fp.p);
      for (const [n, rad] of [[`hip_${side}`, ik.hip2], [`knee_${side}`, ik.knee2]] as const) {
        const j = w.body.dofByName(n, 2);
        if (j >= 0) propose({ dof: j, kind: 'angle', pri: PRI.direct, rad, kp: Math.abs(num('SQC_V2_IK_KP', 200)), kd: Math.abs(num('SQC_V2_IK_KD', 20)), src: 'supportChainV2.ikQRef' });
      }
    }
    const ankle = aiL >= 0 && side === 'l' ? ankleSupportCommand({
      fzDes: sf.fy, fzAct: fc.fzFiltered, copDes: sf.copX, copAct: fc.copXFiltered, copVel: fc.copVelX,
      ankleX: fc.footX, copMin: fc.footX - fc.copHalfX, copMax: fc.footX + fc.copHalfX,
      tauMax: Math.abs(num('SQC_V2_ANKLE_CAP', 60)), kp: Math.abs(num('SQC_V2_ANKLE_COP_KP', 8)),
      kd: Math.abs(num('SQC_V2_ANKLE_COP_KD', 0.3)), sign: num('SQC_ANKLE_SUPPORT_CMD_SIGN', -1),
    }) : aiR >= 0 && side === 'r' ? ankleSupportCommand({
      fzDes: sf.fy, fzAct: fc.fzFiltered, copDes: sf.copX, copAct: fc.copXFiltered, copVel: fc.copVelX,
      ankleX: fc.footX, copMin: fc.footX - fc.copHalfX, copMax: fc.footX + fc.copHalfX,
      tauMax: Math.abs(num('SQC_V2_ANKLE_CAP', 60)), kp: Math.abs(num('SQC_V2_ANKLE_COP_KP', 8)),
      kd: Math.abs(num('SQC_V2_ANKLE_COP_KD', 0.3)), sign: num('SQC_ANKLE_SUPPORT_CMD_SIGN', -1),
    }) : null;
    const put = (name: string, tau: number): void => {
      const j = w.body.dofByName(name, 2);
      if (j < 0) return;
      const cap = Math.max(1, w.body.dofs[j]!.tauMax);
      const t = Math.max(-cap, Math.min(cap, tau));
      if (Math.abs(t) > 1e-9) propose({ dof: j, kind: 'ext', pri: PRI.direct, channel: 'support', tau: t, src: 'supportChainV2.tau' });
    };
    put(`hip_${side}`, id.hip);
    put(`knee_${side}`, id.knee);
    put(`foot_${side}`, id.ankle + (ankle?.tau ?? 0));
    const g = globalThis as { __SQC_SUPPORT_CMD?: Record<string, unknown>; __SQC_GRIP?: Record<string, number> };
    const fs = g.__SQC_SUPPORT_CMD ?? {};
    fs[side] = {
      fz: sf.fy, copX: sf.copX, tau: id.ankle + (ankle?.tau ?? 0),
      tauDes: ankle?.tau ?? 0, tauAct: 0, tauErr: 0,
      fzErr: sf.fy - fc.fzFiltered, copErr: sf.copX - fc.copXFiltered,
      fzAct: fc.fzFiltered, copAct: fc.copXFiltered,
      gripOk: fc.contact && fc.copInside, copMargin: 0, copInside: fc.copInside,
      rotErr: 0, angVelErr: 0, smallGrip: false, footStable: fc.contact,
      directScale: 0, ankleTauNeed: ankle?.tau ?? 0, ankleFeasible: ankle?.feasible ?? false,
    };
    g.__SQC_SUPPORT_CMD = fs;
    g.__SQC_GRIP = { ...(g.__SQC_GRIP ?? {}), [side]: fc.contact ? 1 : 0 };
  }
  (globalThis as { __SQC_SUPPORT_CHAIN_V2_STATE?: unknown }).__SQC_SUPPORT_CHAIN_V2_STATE = { active: 1, t: w.clock };
  return true;
}
