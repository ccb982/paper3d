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
import { footOrientationWrench } from './contactWrenchTask';
import { allocateAnkleBudget } from './ankleBudget';
import { footRighting } from './footRighting';
import type { FootLoadPlan } from './footLoadAllocator';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** PD 层消费的支撑前馈；Stage1 命令层只出 target/plan，不持有力矩状态。 */
export interface PdFootPd {
  ref0: number;
  ref2: number;
  kp: number;
  kd: number;
}

export interface PdSupportFeedforward {
  valid: boolean;
  hipL: number;
  hipR: number;
  kneeL: number;
  kneeR: number;
  /** 只含支撑/回正/抓地阻尼；踝 PD 由 ShankTaskPD 自己算。 */
  footL: [number, number, number];
  footR: [number, number, number];
  footPdL: PdFootPd | null;
  footPdR: PdFootPd | null;
  gripL: 'ok' | 'degraded' | 'lost';
  gripR: 'ok' | 'degraded' | 'lost';
}

export function emptyPdSupportFeedforward(): PdSupportFeedforward {
  return {
    valid: false,
    hipL: 0, hipR: 0, kneeL: 0, kneeR: 0,
    footL: [0, 0, 0], footR: [0, 0, 0],
    footPdL: null, footPdR: null,
    gripL: 'lost', gripR: 'lost',
  };
}

export function buildPdSupportFeedforward(w: World, st: Stage0State, target: SupportTarget, plan?: FootLoadPlan): PdSupportFeedforward {
  (globalThis as { __SQC_WRENCH_FOOT?: unknown }).__SQC_WRENCH_FOOT = {};
  (globalThis as { __SQC_ANKLE_PD?: unknown }).__SQC_ANKLE_PD = {};
  if (!target.feasible) {
    (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { feasible: 0 };
    return emptyPdSupportFeedforward();
  }
  const contactCenterOn = num('SQC_CONTACT_CENTER', 0) !== 0;
  const out: Record<string, unknown> = {};
  const command = emptyPdSupportFeedforward();
  const guardOn = num('SQC_STAGE1_POSE_GUARD', 0) !== 0;
  const guard = guardOn ? stage1PoseGuard({ w, st, margin: Math.abs(num('SQC_STAGE1_POSE_ERR', 0.12)) }) : { maxErr: 0, scale: 1, ok: true };
  (globalThis as { __SQC_STAGE1_POSE_GUARD?: unknown }).__SQC_STAGE1_POSE_GUARD = guard;
  for (const side of ['l', 'r'] as const) {
    const f = side === 'l' ? st.feet[0] : st.feet[1];
    const grip = f.gripLevel ?? 'ok';
    const gripScale = grip === 'lost' ? 0 : 1;
    const fzTarget = side === 'l' ? target.fzL : target.fzR;
    const fzErr = fzTarget - f.fz;
    const fzFb = Math.abs(num('SQC_STAGE1_FZ_FEEDBACK', 0.2));
    let fz = fzTarget * (1 + fzFb * Math.max(-0.5, Math.min(0.5, fzErr / Math.max(1, fzTarget))));
    const righting = plan ? footRighting(w, st, plan, side) : null;
    const cop = side === 'l' ? target.copL : target.copR;
    const copZ = side === 'l' ? target.copZL : target.copZR;
    const fc = st.feet[side === 'l' ? 0 : 1].sensor;
    const fbi = w.body.indexByKey.get(`foot_${side}`);
    const fav = fbi === undefined ? { x: 0, y: 0, z: 0 } : w.body.bodies[fbi]!.angvel();
    const footWrench = footOrientationWrench(f, fz, fav.z, fav.x);
    let id = solveStaticLegTorques(w, side, { ...fc, copX: cop, copZ }, fz, {}, {}, [], 0);
    const baseAnkle = id.ankle;
    if (num('SQC_STAGE1_FULL_ID', 1) !== 0) {
      const staticId = { ...id };
      const dyn = buildLowerBodyDynamics(w);
      const contact = new Array<number>(dyn.dofs.length).fill(0);
      for (const sd of ['l', 'r'] as const) {
        const f2 = sd === 'l' ? st.feet[0] : st.feet[1];
        if (!f2.contact) continue;
        const fz2 = sd === 'l' ? target.fzL : target.fzR;
        const c2 = sd === 'l' ? target.copL : target.copR;
        const wTask = sd === side && footWrench.active ? footWrench : null;
        const ccX = contactCenterOn ? f2.supportCenterX : f2.footX;
        const ccZ = contactCenterOn ? f2.supportCenterZ : f2.footZ;
        const tz = (c2 - ccX) * fz2 + (wTask?.mz ?? 0);
        const tx = wTask?.mx ?? 0;
        const slipDamp = Math.abs(num('SQC_SLIP_DAMP', 0));
        let fxD = 0;
        let fzD = 0;
        if (slipDamp > 0 && f2.gripState === 'slipping') {
          const bi = w.body.indexByKey.get(`foot_${sd}`);
          if (bi !== undefined) {
            const fv = w.body.bodies[bi]!.linvel();
            fxD = Math.max(-100, Math.min(100, -slipDamp * fv.x));
            fzD = Math.max(-100, Math.min(100, -slipDamp * fv.z));
          }
        }
        const stau = support6dTau({ w, side: sd, x: ccX, y: f2.footY, z: ccZ, wrench: [fxD, fz2, fzD, tx, 0, tz] });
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
    const hipSupScale = Math.abs(num('SQC_STAGE1_HIP_TAU_SCALE', 1));
    const kneeSupScale = Math.abs(num('SQC_STAGE1_KNEE_TAU_SCALE', 1));
    if (hipSupScale !== 1 || kneeSupScale !== 1) {
      id = { ...id, hip: id.hip * hipSupScale, knee: id.knee * kneeSupScale };
    }
    if (num('SQC_STAGE1_KNEE_FLOOR', 0) !== 0) {
      const hi = w.body.dofByName(`hip_${side}`, 2);
      const q = hi >= 0 ? Math.abs(w.body.dofs[hi]!.angle) : 0;
      const from = Math.abs(num('SQC_STAGE1_KNEE_FLOOR_FROM', 1.85));
      const ramp = Math.max(1e-3, Math.abs(num('SQC_STAGE1_KNEE_FLOOR_RAMP', 0.10)));
      const gate = Math.max(0, Math.min(1, (q - from) / ramp));
      const floorNm = Math.abs(num('SQC_STAGE1_KNEE_FLOOR_NM_KG', 0.85)) * Math.max(1, w.sk.massTotal);
      const floorBlend = Math.max(0, Math.min(1, Math.abs(num('SQC_STAGE1_KNEE_FLOOR_BLEND', 1))));
      const desired = Math.max(id.knee, floorNm);
      const add = (desired - id.knee) * gate * floorBlend;
      id = { ...id, knee: id.knee + add };
      (globalThis as { __SQC_STAGE1_KNEE_FLOOR?: Record<string, unknown> }).__SQC_STAGE1_KNEE_FLOOR = {
        ...((globalThis as { __SQC_STAGE1_KNEE_FLOOR?: Record<string, unknown> }).__SQC_STAGE1_KNEE_FLOOR ?? {}),
        [side]: { q: +q.toFixed(3), gate: +gate.toFixed(3), floorNm: +floorNm.toFixed(1), before: +((id.knee - add)).toFixed(1), after: +id.knee.toFixed(1) },
      };
    }
    const fullAnkle = id.ankle;
    const ankleInput = { fzDes: fz, fzAct: f.fz, copDes: cop, copAct: f.copX, copVel: 0 };
    const ankle = ankleSupportCommand({
      fzDes: fz, fzAct: f.fz, copDes: cop, copAct: f.copX, copVel: 0,
      ankleX: f.footX, copMin: f.supportMinX, copMax: f.supportMaxX,
      tauMax: Math.abs(num('SQC_STAGE1_ANKLE_CAP', 600)),
      kp: Math.abs(num('SQC_STAGE1_ANKLE_KP', 12)),
      kd: Math.abs(num('SQC_STAGE1_ANKLE_KD', 0.6)),
      sign: num('SQC_ANKLE_SUPPORT_CMD_SIGN', -1),
    });
    (globalThis as { __SQC_ANKLE_CMD?: Record<string, unknown> }).__SQC_ANKLE_CMD = {
      ...((globalThis as { __SQC_ANKLE_CMD?: Record<string, unknown> }).__SQC_ANKLE_CMD ?? {}),
      [side]: { ...ankleInput, ankleX: f.footX, min: f.footX - Math.abs(fc.copHalfX), max: f.footX + Math.abs(fc.copHalfX), tau: ankle.tau, need: ankle.tauNeed, sat: ankle.saturated, feasible: ankle.feasible },
    };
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
    const anklePdOn = num('SQC_ANKLE_PD', 1) !== 0;
    const handoffA = handoffState(w).handoff;
    const anklePdActive = anklePdOn && f.ankleRefReady && !!handoffA && handoffA.u >= Math.abs(num('SQC_ANKLE_PD_HANDOFF', 0.5));
    const footPdOn = num('SQC_FOOT_FORCE_PD', 1) !== 0;
    let hipCmd = 0;
    let kneeCmd = 0;
    let ankleCmd = 0;
    let foot0Cmd = 0;
    let foot1Cmd = 0;
    let footPd: PdFootPd | null = null;
    let pd0Pd = 0;
    let pd2Pd = 0;
    if (sideOk) {
      hipCmd = shape(`hip_${side}`, id.hip);
      kneeCmd = shape(`knee_${side}`, id.knee);
      const supportAnkle = id.ankle + ankle.tau * gripScale;
      let pd0 = 0;
      let pd2 = 0;
      if (anklePdActive) {
        const j0 = w.body.dofByName(`foot_${side}`, 0);
        const j2 = w.body.dofByName(`foot_${side}`, 2);
        const q0 = j0 >= 0 ? w.body.dofs[j0]!.angle : 0;
        const q2 = j2 >= 0 ? w.body.dofs[j2]!.angle : 0;
        const v0 = j0 >= 0 ? w.body.dofs[j0]!.vel : 0;
        const v2 = j2 >= 0 ? w.body.dofs[j2]!.vel : 0;
        const kpA = Math.abs(num('SQC_ANKLE_PD_KP', 40));
        const kdA = Math.abs(num('SQC_ANKLE_PD_KD', 2));
        const limK = Math.abs(num('SQC_ANKLE_LIMIT_K', 600));
        const rollLim = Math.abs(num('SQC_ANKLE_ROLL_LIMIT', 10 * Math.PI / 180));
        const pitchMin = -Math.abs(num('SQC_ANKLE_PITCH_MIN', 25 * Math.PI / 180));
        const pitchMax = Math.abs(num('SQC_ANKLE_PITCH_MAX', 25 * Math.PI / 180));
        const footOff0 = f.footTarget?.[0] ?? 0;
        const footOff2 = f.footTarget?.[2] ?? 0;
        const ref0 = f.ankleRef0 + footOff0;
        const ref2 = f.ankleRef2 + footOff2;
        pd0 = kpA * (ref0 - q0) - kdA * v0;
        pd2 = kpA * (ref2 - q2) - kdA * v2;
        if (q0 > rollLim) pd0 -= limK * (q0 - rollLim);
        if (q0 < -rollLim) pd0 -= limK * (q0 + rollLim);
        if (q2 > pitchMax) pd2 -= limK * (q2 - pitchMax);
        if (q2 < pitchMin) pd2 -= limK * (q2 - pitchMin);
        pd0Pd = pd0;
        pd2Pd = pd2;
        if (footPdOn) footPd = { ref0, ref2, kp: kpA, kd: kdA };
        (globalThis as { __SQC_ANKLE_PD?: Record<string, unknown> }).__SQC_ANKLE_PD = {
          ...((globalThis as { __SQC_ANKLE_PD?: Record<string, unknown> }).__SQC_ANKLE_PD ?? {}),
          [side]: { q0, q2, ref0, ref2, pd0, pd2, supportAnkle },
        };
      }
      if (righting?.active) {
        pd0 += righting.tauRoll;
        const gr = globalThis as { __SQC_FOOT_RIGHTING?: Record<string, unknown> };
        gr.__SQC_FOOT_RIGHTING = gr.__SQC_FOOT_RIGHTING ?? {};
        gr.__SQC_FOOT_RIGHTING[side] = righting;
      }
      const budgetOn = num('SQC_ANKLE_BUDGET', 1) !== 0;
      const capA = Math.max(1, Math.abs(num('SQC_ANKLE_PD_CAP', 80)));
      const budgetCap = Math.max(capA, Math.abs(num('SQC_ANKLE_BUDGET_CAP', 600)));
      if (budgetOn) {
        const supportOnly = baseAnkle + ankle.tau * gripScale;
        const footOnly = fullAnkle - baseAnkle;
        const alloc = allocateAnkleBudget({ support: supportOnly, foot: footOnly, pd: pd2, cap: budgetCap, keepSupport: num('SQC_ANKLE_BUDGET_KEEP_SUPPORT', 1) !== 0, footReserve: Math.abs(num('SQC_ANKLE_FOOT_RESERVE', 0)) });
        ankleCmd = shape(`foot_${side}`, alloc.total);
        foot0Cmd = Math.max(-capA, Math.min(capA, pd0));
        (globalThis as { __SQC_ANKLE_BUDGET?: Record<string, unknown> }).__SQC_ANKLE_BUDGET = {
          ...((globalThis as { __SQC_ANKLE_BUDGET?: Record<string, unknown> }).__SQC_ANKLE_BUDGET ?? {}),
          [side]: { supportOnly, footOnly, pd2, alloc, ankleCmd, pd0, foot0Cmd },
        };
      } else {
        ankleCmd = shape(`foot_${side}`, supportAnkle);
        foot0Cmd = Math.max(-capA, Math.min(capA, pd0));
        ankleCmd = Math.max(-capA, Math.min(capA, ankleCmd + pd2));
      }
      if (num('SQC_GRIP_DAMP', 0) !== 0 && f.gripState === 'slipping') {
        const j0 = w.body.dofByName(`foot_${side}`, 0);
        const j2 = w.body.dofByName(`foot_${side}`, 2);
        const v0 = j0 >= 0 ? w.body.dofs[j0]!.vel : 0;
        const v2 = j2 >= 0 ? w.body.dofs[j2]!.vel : 0;
        const kd0 = Math.abs(num('SQC_GRIP_DAMP_KD0', 5));
        const kd2 = Math.abs(num('SQC_GRIP_DAMP_KD2', 5));
        const capD = Math.abs(num('SQC_GRIP_DAMP_CAP', 30));
        const d0 = Math.max(-capD, Math.min(capD, -kd0 * v0));
        const d2 = Math.max(-capD, Math.min(capD, -kd2 * v2));
        foot0Cmd = Math.max(-capD, Math.min(capD, foot0Cmd + d0));
        ankleCmd = Math.max(-capD, Math.min(capD, ankleCmd + d2));
        (globalThis as { __SQC_GRIP_DAMP?: Record<string, unknown> }).__SQC_GRIP_DAMP = {
          ...((globalThis as { __SQC_GRIP_DAMP?: Record<string, unknown> }).__SQC_GRIP_DAMP ?? {}),
          [side]: { state: f.gripState, v0, v2, d0, d2 },
        };
      }
      // PD 层负责踝关节 PD；这里只留它不负责的前馈部分。
      if (footPdOn) {
        foot0Cmd -= pd0Pd;
        ankleCmd -= pd2Pd;
      }
      if (footWrench.active) {
        (globalThis as { __SQC_WRENCH_FOOT?: Record<string, unknown> }).__SQC_WRENCH_FOOT = {
          ...((globalThis as { __SQC_WRENCH_FOOT?: Record<string, unknown> }).__SQC_WRENCH_FOOT ?? {}),
          [side]: { ...footWrench, rollErr: f.footRollTargetError, pitchErr: f.footPitchTargetError, cwc: f.cwcMargin },
        };
      }
    }
    if (side === 'l') {
      command.hipL = hipCmd; command.kneeL = kneeCmd; command.footL = [foot0Cmd, foot1Cmd, ankleCmd]; command.footPdL = footPd; command.gripL = grip;
    } else {
      command.hipR = hipCmd; command.kneeR = kneeCmd; command.footR = [foot0Cmd, foot1Cmd, ankleCmd]; command.footPdR = footPd; command.gripR = grip;
    }
    const hState = handoffState(w);
    if (num('SQC_HANDOFF_TORQUE', 0) !== 0 && hState.torque && hState.handoff && hState.handoff.u < 1) {
      const blend = Math.max(0, Math.min(1, 1 - hState.handoff.u / Math.max(1e-6, Math.abs(num('SQC_HANDOFF_TORQUE_T', 0.5)))));
      const hHip = hState.torque[`hip_${side}`];
      const hKnee = hState.torque[`knee_${side}`];
      const hAnkle = hState.torque[`foot_${side}`];
      const mix = (hold: number | undefined, cur: number): number => hold === undefined ? cur : hold + (cur - hold) * (1 - blend);
      if (side === 'l') {
        command.hipL = mix(hHip, command.hipL); command.kneeL = mix(hKnee, command.kneeL); command.footL[2] = mix(hAnkle, command.footL[2]);
      } else {
        command.hipR = mix(hHip, command.hipR); command.kneeR = mix(hKnee, command.kneeR); command.footR[2] = mix(hAnkle, command.footR[2]);
      }
      (globalThis as { __SQC_HANDOFF_BLEND?: Record<string, unknown> }).__SQC_HANDOFF_BLEND = {
        ...((globalThis as { __SQC_HANDOFF_BLEND?: Record<string, unknown> }).__SQC_HANDOFF_BLEND ?? {}),
        [side]: { u: hState.handoff.u, blend, hold: { hHip, hKnee, hAnkle }, cmd: { hip: command[side === 'l' ? 'hipL' : 'hipR'], knee: command[side === 'l' ? 'kneeL' : 'kneeR'], ankle: command[side === 'l' ? 'footL' : 'footR'][2] } },
      };
    }
    out[side] = { fz, cop, copZ, id, baseAnkle, fullAnkle, footWrench, righting, anklePdOn, anklePdActive, ankle: ankle.tau * gripScale, ankleRaw: ankle.tau, grip, gripScale, hipCmd, kneeCmd, ankleCmd, foot0Cmd, foot1Cmd, nullProj: num('SQC_STAGE1_NULL', 0), fullId: num('SQC_STAGE1_FULL_ID', 1), sideOk };
  }
  command.valid = true;
  (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { ...out, proposals: 0 };
  (globalThis as { __SQC_STAGE1_BUS?: unknown }).__SQC_STAGE1_BUS = { id: PROPOSAL_BUS_ID, len: PROPOSALS.length };
  return command;
}
