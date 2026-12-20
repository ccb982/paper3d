import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import { PRI, propose } from '../proposalBus';
import type { Stage0FootState } from '../servo/pipelineTypes';
import { buildStandStage2 } from '../standServo/standStage2';
import type { World } from '../world';
import { assessSingleLegPosture, computeSingleLegPostureTarget, type SingleLegSide } from './singleLegPosture';
import {
  captureFoot, clamp, DEG, legIndices, mix, SingleLegFootPath, smooth, worldAngles,
  type LandingFoot, type LegIndices, type V3,
} from './singleLegFootPath';
import { solveSingleLegSupport } from './singleLegSupport';

type Phase = 'idle' | 'prepare' | 'shift' | 'lift' | 'single' | 'land' | 'settle' | 'return' | 'done';
type Result = 'standing' | 'no-entry-support' | 'no-weight-transfer' | 'illegal-posture' | 'lost-support'
  | 'no-touchdown' | 'unstable-landing';

export interface SingleLegState {
  phase: Phase;
  active: boolean;
  stanceSide: SingleLegSide | null;
  swingSide: SingleLegSide | null;
  phaseT: number;
  shiftU: number;
  liftU: number;
  support: 'both' | SingleLegSide | 'none';
  legal: boolean;
  issues: string[];
  result: Result | null;
  swingContact: boolean;
  swingY: number;
  swingTilt: number;
  swingClearance: number;
  horizontalError: number;
  hipDrift: number;
  stanceLoad: number;
  swingLoad: number;
  target: LandingFoot | null;
}

const PREPARE = 0.30;
const SHIFT = 2.0;
const LIFT = 1.24;
const HOLD = 10;
const LAND = 1.25;
const RETURN = 2.35;
const CLEARANCE = 0.045;
const ENTRY_BLEND = 0.45;

const supportFoot = (foot: Stage0FootState, weight: number, share: number): boolean =>
  foot.contact && foot.fz >= share * weight && foot.footTilt < 5 * DEG;

interface StancePlan {
  q: Float64Array;
  pelvis: V3;
  pelvisYaw: number;
  stanceFoot: LandingFoot;
  swingFoot: LandingFoot;
  stanceLeg: LegIndices;
  swingLeg: LegIndices;
  path: SingleLegFootPath;
}

/**
 * 单腿站立命令层。移重之后固定髋参考，脚掌沿双支撑时的原脚位铅直下落。
 * Stage0 提供真实接触，用脚位姿态约束确定目标，再由 Stage1/Stage2 写同一帧肌肉命令。
 */
export class SingleLegReducedCommand implements LowerBodyCommand {
  readonly id = 'singleLeg' as const;
  private readonly ff: Float64Array;
  private readonly unusedGravity: Float64Array;
  private readonly neutral: LowerBodyOutput;
  private phase: Phase = 'idle';
  private side: SingleLegSide | null = null;
  private phaseT = 0;
  private elapsed = 0;
  private goodT = 0;
  private badT = 0;
  private plan: StancePlan | null = null;
  private heldHip: V3 | null = null;
  private lastRef: { x: number; z: number } | null = null;
  private result: Result | null = null;
  private last: SingleLegState | null = null;
  private readonly armOverrides = new Set<number>();

  constructor(n: number) {
    this.ff = new Float64Array(n);
    this.unusedGravity = new Float64Array(n);
    this.neutral = {
      qRef: new Float64Array(n), tauGravity: this.unusedGravity, ff: new Float64Array(n),
      support: 'both', mode: 'singleLegV2', delegate: true,
    };
  }

  reset(): void {
    this.releaseArms();
    this.phase = 'idle';
    this.side = null;
    this.phaseT = this.elapsed = this.goodT = this.badT = 0;
    this.plan = null;
    this.heldHip = null;
    this.lastRef = null;
    this.result = null;
    this.last = null;
    (globalThis as { __SQC_SLS_STATE?: SingleLegState | null }).__SQC_SLS_STATE = null;
  }

  start(side: SingleLegSide): void {
    this.reset();
    this.side = side;
    this.setPhase('prepare');
  }

  stop(): void {
    if (this.phase === 'done') {
      this.releaseArms();
      return;
    }
    this.reset();
  }

  state(): SingleLegState | null { return this.last; }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.phaseT = this.goodT = this.badT = 0;
  }

  private finish(result: Result): LowerBodyOutput {
    this.result = result;
    this.phase = 'done';
    this.releaseArms();
    if (this.last) this.publish({ ...this.last, active: false, phase: 'done', result, legal: false });
    return this.neutral;
  }

  private publish(state: SingleLegState): void {
    this.last = state;
    (globalThis as { __SQC_SLS_STATE?: SingleLegState }).__SQC_SLS_STATE = state;
    (globalThis as { __SQC_SLS_DBG?: unknown }).__SQC_SLS_DBG = {
      phase: state.phase, result: state.result, shiftU: state.shiftU, liftU: state.liftU,
      posture: { target: state.target, assessment: { legal: state.legal, issues: state.issues } },
    };
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const { world: w, dt, stage0: st } = ctx;
    const side = this.side;
    if (side === null || this.phase === 'idle' || this.phase === 'done') return this.neutral;
    const sideSwing: SingleLegSide = side === 'l' ? 'r' : 'l';
    const sign = side === 'l' ? 1 : -1;
    const b = w.body;
    const part = (key: string) => b.bodies[b.indexByKey.get(key)!]!;
    const pelvis = part('torso'), chest = part('spine4');
    const p = pelvis.translation(), pq = pelvis.rotation(), omega = pelvis.angvel();
    const hip: V3 = [p.x, p.y, p.z];
    const pelvisAngles = worldAngles(pq), chestAngles = worldAngles(chest.rotation());
    const sf = st?.feet[side === 'l' ? 0 : 1];
    const wf = st?.feet[sideSwing === 'l' ? 0 : 1];
    const weight = w.sk.massTotal * 9.81;
    if (!st || !sf || !wf) return this.finish('no-entry-support');

    this.phaseT += dt;
    if (!this.plan && supportFoot(sf, weight, 0.18) && supportFoot(wf, weight, 0.18)
      && Math.hypot(st.comVX, st.comVY, st.comVZ) < 0.10
      && Math.hypot(sf.footX - wf.footX, sf.footZ - wf.footZ) > 0.15
      && sign * (sf.footZ - wf.footZ) > 0.12) {
      const stanceFoot = captureFoot(sf, part('foot_' + side).rotation());
      const swingFoot = captureFoot(wf, part('foot_' + sideSwing).rotation());
      const stanceLeg = legIndices(w, side), swingLeg = legIndices(w, sideSwing);
      this.plan = {
        q: new Float64Array(b.dofs.map(d => d.angle)), pelvis: hip, pelvisYaw: pelvisAngles[1],
        stanceFoot, swingFoot, stanceLeg, swingLeg, path: new SingleLegFootPath(w, sideSwing, swingLeg, swingFoot),
      };
      this.phaseT = 0;
    }
    const plan = this.plan;
    if (!plan) {
      this.publish({
        phase: this.phase, active: true, stanceSide: side, swingSide: sideSwing, phaseT: this.phaseT,
        shiftU: 0, liftU: 0, support: 'none', legal: false, issues: ['waiting-for-double-support'], result: null,
        swingContact: wf.contact, swingY: wf.footY, swingTilt: wf.footTilt,
        swingClearance: 0, horizontalError: 0, hipDrift: 0, stanceLoad: sf.fz / weight, swingLoad: wf.fz / weight,
        target: null,
      });
      if (this.phaseT >= 1.25) return this.finish('no-entry-support');
      // 申请接管前仍用入场姿态，不启动移重。
      const s2 = buildStandStage2(w, null, 0, dt, false, ENTRY_BLEND);
      b.gravityComp(this.ff, -9.81);
      return { ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: 'both', mode: 'singleLegV2' };
    }
    const time = this.elapsed += dt;
    const elapsedShift = this.phase === 'shift' ? this.phaseT : this.phase === 'prepare' ? 0 : SHIFT;
    const returnU = this.phase === 'return' ? smooth(this.phaseT / RETURN) : 0;
    const shiftU = smooth(elapsedShift / SHIFT) * (1 - returnU);
    const raisedU = this.phase === 'prepare' || this.phase === 'shift' ? 0
      : this.phase === 'lift' ? smooth(this.phaseT / LIFT) : 1;
    const landU = this.phase === 'land' ? smooth(this.phaseT / LAND)
      : this.phase === 'settle' || this.phase === 'return' ? 1 : 0;
    const liftU = raisedU * (1 - landU);
    const { stanceFoot, swingFoot, stanceLeg, swingLeg } = plan;
    const lean = mix(0.012, 0.032, this.phase === 'lift' ? smooth(this.phaseT / 1.1) : raisedU);
    const xRef = mix(plan.pelvis[0], stanceFoot.x - 0.012, shiftU);
    const zRef = mix(plan.pelvis[2], stanceFoot.z + sign * lean, shiftU);
    const prev = this.lastRef;
    this.lastRef = { x: xRef, z: zRef };
    const hipRef = {
      x: xRef, z: zRef, vx: prev ? (xRef - prev.x) / dt : 0, vz: prev ? (zRef - prev.z) / dt : 0,
      roll: -sign * shiftU * 0.060, yaw: plan.pelvisYaw,
    };

    // 控制目标先于支撑求解。反馈微调的是关节，不改变锁定的落点。
    const entryBlend = smooth(time / ENTRY_BLEND);
    const footFeedback = 0.75 * smooth((elapsedShift - SHIFT) / 0.5 + (raisedU > 0 ? 1 : 0))
      * (1 - smooth(returnU / 0.1));
    const reachY = swingFoot.y + CLEARANCE * liftU - (this.phase === 'settle' || this.phase === 'return' ? 0.002 : 0);
    const swingSolution = plan.path.solve(hip, pq, reachY,
      clamp(footFeedback * (swingFoot.x - wf.footX), -0.015, 0.015),
      clamp(footFeedback * (swingFoot.z - wf.footZ), -0.015, 0.015));
    const landingReach = plan.path.solve(hip, pq, swingFoot.y + 0.002).reachError;

    // 单支撑和落脚保持同一屈膝目标，双脚真正承重后才回中。回中初段避免腿过早伸直。
    const knee = -0.425 * Math.pow(shiftU, returnU > 0 ? 0.26 : 0.5) - 0.060 * Math.sin(Math.PI * returnU);
    const hipRollTarget = (zRef - plan.pelvis[2]) / 0.8;
    const hipPitchTarget = -0.48 * knee + (plan.pelvis[0] - xRef) / 0.8;
    const target = computeSingleLegPostureTarget({
      stance: side, restFootZ: stanceFoot.z, restFootY: swingFoot.y,
      restSwingZ: swingFoot.z, restSwingX: swingFoot.x,
      stanceHipAxis0Rad: hipRollTarget, stanceKneeFlexRad: -knee,
    });
    const deltaHip = this.heldHip ? Math.hypot(...hip.map((x, i) => x - this.heldHip![i]!)) : 0;
    const yawDelta = worldAngles(part('foot_' + sideSwing).rotation())[1] - swingFoot.yaw;
    const assessment = assessSingleLegPosture({
      target, stanceHipAxis0Rad: b.dofs[stanceLeg[0][0]]!.angle, stanceKneeAxis2Rad: b.dofs[stanceLeg[1][2]]!.angle,
      trunkRollRad: chestAngles[0], trunkPitchRad: chestAngles[2],
      pelvisRollRad: pelvisAngles[0], pelvisPitchRad: pelvisAngles[2], hipDriftM: deltaHip,
      stanceContact: sf.contact, stanceLoadRatio: sf.fz / weight, stanceTilt: sf.footTilt,
      swingFootX: wf.footX, swingFootZ: wf.footZ, swingFootY: wf.footY, swingFootTilt: wf.footTilt,
      swingYawError: Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta)), swingContact: wf.contact,
      landingReachError: landingReach,
    });

    const swingAllowed = this.phase === 'prepare' || this.phase === 'shift'
      || this.phase === 'settle' || this.phase === 'return'
      || (this.phase === 'lift' && liftU < 0.13);
    const support = solveSingleLegSupport(w, st, {
      stance: sf, swing: wf, stanceRef: stanceFoot, swingRef: swingFoot, stanceJoints: stanceLeg, swingJoints: swingLeg,
      hipRef, hip, hipAngle: pelvisAngles, hipOmega: [omega.x, omega.y, omega.z],
      blend: entryBlend, swingAllowed, returnU,
    }, this.ff);

    // Stage2 把姿态、世界系上身回正和 Stage1 力矩合成现有执行器的 qRef/PD/前馈。
    const s2 = buildStandStage2(w, plan.q, time, dt, false, ENTRY_BLEND);
    const cmd = (index: number, goal: number, kp: number, kd: number): void => {
      const d = b.dofs[index]!;
      s2.qRef[index] = clamp(mix(plan.q[index]!, goal, entryBlend), d.min, d.max);
      s2.kp[index] = kp;
      s2.kd[index] = kd;
    };
    for (const [leg, isSwing] of [[stanceLeg, false], [swingLeg, true]] as const) {
      const [h, k, a] = leg;
      const phaseLift = isSwing ? liftU : 0;
      const roll = hipRollTarget - phaseLift * sign * 0.02;
      cmd(h[0], roll, 800, 19);
      cmd(h[1], 0, 85, 6);
      cmd(h[2], mix(hipPitchTarget, 0.52, phaseLift), 520, 16);
      cmd(k[0], 0, 420, 7);
      cmd(k[1], 0, 130, 6);
      cmd(k[2], mix(knee, -1.07, phaseLift), 520, 9);
      cmd(a[0], -0.4 * roll, 8 + phaseLift * 23, 0.5);
      cmd(a[1], 0, 24, 0.38);
      cmd(a[2], -hipPitchTarget - knee + phaseLift * 0.16, phaseLift * 40, phaseLift * 0.55);
      if (isSwing) {
        const ikWeight = smooth((time - (PREPARE + SHIFT - 0.95)) / 0.42) * (1 - smooth((returnU - 0.45) / 0.48));
        leg.forEach((axes, j) => axes.forEach((di, axis) => {
          const d = b.dofs[di]!;
          s2.qRef[di] = mix(s2.qRef[di]!, clamp(swingSolution.angles[j]![axis]!, d.min, d.max), ikWeight);
        }));
        s2.kp[a[0]] = Math.max(s2.kp[a[0]]!, ikWeight * 31);
        s2.kp[a[2]] = Math.max(s2.kp[a[2]]!, ikWeight * 38);
        s2.kd[a[2]] = Math.max(s2.kd[a[2]]!, ikWeight * 0.55);
      }
    }
    const cw = chest.angvel();
    for (const [key, share] of [['spine1', 0.4], ['spine2', 0.35], ['spine3', 0.25]] as const) {
      const x = b.dofByName(key, 0), z = b.dofByName(key, 2);
      this.ff[x] = this.ff[x]! + share * entryBlend * (-160 * chestAngles[0] - 10 * cw.x);
      this.ff[z] = this.ff[z]! + share * entryBlend * (-160 * (chestAngles[2] + 3 * DEG) - 10 * cw.z);
    }
    this.poseArms(w, plan.q, entryBlend);

    const supportSide = sf.contact
      ? (wf.contact && swingAllowed && wf.fz > 0.08 * weight ? 'both' : side)
      : (wf.contact ? sideSwing : 'none');
    this.publish({
      phase: this.phase, active: true, stanceSide: side, swingSide: sideSwing, phaseT: this.phaseT,
      shiftU, liftU, support: supportSide, legal: this.phase === 'single' && assessment.legal,
      issues: assessment.issues, result: this.result,
      swingContact: wf.contact, swingY: wf.footY, swingTilt: wf.footTilt,
      swingClearance: assessment.swingClearanceM, horizontalError: assessment.horizontalErrorM,
      hipDrift: deltaHip, stanceLoad: sf.fz / weight, swingLoad: wf.fz / weight, target: swingFoot,
    });

    // 实测接触和姿态决定切相，超时只报告失败。
    const stableSupport = supportFoot(sf, weight, 0.85);
    const holdLegal = assessment.legal;
    const reached = assessment.swingClearanceM >= CLEARANCE - 0.012 && holdLegal;
    const touchdown = wf.contact && wf.fz > 0.022 * weight && wf.footTilt < 3 * DEG
      && assessment.horizontalErrorM <= 0.010 && Math.abs(assessment.swingClearanceM) < 0.009;
    const calm = Math.hypot(st.comVX, st.comVY, st.comVZ) < 0.07;
    const recovered = supportFoot(sf, weight, 0.25) && supportFoot(wf, weight, 0.25)
      && calm && assessment.horizontalErrorM <= 0.012;
    if (this.phase === 'prepare' && this.phaseT >= PREPARE) {
      this.setPhase('shift');
    } else if (this.phase === 'shift') {
      this.goodT = stableSupport && calm && Math.abs(hip[2] - hipRef.z) < 0.02 ? this.goodT + dt : 0;
      if (this.phaseT >= SHIFT + 0.20 && this.goodT >= 0.10) this.setPhase('lift');
      else if (this.phaseT >= SHIFT + 1.2) return this.finish('no-weight-transfer');
    } else if (this.phase === 'lift') {
      this.goodT = reached ? this.goodT + dt : 0;
      if (this.phaseT >= LIFT && this.goodT >= 0.12) {
        this.heldHip = hip;
        this.setPhase('single');
      } else if (this.phaseT >= LIFT + 1.0) {
        this.result = 'illegal-posture';
        this.setPhase('land');
      }
    } else if (this.phase === 'single') {
      this.badT = holdLegal ? 0 : this.badT + dt;
      if (this.badT >= 0.25 || this.phaseT >= HOLD) {
        if (this.badT >= 0.25) this.result = sf.contact ? 'illegal-posture' : 'lost-support';
        this.setPhase('land');
      }
    } else if (this.phase === 'land' && this.phaseT >= LAND) {
      this.setPhase('settle');
    } else if (this.phase === 'settle') {
      this.goodT = touchdown && sf.contact ? this.goodT + dt : 0;
      if (this.goodT >= 0.12) this.setPhase('return');
      else if (this.phaseT >= 1.8) return this.finish('no-touchdown');
    } else if (this.phase === 'return') {
      this.goodT = this.phaseT >= RETURN && recovered ? this.goodT + dt : 0;
      if (this.goodT >= 0.35) return this.finish(this.result ?? 'standing');
      if (this.phaseT >= RETURN + 1.5) return this.finish('unstable-landing');
    }
    return { ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: supportSide, copRef: support.copRef, mode: 'singleLegV2' };
  }

  private poseArms(w: World, q: Float64Array, blend: number): void {
    for (const side of ['l', 'r'] as const) {
      for (const [key, axis, goal, kp, kd] of [
        ['elbow', 2, 0.24, 28, 1.8], ['elbow', 1, 0, 12, 0.5],
        ['shoulder', 0, side === 'l' ? 0.24 : -0.24, 30, 2.1],
        ['shoulder', 2, -0.035, 24, 2.3], ['shoulder', 1, 0, 10, 0.4],
      ] as const) {
        const dof = w.body.dofByName(key + '_' + side, axis);
        if (dof < 0) continue;
        this.armOverrides.add(dof);
        propose({ dof, kind: 'angle', pri: PRI.action, src: 'stage2.singleLeg', rad: mix(q[dof]!, goal, blend), kp, kd });
      }
    }
  }

  private releaseArms(): void {
    for (const dof of this.armOverrides) propose({ dof, kind: 'clear', pri: PRI.action, src: 'stage2.singleLeg' });
    this.armOverrides.clear();
  }
}
