import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { solveStaticLegTorques } from './legInverseDynamics';
import { ankleSupportCommand } from './ankleSupportCommand';
import { PROPOSALS, PROPOSAL_BUS_ID } from '../proposalBus';
import { stage1PoseGuard } from './stage1PoseGuard';
import { buildLowerBodyDynamics } from './lowerBodyDynamics';
import { support6dTau } from './support6dTau';
import { limitJointTorque } from './humanLimits';
import { trimSupportTau } from './supportTrim';
import { slewSupportTau } from './stage1SupportSlew';
import { buildLegJacobian6, legMassMatrix, projectContactNullM } from './contact6d';
import { handoffState } from '../squatHandoffContext';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export interface Stage1MuscleCommand {
  valid: boolean;
  hipL: number;
  hipR: number;
  kneeL: number;
  kneeR: number;
  footL: [number, number, number];
  footR: [number, number, number];
  gripL: 'ok' | 'degraded' | 'lost';
  gripR: 'ok' | 'degraded' | 'lost';
}

export function emptyStage1Command(): Stage1MuscleCommand {
  return {
    valid: false,
    hipL: 0, hipR: 0, kneeL: 0, kneeR: 0,
    footL: [0, 0, 0], footR: [0, 0, 0],
    gripL: 'lost', gripR: 'lost',
  };
}

const _cmd = new WeakMap<World, Stage1MuscleCommand>();
export function getStage1MuscleCommand(w: World): Stage1MuscleCommand | null { return _cmd.get(w) ?? null; }
export function setStage1MuscleCommand(w: World, cmd: Stage1MuscleCommand): void { _cmd.set(w, cmd); (globalThis as { __SQC_STAGE1_CMD?: unknown }).__SQC_STAGE1_CMD = cmd; }
export function resetStage1MuscleCommand(w: World): void { _cmd.set(w, emptyStage1Command()); }

export function applyStage1Ext(w: World, st: Stage0State, target: SupportTarget): void {
  if (!target.feasible) { resetStage1MuscleCommand(w); (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { feasible: 0 }; return; }
  const out: Record<string, unknown> = {};
  const command = emptyStage1Command();
  const guardOn = num('SQC_STAGE1_POSE_GUARD', 0) !== 0;
  const guard = guardOn ? stage1PoseGuard({ w, st, margin: Math.abs(num('SQC_STAGE1_POSE_ERR', 0.12)) }) : { maxErr: 0, scale: 1, ok: true };
  (globalThis as { __SQC_STAGE1_POSE_GUARD?: unknown }).__SQC_STAGE1_POSE_GUARD = guard;
  for (const side of ['l', 'r'] as const) {
    const f = side === 'l' ? st.feet[0] : st.feet[1];
    const grip = f.gripLevel ?? 'ok';
    const gripScale = grip === 'lost' ? 0 : 1;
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
    const ankleInput = { fzDes: fz, fzAct: f.fz, copDes: cop, copAct: f.copX, copVel: 0 };
    const ankle = ankleSupportCommand({
      fzDes: fz, fzAct: f.fz, copDes: cop, copAct: f.copX, copVel: 0,
      ankleX: f.footX, copMin: f.footX - Math.abs(fc.copHalfX), copMax: f.footX + Math.abs(fc.copHalfX),
      tauMax: Math.abs(num('SQC_STAGE1_ANKLE_CAP', 600)),
      kp: Math.abs(num('SQC_STAGE1_ANKLE_KP', 12)),
      kd: Math.abs(num('SQC_STAGE1_ANKLE_KD', 0.6)),
      sign: num('SQC_ANKLE_SUPPORT_CMD_SIGN', -1),
    });
    const footFlat: [number, number, number] = [0, 0, 0];
    if (fc.contact && !fc.flat && fc.footTilt > Math.abs(num('SQC_STAGE1_FLAT_DEAD', 0.03))) {
      const n = fc.soleNormal;
      let ax = n[1] * 0 - n[2] * 1;
      let ay = n[2] * 0 - n[0] * 0;
      let az = n[0] * 1 - n[1] * 0;
      const an = Math.hypot(ax, ay, az);
      if (an > 1e-9) {
        ax /= an; ay /= an; az /= an;
        const fb = w.body.bodies[w.body.indexByKey.get(`foot_${side}`)!];
        const av = fb ? fb.angvel() : { x: 0, y: 0, z: 0 };
        const kpF = Math.abs(num('SQC_STAGE1_FLAT_KP', 0));
        const kdF = Math.abs(num('SQC_STAGE1_FLAT_KD', 0));
        const capF = Math.abs(num('SQC_STAGE1_FLAT_TAU_CAP', 0));
        const sg = Number.isFinite(Number(num('SQC_STAGE1_FLAT_SIGN', 1))) ? Number(num('SQC_STAGE1_FLAT_SIGN', 1)) : 1;
        const tx = sg * kpF * fc.footTilt * ax - kdF * av.x;
        const ty = sg * kpF * fc.footTilt * ay - kdF * av.y;
        const tz = sg * kpF * fc.footTilt * az - kdF * av.z;
        for (const axis of [0, 1, 2] as const) {
          const j = w.body.dofByName(`foot_${side}`, axis);
          if (j < 0) continue;
          const d = w.body.dofs[j]!;
          const tau = Math.max(-capF, Math.min(capF, tx * d.axisWorld[0]! + ty * d.axisWorld[1]! + tz * d.axisWorld[2]!));
          if (Math.abs(tau) < 1e-9) continue;
          footFlat[axis] = tau;
        }
      }
    }
    id = { ...id, ankle: id.ankle + footFlat[2] };
    (globalThis as { __SQC_ANKLE_CMD?: Record<string, unknown> }).__SQC_ANKLE_CMD = {
      ...((globalThis as { __SQC_ANKLE_CMD?: Record<string, unknown> }).__SQC_ANKLE_CMD ?? {}),
      [side]: { ...ankleInput, ankleX: f.footX, min: f.footX - Math.abs(fc.copHalfX), max: f.footX + Math.abs(fc.copHalfX), tau: ankle.tau, need: ankle.tauNeed, sat: ankle.saturated, feasible: ankle.feasible },
    };
    const footPose = st.feet[side === 'l' ? 0 : 1];
    let ankleRoll = 0;
    let footPitchCorr = 0;
    if (footPose.contact && Math.abs(footPose.footRollError) > Math.abs(num('SQC_STAGE1_ANKLE_ROLL_DEAD', 0.03))) {
      const j0 = w.body.dofByName(`foot_${side}`, 0);
      if (j0 >= 0) {
        const fb = w.body.bodies[w.body.indexByKey.get(`foot_${side}`)!];
        const av = fb ? fb.angvel() : { x: 0, y: 0, z: 0 };
        const kpR = Math.abs(num('SQC_STAGE1_ANKLE_ROLL_KP', 30));
        const kdR = Math.abs(num('SQC_STAGE1_ANKLE_ROLL_KD', 3));
        const capR = Math.abs(num('SQC_STAGE1_ANKLE_ROLL_CAP', 40));
        const d0 = w.body.dofs[j0]!;
        const rate = av.x * d0.axisWorld[0]! + av.y * d0.axisWorld[1]! + av.z * d0.axisWorld[2]!;
        const tr = Math.max(-capR, Math.min(capR, -kpR * footPose.footRollError - kdR * rate));
        ankleRoll = tr;
        (globalThis as { __SQC_ANKLE_ROLL?: unknown }).__SQC_ANKLE_ROLL = { t: w.clock, side, err: footPose.footRollError, rate, tau: tr };
      }
    }
    if (footPose.contact && Math.abs(footPose.footPitchError) > Math.abs(num('SQC_STAGE1_ANKLE_PITCH_DEAD', 0.03))) {
      const j2 = w.body.dofByName(`foot_${side}`, 2);
      if (j2 >= 0) {
        const fb = w.body.bodies[w.body.indexByKey.get(`foot_${side}`)!];
        const av = fb ? fb.angvel() : { x: 0, y: 0, z: 0 };
        const kpP = Math.abs(num('SQC_STAGE1_ANKLE_PITCH_KP', 0));
        const kdP = Math.abs(num('SQC_STAGE1_ANKLE_PITCH_KD', 4));
        const capP = Math.abs(num('SQC_STAGE1_ANKLE_PITCH_CAP', 0));
        const d2 = w.body.dofs[j2]!;
        const rate = av.x * d2.axisWorld[0]! + av.y * d2.axisWorld[1]! + av.z * d2.axisWorld[2]!;
        const tp = Math.max(-capP, Math.min(capP, -kpP * footPose.footPitchError - kdP * rate));
        footPitchCorr = tp;
        (globalThis as { __SQC_ANKLE_PITCH?: unknown }).__SQC_ANKLE_PITCH = { t: w.clock, side, err: footPose.footPitchError, rate, tau: tp };
      }
    }
    id = { ...id, ankle: id.ankle + footPitchCorr };
    const shape = (name: string, tau: number): number => {
      const j = w.body.dofByName(name, 2);
      if (j < 0) return 0;
      const cap = Math.max(1, w.body.dofs[j]!.tauMax);
      const dampK = name.startsWith('hip_') ? Math.abs(num('SQC_STAGE1_HIP_DAMP', 2)) : name.startsWith('knee_') ? Math.abs(num('SQC_STAGE1_KNEE_DAMP', 8)) : Math.abs(num('SQC_STAGE1_ANKLE_DAMP', 0.5));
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
      return Math.abs(t) > 1e-9 ? t : 0;
    };
    const feasibleGate = num('SQC_STAGE1_FEASIBLE_GATE', 1) !== 0;
    const baseSideOk = !feasibleGate || (fc.contact && id.feasible !== false);
    const h = handoffState(w).handoff;
    const graceU = Math.abs(num('SQC_STAGE1_HANDOFF_GRACE', 0.35));
    const inHandoffGrace = !!h && h.u < graceU;
    const sideOk = baseSideOk || (inHandoffGrace && fc.contact);
    if (!baseSideOk && inHandoffGrace && fc.contact) {
      (globalThis as { __SQC_STAGE1_SHOCK?: unknown }).__SQC_STAGE1_SHOCK = {
        t: w.clock, side, idFeasible: id.feasible, contact: fc.contact,
        fz: fc.fzFiltered, targetFz: side === 'l' ? target.fzL : target.fzR,
        supportAllowed: 1, handoffU: h.u,
      };
    }
    (globalThis as { __SQC_STAGE1_GATE?: Record<string, unknown> }).__SQC_STAGE1_GATE = {
      ...((globalThis as { __SQC_STAGE1_GATE?: Record<string, unknown> }).__SQC_STAGE1_GATE ?? {}),
      [side]: { contact: fc.contact, idFeasible: id.feasible, sideOk, baseSideOk, handoffU: h?.u ?? -1, grip, gripScale },
    };
    let hipCmd = 0;
    let kneeCmd = 0;
    let ankleCmd = 0;
    let foot0Cmd = 0;
    let foot1Cmd = 0;
    if (sideOk) {
      hipCmd = shape(`hip_${side}`, id.hip);
      kneeCmd = shape(`knee_${side}`, id.knee);
      ankleCmd = shape(`foot_${side}`, id.ankle + ankle.tau * gripScale);
      foot0Cmd = shape(`foot_${side}`, footFlat[0] + ankleRoll);
      foot1Cmd = shape(`foot_${side}`, footFlat[1]);
    }
    if (side === 'l') {
      command.hipL = hipCmd; command.kneeL = kneeCmd; command.footL = [foot0Cmd, foot1Cmd, ankleCmd]; command.gripL = grip;
    } else {
      command.hipR = hipCmd; command.kneeR = kneeCmd; command.footR = [foot0Cmd, foot1Cmd, ankleCmd]; command.gripR = grip;
    }
    out[side] = { fz, cop, copZ, id, ankle: ankle.tau * gripScale, ankleRaw: ankle.tau, grip, gripScale, hipCmd, kneeCmd, ankleCmd, foot0Cmd, foot1Cmd, nullProj: num('SQC_STAGE1_NULL', 0), fullId: num('SQC_STAGE1_FULL_ID', 1), sideOk };
  }
  command.valid = true;
  setStage1MuscleCommand(w, command);
  (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { ...out, proposals: 0 };
  (globalThis as { __SQC_STAGE1_BUS?: unknown }).__SQC_STAGE1_BUS = { id: PROPOSAL_BUS_ID, len: PROPOSALS.length };
}
