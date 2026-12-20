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
  | 'no-touchdown' | 'unstable-landing' | 'recovered-step';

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
  emergencyLand?: boolean;
  copRef?: { x: number; z: number };
  swingSupportShare?: number;
  copRequested?: { x: number; z: number };
  landingTarget?: LandingFoot;
  landingError?: number;
}

const PREPARE = 0.30;
const SHIFT = 2.0;
const LIFT = 1.24;
const HOLD = 10;
const LAND = 1.25;
const EMERGENCY_LAND = 0.45;
const LOAD_IN_TIME = 0.28;
const RETURN = 2.35;
const CLEARANCE = 0.045;
const SWING_REACH_X = 0.16;
const SWING_INSET = 0.27;
const ENTRY_BLEND = 0.45;
const RECOVERY_MARGIN = 0.010;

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
 * 单腿站立命令层。先卸载抬脚再前伸，回收摆脚后向原脚位下落。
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
  private escapeT = 0;
  private plan: StancePlan | null = null;
  private heldHip: V3 | null = null;
  private lastRef: { x: number; z: number } | null = null;
  private result: Result | null = null;
  private emergencyLand = false;
  private landingStart: V3 | null = null;
  private landingTarget: LandingFoot | null = null;
  private loadInT = 0;
  private retriedShift = false;
  private touchdownFoot: LandingFoot | null = null;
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
    this.phaseT = this.elapsed = this.goodT = this.badT = this.escapeT = 0;
    this.plan = null;
    this.heldHip = null;
    this.lastRef = null;
    this.result = null;
    this.loadInT = 0;
    this.retriedShift = false;
    this.emergencyLand = false;
    this.landingStart = this.landingTarget = this.touchdownFoot = null;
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
    const landDur = this.emergencyLand ? EMERGENCY_LAND : LAND;
    const landU = this.phase === 'land' ? smooth(this.phaseT / landDur)
      : this.phase === 'settle' || this.phase === 'return' ? 1 : 0;
    const liftU = raisedU * (1 - landU);
    const { stanceFoot, swingFoot, stanceLeg, swingLeg } = plan;
    const lean = mix(0.012, 0.039, this.phase === 'lift' ? smooth(this.phaseT / 1.1) : liftU);
    const landed = this.touchdownFoot;
    const recenterX = plan.pelvis[0] + (landed ? 0.5 * (landed.x - swingFoot.x) * returnU : 0);
    const recenterZ = plan.pelvis[2] + (landed ? 0.5 * (landed.z - swingFoot.z) * returnU : 0);
    const xRef = mix(recenterX, stanceFoot.x - 0.012, shiftU);
    const zRef = mix(recenterZ, stanceFoot.z + sign * lean, shiftU);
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
    const touchdownPhase = this.phase === 'settle' || this.phase === 'return';
    const landTarget = this.landingTarget ?? swingFoot;
    // 足跟在刚体原点回到起始高度之前就可能触地。给水平运动留出独立的离地窗口。
    const reachU = this.phase === 'lift' ? smooth((this.phaseT / LIFT - 0.18) / 0.82) : raisedU;
    let targetSwingX = swingFoot.x + SWING_REACH_X * reachU;
    let targetSwingZ = mix(swingFoot.z, stanceFoot.z, SWING_INSET * reachU);
    let reachY = swingFoot.y + CLEARANCE * raisedU;
    if (this.phase === 'land') {
      const from = this.landingStart ?? [targetSwingX, reachY, targetSwingZ];
      const horizontalU = smooth(this.phaseT / (landDur * (this.emergencyLand ? 0.75 : 0.66)));
      targetSwingX = mix(from[0], landTarget.x, horizontalU);
      targetSwingZ = mix(from[2], landTarget.z, horizontalU);
      reachY = mix(from[1], landTarget.y - 0.002, landU);
    } else if (touchdownPhase) {
      targetSwingX = landed?.x ?? landTarget.x;
      targetSwingZ = landed?.z ?? landTarget.z;
      reachY = (landed?.y ?? landTarget.y) - 0.002;
    }
    const swingSolution = plan.path.solve(hip, pq, reachY,
      (targetSwingX - swingFoot.x) + clamp(footFeedback * (targetSwingX - wf.footX), -0.015, 0.015),
      (targetSwingZ - swingFoot.z) + clamp(footFeedback * (targetSwingZ - wf.footZ), -0.015, 0.015));
    const landingReach = plan.path.solve(hip, pq, landTarget.y + 0.002,
      landTarget.x - swingFoot.x, landTarget.z - swingFoot.z).reachError;

    // 单支撑和落脚保持同一屈膝目标，双脚真正承重后才回中。回中初段避免腿过早伸直。
    const knee = -0.425 * Math.sqrt(shiftU);
    const hipRollTarget = (zRef - plan.pelvis[2]) / 0.8;
    const hipPitchTarget = -0.48 * knee + (plan.pelvis[0] - xRef) / 0.8;
    const target = computeSingleLegPostureTarget({
      stance: side, restFootZ: stanceFoot.z, restFootY: swingFoot.y,
      restSwingZ: swingFoot.z, restSwingX: swingFoot.x,
      swingTargetX: targetSwingX, swingTargetZ: targetSwingZ,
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
      landingReachError: this.phase === 'land' || this.phase === 'settle' || this.phase === 'return' ? landingReach : 0,
    });

    const landing = this.phase === 'land' || touchdownPhase;
    const landingError = Math.hypot(wf.footX - landTarget.x, wf.footZ - landTarget.z);
    const touchdown = wf.contact && wf.fz > 0.022 * weight && wf.footTilt < 5 * DEG
      && wf.slipSpeed < 0.07 && assessment.swingFootOnOwnSide
      && landingError <= (this.emergencyLand ? 0.045 : 0.010);
    if (landing) {
      if (!this.touchdownFoot && touchdown) this.touchdownFoot = captureFoot(wf, part('foot_' + sideSwing).rotation());
      if (this.touchdownFoot && wf.contact && wf.fz > 0.01 * weight) {
        this.loadInT = Math.min(LOAD_IN_TIME, this.loadInT + dt);
      } else if (!wf.contact) this.loadInT = Math.max(0, this.loadInT - dt);
    }
    // 实测触地后逐渐接重，同时连续退出单脚质心修正。
    const authority = smooth(this.loadInT / LOAD_IN_TIME);
    const swingAllowed = this.phase === 'prepare' || this.phase === 'shift' || (landing && authority > 0)
      || (this.phase === 'lift' && liftU < 0.13);
    // 回中途中短时卸载不能重新启用指向原支撑脚的回正目标。
    const singleBlend = this.phase === 'single' ? 1 : landing ? (1 - authority) * (1 - smooth(returnU / 0.05)) : 0;
    const support = solveSingleLegSupport(w, st, {
      stance: sf, swing: wf, stanceRef: stanceFoot, swingRef: landed ?? landTarget, stanceJoints: stanceLeg, swingJoints: swingLeg,
      hipRef, hip, hipAngle: pelvisAngles, hipOmega: [omega.x, omega.y, omega.z],
      blend: entryBlend, swingAllowed, singleBlend, swingLimit: landing ? authority : 1, returnU,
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
      cmd(a[0], -0.4 * roll, 55 + phaseLift * 40, 0.8);
      cmd(a[1], 0, 55, 0.6);
      cmd(a[2], -hipPitchTarget - knee + phaseLift * 0.16, 45 + phaseLift * 40, 0.5);
      if (isSwing) {
        const ikWeight = this.phase === 'return' ? smooth((shiftU - 0.55) / 0.30)
          : smooth((time - (PREPARE + SHIFT - 0.95)) / 0.42);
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
    (globalThis as { __SQC_SLS_TILT?: unknown }).__SQC_SLS_TILT = {
      stanceDeg: sf.footTilt / DEG, swingDeg: wf.footTilt / DEG,
    };
    this.publish({
      phase: this.phase, active: true, stanceSide: side, swingSide: sideSwing, phaseT: this.phaseT,
      shiftU, liftU, support: supportSide, legal: this.phase === 'single' && assessment.legal,
      issues: assessment.issues, result: this.result,
      swingContact: wf.contact, swingY: wf.footY, swingTilt: wf.footTilt,
      swingClearance: assessment.swingClearanceM, horizontalError: assessment.horizontalErrorM,
      hipDrift: deltaHip, stanceLoad: sf.fz / weight, swingLoad: wf.fz / weight, target: swingFoot,
      emergencyLand: this.emergencyLand, copRef: support.copRef, copRequested: support.copRequested, swingSupportShare: support.swingShare,
      landingTarget: this.landingTarget ?? undefined,
      landingError: this.landingTarget ? landingError : undefined,
    });

    // 实测接触和姿态决定切相，超时只报告失败。
    const stableSupport = supportFoot(sf, weight, 0.85);
    const holdLegal = assessment.legal;
    const reached = assessment.swingClearanceM >= CLEARANCE - 0.012 && holdLegal;

    const calm = Math.hypot(st.comVX, st.comVY, st.comVZ) < 0.07;
    const recovered = sf.contact && wf.contact && sf.fz >= 0.25 * weight && wf.fz >= 0.25 * weight
      && calm && assessment.horizontalErrorM <= 0.045
      && Math.abs(chestAngles[0]) < 4 * DEG && Math.abs(pelvisAngles[0]) < 4 * DEG;
    if (this.phase === 'prepare' && this.phaseT >= PREPARE) {
      this.setPhase('shift');
    } else if (this.phase === 'shift') {
      this.goodT = stableSupport && calm && Math.abs(hip[2] - hipRef.z) < 0.02 ? this.goodT + dt : 0;
      if (this.phaseT >= SHIFT + 0.20 && this.goodT >= 0.10) this.setPhase('lift');
      else if (this.phaseT >= SHIFT + 1.2) {
        // 仍在偏载时直接交给站立会丢失当前的支撑目标，先沿移重轨迹回中。
        this.result = 'no-weight-transfer';
        this.landingTarget = swingFoot;
        this.touchdownFoot = wf.contact ? captureFoot(wf, part('foot_' + sideSwing).rotation()) : null;
        this.loadInT = this.touchdownFoot ? LOAD_IN_TIME : 0;
        this.setPhase('return');
      }
    } else if (this.phase === 'lift') {
      this.goodT = reached ? this.goodT + dt : 0;
      if (this.phaseT >= LIFT && this.goodT >= 0.12) {
        this.heldHip = hip;
        this.setPhase('single');
      } else if (this.phaseT >= LIFT + 1.0) {
        this.result = 'illegal-posture';
        this.startLanding(wf, swingFoot, false);
      }
    } else if (this.phase === 'single') {
      this.badT = holdLegal ? 0 : this.badT + dt;
      const severe = !sf.contact || sf.fz < 0.45 * weight
        || Math.abs(chestAngles[0]) > 15 * DEG || Math.abs(pelvisAngles[0]) > 10 * DEG;
      // Predict from the current stance foot. Small rolling motion can shift the
      // foot origin by several millimetres, so the entry anchor is not a contact edge.
      const v = 0.55 * st.comVZ + 0.45 * w.perception.comVel[2]!;
      const dcm = st.comZ + v * Math.sqrt(Math.max(0.3, st.comY) / 9.81);
      const lo = Math.max(sf.supportMinZ, sf.footZ - 0.048);
      const hi = Math.min(sf.supportMaxZ, sf.footZ + 0.048);
      const escaping = dcm < lo - RECOVERY_MARGIN && v < -0.025
        || dcm > hi + RECOVERY_MARGIN && v > 0.025;
      const inward = -sign * (dcm - sf.footZ);
      const inwardRoll = -sign * sf.footWorldPitch;
      const rollingInward = inward > 0.018 && inwardRoll > 6 * DEG && -sign * v > 0.033;
      this.escapeT = escaping || rollingInward ? this.escapeT + dt : 0;
      const stepNow = this.escapeT >= 0.10 || (severe && this.badT >= 0.20);
      if (stepNow) {
        // 原脚位附近给出小幅可达修正，避免落成过大的前后错步导致交回站立后漂移。
        const recoveryFoot = {
          ...swingFoot,
          x: clamp(wf.footX, swingFoot.x - 0.035, swingFoot.x + 0.025),
          z: mix(swingFoot.z, stanceFoot.z, 0.10),
        };
        this.startLanding(wf, recoveryFoot, true);
      } else if (this.badT >= 2.50 || this.phaseT >= HOLD) {
        if (this.badT >= 2.50) {
          this.result = sf.contact ? 'illegal-posture' : 'lost-support';
        }
        this.startLanding(wf, swingFoot, false);
      }
    } else if (this.phase === 'land' && this.phaseT >= landDur) {
      this.setPhase('settle');
    } else if (this.phase === 'settle') {
      this.goodT = touchdown && sf.contact ? this.goodT + dt : 0;
      if (this.goodT >= 0.12) {
        this.setPhase('return');
      }
      else if (this.phaseT >= 1.8) return this.finish('no-touchdown');
    } else if (this.phase === 'return') {
      this.goodT = this.phaseT >= RETURN && recovered ? this.goodT + dt : 0;
      if (this.goodT >= 0.35) {
        if (this.result === 'no-weight-transfer' && !this.retriedShift) {
          // 双脚已重新承重，按新的实测姿态重新规划一次，禁止在偏载时反复尝试。
          this.start(side);
          this.retriedShift = true;
        } else {
          return this.finish(this.result ?? (this.emergencyLand ? 'recovered-step' : 'standing'));
        }
      }
      if (this.phaseT >= RETURN + 1.5) return this.finish('unstable-landing');
    }
    return { ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: supportSide, copRef: support.copRef, mode: 'singleLegV2' };
  }

  private startLanding(swing: Stage0FootState, target: LandingFoot, emergency: boolean): void {
    this.landingStart = [swing.footX, swing.footY, swing.footZ];
    this.landingTarget = target;
    this.emergencyLand = emergency;
    this.setPhase('land');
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
