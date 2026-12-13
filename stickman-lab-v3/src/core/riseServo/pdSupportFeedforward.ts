import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { solveStaticLegTorques } from './legInverseDynamics';
import { ankleSupportCommand } from './ankleSupportCommand';
import { PROPOSALS, PROPOSAL_BUS_ID, propose, PRI } from '../proposalBus';
import { stage1PoseGuard } from './stage1PoseGuard';
import { buildLowerBodyDynamics } from './lowerBodyDynamics';
import { buildStage1Dynamics } from './stage1Dynamics';
import { distributeHumanSupportTau } from './humanSupportDistribution';
import { solveHumanJointSupport } from './humanJointSupport';
import { support6dTau } from './support6dTau';
import { limitJointTorque } from './humanLimits';
import { trimSupportTau } from './supportTrim';
import { slewSupportTau } from './stage1SupportSlew';
import { buildLegJacobian6, legMassMatrix, projectContactNullM } from './contact6d';
import { handoffState } from '../squatHandoffContext';
import { footOrientationWrench } from './contactWrenchTask';
import { allocateAnkleBudget } from './ankleBudget';
import { footRighting } from './footRighting';
import { getAnklePosture } from './anklePosture';
import { measureJointLoads } from './fullInverseDynamics';
import { computeWholeBodySupportID } from './wholeBodySupportID';
import { solveSupportWrenchQp } from './supportWrenchQp';
import { solveFloatingBaseId, type FloatingContact } from './floatingBaseId';
import { allocateContactWrench, type ContactFootDomain } from './contactWrenchAllocator';
import type { FootLoadPlan } from './footLoadAllocator';

const _qRefHist = new WeakMap<World, { t: number; qRef: Float64Array; qd: Float64Array }>();
const _footForceI = new WeakMap<World, { l: number; r: number; t: number }>();
const _stage1Rate = new WeakMap<World, {
  t: number;
  hipL: number; hipR: number; kneeL: number; kneeR: number;
  footL: number; footR: number; spine: [number, number, number];
}>();
const _qddPrev = new WeakMap<World, { t: number; qdd: Float64Array }>();

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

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
  trunkFf: [number, number, number];
  gripL: 'ok' | 'degraded' | 'lost';
  gripR: 'ok' | 'degraded' | 'lost';
}

export function emptyPdSupportFeedforward(): PdSupportFeedforward {
  return {
    valid: false,
    hipL: 0, hipR: 0, kneeL: 0, kneeR: 0,
    footL: [0, 0, 0], footR: [0, 0, 0],
    footPdL: null, footPdR: null,
    trunkFf: [0, 0, 0],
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
  const stage1Dyn = num('SQC_STAGE1_DYNAMICS', 0) !== 0 ? buildStage1Dynamics(w) : null;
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
    const fv = fbi === undefined ? { x: 0, y: 0, z: 0 } : w.body.bodies[fbi]!.linvel();
    const fzDampK = Math.abs(num('SQC_STAGE1_FZ_VEL_DAMP', 0));
    const fzDamp = fzDampK > 0 ? -fzDampK * fv.y : 0;
    const fzUse = Math.max(0, Math.min(fz * 1.3, fz + fzDamp));
    (globalThis as { __SQC_STAGE1_FZ_DAMP?: Record<string, unknown> }).__SQC_STAGE1_FZ_DAMP = {
      ...((globalThis as { __SQC_STAGE1_FZ_DAMP?: Record<string, unknown> }).__SQC_STAGE1_FZ_DAMP ?? {}),
      [side]: { fz, fzUse, vy: +fv.y.toFixed(3), damp: +fzDamp.toFixed(1), k: fzDampK },
    };
    const footWrench = footOrientationWrench(f, fzUse, fav.z, fav.x);
    const fxTarget = target.wrenches[side === 'l' ? 0 : 1]?.[0] ?? 0;
    let id = solveStaticLegTorques(w, side, { ...fc, copX: cop, copZ }, fzUse, {}, {}, [], fxTarget);
    const baseAnkle = id.ankle;
    if (num('SQC_STAGE1_FULL_ID', 0) !== 0) {
      const staticId = { ...id };
      const dyn = stage1Dyn?.dyn ?? buildLowerBodyDynamics(w);
      const contact = new Array<number>(dyn.dofs.length).fill(0);
      for (const sd of ['l', 'r'] as const) {
        const f2 = sd === 'l' ? st.feet[0] : st.feet[1];
        if (!f2.contact) continue;
        const fzBase = sd === 'l' ? target.fzL : target.fzR;
        const fbi2 = w.body.indexByKey.get(`foot_${sd}`);
        const fv2 = fbi2 === undefined ? { x: 0, y: 0, z: 0 } : w.body.bodies[fbi2]!.linvel();
        const fz2 = Math.max(0, Math.min(fzBase * 1.3, fzBase - fzDampK * fv2.y));
        const c2 = sd === 'l' ? target.copL : target.copR;
        const wTask = sd === side && footWrench.active ? footWrench : null;
        const ccX = contactCenterOn ? f2.supportCenterX : f2.footX;
        const ccZ = contactCenterOn ? f2.supportCenterZ : f2.footZ;
        const tz = (c2 - ccX) * fz2 + (wTask?.mz ?? 0);
        const tx = wTask?.mx ?? 0;
        const slipDamp = Math.abs(num('SQC_SLIP_DAMP', 0));
        let fxD = sd === side ? fxTarget : (target.wrenches[sd === 'l' ? 0 : 1]?.[0] ?? 0);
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
      const dynSign = num('SQC_STAGE1_DYN_SIGN', 1);
      for (let k = 0; k < dyn.dofs.length; k++) {
        const dynTerm = stage1Dyn ? dynSign * stage1Dyn.total[k]! : 0;
        tauMap.set(dyn.names[k]!, dyn.gravity[k]! - contact[k]! + dynTerm);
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
        dynHip: stage1Dyn ? (stage1Dyn.total[dyn.names.indexOf(`hip_${side}/2`)] ?? 0) : 0,
        dynKnee: stage1Dyn ? (stage1Dyn.total[dyn.names.indexOf(`knee_${side}/2`)] ?? 0) : 0,
        dynSource: stage1Dyn?.source ?? 'off',
      };
    }
    const forceErr = fzTarget - f.fz;
    const forceScale = Math.max(
      Math.abs(num('SQC_STAGE1_FORCE_SCALE_MIN', 0.5)),
      Math.min(Math.abs(num('SQC_STAGE1_FORCE_SCALE_MAX', 1.5)),
        1 + Math.abs(num('SQC_STAGE1_FORCE_KP', 0.1)) * Math.max(-0.5, Math.min(0.5, forceErr / Math.max(1, fzTarget)))));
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
    if (num('SQC_STAGE1_HUMAN_TORQUE', 0) !== 0) {
      const hipRatio = num('SQC_STAGE1_HUMAN_HIP_RATIO', -0.77);
      const kneeRatio = num('SQC_STAGE1_HUMAN_KNEE_RATIO', 0.85);
      const ankleRatio = num('SQC_STAGE1_HUMAN_ANKLE_RATIO', 0.20);
      const blend = Math.max(0, Math.min(1, Math.abs(num('SQC_STAGE1_HUMAN_TORQUE_BLEND', 0.5))));
      const dist = distributeHumanSupportTau({
        w, side, foot: { x: f.footX, y: f.footY, z: f.footZ },
        tau: [id.hip, id.knee, id.ankle], hipRatio, kneeRatio, ankleRatio, blend,
        lambda: Math.abs(num('SQC_STAGE1_HUMAN_TORQUE_LAMBDA', 1e-3)),
      });
      id = { ...id, hip: dist.tau[0], knee: dist.tau[1], ankle: dist.tau[2] };
      (globalThis as { __SQC_STAGE1_HUMAN_TORQUE?: Record<string, unknown> }).__SQC_STAGE1_HUMAN_TORQUE = {
        ...((globalThis as { __SQC_STAGE1_HUMAN_TORQUE?: Record<string, unknown> }).__SQC_STAGE1_HUMAN_TORQUE ?? {}),
        [side]: { base: [id.hip, id.knee, id.ankle], target: dist.target, correction: dist.correction, blend, feasible: dist.feasible },
      };
    }
    if (num('SQC_STAGE1_HUMAN_JOINT_SOLVE', 0) !== 0) {
      const hi = w.body.dofByName(`hip_${side}`, 2);
      const q = hi >= 0 ? Math.abs(w.body.dofs[hi]!.angle) : 0;
      const hs = solveHumanJointSupport({
        w, side, foot: { x: f.footX, y: f.footY, z: f.footZ }, mass: w.sk.massTotal,
        hipAngle: q, fzTarget: fz, copX: cop, copMin: f.supportMinX, copMax: f.supportMaxX,
        depthTop: num('SQC_STAGE1_HUMAN_JOINT_TOP', 1.65),
        depthBottom: num('SQC_STAGE1_HUMAN_JOINT_BOTTOM', 2.05),
        wHuman: Math.abs(num('SQC_STAGE1_HUMAN_JOINT_W', 0.2)),
        wContact: Math.abs(num('SQC_STAGE1_HUMAN_JOINT_WC', 1)),
      });
      const blend = Math.max(0, Math.min(1, Math.abs(num('SQC_STAGE1_HUMAN_JOINT_BLEND', 1))));
      id = {
        ...id,
        hip: id.hip + (hs.tau[0] - id.hip) * blend,
        knee: id.knee + (hs.tau[1] - id.knee) * blend,
        ankle: id.ankle + (hs.tau[2] - id.ankle) * blend,
      };
      (globalThis as { __SQC_STAGE1_HUMAN_JOINT?: Record<string, unknown> }).__SQC_STAGE1_HUMAN_JOINT = {
        ...((globalThis as { __SQC_STAGE1_HUMAN_JOINT?: Record<string, unknown> }).__SQC_STAGE1_HUMAN_JOINT ?? {}),
        [side]: { base: { hip: +id.hip.toFixed(1), knee: +id.knee.toFixed(1), ankle: +id.ankle.toFixed(1) }, tau: hs.tau, wrench: hs.wrench, depth: hs.depth, feasible: hs.feasible, reason: hs.reason, blend },
      };
    }
    if (num('SQC_STAGE1_HIP_DEEP_FLOOR', 0) !== 0) {
      const hi = w.body.dofByName(`hip_${side}`, 2);
      const q = hi >= 0 ? Math.abs(w.body.dofs[hi]!.angle) : 0;
      const from = Math.abs(num('SQC_STAGE1_HIP_DEEP_FROM', 1.85));
      if (q >= from && fc.contact) {
        const floor = -Math.abs(num('SQC_STAGE1_HIP_DEEP_NM_KG', 0.85)) * Math.max(1, w.sk.massTotal);
        const before = id.hip;
        if (id.hip > floor) id.hip = floor;
        (globalThis as { __SQC_STAGE1_HIP_DEEP?: unknown }).__SQC_STAGE1_HIP_DEEP = {
          ...((globalThis as { __SQC_STAGE1_HIP_DEEP?: Record<string, unknown> }).__SQC_STAGE1_HIP_DEEP ?? {}),
          [side]: { q: +q.toFixed(3), floor: +floor.toFixed(1), before: +before.toFixed(1), after: +id.hip.toFixed(1) },
        };
      }
    }
    if (num('SQC_STAGE1_CONTACT_WRENCH_ID', 0) !== 0) {
      const fx = target.wrenches[side === 'l' ? 0 : 1]?.[0] ?? 0;
      const fzW = side === 'l' ? target.fzL : target.fzR;
      const copW = side === 'l' ? target.copL : target.copR;
      const copZW = side === 'l' ? target.copZL : target.copZR;
      const tz = (copW - f.footX) * fzW;
      const mx = (copZW - f.footZ) * fzW;
      const st = support6dTau({ w, side, x: f.footX, y: f.footY, z: f.footZ, wrench: [fx, fzW, 0, mx, 0, tz] });
      const at = (name: string): number => {
        const di = w.body.dofByName(name, 2);
        const k = di >= 0 ? st.dofs.indexOf(di) : -1;
        return k >= 0 ? st.tau[k]! : 0;
      };
      id = { ...id, hip: at(`hip_${side}`), knee: at(`knee_${side}`), ankle: at(`foot_${side}`) };
      (globalThis as { __SQC_STAGE1_CONTACT_ID?: unknown }).__SQC_STAGE1_CONTACT_ID = {
        ...((globalThis as { __SQC_STAGE1_CONTACT_ID?: Record<string, unknown> }).__SQC_STAGE1_CONTACT_ID ?? {}),
        [side]: { fx, fz: +fzW.toFixed(0), cop: +copW.toFixed(3), copZ: +copZW.toFixed(3), tz: +tz.toFixed(1), mx: +mx.toFixed(1), hip: +id.hip.toFixed(1), knee: +id.knee.toFixed(1), ankle: +id.ankle.toFixed(1) },
      };
    }
    if (num('SQC_STAGE1_SOLUTION_TAU', 0) !== 0) {
      const sol = (globalThis as { __SQC_STAGE1_SOLUTION?: { tau?: Record<string, { hip: number; knee: number; ankle: number }> } }).__SQC_STAGE1_SOLUTION;
      const t = sol?.tau?.[side];
      if (t) {
        id = { ...id, hip: t.hip, knee: t.knee, ankle: t.ankle };
        (globalThis as { __SQC_STAGE1_SOLUTION_TAU?: unknown }).__SQC_STAGE1_SOLUTION_TAU = {
          ...((globalThis as { __SQC_STAGE1_SOLUTION_TAU?: Record<string, unknown> }).__SQC_STAGE1_SOLUTION_TAU ?? {}),
          [side]: t,
        };
      }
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
    const nearSupport = num('SQC_STAGE1_NEAR_SUPPORT', 0) !== 0
      && f.active
      && Math.abs(f.footY) < Math.abs(num('SQC_STAGE1_NEAR_SUPPORT_Y', 0.13));
    // Contact can be momentarily lost while the foot anchor is still valid.
    // Do not zero the whole leg in that frame; keep the support force so the
    // foot can re-establish contact.
    const anchorGate = num('SQC_STAGE1_ANCHOR_GATE', 1) !== 0
      && f.anchorActive
      && Math.abs(f.anchorError) <= Math.abs(num('SQC_STAGE1_ANCHOR_ERR', 0.08));
    const baseSideOk = !feasibleGate
      || (fc.contact && fzUse > 1 && grip !== 'lost')
      || nearSupport
      || anchorGate;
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
    const anklePdHandoff = Math.abs(num('SQC_ANKLE_PD_HANDOFF', 0));
    const anklePdActive = anklePdOn && f.ankleRefReady && (anklePdHandoff <= 1e-9 || (!!handoffA && handoffA.u >= anklePdHandoff));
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
      // Stage1 contact wrench 闭环：脚端 fz 误差直接修正 hip/knee 伸展。
      if (num('SQC_STAGE1_FZ_CLOSED_LOOP', 0) !== 0) {
        const fzErrNow = fz - f.fz;
        const fzKp = Math.abs(num('SQC_STAGE1_FZ_CLOSED_KP', 0.25));
        const fzCap = Math.abs(num('SQC_STAGE1_FZ_CLOSED_CAP', 50));
        const corr = Math.max(-fzCap, Math.min(fzCap, fzKp * fzErrNow));
        hipCmd -= 0.5 * corr;
        kneeCmd += corr;
        (globalThis as { __SQC_STAGE1_FZ_LOOP?: unknown }).__SQC_STAGE1_FZ_LOOP = {
          ...((globalThis as { __SQC_STAGE1_FZ_LOOP?: Record<string, unknown> }).__SQC_STAGE1_FZ_LOOP ?? {}),
          [side]: { fzTgt: +fz.toFixed(0), fz: +f.fz.toFixed(0), err: +fzErrNow.toFixed(0), corr: +corr.toFixed(1) },
        };
      }
      const copFf = Math.max(-100, Math.min(100, num('SQC_ANKLE_COP_FF_SIGN', 1) * num('SQC_ANKLE_COP_FF', 0) * fz));
      let humanAnkleFf = 0;
      if (num('SQC_ANKLE_HUMAN_FF', 0) !== 0) {
        const hi = w.body.dofByName(`hip_${side}`, 2);
        const q = hi >= 0 ? Math.abs(w.body.dofs[hi]!.angle) : 0;
        const top = Math.abs(num('SQC_ANKLE_HUMAN_FF_TOP', 1.65));
        const bottom = Math.abs(num('SQC_ANKLE_HUMAN_FF_BOTTOM', 2.05));
        const depth = Math.max(0, Math.min(1, (q - top) / Math.max(1e-6, bottom - top)));
        const target = num('SQC_ANKLE_HUMAN_FF_SIGN', -1) * Math.abs(num('SQC_ANKLE_HUMAN_FF_NM_KG', 0.20)) * Math.max(1, w.sk.massTotal) * depth * depth;
        humanAnkleFf = Math.max(-Math.abs(num('SQC_ANKLE_HUMAN_FF_CAP', 30)), Math.min(Math.abs(num('SQC_ANKLE_HUMAN_FF_CAP', 30)), target));
      }
      // 踝也走 PD；Stage1 支撑力矩转换成 PD 目标偏置，不再走独立 ext。
      const anklePosOnly = num('SQC_ANKLE_PD_POS_ONLY', 1) !== 0 && footPdOn;
      const supportAnkle = anklePosOnly ? 0 : id.ankle + ankle.tau * gripScale + copFf + humanAnkleFf;
      (globalThis as { __SQC_ANKLE_COP_FF?: Record<string, unknown> }).__SQC_ANKLE_COP_FF = {
        ...((globalThis as { __SQC_ANKLE_COP_FF?: Record<string, unknown> }).__SQC_ANKLE_COP_FF ?? {}),
        [side]: { fz, copFf, idAnkle: id.ankle, cmd: ankle.tau, total: supportAnkle },
      };
      let pd0 = 0;
      let pd2 = 0;
      let posRef0 = 0;
      let posRef2 = 0;
      let posQ0 = 0;
      let posQ2 = 0;
      let posV0 = 0;
      let posV2 = 0;
      const posture = anklePdActive ? getAnklePosture(w, st, side) : null;
      if (posture) {
        const q0 = posture.q0;
        const q2 = posture.q2;
        const v0 = posture.v0;
        const v2 = posture.v2;
        const ref0 = posture.ref0;
        const ref2 = posture.ref2;
        const kpA = posture.kpPd;
        const kdA = posture.kdPd;
        const limK = Math.abs(num('SQC_ANKLE_LIMIT_K', 600));
        const rollLim = Math.abs(num('SQC_ANKLE_ROLL_LIMIT', 10 * Math.PI / 180));
        const pitchMin = -Math.abs(num('SQC_ANKLE_PITCH_MIN', 25 * Math.PI / 180));
        const pitchMax = Math.abs(num('SQC_ANKLE_PITCH_MAX', 25 * Math.PI / 180));
        posRef0 = ref0;
        posRef2 = ref2;
        posQ0 = q0;
        posQ2 = q2;
        posV0 = v0;
        posV2 = v2;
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
          [side]: { q0, q2, ref0, ref2, pd0, pd2, supportAnkle, posTau0: posture.posTau0, posTau2: posture.posTau2, tauAvail0: posture.tauAvail0, tauAvail2: posture.tauAvail2 },
        };
      }
      if (footPd && num('SQC_ANKLE_COP_PD', 1) !== 0) {
        const kp = Math.max(1, footPd.kp);
        const copX = side === 'l' ? target.copL : target.copR;
        const copZ = side === 'l' ? target.copZL : target.copZR;
        const fz = side === 'l' ? target.fzL : target.fzR;
        const copRollOn = num('SQC_ANKLE_COP_PD_ROLL', 0) !== 0;
        footPd = {
          ...footPd,
          ref2: footPd.ref2 + (copX - f.footX) * fz / kp,
          ref0: copRollOn ? footPd.ref0 + (copZ - f.footZ) * fz / kp : footPd.ref0,
        };
        (globalThis as { __SQC_ANKLE_COP_PD?: unknown }).__SQC_ANKLE_COP_PD = {
          ...((globalThis as { __SQC_ANKLE_COP_PD?: Record<string, unknown> }).__SQC_ANKLE_COP_PD ?? {}),
          [side]: { copX: +copX.toFixed(4), copZ: +copZ.toFixed(4), fz: +fz.toFixed(1), ref0: +footPd.ref0.toFixed(4), ref2: +footPd.ref2.toFixed(4) },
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
        const supportOnly = anklePosOnly ? 0 : baseAnkle + ankle.tau * gripScale + copFf + humanAnkleFf;
        const footOnly = anklePosOnly ? 0 : fullAnkle - baseAnkle;
        const footFirst = num('SQC_ANKLE_FOOT_FIRST', 1) !== 0;
        const footLockX = Math.abs(num('SQC_ANKLE_FOOT_LOCK_X', 2));
        const footLockCmd = footFirst ? pd2 : 0;
        const footLockReserve = footFirst ? Math.abs(pd2) * footLockX : 0;
        const remainCap = footFirst ? Math.max(1, budgetCap - footLockReserve) : budgetCap;
        const copFbOn = num('SQC_ANKLE_COP_FB', 0) !== 0;
        const copStep = num('SQC_ANKLE_COP_STEP', 0);
        const copTargetRaw = (side === 'l' ? target.copL : target.copR) + copStep;
        const copMax = Math.abs(num('SQC_ANKLE_COP_MAX', 0.10));
        const copCenter = f.footX;
        const copTarget = copCenter + Math.max(-copMax, Math.min(copMax, copTargetRaw - copCenter));
        const copResidual = copTargetRaw - copTarget;
        const copDead = Math.abs(num('SQC_ANKLE_COP_DEAD', 0.004));
        const copErrRaw = copTarget - f.copX;
        const copErr = Math.abs(copErrRaw) < copDead ? 0 : copErrRaw;
        const copVel = 0;
        const copSign = num('SQC_ANKLE_COP_SIGN', -1) >= 0 ? 1 : -1;
        const copKp = Math.abs(num('SQC_STAGE1_ANKLE_COP_KP', 2.0));
        const copKd = Math.abs(num('SQC_ANKLE_COP_KD', 0.2));
        const copGripOk = f.contact && f.copValid
          && f.gripState !== 'slipping' && f.gripState !== 'lost'
          && f.gripLevel !== 'lost' && f.gripLevel !== 'degraded';
        const copGateOn = num('SQC_ANKLE_COP_GRIP_GATE', 0) !== 0;
        const copGate = copGateOn && !copGripOk ? 0 : 1;
        const tauCop = copFbOn ? copSign * Math.max(0, f.fz) * (copKp * copErr - copKd * copVel) * copGate : 0;
        const baseSupport = anklePosOnly ? 0 : baseAnkle + copFf + humanAnkleFf;
        const supportWithCop = copFbOn ? baseSupport + tauCop : supportOnly;
        const alloc = allocateAnkleBudget({ support: supportWithCop, foot: footOnly, pd: footFirst ? 0 : pd2, cap: remainCap, keepSupport: num('SQC_ANKLE_BUDGET_KEEP_SUPPORT', 1) !== 0, footReserve: Math.abs(num('SQC_ANKLE_FOOT_RESERVE', 0)) });
        ankleCmd = shape(`foot_${side}`, footFirst ? footLockCmd + alloc.total : alloc.total);
        foot0Cmd = Math.max(-capA, Math.min(capA, pd0));
        (globalThis as { __SQC_ANKLE_BUDGET?: Record<string, unknown> }).__SQC_ANKLE_BUDGET = {
          ...((globalThis as { __SQC_ANKLE_BUDGET?: Record<string, unknown> }).__SQC_ANKLE_BUDGET ?? {}),
          [side]: { supportOnly, footOnly, pd2, footFirst, footLockCmd, footLockReserve, remainCap, copFbOn, copTarget, copResidual, copErr, tauCop, supportWithCop, alloc, ankleCmd, pd0, foot0Cmd },
        };
        (globalThis as { __SQC_ANKLE_COP_FB?: unknown }).__SQC_ANKLE_COP_FB = {
          ...((globalThis as { __SQC_ANKLE_COP_FB?: Record<string, unknown> }).__SQC_ANKLE_COP_FB ?? {}),
          [side]: { on: copFbOn ? 1 : 0, copStep: +copStep.toFixed(4), copTarget: +copTarget.toFixed(4), copResidual: +copResidual.toFixed(4), copErr: +copErr.toFixed(4), dead: copDead, tauCop: +tauCop.toFixed(1), sign: copSign, kp: copKp, kd: copKd, gate: copGate, gripOk: copGripOk ? 1 : 0, remainCap: +remainCap.toFixed(1) },
        };
      } else {
        ankleCmd = shape(`foot_${side}`, supportAnkle);
        foot0Cmd = Math.max(-capA, Math.min(capA, pd0));
        if (!anklePosOnly) ankleCmd = Math.max(-capA, Math.min(capA, ankleCmd + pd2));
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
    out[side] = { fz, cop, copZ, id, baseAnkle, fullAnkle, footWrench, righting, anklePdOn, anklePdActive, ankle: ankle.tau * gripScale, ankleRaw: ankle.tau, grip, gripScale, hipCmd, kneeCmd, ankleCmd, foot0Cmd, foot1Cmd, nullProj: num('SQC_STAGE1_NULL', 0), fullId: num('SQC_STAGE1_FULL_ID', 0), sideOk };
  }
  command.valid = true;
  // Stage1 rise 力 profile：hip-first、左右对称、按 Nm/kg 限幅；接触/CoP 不满足则冻结。
  const riseProfileOn = num('SQC_STAGE1_RISE_PROFILE', 0) !== 0;
  if (riseProfileOn) {
    const riseCmd = (globalThis as { __SQC_RISE_CMD?: { p?: number } }).__SQC_RISE_CMD;
    const pNow = Number.isFinite(Number(riseCmd?.p)) ? Number(riseCmd?.p) : 1;
    const sNow = Math.max(0, Math.min(1, 1 - pNow));
    const bump = Math.sin(Math.PI * Math.max(0, Math.min(1, sNow / 0.95)));
    const contactOk = target.feasible && st.feet.length >= 2
      && st.feet.every((f) => f.contact && f.fz > 5 && f.cwcMargin > 0.005 && f.gripState !== 'lost');
    const mass = Math.max(1, w.sk.massTotal);
    const hipCap = Math.abs(num('SQC_STAGE1_RISE_HIP_NPK', 0.95)) * mass;
    const kneeCap = Math.abs(num('SQC_STAGE1_RISE_KNEE_NPK', 0.75)) * mass;
    const hipTau = contactOk ? -Math.min(hipCap, hipCap * bump) : 0;
    const kneeTau = contactOk ? Math.min(kneeCap, kneeCap * bump) : 0;
    if (contactOk) {
      command.hipL = hipTau;
      command.hipR = hipTau;
      command.kneeL = kneeTau;
      command.kneeR = kneeTau;
    }
    (globalThis as { __SQC_STAGE1_RISE_PROFILE?: unknown }).__SQC_STAGE1_RISE_PROFILE = {
      t: w.clock, p: +pNow.toFixed(3), s: +sNow.toFixed(3), bump: +bump.toFixed(2),
      contactOk: contactOk ? 1 : 0, hip: +hipTau.toFixed(1), knee: +kneeTau.toFixed(1),
      hipNpk: +(hipTau / mass).toFixed(2), kneeNpk: +(kneeTau / mass).toFixed(2),
    };
  }
  if (num('SQC_STAGE1_WHOLE_BODY_ID', 0) !== 0) {
    const loads = measureJointLoads(w);
    const tq = (n: string): number => loads.find((l) => l.name === n)?.torque ?? 0;
    command.hipL = tq('hip_l');
    command.hipR = tq('hip_r');
    command.kneeL = tq('knee_l');
    command.kneeR = tq('knee_r');
    command.trunkFf = [tq('spine1'), tq('spine2'), tq('spine3')];
    (globalThis as { __SQC_STAGE1_WHOLE_BODY?: unknown }).__SQC_STAGE1_WHOLE_BODY = {
      t: w.clock, hipL: +command.hipL.toFixed(1), hipR: +command.hipR.toFixed(1),
      kneeL: +command.kneeL.toFixed(1), kneeR: +command.kneeR.toFixed(1),
      spine: command.trunkFf.map((v) => +v.toFixed(1)),
    };
  }
  // Default Stage1B is the proven per-leg support path (solveStaticLegTorques/
  // support6dTau + ankle/foot PD). The QP/full path remains opt-in for experiments.
  const wbSupportOn = num('SQC_STAGE1_WB_SUPPORT', 0) !== 0;
  if (wbSupportOn) {
    const actualFootOk = (f: typeof st.feet[number]): boolean => f.contact && f.state !== 'airborne' && f.fz > 1;
    const domains: ContactFootDomain[] = st.feet.map((f) => {
      const body = w.body.indexByKey.get(`foot_${f.side}`) ?? -1;
      return {
        side: f.side, body, footX: f.footX, footZ: f.footZ, footY: f.footY,
        minX: f.supportMinX, maxX: f.supportMaxX, minZ: f.supportMinZ, maxZ: f.supportMaxZ,
        mu: Math.abs(num('SQC_SUPPORT_MU', 0.7)), fzMax: Math.max(1, w.sk.massTotal * 9.81),
        // full QP must use actual contact, not expected contact. An airborne foot
        // cannot be forced into the contact set just because RiseCommand owns the frame.
        active: body >= 0 && actualFootOk(f),
      };
    });
    const actualContacts = domains.filter((d) => d.active).map((d) => d.side);
    // 接触 wrench 由期望接触/CoP 分配；关节力矩由 floating-base ID 用期望 qdd 计算。
    const totalFz = Math.max(0, target.fzL + target.fzR);
    const wsum = Math.max(1e-9, totalFz);
    const copX = (target.copL * target.fzL + target.copR * target.fzR) / wsum;
    const copZ = (target.copZL * target.fzL + target.copZR * target.fzR) / wsum;
    const alloc = allocateContactWrench(w, domains, {
      fx: (target.wrenches[0]?.[0] ?? 0) + (target.wrenches[1]?.[0] ?? 0),
      fy: totalFz,
      fz: 0,
      copX, copZ,
    });
    const hand = (globalThis as { __SQC_RISE_HANDOFF?: {
      applied?: number[];
      torques?: Record<string, number>;
      support?: Record<string, number>;
      fzL?: number; fzR?: number; copL?: number; copR?: number; copZL?: number; copZR?: number;
      t?: number;
    } }).__SQC_RISE_HANDOFF;
    let contacts: FloatingContact[] = alloc.contacts.map((c) => ({
      body: c.body, x: c.x, y: c.y, z: c.z,
      fx: c.fx, fy: c.fy, fz: c.fz, tx: 0, ty: 0, tz: 0,
      halfX: 0.08, halfZ: 0.04, mu: c.mu, fzMin: 0,
    }));
    // contact source 是单一决策：allocator 只要不是“2 脚且 feasible”，
    // 就整体替换成 handoff 的双脚 contact，不保留单脚解。
    let contactSource: 'alloc' | 'handoff' | 'none' = contacts.length === 2 && alloc.feasible ? 'alloc' : 'none';
    if (contactSource === 'none' && actualContacts.length === 2 && hand && (hand.fzL ?? 0) > 5 && (hand.fzR ?? 0) > 5) {
      contacts = [];
      contactSource = 'handoff';
      for (const side of ['l', 'r'] as const) {
        const body = w.body.indexByKey.get(`foot_${side}`);
        if (body === undefined) continue;
        const p = w.body.bodies[body]!.translation();
        const fz = side === 'l' ? hand.fzL! : hand.fzR!;
        const cx = side === 'l' ? (hand.copL ?? p.x) : (hand.copR ?? p.x);
        const cz = side === 'l' ? (hand.copZL ?? p.z) : (hand.copZR ?? p.z);
        contacts.push({ body, x: cx, y: p.y, z: cz, fx: 0, fy: fz, fz: 0, tx: 0, ty: 0, tz: 0, halfX: 0.08, halfZ: 0.04, mu: 0.7, fzMin: 0 });
      }
    }
    const riseRef = (globalThis as { __SQR_RISE_REF?: { qRef?: Float64Array; active?: number } }).__SQR_RISE_REF;
    const nDof = w.body.dofs.length;
    const qdd = new Array<number>(6 + nDof).fill(0);
    let qddPeak = 0;
    let qddSpineDbg: { q: number; prev: number; qd: number; acc: number; raw: number } | null = null;
    const spineI = w.body.dofByName('spine1', 2);
    if (riseRef?.active === 1 && riseRef.qRef) {
      const prev = _qRefHist.get(w);
      if (prev) {
        const dtRef = Math.max(1e-4, w.clock - prev.t);
        for (let i = 0; i < nDof; i++) {
          const q = riseRef.qRef[i];
          if (!Number.isFinite(q)) continue;
          const qd = (q - (prev.qRef[i] ?? q)) / dtRef;
          const acc = (qd - (prev.qd[i] ?? 0)) / dtRef;
          const raw = acc;
          qdd[6 + i] = Math.max(-6, Math.min(6, acc));
          qddPeak = Math.max(qddPeak, Math.abs(qdd[6 + i]!));
          if (i === spineI) qddSpineDbg = { q: q, prev: prev.qRef[i] ?? q, qd, acc: qdd[6 + i]!, raw };
        }
      }
      const qdNext = new Float64Array(nDof);
      const prevRef = _qRefHist.get(w);
      const dtRef2 = Math.max(1e-4, prevRef ? w.clock - prevRef.t : w.dt);
      for (let i = 0; i < nDof; i++) {
        const q = riseRef.qRef[i];
        qdNext[i] = prevRef ? (q - (prevRef.qRef[i] ?? q)) / dtRef2 : 0;
      }
      // qRef 是命令层复用的 Float64Array；必须存快照，否则差分永远为 0。
      _qRefHist.set(w, { t: w.clock, qRef: riseRef.qRef.slice(), qd: qdNext });
    }
    // 参考 CoM qdd：用 Stage1Dynamic 的期望 aY/CoP 给 floating base qdd，
    // 不再让 base qdd 恒为 0。
    const dynRef = (globalThis as { __SQC_STAGE1_DYNAMIC?: {
      active?: boolean; aY?: number; copX?: number; copZ?: number;
    } }).__SQC_STAGE1_DYNAMIC;
    if (dynRef?.active) {
      const comY = Math.max(0.3, st.comY);
      const omega = Math.sqrt(9.81 / comY);
      const ax = clamp(omega * omega * (st.comX - (dynRef.copX ?? st.comX)), -6, 6);
      const az = clamp(omega * omega * (st.comZ - (dynRef.copZ ?? st.comZ)), -4, 4);
      const ay = clamp(Number.isFinite(dynRef.aY) ? dynRef.aY! : 0, -6, 6);
      qdd[0] = ax; qdd[1] = ay; qdd[2] = az;
    }
    // qdd 低通/限速，避免参考 qdd 抖动。
    {
      const prevQ = _qddPrev.get(w);
      const dtQ = Math.max(1e-4, prevQ ? w.clock - prevQ.t : w.dt);
      const rateQ = Math.abs(num('SQC_STAGE1_QDD_RATE', 80));
      if (prevQ && prevQ.qdd.length === qdd.length) {
        for (let i = 0; i < qdd.length; i++) qdd[i] = prevQ.qdd[i]! + Math.max(-rateQ * dtQ, Math.min(rateQ * dtQ, qdd[i]! - prevQ.qdd[i]!));
      }
      _qddPrev.set(w, { t: w.clock, qdd: Float64Array.from(qdd) });
    }
    // baseCorrect: 由 qdd_ref 的 floating-base 方程反解脚端 contact wrench，
    // 同一套 qdd/CoM 同时决定 contact 和 τ，而不是 target fz/CoP 单独分配。
    const fb = contacts.length > 0 ? solveFloatingBaseId({ w, qdd, contacts, baseCorrect: true, baseWeight: Math.abs(num('SQC_STAGE1_WB_BASE_W', 1000)), ankleWeight: Math.abs(num('SQC_STAGE1_WB_ANKLE_W', 0.2)), pressureWeight: Math.abs(num('SQC_STAGE1_WB_PRESSURE_W', 20)) }) : null;
    const handAt = (name: string, axis = 2): number => {
      const i = w.body.dofByName(name, axis);
      return i >= 0 ? (hand?.applied?.[i] ?? 0) : 0;
    };
    const handFoot = (name: string): number => {
      const v = hand?.support?.[name] ?? hand?.torques?.[name];
      return Number.isFinite(v) ? v! : handAt(name);
    };
    const stage1Valid = contactSource !== 'none' && contacts.length === 2 && !!fb?.feasible;
    const legacyCommand = {
      hipL: command.hipL, hipR: command.hipR, kneeL: command.kneeL, kneeR: command.kneeR,
      footL: [...command.footL] as [number, number, number], footR: [...command.footR] as [number, number, number],
      footPdL: command.footPdL, footPdR: command.footPdR,
      trunkFf: [...command.trunkFf] as [number, number, number],
    };
    if (stage1Valid) {
      const tq = (name: string, axis = 2): number => {
        const i = w.body.dofByName(name, axis);
        return i >= 0 ? (fb.tau[i] ?? 0) : 0;
      };
      command.hipL = tq('hip_l');
      command.hipR = tq('hip_r');
      // 真正的脚端接触力闭环：fzTarget - fzActual → 期望 contact wrench
      // → 支撑腿 Jacobian/ID → ankle torque（同一个 stage1.foot2 writer）。
      const mg = w.sk.massTotal * 9.81;
      const fzK = Math.abs(num('SQC_STAGE1_FOOT_FZ_KP', 0.35));
      const fzCap = 0.6 * mg;
      const copK = Math.abs(num('SQC_STAGE1_FOOT_COP_KP', 0.25));
      const forceLeg = (side: 'l' | 'r', fzTgt: number, copX: number, copZ: number): { hip: number; knee: number; ankle: number; fzCmd: number } => {
        const f = w.body.indexByKey.get(`foot_${side}`);
        const fi = w.body.dofByName(`foot_${side}`, 2);
        const hi = w.body.dofByName(`hip_${side}`, 2);
        const kneeI = w.body.dofByName(`knee_${side}`, 2);
        if (f === undefined || fi < 0) return { hip: 0, knee: 0, ankle: 0, fzCmd: 0 };
        const p = w.body.bodies[f]!.translation();
        const sf = side === 'l' ? st.feet[0] : st.feet[1];
        const fzAct = sf?.fz ?? 0;
        let stI = _footForceI.get(w);
        if (!stI) { stI = { l: 0, r: 0, t: w.clock }; _footForceI.set(w, stI); }
        const dtI = Math.max(1e-4, Math.min(0.05, w.clock - stI.t));
        stI.t = w.clock;
        const eFz = fzTgt - fzAct;
        const iRaw = (side === 'l' ? stI.l : stI.r) + eFz * dtI;
        const iCap = 1.5 * mg;
        const iUse = Math.max(-iCap, Math.min(iCap, iRaw));
        if (side === 'l') stI.l = iUse; else stI.r = iUse;
        const kiFz = Math.abs(num('SQC_STAGE1_FOOT_FZ_KI', 0.20));
        const fzCmd = Math.max(0, Math.min(1.5 * mg, fzTgt + fzK * eFz + kiFz * iUse));
        const cx = Math.max(sf?.supportMinX ?? (p.x - 0.06), Math.min(sf?.supportMaxX ?? (p.x + 0.06), (sf?.copX ?? copX) + copK * (copX - (sf?.copX ?? p.x))));
        const cz = Math.max(sf?.supportMinZ ?? (p.z - 0.04), Math.min(sf?.supportMaxZ ?? (p.z + 0.04), (sf?.copZ ?? copZ) + copK * (copZ - (sf?.copZ ?? p.z))));
        const tz = (cx - p.x) * fzCmd;
        const mx = (cz - p.z) * fzCmd;
        const leg = support6dTau({ w, side, x: p.x, y: p.y, z: p.z, wrench: [0, fzCmd, 0, mx, 0, tz] });
        const at = (dof: number): number => { const k = leg.dofs.indexOf(dof); return k >= 0 ? (leg.tau[k] ?? 0) : 0; };
        return { hip: at(hi), knee: at(kneeI), ankle: at(fi), fzCmd };
      };
      // Stage1 contact QP：只在双脚之间分配 6D contact wrench，约束 friction/CoP/fz。
      const qpFeet = domains.map((d) => {
        const f = w.body.indexByKey.get(`foot_${d.side}`);
        const p = f !== undefined ? w.body.bodies[f]!.translation() : { x: d.footX, y: d.footY, z: d.footZ };
        return {
          x: p.x, y: p.y, z: p.z,
          fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0,
          halfX: Math.max(0.01, (d.maxX - d.minX) * 0.5),
          halfZ: Math.max(0.01, (d.maxZ - d.minZ) * 0.5),
          mu: d.mu, fzMin: 0,
        };
      });
      const nW = qpFeet.length * 6;
      const qpBaseA = Array.from({ length: 6 }, () => new Array<number>(nW).fill(0));
      for (let fi = 0; fi < qpFeet.length; fi++) {
        const f = qpFeet[fi]!;
        const b = fi * 6;
        qpBaseA[0]![b] = 1; qpBaseA[1]![b + 1] = 1; qpBaseA[2]![b + 2] = 1;
        qpBaseA[3]![b + 1] = -f.z; qpBaseA[3]![b + 2] = f.y; qpBaseA[3]![b + 3] = 1;
        qpBaseA[4]![b] = f.z; qpBaseA[4]![b + 2] = -f.x; qpBaseA[4]![b + 4] = 1;
        qpBaseA[5]![b] = -f.y; qpBaseA[5]![b + 1] = f.x; qpBaseA[5]![b + 5] = 1;
      }
      const fzTotal = target.fzL + target.fzR;
      const fzActTot = (st.feet[0]?.fz ?? 0) + (st.feet[1]?.fz ?? 0);
      const fzCmdTot = Math.max(0, Math.min(1.5 * mg, fzTotal + fzK * (fzTotal - fzActTot)));
      const copXTgt = totalFz > 1e-6 ? (target.copL * target.fzL + target.copR * target.fzR) / totalFz : 0;
      const copZTgt = totalFz > 1e-6 ? (target.copZL * target.fzL + target.copZR * target.fzR) / totalFz : 0;
      const copXAct = fzActTot > 1e-6 ? ((st.feet[0]?.copX ?? 0) * (st.feet[0]?.fz ?? 0) + (st.feet[1]?.copX ?? 0) * (st.feet[1]?.fz ?? 0)) / fzActTot : copXTgt;
      const copZAct = fzActTot > 1e-6 ? ((st.feet[0]?.copZ ?? 0) * (st.feet[0]?.fz ?? 0) + (st.feet[1]?.copZ ?? 0) * (st.feet[1]?.fz ?? 0)) / fzActTot : copZTgt;
      const copXCmd = copXTgt + copK * (copXTgt - copXAct);
      const copZCmd = copZTgt + copK * (copZTgt - copZAct);
      const qpBaseB = [0, fzCmdTot, 0, -copZCmd * fzCmdTot, 0, copXCmd * fzCmdTot];
      (globalThis as { __SQC_TARGET_FZ?: unknown }).__SQC_TARGET_FZ = {
        t: w.clock, feasible: target.feasible ? 1 : 0, fzL: +target.fzL.toFixed(1), fzR: +target.fzR.toFixed(1),
        fzTotal: +fzTotal.toFixed(1), fzActTot: +fzActTot.toFixed(1), fzCmdTot: +fzCmdTot.toFixed(1),
        contacts: contacts.length, source: contactSource, actual: actualContacts,
      };
      const qpW = qpFeet.length === 2
        ? solveSupportWrenchQp({ feet: qpFeet, baseA: qpBaseA, baseB: qpBaseB, baseWeight: 1000, ankleWeight: 0.2, pressureWeight: 2, pressureRatio: 0.5 })
        : null;
      let qpResidual = 0;
      if (qpW) for (let r = 0; r < 6; r++) { let v = qpBaseB[r]!; for (let c = 0; c < nW; c++) v -= qpBaseA[r]![c]! * qpW[c]!; qpResidual = Math.max(qpResidual, Math.abs(v)); }
      // QP 的 qpW 是唯一 contact 输入：直接喂 floating-base ID，不再让 allocator contact 参与执行。
      const qpContacts: FloatingContact[] = qpW && domains.length === 2
        ? domains.map((d, i) => {
          const body = w.body.indexByKey.get(`foot_${d.side}`) ?? -1;
          const p = body >= 0 ? w.body.bodies[body]!.translation() : { x: d.footX, y: d.footY, z: d.footZ };
          return {
            body, x: p.x, y: p.y, z: p.z,
            fx: qpW[i * 6] ?? 0, fy: qpW[i * 6 + 1] ?? 0, fz: qpW[i * 6 + 2] ?? 0,
            tx: qpW[i * 6 + 3] ?? 0, ty: qpW[i * 6 + 4] ?? 0, tz: qpW[i * 6 + 5] ?? 0,
            halfX: 0.08, halfZ: 0.04, mu: d.mu, fzMin: 0,
          };
        }).filter((c) => c.body >= 0)
        : [];
      const fbQp = qpContacts.length === 2
        ? solveFloatingBaseId({ w, qdd, contacts: qpContacts, baseCorrect: false })
        : null;
      // 完整 QP：joint τ + contact wrench + floating-base dynamics 同时解。
      const fbFull = qpContacts.length === 2
        ? solveFloatingBaseId({ w, qdd, contacts: qpContacts, baseCorrect: false, fullQp: true })
        : null;
      const fbUse = fbFull?.feasible ? fbFull : fbQp;
      const tqQp = (name: string, axis = 2): number => {
        const i = w.body.dofByName(name, axis);
        return i >= 0 ? (fbUse?.tau[i] ?? 0) : 0;
      };
      const legQp = (side: 'l' | 'r', idx: number): { hip: number; knee: number; ankle: number } => {
        const fi = w.body.indexByKey.get(`foot_${side}`);
        if (fi === undefined || !qpW) return { hip: 0, knee: 0, ankle: 0 };
        const p = w.body.bodies[fi]!.translation();
        const ww = qpW.slice(idx * 6, idx * 6 + 6) as [number, number, number, number, number, number];
        const leg = support6dTau({ w, side, x: p.x, y: p.y, z: p.z, wrench: ww });
        const at = (n: string): number => { const i = w.body.dofByName(n, 2); const k = leg.dofs.indexOf(i); return k >= 0 ? (leg.tau[k] ?? 0) : 0; };
        return { hip: at(`hip_${side}`), knee: at(`knee_${side}`), ankle: at(`foot_${side}`) };
      };
      if (contactSource === 'handoff') {
        command.hipL = handFoot('hip_l');
        command.hipR = handFoot('hip_r');
        command.kneeL = handFoot('knee_l');
        command.kneeR = handFoot('knee_r');
        command.footL[2] = handFoot('foot_l');
        command.footR[2] = handFoot('foot_r');
      } else if (qpW && fbUse?.feasible && qpResidual < 0.25 * mg) {
        // 第一版完整 Stage1：contact QP/ID 输出全部关节力矩；再用短 ramp 从 handoff 接管。
        const handT = hand?.t ?? w.clock;
        const ramp = Math.max(0, Math.min(1, (w.clock - handT) / Math.max(0.05, Math.abs(num('SQC_STAGE1_HANDOFF_BLEND_T', 0.25)))));
        const mix = (hold: number, cur: number): number => hold * (1 - ramp) + cur * ramp;
        command.hipL = mix(handFoot('hip_l'), tqQp('hip_l'));
        command.hipR = mix(handFoot('hip_r'), tqQp('hip_r'));
        command.kneeL = mix(handFoot('knee_l'), tqQp('knee_l'));
        command.kneeR = mix(handFoot('knee_r'), tqQp('knee_r'));
        command.footL[2] = mix(handFoot('foot_l'), tqQp('foot_l'));
        command.footR[2] = mix(handFoot('foot_r'), tqQp('foot_r'));
        command.trunkFf = [
          mix(handAt('spine1'), tqQp('spine1')),
          mix(handAt('spine2'), tqQp('spine2')),
          mix(handAt('spine3'), tqQp('spine3')),
        ];
        (globalThis as { __SQC_STAGE1_CONTACT_QP?: unknown }).__SQC_STAGE1_CONTACT_QP = {
          t: w.clock, residual: +qpResidual.toFixed(2), fzCmdTot: +fzCmdTot.toFixed(1),
          fzActTot: +fzActTot.toFixed(1), copXCmd: +copXCmd.toFixed(3), copZCmd: +copZCmd.toFixed(3),
          actualContacts, actualFz: [+(st.feet[0]?.fz ?? 0).toFixed(1), +(st.feet[1]?.fz ?? 0).toFixed(1)],
          ramp: +ramp.toFixed(2), w: qpW.map((v) => +v.toFixed(1)), fullQp: fbFull?.feasible ? 1 : 0, fbResidual: +(fbUse?.baseResidual.reduce((a,b)=>a+Math.abs(b),0) ?? -1).toFixed(1),
          qpTau: { hipL: +tqQp('hip_l').toFixed(1), hipR: +tqQp('hip_r').toFixed(1), kneeL: +tqQp('knee_l').toFixed(1), kneeR: +tqQp('knee_r').toFixed(1), footL: +tqQp('foot_l').toFixed(1), footR: +tqQp('foot_r').toFixed(1), sp1: +tqQp('spine1').toFixed(1) },
          cmd: { hipL: +command.hipL.toFixed(1), hipR: +command.hipR.toFixed(1), kneeL: +command.kneeL.toFixed(1), kneeR: +command.kneeR.toFixed(1), footL: +command.footL[2].toFixed(1), footR: +command.footR[2].toFixed(1) },
        };
      } else {
        // QP 不可行：保持 handoff/上一帧，不能把脚端清零。
        command.hipL = handFoot('hip_l');
        command.hipR = handFoot('hip_r');
        command.kneeL = handFoot('knee_l');
        command.kneeR = handFoot('knee_r');
        command.footL[2] = handFoot('foot_l');
        command.footR[2] = handFoot('foot_r');
        (globalThis as { __SQC_STAGE1_CONTACT_QP?: unknown }).__SQC_STAGE1_CONTACT_QP = {
          t: w.clock, residual: +qpResidual.toFixed(2), fallback: 1,
        };
      }
      if (num('SQC_STAGE1_QP_CONTACT_ONLY', 0) !== 0) {
        // QP is contact allocation only; keep Stage1B leg/ankle τ.
        command.hipL = legacyCommand.hipL; command.hipR = legacyCommand.hipR;
        command.kneeL = legacyCommand.kneeL; command.kneeR = legacyCommand.kneeR;
        command.footL = [...legacyCommand.footL]; command.footR = [...legacyCommand.footR];
        command.footPdL = legacyCommand.footPdL; command.footPdR = legacyCommand.footPdR;
        command.trunkFf = [...legacyCommand.trunkFf];
      }
      command.footPdL = null;
      command.footPdR = null;
      command.trunkFf = [tq('spine1'), tq('spine2'), tq('spine3')];
      // torque-rate：Stage1 输出也按 dτ 限幅，避免 QP/ID 一帧跳变。
      {
        let stR = _stage1Rate.get(w);
        const dtR = Math.max(1e-4, stR ? w.clock - stR.t : w.dt);
        const rate = Math.abs(num('SQC_STAGE1_TAU_RATE', 1200));
        const slew = (p0: number, c0: number): number => p0 + Math.max(-rate * dtR, Math.min(rate * dtR, c0 - p0));
        if (stR) {
          command.hipL = slew(stR.hipL, command.hipL);
          command.hipR = slew(stR.hipR, command.hipR);
          command.kneeL = slew(stR.kneeL, command.kneeL);
          command.kneeR = slew(stR.kneeR, command.kneeR);
          command.footL[2] = slew(stR.footL, command.footL[2]);
          command.footR[2] = slew(stR.footR, command.footR[2]);
          command.trunkFf = [
            slew(stR.spine[0], command.trunkFf[0]),
            slew(stR.spine[1], command.trunkFf[1]),
            slew(stR.spine[2], command.trunkFf[2]),
          ];
        }
        stR = {
          t: w.clock, hipL: command.hipL, hipR: command.hipR,
          kneeL: command.kneeL, kneeR: command.kneeR,
          footL: command.footL[2], footR: command.footR[2],
          spine: [command.trunkFf[0], command.trunkFf[1], command.trunkFf[2]],
        };
        _stage1Rate.set(w, stR);
        (globalThis as { __SQC_STAGE1_CMD_RATE?: unknown }).__SQC_STAGE1_CMD_RATE = {
          t: w.clock, rate, hipL: +command.hipL.toFixed(1), hipR: +command.hipR.toFixed(1),
        };
      }
      (globalThis as { __SQC_STAGE1_FOOT_FORCE?: unknown }).__SQC_STAGE1_FOOT_FORCE = {
        t: w.clock, fzTgtL: +target.fzL.toFixed(1), fzTgtR: +target.fzR.toFixed(1),
        fzActL: +(st.feet[0]?.fz ?? 0).toFixed(1), fzActR: +(st.feet[1]?.fz ?? 0).toFixed(1),
        cmdL: +command.footL[2].toFixed(1), cmdR: +command.footR[2].toFixed(1),
        hipL: +command.hipL.toFixed(1), hipR: +command.hipR.toFixed(1),
        kneeL: +command.kneeL.toFixed(1), kneeR: +command.kneeR.toFixed(1),
        k: fzK, copK, src: contactSource === 'handoff' ? 'handoff' : 'force-leg',
      };
    } else if (hand?.applied) {
      // Stage1 不可行：同一个 RiseCommand 保持 handoff 的 applied torque，不允许脚端变成 0。
      command.hipL = handAt('hip_l');
      command.hipR = handAt('hip_r');
      command.footL[2] = handFoot('foot_l');
      command.footR[2] = handFoot('foot_r');
      command.footPdL = null;
      command.footPdR = null;
      command.trunkFf = [handAt('spine1'), handAt('spine2'), handAt('spine3')];
    }
    (globalThis as { __SQC_STAGE1_WB?: unknown }).__SQC_STAGE1_WB = {
      t: w.clock, fzTotal: totalFz, copX: +copX.toFixed(3), copZ: +copZ.toFixed(3),
      allocFeasible: alloc.feasible ? 1 : 0, allocReason: alloc.reason,
      allocResidualF: +alloc.residualForce.y.toFixed(1), allocResidualM: +alloc.residualMoment.x.toFixed(2),
      fbFeasible: fb?.feasible ? 1 : 0, contactSource, actualContacts, actualFz: [+(st.feet[0]?.fz ?? 0).toFixed(1), +(st.feet[1]?.fz ?? 0).toFixed(1)], stage1Valid: stage1Valid ? 1 : 0, holdHandoff: !stage1Valid && hand?.applied ? 1 : 0, contactCount: contacts.length,
      baseResidual: fb ? +fb.baseResidual.reduce((a, b) => a + Math.abs(b), 0).toFixed(2) : -1,
      baseVec: fb ? fb.baseResidual.map((v) => +v.toFixed(1)) : null,
      qddPeak: +qddPeak.toFixed(1), qddCap: 6,
      qddHipL: +(qdd[6 + Math.max(0, w.body.dofByName('hip_l', 2))] ?? 0).toFixed(2),
      qddKneeL: +(qdd[6 + Math.max(0, w.body.dofByName('knee_l', 2))] ?? 0).toFixed(2),
      qddSpine1: +(qdd[6 + Math.max(0, w.body.dofByName('spine1', 2))] ?? 0).toFixed(2),
      qddSpineDbg, domains: domains.map((d) => ({ side: d.side, active: d.active })),
      allocContacts: alloc.contacts.map((c) => ({ side: c.side, fz: +c.fy.toFixed(1), x: +c.x.toFixed(3), z: +c.z.toFixed(3) })),
      fbFootL: fb ? +(fb.tau[Math.max(0, w.body.dofByName('foot_l', 2))] ?? 0).toFixed(1) : null,
      fbFootR: fb ? +(fb.tau[Math.max(0, w.body.dofByName('foot_r', 2))] ?? 0).toFixed(1) : null,
      cmdFootL: +command.footL[2].toFixed(1), cmdFootR: +command.footR[2].toFixed(1),
      hipL: +command.hipL.toFixed(1), hipR: +command.hipR.toFixed(1),
      kneeL: +command.kneeL.toFixed(1), kneeR: +command.kneeR.toFixed(1),
      trunk: command.trunkFf.map((v) => +v.toFixed(1)), src: 'contactAlloc+floatingBaseID(expectedQdd)',
    };
  } else {
    const hipSumFf = command.hipL + command.hipR;
    const trunkSign = num('SQC_STAGE1_TRUNK_SIGN', 1) >= 0 ? 1 : -1;
    const trunkRatio = Math.abs(num('SQC_STAGE1_TRUNK_RATIO', 0.25));
    const trunkBase = -trunkSign * trunkRatio * hipSumFf;
    command.trunkFf = [trunkBase, trunkBase * 0.6, trunkBase * 0.4];
    // Stage1 upper-body control: trunk/spine PD on the rise qRef, in the same
    // Stage1 output. This is not a second writer.
    {
      const riseRef = (globalThis as { __SQR_RISE_REF?: { qRef?: Float64Array; active?: number } }).__SQR_RISE_REF;
      const kp = Math.abs(num('SQC_STAGE1_TRUNK_KP', 60));
      const kd = Math.abs(num('SQC_STAGE1_TRUNK_KD', 6));
      const taus: number[] = [];
      for (const name of ['spine1', 'spine2', 'spine3'] as const) {
        const di = w.body.dofByName(name, 2);
        if (di < 0) { taus.push(0); continue; }
        const q = st.q[di] ?? 0;
        const qd = st.qd[di] ?? 0;
        const qT = riseRef?.active === 1 && riseRef.qRef && Number.isFinite(riseRef.qRef[di]) ? riseRef.qRef[di]! : 0;
        taus.push(kp * (qT - q) - kd * qd);
      }
      command.trunkFf[0] += taus[0] ?? 0;
      command.trunkFf[1] += taus[1] ?? 0;
      command.trunkFf[2] += taus[2] ?? 0;
      (globalThis as { __SQC_STAGE1_UPPER?: unknown }).__SQC_STAGE1_UPPER = {
        t: w.clock, kp, kd, tau: taus.map((v) => +v.toFixed(1)),
        trunk: command.trunkFf.map((v) => +v.toFixed(1)),
      };
    }
    // Stage1C: whole-body ID supplements hip/spine/trunk only.
    // It must not touch foot/ankle or knee support.
    if (num('SQC_STAGE1C', 0) !== 0 && target.feasible) {
      const cs: Array<{ body: number; x: number; y: number; z: number; fx: number; fy: number; fz: number; mx?: number; my?: number; mz?: number }> = [];
      for (const side of ['l', 'r'] as const) {
        const body = w.body.indexByKey.get(`foot_${side}`);
        if (body === undefined) continue;
        const p = w.body.bodies[body]!.translation();
        cs.push({
          body, x: side === 'l' ? target.copL : target.copR, y: p.y,
          z: side === 'l' ? target.copZL : target.copZR,
          fx: 0, fy: side === 'l' ? target.fzL : target.fzR, fz: 0,
        });
      }
      if (cs.length === 2) {
        const wb = computeWholeBodySupportID(w, cs);
        const jt = (n: string): number => wb.byName.get(n)?.torque ?? 0;
        const blend = Math.max(0, Math.min(1, num('SQC_STAGE1C_BLEND', 0.5)));
        const hL = jt('hip_l'), hR = jt('hip_r');
        const s1 = jt('spine1'), s2 = jt('spine2'), s3 = jt('spine3');
        command.hipL = command.hipL * (1 - blend) + hL * blend;
        command.hipR = command.hipR * (1 - blend) + hR * blend;
        command.trunkFf = [
          command.trunkFf[0] * (1 - blend) + s1 * blend,
          command.trunkFf[1] * (1 - blend) + s2 * blend,
          command.trunkFf[2] * (1 - blend) + s3 * blend,
        ];
        (globalThis as { __SQC_STAGE1C?: unknown }).__SQC_STAGE1C = {
          t: w.clock, blend, idHipL: +hL.toFixed(1), idHipR: +hR.toFixed(1),
          idSpine: [s1, s2, s3].map((v) => +v.toFixed(1)),
          outHipL: +command.hipL.toFixed(1), outHipR: +command.hipR.toFixed(1),
          outTrunk: command.trunkFf.map((v) => +v.toFixed(1)),
        };
      }
    }
  }
  (globalThis as { __SQC_STAGE1_TRUNK?: unknown }).__SQC_STAGE1_TRUNK = {
    t: w.clock, hipL: +command.hipL.toFixed(1), hipR: +command.hipR.toFixed(1),
    hipSum: +(command.hipL + command.hipR).toFixed(1), trunk: command.trunkFf.map((v) => +v.toFixed(1)),
  };
  // Stage1 must never hand the executor a single-frame 178Nm hip spike while
  // the support controller is still proving itself. Clamp to STS support scale.
  {
    const mass = Math.max(1, w.sk.massTotal);
    const cap = (npk: number, d0: number): number => mass * Math.abs(num('SQC_STAGE1_HARD_CAP_NPK', npk));
    command.hipL = Math.max(-cap(0.95, 0), Math.min(cap(0.95, 0), command.hipL));
    command.hipR = Math.max(-cap(0.95, 0), Math.min(cap(0.95, 0), command.hipR));
    command.kneeL = Math.max(-cap(0.8, 0), Math.min(cap(0.8, 0), command.kneeL));
    command.kneeR = Math.max(-cap(0.8, 0), Math.min(cap(0.8, 0), command.kneeR));
    command.footL[2] = Math.max(-cap(0.35, 0), Math.min(cap(0.35, 0), command.footL[2]));
    command.footR[2] = Math.max(-cap(0.35, 0), Math.min(cap(0.35, 0), command.footR[2]));
  }
  // Airborne foot must not keep an ankle feedforward/PD pushing into the air.
  // This is the foot that the user sees "bouncing"; contact is the only source of ankle force.
  for (const side of ['l', 'r'] as const) {
    const f = side === 'l' ? st.feet[0] : st.feet[1];
    if (!(f.contact && f.state !== 'airborne' && f.fz > 1)) {
      if (side === 'l') { command.footL = [0, 0, 0]; command.footPdL = null; }
      else { command.footR = [0, 0, 0]; command.footPdR = null; }
    }
  }
  // Hard single-writer path: Stage1 itself proposes its final support torques.
  // The old squat/drive writers are filtered while __SQC_USE_STAGE1.use is on.
  if (command.valid) {
    let nPut = 0;
    const put = (name: string, tau: number, src: string): void => {
      const i = w.body.dofByName(name, 2);
      if (i < 0 || !Number.isFinite(tau) || Math.abs(tau) < 1e-9) return;
      propose({ dof: i, kind: 'ext', pri: PRI.direct, channel: 'support', tau, src });
      nPut++;
    };
    put('hip_l', command.hipL, 'stage1.hip2');
    put('hip_r', command.hipR, 'stage1.hip2');
    put('knee_l', command.kneeL, 'stage1.knee2');
    put('knee_r', command.kneeR, 'stage1.knee2');
    put('foot_l', command.footL[2], 'stage1.foot2');
    put('foot_r', command.footR[2], 'stage1.foot2');
    put('spine1', command.trunkFf[0], 'stage1.upperBase');
    put('spine2', command.trunkFf[1], 'stage1.upperBase');
    put('spine3', command.trunkFf[2], 'stage1.upperBase');
    (globalThis as { __SQC_STAGE1_PROPOSE_DBG?: unknown }).__SQC_STAGE1_PROPOSE_DBG = {
      t: w.clock, n: nPut, len: PROPOSALS.length, valid: 1,
      hipL: +command.hipL.toFixed(1), hipR: +command.hipR.toFixed(1),
      kneeL: +command.kneeL.toFixed(1), kneeR: +command.kneeR.toFixed(1),
      footL: +command.footL[2].toFixed(1), footR: +command.footR[2].toFixed(1),
    };
  } else {
    (globalThis as { __SQC_STAGE1_PROPOSE_DBG?: unknown }).__SQC_STAGE1_PROPOSE_DBG = { t: w.clock, n: 0, valid: 0, len: PROPOSALS.length };
  }
  (globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT = { ...out, proposals: 0 };
  (globalThis as { __SQC_STAGE1_BUS?: unknown }).__SQC_STAGE1_BUS = { id: PROPOSAL_BUS_ID, len: PROPOSALS.length };
  return command;
}
