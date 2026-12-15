import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import type { FootLoadPlan } from './footLoadAllocator';
import { buildPdSupportFeedforward } from '../servo/pdSupportFeedforward';
import type { PdSupportFeedforward } from '../servo/pdSupportFeedforward';
import { getFootAnchor, anchorAnklePos, anchorQRef } from './footGrip';
import { captureShankLeg } from './shankIK';
import { stage2PostureTarget } from './stage2IK';
import { buildWholeBodySupport } from './supportWholeBody';
import { support6dTau } from './support6dTau';
import { computeWholeBodySupportID } from './wholeBodySupportID';
import type { UpperTaskPD } from './upperTaskPD';
import type { UpperCommand } from './upperBodyCommand';

export type TrunkSupportAxes = Record<string, [number, number, number]>;
export type Stage1BCommand = PdSupportFeedforward & { trunkFf: [number, number, number]; trunkAxes?: TrunkSupportAxes; lateralTau: Array<{ dof: number; tau: number }> };

const _recontactLatch = new WeakMap<World, Map<'l' | 'r', { q: Float64Array; t: number }>>();
const _trunkDynLp = new WeakMap<World, Map<string, number>>();

export interface Stage1BInput {
  w: World;
  st: Stage0State;
  target: SupportTarget;
  plan?: FootLoadPlan;
  qRef?: Float64Array;
  qdRef?: Float64Array;
  // Stage1 invokes the upper-body PD for rise support/power; targets and
  // feedforward stay in the same Stage1 command/writer path.
  upperPd?: UpperTaskPD;
  upperCmd?: UpperCommand;
  upperTargets?: Map<number, number>;
  upperRamp?: number;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/**
 * Stage1B: standalone per-leg support controller.
 *
 * No buildPdSupportFeedforward, no QP. It converts desired fz/CoP + the actual
 * foot sensor into hip/knee/ankle torques, and adds a small qRef posture PD so
 * the leg does not collapse when contact is momentarily lost.
 */
export function buildStage1B(input: Stage1BInput): Stage1BCommand {
  // Complete force capability is the existing support-force computation
  // (foot anchor / IK / ankle / CoP / fz feedback). Stage1B owns the output,
  // but reuses that math instead of a simplified ID-only rewrite.
  // Stage0 state/contact is the support truth. Raw sensor.fz can remain >1N
  // while the foot is already classified airborne (contact hysteresis/load
  // held), so never use raw fz alone to keep a support target alive.
  const supportFoot = (f: Stage1BInput['st']['feet'][number] | undefined): boolean =>
    !!f && f.contact && f.state !== 'airborne' && f.sensor.fz > 1;
  const contactL = supportFoot(input.st.feet[0]);
  const contactR = supportFoot(input.st.feet[1]);
  // Airborne feet must not keep a 429N support target. The baseline force module
  // already zeros its output; also zero the target so plan/debug and any force
  // path cannot keep asking for support with no contact.
  const targetUse = {
    ...input.target,
    fzL: contactL ? input.target.fzL : 0,
    fzR: contactR ? input.target.fzR : 0,
    wrenches: [
      contactL ? input.target.wrenches[0] ?? [0, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0],
      contactR ? input.target.wrenches[1] ?? [0, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0],
    ],
  };
  const cmd = buildPdSupportFeedforward(input.w, input.st, targetUse, input.plan) as Stage1BCommand;
  // Baseline servo build does not expose trunkFf; Stage1B keeps trunk ff zero.
  cmd.trunkFf = [0, 0, 0];
  cmd.lateralTau = [];
  // RiseCommand owns the sagittal ankle reference (same qRef as hip/knee).
  // The servo anklePosture IK/hold returns the squat foot2 angle forever, which
  // keeps the shank tilted and lets CoM run forward; consume the rise reference
  // into the same Stage1 force-PD target instead (SQR_RISE_FOOT_QREF=0 opt-out).
  if (num('SQR_RISE_FOOT_QREF', 1) !== 0 && input.qRef) {
    const handoff = (globalThis as { __SQC_RISE_HANDOFF?: {
      t?: number;
      anklePd?: Record<string, { ref0?: number; ref2?: number } | null>;
    } }).__SQC_RISE_HANDOFF;
    const hT = Math.abs(num('SQR_RISE_HANDOFF_FOOT_T', 0.25));
    const age = handoff && Number.isFinite(Number(handoff.t)) ? input.w.clock - Number(handoff.t) : Infinity;
    const u = hT <= 1e-6 ? 1 : Math.max(0, Math.min(1, age / hT));
    const blend = u * u * (3 - 2 * u);
    for (const side of ['l', 'r'] as const) {
      const j2 = input.w.body.dofByName(`foot_${side}`, 2);
      const q2 = j2 >= 0 ? input.qRef[j2] : NaN;
      if (!Number.isFinite(q2)) continue;
      let pd = side === 'l' ? cmd.footPdL : cmd.footPdR;
      if (!pd) {
        const q0 = input.w.body.dofByName(`foot_${side}`, 0);
        const ref0 = q0 >= 0 ? input.qRef[q0] ?? 0 : 0;
        pd = { ref0, ref2: q2!, kp: Math.abs(num('SQC_ANKLE_PD_KP', 120)), kd: Math.abs(num('SQC_ANKLE_PD_KD', 6)) };
        if (side === 'l') cmd.footPdL = pd; else cmd.footPdR = pd;
      }
      const prev = handoff?.anklePd?.[side];
      const prevRef2 = Number(prev?.ref2);
      const prevRef0 = Number(prev?.ref0);
      pd.ref2 = Number.isFinite(prevRef2) && age < hT ? prevRef2 + (q2! - prevRef2) * blend : q2!;
      pd.ref0 = Number.isFinite(prevRef0) && age < hT ? prevRef0 + (pd.ref0 - prevRef0) * blend : pd.ref0;
    }
  }
  // Ankle disturbance rejection: preserve the CoP-to-ankle-feedback offset that
  // buildPdSupportFeedforward computed before the RiseCommand qRef override.
  // foot2 pitch shifts CoP forward/back; foot0 roll shifts CoP left/right.
  if (num('SQR_RISE_ANKLE_COP_FEEDBACK', 1) !== 0) {
    const pitchGain = Math.abs(num('SQR_RISE_ANKLE_COP_PITCH_GAIN', 1));
    const rollGain = Math.abs(num('SQR_RISE_ANKLE_COP_ROLL_GAIN', 1));
    for (const side of ['l', 'r'] as const) {
      const pd = side === 'l' ? cmd.footPdL : cmd.footPdR;
      if (!pd) continue;
      const idx = side === 'l' ? 0 : 1;
      const f = input.st.feet[idx];
      if (!f?.contact) continue;
      const fz = Math.max(1, side === 'l' ? targetUse.fzL : targetUse.fzR);
      const copX = side === 'l' ? targetUse.copL : targetUse.copR;
      const copZ = side === 'l' ? targetUse.copZL : targetUse.copZR;
      const kp = Math.max(1, pd.kp);
      if (pitchGain > 0 && Number.isFinite(copX)) pd.ref2 += pitchGain * (copX - f.footX) * fz / kp;
      if (rollGain > 0 && Number.isFinite(copZ)) pd.ref0 += rollGain * (copZ - f.footZ) * fz / kp;
    }
  }
  // Soft ankle-roll anchor: keep the foot sole at the captured anchor pose
  // instead of letting the ankle roll target drift with the body. The torque is
  // still a soft PD (executed once by the final gate), not a world lock.
  const envB = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  // Foot-anchor force: a compliant horizontal wrench from the world foot
  // position error, mapped through the leg Jacobian to hip/knee lateral
  // torques. Bounded by friction and added to the same Stage1 final PD.
  if (Number(envB.SQR_ANCHOR_FORCE_ENABLE ?? 0) !== 0) {
    const kp = Math.abs(Number(envB.SQR_ANCHOR_FORCE_KP ?? 1200));
    const kd = Math.abs(Number(envB.SQR_ANCHOR_FORCE_KD ?? 120));
    const fCap = Math.abs(Number(envB.SQR_ANCHOR_FORCE_CAP ?? 120));
    const forceSign = Number(envB.SQR_ANCHOR_FORCE_SIGN ?? 1) >= 0 ? 1 : -1;
    const fDead = Math.abs(Number(envB.SQR_ANCHOR_FORCE_DEAD ?? 1));
    for (const side of ['l', 'r'] as const) {
      const idx = side === 'l' ? 0 : 1;
      const fs = input.st.feet[idx];
      if (!fs?.contact || !fs.anchorActive) continue;
      const anchor = getFootAnchor(input.w, side);
      if (!anchor) continue;
      const bi = input.w.body.indexByKey.get(`foot_${side}`);
      const rb = bi === undefined ? null : input.w.body.bodies[bi]!;
      if (!rb) continue;
      const p = rb.translation();
      const v = rb.linvel();
      const ex = anchor.pos.x - p.x;
      const ez = anchor.pos.z - p.z;
      const fzAct = Math.max(1, Number(fs.sensor.fz ?? fs.fz ?? 0));
      const cap = Math.min(fCap, Math.abs(Number(envB.SQR_ANCHOR_FRICTION ?? 0.6)) * fzAct);
      const fx = Math.max(-cap, Math.min(cap, kp * ex - kd * v.x));
      const fz = Math.max(-cap, Math.min(cap, kp * ez - kd * v.z));
      if (Math.hypot(fx, fz) < fDead) continue;
      const out = support6dTau({
        w: input.w, side,
        x: p.x, y: p.y, z: p.z,
        wrench: [fx, 0, fz, 0, 0, 0],
      });
      let n = 0;
      for (let k = 0; k < out.dofs.length; k++) {
        const di = out.dofs[k]!;
        const d = input.w.body.dofs[di]!;
        if (!(d.name === `hip_${side}` || d.name === `knee_${side}`)) continue;
        if (d.axis !== 0 && d.axis !== 1) continue;
        const tau = (out.tau[k] ?? 0) * forceSign;
        if (Math.abs(tau) < 1e-3) continue;
        cmd.lateralTau.push({ dof: di, tau });
        n++;
      }
      (globalThis as { __SQC_RISE_ANCHOR_FORCE?: unknown }).__SQC_RISE_ANCHOR_FORCE = {
        ...((globalThis as { __SQC_RISE_ANCHOR_FORCE?: Record<string, unknown> }).__SQC_RISE_ANCHOR_FORCE ?? {}),
        [side]: { ex: +ex.toFixed(4), ez: +ez.toFixed(4), vx: +v.x.toFixed(3), vz: +v.z.toFixed(3), fx: +fx.toFixed(1), fz: +fz.toFixed(1), cap: +cap.toFixed(1), n, t: +input.w.clock.toFixed(4) },
      };
    }
  }
  const ankleAnchorOn = Number(envB.SQR_RISE_ANKLE_ANCHOR ?? 1) !== 0;
  if (ankleAnchorOn) {
    for (const side of ['l', 'r'] as const) {
      const anchor = getFootAnchor(input.w, side);
      const pd = side === 'l' ? cmd.footPdL : cmd.footPdR;
      if (!anchor || !pd) continue;
      const q = anchorQRef(input.w, anchor);
      if (q && Number.isFinite(q.foot0)) {
        const err = Math.abs(input.st.feet[side === 'l' ? 0 : 1]?.anchorError ?? 0);
        const from = Math.abs(Number(envB.SQR_RISE_ANCHOR_BLEND_FROM ?? 0.008));
        const to = Math.max(from + 0.002, Math.abs(Number(envB.SQR_RISE_ANCHOR_BLEND_TO ?? 0.04)));
        const w = envB.SQR_RISE_ANCHOR_BLEND === '0' ? 0 : Math.max(0, Math.min(1, (err - from) / (to - from)));
        pd.ref0 = pd.ref0 * (1 - w) + q.foot0 * w;
      }
    }
  }
  const wbOn = num('SQC_STAGE1B_WB_SUPPORT', 0) !== 0;
  if (wbOn) {
    const wb = buildWholeBodySupport(input.w, input.st, targetUse);
    if (wb.valid) {
      const wbTrunkOnly = num('SQC_STAGE1B_WB_TRUNK_ONLY', 0) !== 0;
      if (!wbTrunkOnly) {
        cmd.hipL = wb.hipL;
        cmd.hipR = wb.hipR;
        cmd.kneeL = wb.kneeL;
        cmd.kneeR = wb.kneeR;
        cmd.footL[2] = wb.footL;
        cmd.footR[2] = wb.footR;
      }
      const trunkSign = Number(envB.SQC_STAGE1B_WB_TRUNK_SIGN ?? 1) >= 0 ? 1 : -1;
      cmd.trunkFf = wb.trunk.map((v) => v * trunkSign) as [number, number, number];
    }
    (globalThis as { __SQC_STAGE1B_WB?: unknown }).__SQC_STAGE1B_WB = {
      t: input.w.clock, valid: wb.valid ? 1 : 0, reason: wb.reason,
      fzTotal: +wb.fzTotal.toFixed(1), copX: +wb.copX.toFixed(4), copZ: +wb.copZ.toFixed(4),
      qpResidual: +wb.qpResidual.toFixed(2),
      tau: { hipL: +wb.hipL.toFixed(1), hipR: +wb.hipR.toFixed(1), kneeL: +wb.kneeL.toFixed(1), kneeR: +wb.kneeR.toFixed(1), footL: +wb.footL.toFixed(1), footR: +wb.footR.toFixed(1) },
      trunk: cmd.trunkFf.map((v) => +v.toFixed(1)), trunkRaw: wb.trunk.map((v) => +v.toFixed(1)),
      residualF: wb.residualF.map((v) => +v.toFixed(1)),
      residualM: wb.residualM.map((v) => +v.toFixed(1)),
      contacts: wb.contacts,
    };
  }

  // Stage1 upper-body support (single support source for the upper subtree).
  // Static gravity ID is always provided; the dynamic (inertial/Coriolis)
  // extension is opt-in until its acceleration filtering is validated.
  {
    const dynamicOn = num('SQR_RISE_TRUNK_DYN', 0) !== 0;
    const dyn = computeWholeBodySupportID(input.w, [], { dynamic: dynamicOn });
    const gain = dynamicOn ? Math.abs(num('SQR_RISE_TRUNK_DYN_GAIN', 1)) : 1;
    const sign = dynamicOn ? (num('SQR_RISE_TRUNK_DYN_SIGN', 1) >= 0 ? 1 : -1) : 1;
    const cap = Math.abs(num('SQR_RISE_TRUNK_DYN_CAP', 260));
    const threeAxis = dynamicOn ? num('SQR_RISE_TRUNK_DYN_3AXIS', 0) !== 0 : true;
    const lpOn = dynamicOn && num('SQR_RISE_TRUNK_DYN_LP', 1) !== 0;
    const lpTau = Math.max(1e-4, Math.abs(num('SQR_RISE_TRUNK_DYN_LP_TAU', 0.08)));
    let lpMap = _trunkDynLp.get(input.w);
    if (!lpMap) { lpMap = new Map(); _trunkDynLp.set(input.w, lpMap); }
    const alpha = lpOn ? 1 - Math.exp(-Math.max(1e-4, input.w.dt) / lpTau) : 1;
    const axesOut: TrunkSupportAxes = {};
    const names = threeAxis ? ['spine1', 'spine2', 'spine3', 'neck'] as const : ['spine1', 'spine2', 'spine3'] as const;
    for (const n of names) {
      const src = dyn.byNameAxes.get(n) ?? dyn.byName.get(n)?.axisTorques ?? [0, 0, 0];
      const vals = [0, 1, 2].map((ax) => {
        if (!threeAxis && ax !== 2) return 0;
        const raw = -(src[ax] ?? 0) * gain * sign;
        let out = raw;
        if (lpOn) {
          const key = `${n}/${ax}`;
          const prev = lpMap!.get(key);
          out = prev === undefined ? raw : prev + (raw - prev) * alpha;
          lpMap!.set(key, out);
        }
        return Math.max(-cap, Math.min(cap, out));
      }) as [number, number, number];
      axesOut[n] = vals;
    }
    cmd.trunkAxes = axesOut;
    cmd.trunkFf = [
      axesOut.spine1?.[2] ?? 0,
      axesOut.spine2?.[2] ?? 0,
      axesOut.spine3?.[2] ?? 0,
    ];
    (globalThis as { __SQR_RISE_TRUNK_DYN?: unknown }).__SQR_RISE_TRUNK_DYN = {
      t: input.w.clock, dynamicOn, gain, sign, threeAxis, lpOn, lpTau,
      axes: Object.fromEntries(Object.entries(axesOut).map(([n, v]) => [n, v.map((x) => +x.toFixed(1))])),
    };
  }

  // Stage1C (opt-in): whole-body ID for hip and trunk support. Keeps the
  // per-leg Stage1B knee/foot/ankle execution; replaces only hip sagittal
  // support and upper trunk feedforward from the same contact wrench + ID.
  if (num('SQC_STAGE1C_HIP_TRUNK', 0) !== 0) {
    const wb = buildWholeBodySupport(input.w, input.st, targetUse);
    if (wb.valid && wb.trunkAxes && Object.keys(wb.trunkAxes).length > 0) {
      cmd.hipL = wb.hipL;
      cmd.hipR = wb.hipR;
      cmd.trunkAxes = wb.trunkAxes;
      cmd.trunkFf = [
        wb.trunkAxes.spine1?.[2] ?? 0,
        wb.trunkAxes.spine2?.[2] ?? 0,
        wb.trunkAxes.spine3?.[2] ?? 0,
      ];
      (globalThis as { __SQC_STAGE1C?: unknown }).__SQC_STAGE1C = {
        t: input.w.clock, valid: 1, reason: wb.reason,
        hipL: +wb.hipL.toFixed(1), hipR: +wb.hipR.toFixed(1),
        trunkAxes: Object.fromEntries(Object.entries(wb.trunkAxes).map(([n, v]) => [n, v.map((x) => +x.toFixed(1))])),
        qpResidual: +wb.qpResidual.toFixed(2),
      };
    } else {
      (globalThis as { __SQC_STAGE1C?: unknown }).__SQC_STAGE1C = {
        t: input.w.clock, valid: 0, reason: wb.reason, qpResidual: +wb.qpResidual.toFixed(2),
      };
    }
  }

  // Rise-only lower-limb extension feedforward. RiseCommand computes the
  // desired hip/knee extension phase; Stage1B is still the single support
  // writer, so it adds that phase to its own hip/knee command (no second path).
  {
    const hipApply = Math.abs(Number(envB.SQR_RISE_EXT_HIP_APPLY ?? 0.6));
    const kneeApply = Math.abs(Number(envB.SQR_RISE_EXT_KNEE_APPLY ?? 0));
    if (hipApply > 0 || kneeApply > 0) {
      const ext = (globalThis as { __SQC_RISE_EXT?: { hip?: number; knee?: number; phase?: number } }).__SQC_RISE_EXT;
      const hipAdd = hipApply > 0 && Number.isFinite(ext?.hip) ? ext!.hip! * hipApply : 0;
      const kneeAdd = kneeApply > 0 && Number.isFinite(ext?.knee) ? ext!.knee! * kneeApply : 0;
      if (Number.isFinite(cmd.hipL)) cmd.hipL += hipAdd;
      if (Number.isFinite(cmd.hipR)) cmd.hipR += hipAdd;
      if (Number.isFinite(cmd.kneeL)) cmd.kneeL += kneeAdd;
      if (Number.isFinite(cmd.kneeR)) cmd.kneeR += kneeAdd;
      (globalThis as { __SQR_RISE_EXT_APPLY?: unknown }).__SQR_RISE_EXT_APPLY = {
        t: input.w.clock, hipApply, kneeApply, hipAdd: +hipAdd.toFixed(1), kneeAdd: +kneeAdd.toFixed(1),
      };
    }
  }

  // Stage1 upper-body PD invocation. Support tauFF (trunkAxes) is the same
  // Stage1 ID output; UpperTaskPD adds per-joint PD and submits both through
  // the proposal/final gate. No second writer, no raw torque bypass.
  if (input.upperPd && input.upperCmd && input.upperTargets) {
    const upperBase = new Map<number, number>(input.upperCmd.base);
    if (cmd.trunkAxes) {
      for (const [name, vals] of Object.entries(cmd.trunkAxes)) {
        for (let ax = 0; ax < 3; ax++) {
          const i = input.w.body.dofByName(name, ax);
          if (i >= 0) upperBase.set(i, vals[ax] ?? 0);
        }
      }
    }
    input.upperPd.step(input.w, {
      ...input.upperCmd,
      base: upperBase,
      targets: input.upperTargets,
      ramp: input.upperRamp ?? input.upperCmd.ramp,
    });
    (globalThis as { __SQC_RISE_TRUNK?: unknown }).__SQC_RISE_TRUNK = {
      t: input.w.clock,
      trunk: cmd.trunkFf.map((v) => +v.toFixed(1)),
      axes: cmd.trunkAxes
        ? Object.fromEntries(Object.entries(cmd.trunkAxes).map(([n, v]) => [n, v.map((x) => +x.toFixed(1))]))
        : null,
      via: 'Stage1B.UpperTaskPD',
    };
  }

  // Recontact writer: contact=false is not a zero-torque state. Use foot
  // anchor/IK + posture PD for that leg, and make it the final Stage1B output.
  const qRef = input.qRef;
  if (qRef) {
    const targetQRef = new Float64Array(qRef);
    let latchMap = _recontactLatch.get(input.w);
    if (!latchMap) { latchMap = new Map(); _recontactLatch.set(input.w, latchMap); }
    const kpHip = Math.abs(num('SQC_STAGE1B_RECONTACT_HIP_KP', 90));
    const kdHip = Math.abs(num('SQC_STAGE1B_RECONTACT_HIP_KD', 10));
    const kpKnee = Math.abs(num('SQC_STAGE1B_RECONTACT_KNEE_KP', 90));
    const kdKnee = Math.abs(num('SQC_STAGE1B_RECONTACT_KNEE_KD', 10));
    const kpFoot = Math.abs(num('SQC_STAGE1B_RECONTACT_FOOT_KP', 50));
    const kdFoot = Math.abs(num('SQC_STAGE1B_RECONTACT_FOOT_KD', 5));
    const recontactFzMin = Math.max(1, Math.abs(num('SQC_STAGE1B_RECONTACT_FZ_MIN', 0.025)) * input.w.sk.massTotal * 9.81);
    for (const side of ['l', 'r'] as const) {
      const f = input.st.feet[side === 'l' ? 0 : 1];
      if (!f) continue;
      // A foot that has actually unloaded (even if Stage0 contact hysteresis is
      // still true) must not keep the full loaded-foot PD torque.
      if (f.contact && f.state !== 'airborne' && f.sensor.fz > recontactFzMin) { latchMap.delete(side); continue; }
      const fb = input.w.body.indexByKey.get(`foot_${side}`);
      const actual = fb !== undefined ? input.w.body.bodies[fb]!.translation() : null;
      const anchor = getFootAnchor(input.w, side);
      const anchorPos = anchor ? anchorAnklePos(anchor) : null;
      const targetFoot = anchorPos ?? (actual ? { x: actual.x, y: Math.min(actual.y, 0.06), z: actual.z } : null);
      const latched = latchMap.get(side);
      if (latched) {
        targetQRef.set(latched.q);
      } else if (actual && targetFoot) {
        const ref = captureShankLeg(input.w, side);
        const ik = stage2PostureTarget({
          w: input.w, ref, hipTarget: ref.hip, actualFoot: actual, targetFoot,
          footLock: Math.max(0, Math.min(1, num('SQC_STAGE1B_RECONTACT_LOCK', 0.75))), worldGripOn: true,
        });
        const ikSol = ik.ikControl ?? ik.ikForVis;
        if (ikSol) {
          const maxDev = Math.max(0.05, Math.abs(num('SQC_STAGE1B_RECONTACT_IK_MAX_DEV', 0.35)));
          const setSafe = (name: string, v: number): void => {
            const i = input.w.body.dofByName(name, 2);
            if (i < 0 || !Number.isFinite(v)) return;
            const d = input.w.body.dofs[i]!;
            const refV = targetQRef[i]!;
            const lim = Math.max(d.min, Math.min(d.max, v));
            // Near full extension the shank IK can flip branch (foot2 ~1 rad,
            // knee ~100 rad). Never latch an IK target far from the valid rise
            // reference; keep qRef instead.
            if (Number.isFinite(refV) && Math.abs(lim - refV) > maxDev) return;
            targetQRef[i] = lim;
          };
          setSafe(`hip_${side}`, ikSol.hip2);
          setSafe(`knee_${side}`, ikSol.knee2);
          setSafe(`foot_${side}`, ikSol.foot2);
        }
        latchMap.set(side, { q: new Float64Array(targetQRef), t: input.w.clock });
      }
      const pd = (name: string, kp: number, kd: number): number => {
        const i = input.w.body.dofByName(name, 2);
        if (i < 0 || !Number.isFinite(targetQRef[i])) return 0;
        return kp * (targetQRef[i]! - input.w.body.dofs[i]!.angle) - kd * input.w.body.dofs[i]!.vel;
      };
      const hip = pd(`hip_${side}`, kpHip, kdHip);
      const knee = pd(`knee_${side}`, kpKnee, kdKnee);
      const ankle = pd(`foot_${side}`, kpFoot, kdFoot);
      const footI = input.w.body.dofByName(`foot_${side}`, 2);
      const footRef2 = footI >= 0 && Number.isFinite(targetQRef[footI]) ? targetQRef[footI]! : input.w.body.dofs[footI]!.angle;
      const foot0I = input.w.body.dofByName(`foot_${side}`, 0);
      const footRef0 = foot0I >= 0 && Number.isFinite(targetQRef[foot0I]) ? targetQRef[foot0I]! : input.w.body.dofs[foot0I]?.angle ?? 0;
      const footPd = { ref0: footRef0, ref2: footRef2, kp: kpFoot, kd: kdFoot };
      if (side === 'l') {
        cmd.hipL = hip; cmd.kneeL = knee; cmd.footL[2] = 0; cmd.footPdL = footPd; cmd.gripL = f.gripLevel;
      } else {
        cmd.hipR = hip; cmd.kneeR = knee; cmd.footR[2] = 0; cmd.footPdR = footPd; cmd.gripR = f.gripLevel;
      }
      (globalThis as { __SQC_STAGE1B_RECONTACT?: unknown }).__SQC_STAGE1B_RECONTACT = {
        t: input.w.clock, side, hip: +hip.toFixed(1), knee: +knee.toFixed(1), anklePose: +ankle.toFixed(1),
        footRef2: +footRef2.toFixed(3), anchor: !!anchorPos, fzAct: +f.sensor.fz.toFixed(1),
      };
    }
  }
  {
    const tr = (globalThis as { __SQC_STAGE1B_TRACE?: unknown[] }).__SQC_STAGE1B_TRACE ?? ((globalThis as { __SQC_STAGE1B_TRACE?: unknown[] }).__SQC_STAGE1B_TRACE = []);
    tr.push({
      t: +input.w.clock.toFixed(3),
      target: {
        fzL: +targetUse.fzL.toFixed(1), fzR: +targetUse.fzR.toFixed(1),
        copL: +targetUse.copL.toFixed(4), copR: +targetUse.copR.toFixed(4),
      },
      actual: input.st.feet.map((f) => ({ fz: +f.sensor.fz.toFixed(1), copX: +f.copX.toFixed(4), copZ: +f.copZ.toFixed(4), state: f.state, contact: f.contact ? 1 : 0 })),
      cmd: { hipL: +cmd.hipL.toFixed(1), hipR: +cmd.hipR.toFixed(1), kneeL: +cmd.kneeL.toFixed(1), kneeR: +cmd.kneeR.toFixed(1), footL: +cmd.footL[2].toFixed(1), footR: +cmd.footR[2].toFixed(1), footPdL: cmd.footPdL ? 1 : 0, footPdR: cmd.footPdR ? 1 : 0 },
      q: input.st.feet.map((f, i) => ({
        hip: +(input.w.body.dofs[input.w.body.dofByName(`hip_${i === 0 ? 'l' : 'r'}`, 2)]?.angle ?? 0).toFixed(3),
        knee: +(input.w.body.dofs[input.w.body.dofByName(`knee_${i === 0 ? 'l' : 'r'}`, 2)]?.angle ?? 0).toFixed(3),
        foot: +(input.w.body.dofs[input.w.body.dofByName(`foot_${i === 0 ? 'l' : 'r'}`, 2)]?.angle ?? 0).toFixed(3),
      })),
    });
    if (tr.length > 500) tr.shift();
  }
  (globalThis as { __SQC_STAGE1B_FORCE?: unknown }).__SQC_STAGE1B_FORCE = {
    t: input.w.clock, valid: cmd.valid ? 1 : 0,
    hipL: +cmd.hipL.toFixed(1), hipR: +cmd.hipR.toFixed(1),
    kneeL: +cmd.kneeL.toFixed(1), kneeR: +cmd.kneeR.toFixed(1),
    footL: +cmd.footL[2].toFixed(1), footR: +cmd.footR[2].toFixed(1),
    footPdL: cmd.footPdL ? 1 : 0, footPdR: cmd.footPdR ? 1 : 0,
    trunk: cmd.trunkFf.map((v) => +v.toFixed(1)),
    src: 'complete-support-force',
  };
  return cmd;
}
