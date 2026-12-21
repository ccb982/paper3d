import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import { PRI, propose } from '../proposalBus';
import { qFromRotVec } from '../quat';
import type { Stage0FootState } from '../servo/pipelineTypes';
import { buildStandStage2 } from '../standServo/standStage2';
import type { World } from '../world';
import { assessSingleLegPosture, computeSingleLegPostureTarget, type SingleLegSide } from './singleLegPosture';
import {
  captureFoot, clamp, DEG, legIndices, mix, SingleLegFootPath, smooth, worldAngles,
  type LandingFoot, type LegIndices, type V3,
} from './singleLegFootPath';
import { addWorldMoment, solveSingleLegSupport } from './singleLegSupport';
import { SingleLegUpperBody, type UpperBodyBalance } from './singleLegUpperBody';
import { canReleaseRear, forwardStep, initialLanes, legPhases, type LegPhases, type StepLanes, type StepPhase } from './alternatingStep';

type Phase = StepPhase;
export type StepMode = 'first' | 'repeat';
export type StepRequestStatus = 'started' | 'queued' | 'duplicate' | 'rejected';
type Result = 'held-step' | 'standing' | 'no-entry-support' | 'no-weight-transfer' | 'illegal-posture' | 'lost-support'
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
  swingTarget?: LandingFoot;
  emergencyLand?: boolean;
  copRef?: { x: number; z: number };
  swingSupportShare?: number;
  copRequested?: { x: number; z: number };
  landingTarget?: LandingFoot;
  landingError?: number;
  landingReachError?: number;
  balanceTarget?: { x: number; z: number };
  motionRef?: { x: number; z: number; vx: number; vz: number; roll: number };
  upperBody?: UpperBodyBalance;
  stepMode?: StepMode;
  completedSteps?: number;
  pendingSupport?: SingleLegSide | null;
  frontFootSide?: SingleLegSide | null;
  stepWidth?: number;
  legPhases?: LegPhases;
  singleBlend?: number;
  carryWeight?: number;
  strideT?: number;
  pitchTargetRad?: number;
  frontLoaded?: boolean;
  nextBlockers?: string[];
  pendingWaitT?: number;
  frontPreload?: number;
  authority?: number;
  transferU?: number;
  frontShareCmd?: number;
  shiftBlockers?: string[];
}

const PREPARE = 0.30;
const PREPARE_REPEAT = 0.08;
const SHIFT = 2.0;
const LIFT = 1.06;
const HOLD = 10;
const LAND = 0.63;
const FORWARD_PITCH = 6 * DEG;
const EMERGENCY_LAND = 0.45;
const LOAD_IN_TIME = 0.28;
const PROBE_SHARE = 0.08;
const CONTACT_PRELOAD = 0.002;
const CONTACT_LOSS_DEBOUNCE = 0.10;
const SETTLE_TIME = 0.74;
const FRONT_SHARE = 0.46;
const RETURN = 2.35;
const HANDOFF_WEIGHT = 1.20;
const HANDOFF_FOOT = 1.00;
const HANDOFF_SETTLE = 0.35;
const HANDOFF_CLEARANCE = 0.030;
const CLEARANCE = 0.045;
const SWING_REACH_X = 0.16;
const REPEAT_LEAD_X = 0.12;
const WALK_SINGLE_HOLD = 0.15;
const PENDING_SINGLE_HOLD = 0.25;
const REPEAT_POSE_BLEND = 0.30;
const ENTRY_CARRY = 0.30;
const ENTRY_BLEND = 0.45;
const RECOVERY_MARGIN = 0.010;

const supportFoot = (foot: Stage0FootState, weight: number, share: number): boolean =>
  foot.contact && foot.fz >= share * weight && foot.footTilt < 6 * DEG;

interface StancePlan {
  q: Float64Array;
  pelvis: V3;
  pelvisYaw: number;
  stanceFoot: LandingFoot;
  swingFoot: LandingFoot;
  stanceLeg: LegIndices;
  swingLeg: LegIndices;
  path: SingleLegFootPath;
  stancePath?: SingleLegFootPath;
  upper: SingleLegUpperBody;
}

interface PlantedStep {
  front: LandingFoot;
  rear: LandingFoot;
  frontPath: SingleLegFootPath;
  rearPath: SingleLegFootPath;
  hipAtContact: V3;
  comAtContact: { x: number; z: number };
  time: number;
}

/**
 * 单腿站立命令层。卸载抬脚后前伸，在悬停位置竖直落脚。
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
  private transferT = 0;
  private singleExit = 0;
  private frontLost = false;
  private frontLossActive = false;
  private frontOffT = 0;
  private frontPreload = 0.002;
  private frontShareCmd = PROBE_SHARE;
  private frontLoadedLatch = false;
  private frontLoadFilt = 0;
  private strideT = 0;
  private leanU = 0;
  private pendingWaitT = 0;
  private repeatBlockers: string[] = [];
  private shiftBlockers: string[] = [];
  private singleBlendCmd = 0;
  private carry: { cpX: number; cpZ: number; swingShare: number } | null = null;
  private retriedShift = false;
  private handoff = false;
  private handoffReturning = false;
  private stepMode: StepMode = 'first';
  private completedSteps = 0;
  private frontFootSide: SingleLegSide | null = null;
  private pendingSupport: SingleLegSide | null = null;
  private upperRef: SingleLegUpperBody | null = null;
  private lanes: StepLanes | null = null;
  private supportHeight = Infinity;
  private shiftAtLift = SHIFT;
  private poseT = 0;
  private entryStableT = 0;
  private planted: PlantedStep | null = null;
  private last: SingleLegState | null = null;
  private carryRefs: { stance: LandingFoot; swing: LandingFoot } | null = null;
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
    this.transferT = 0;
    this.singleExit = 0;
    this.frontLost = false;
    this.frontLossActive = false;
    this.frontOffT = 0;
    this.frontPreload = 0.002;
    this.frontShareCmd = PROBE_SHARE;
    this.frontLoadedLatch = false;
    this.frontLoadFilt = 0;
    this.strideT = 0;
    this.leanU = 0;
    this.pendingWaitT = 0;
    this.repeatBlockers = [];
    this.shiftBlockers = [];
    this.singleBlendCmd = 0;
    this.carry = null;
    this.retriedShift = false;
    this.handoff = false;
    this.handoffReturning = false;
    this.stepMode = 'first';
    this.completedSteps = 0;
    this.frontFootSide = null;
    this.pendingSupport = null;
    this.upperRef = null;
    this.lanes = null;
    this.supportHeight = Infinity;
    this.shiftAtLift = SHIFT;
    this.poseT = 0;
    this.entryStableT = 0;
    this.emergencyLand = false;
    this.landingStart = this.landingTarget = null;
    this.planted = null;
    this.last = null;
    this.carryRefs = null;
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

  /** 显式退出请求：保持阶段先反向移重，再把前脚送回原脚位，最后交回站立。 */
  requestExit(): boolean {
    if (this.phase === 'return' && this.handoff) return true;
    if (this.phase !== 'hold') return false;
    this.pendingSupport = null;
    this.handoff = true;
    this.handoffReturning = true;
    this.setPhase('return');
    return true;
  }

  /** 左右按钮共用的后续步请求；不重置命令层、保留上身中立参考与已完成步数。 */
  requestStep(side: SingleLegSide): StepRequestStatus {
    if (this.phase === 'idle' || this.phase === 'done' || this.phase === 'return'
      || this.emergencyLand || (this.result && this.result !== 'held-step')) return 'rejected';
    if (this.phase === 'hold') {
      if (this.completedSteps <= 0 || side !== this.frontFootSide) return 'duplicate';
      if (this.pendingSupport !== null) return 'duplicate';
      this.pendingSupport = side;
      return 'started';
    }
    if (this.side === null || side === this.side) return 'duplicate';
    if (this.pendingSupport !== null) return 'duplicate';
    this.pendingSupport = side;
    return 'queued';
  }

  state(): SingleLegState | null { return this.last; }

  get pendingSide(): SingleLegSide | null { return this.pendingSupport; }

  cancelPending(): void { this.pendingSupport = null; }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.phaseT = this.goodT = this.badT = 0;
  }

  private finish(result: Result): LowerBodyOutput {
    this.pendingSupport = null;
    this.result = result;
    this.phase = 'done';
    this.releaseArms();
    if (this.last) this.publish({ ...this.last, active: false, phase: 'done', pendingSupport: null, result, legal: false });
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

  step(ctx: LowerBodyContext, walking = false): LowerBodyOutput {
    const { world: w, dt, stage0: st } = ctx;
    if (this.phase === 'hold' && this.pendingSupport !== null) {
      const next = this.pendingSupport;
      if (this.completedSteps > 0 && next === this.frontFootSide) {
        if (this.tryStartRepeat(ctx, next)) {
          this.pendingSupport = null;
          this.pendingWaitT = 0;
          this.repeatBlockers = [];
    this.shiftBlockers = [];
        } else {
          this.pendingWaitT += dt;
        }
      }
    }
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
    const feetMidX = (sf.footX + wf.footX) * 0.5;
    const feetMidZ = (sf.footZ + wf.footZ) * 0.5;
    const entryQuiet = Math.hypot(st.comVX, st.comVY, st.comVZ) < 0.06
      && Math.hypot(st.comX - feetMidX, st.comZ - feetMidZ) < 0.018
      && Math.abs(pelvisAngles[0]) < 2.5 * DEG && Math.abs(pelvisAngles[2]) < 3 * DEG
      && Math.abs(chestAngles[0]) < 4 * DEG;
    const entryGeom = supportFoot(sf, weight, 0.18) && supportFoot(wf, weight, 0.18)
      && Math.hypot(sf.footX - wf.footX, sf.footZ - wf.footZ) > 0.15
      && sign * (sf.footZ - wf.footZ) > 0.12;
    if (!this.plan && entryGeom && entryQuiet) this.entryStableT += dt;
    else if (!this.plan) this.entryStableT = 0;
    if (!this.plan && entryGeom && entryQuiet && this.entryStableT >= 0.15) {
      const stanceFoot = captureFoot(sf, part('foot_' + side).rotation());
      const swingFoot = captureFoot(wf, part('foot_' + sideSwing).rotation());
      const stanceLeg = legIndices(w, side), swingLeg = legIndices(w, sideSwing);
      if (!this.upperRef) this.upperRef = new SingleLegUpperBody(w);
      this.lanes = initialLanes(side, stanceFoot.z, swingFoot.z);
      this.plan = {
        q: new Float64Array(b.dofs.map(d => d.angle)), pelvis: hip, pelvisYaw: pelvisAngles[1],
        stanceFoot, swingFoot, stanceLeg, swingLeg, path: new SingleLegFootPath(w, sideSwing, swingLeg, swingFoot),
        upper: this.upperRef,
      };
      this.stepMode = 'first';
      this.poseT = 0;
      this.entryStableT = 0;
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
      if (this.phaseT >= 3.0) return this.finish('no-entry-support');
      // 申请接管前仍用入场姿态，不启动移重。
      const s2 = buildStandStage2(w, null, 0, dt, false, ENTRY_BLEND);
      b.gravityComp(this.ff, -9.81);
      return { ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: 'both', mode: 'singleLegV2' };
    }
    const time = this.elapsed += dt;
    this.poseT += dt;
    const handoff = this.handoff && this.phase === 'return';
    const handoffFootEnd = HANDOFF_WEIGHT + HANDOFF_FOOT;
    const handoffWeightPhase = handoff && this.phaseT < HANDOFF_WEIGHT;
    const handoffFootPhase = handoff && this.phaseT >= HANDOFF_WEIGHT;
    const handoffFootU = handoff ? smooth(clamp((this.phaseT - HANDOFF_WEIGHT) / HANDOFF_FOOT, 0, 1)) : 0;
    const handoffPlantedFade = handoffFootPhase
      ? 1 - smooth(clamp((this.phaseT - HANDOFF_WEIGHT) / 0.18, 0, 1)) : 1;
    const handoffTotal = HANDOFF_WEIGHT + HANDOFF_FOOT;
    const elapsedShift = this.phase === 'shift' ? this.phaseT : this.phase === 'prepare' ? 0
      : this.phase === 'lift' ? Math.min(SHIFT, this.shiftAtLift + this.phaseT) : SHIFT;
    const returnU = this.phase === 'return' && !handoff ? smooth(this.phaseT / RETURN) : 0;
    const shiftU = smooth(elapsedShift / SHIFT) * (1 - returnU);
    const raisedU = this.phase === 'prepare' || this.phase === 'shift' || this.phase === 'return' ? 0
      : this.phase === 'lift' ? smooth(this.phaseT / LIFT) : 1;
    const landDur = this.emergencyLand ? EMERGENCY_LAND : LAND;
    const landU = this.phase === 'land' ? smooth(this.phaseT / landDur)
      : this.phase === 'settle' || this.phase === 'hold' || this.phase === 'return' ? 1 : 0;
    const liftU = raisedU * (1 - landU);
    if (this.phase === 'lift' && !this.handoffReturning) {
      this.leanU = Math.max(this.leanU, smooth(clamp(this.phaseT / LIFT, 0, 1)));
    }
    const stepPose = this.handoffReturning
      ? (this.phase === 'return' ? 1 - smooth(this.phaseT / handoffTotal) : 0)
      : this.phase === 'return' ? 0 : this.leanU;
    const pitchTarget = mix(-3 * DEG, -FORWARD_PITCH, stepPose);
    const { stanceFoot, swingFoot, stanceLeg, swingLeg } = plan;
    const lean = handoff ? 0.039 : mix(0.012, 0.039, this.phase === 'lift' ? smooth(this.phaseT / 1.1) : liftU);
    const lowering = this.phase === 'land' || this.phase === 'settle';
    const landTarget = this.landingTarget ?? swingFoot;
    const landingError = Math.hypot(wf.footX - landTarget.x, wf.footZ - landTarget.z);
    const nearLand = lowering && wf.contact && wf.footTilt < 5 * DEG && wf.slipSpeed < 0.07
      && sign * (wf.footZ - (stanceFoot.z + swingFoot.z) * 0.5) < 0
      && wf.footY <= landTarget.y + 0.012
      && landingError <= (this.emergencyLand ? 0.045 : 0.010);
    if (nearLand && !this.planted) {
      const front = captureFoot(wf, part('foot_' + sideSwing).rotation());
      const rear = captureFoot(sf, part('foot_' + side).rotation());
      this.planted = {
        front, rear, hipAtContact: hip, comAtContact: { x: st.comX, z: st.comZ }, time: 0,
        frontPath: new SingleLegFootPath(w, sideSwing, swingLeg, front),
        rearPath: new SingleLegFootPath(w, side, stanceLeg, rear),
      };
      this.loadInT = 0;
      this.transferT = 0;
      this.singleExit = 0;
      this.frontLost = false;
      this.frontLossActive = false;
      this.frontOffT = 0;
      this.frontPreload = 0.002;
      this.frontShareCmd = PROBE_SHARE;
      this.frontLoadedLatch = false;
      this.frontLoadFilt = 0;
      }
    const planted = this.planted;
    let frontAligned = true;
    let frontAnchorError = 0;
    if (planted && !handoff) {
      const frontNow = wf.contact;
      const alignTol = this.emergencyLand ? 0.045 : 0.020;
      if (frontNow) {
        this.frontOffT = 0;
        const lossReanchor = this.frontLossActive;
        let driftReanchor = false;
        if (!lossReanchor && this.phase !== 'hold') {
          const err = Math.hypot(wf.footX - planted.front.x, wf.footZ - planted.front.z);
          if (err > alignTol) driftReanchor = true;
        }
        if (lossReanchor || driftReanchor) {
          const newFront = captureFoot(wf, part('foot_' + sideSwing).rotation());
          const newRear = captureFoot(sf, part('foot_' + side).rotation());
          planted.front = newFront;
          planted.rear = newRear;
          planted.frontPath = new SingleLegFootPath(w, sideSwing, swingLeg, newFront);
          planted.rearPath = new SingleLegFootPath(w, side, stanceLeg, newRear);
          const resetLoadState = lossReanchor || (driftReanchor && this.stepMode !== 'repeat');
          if (resetLoadState) {
            // 失联再接地或首步漂移重锚：重置权限与进度；后续步持续接触漂移只更新锚点。
            planted.hipAtContact = hip;
            planted.comAtContact = { x: st.comX, z: st.comZ };
            planted.time = 0;
            this.loadInT = 0;
            this.transferT = 0;
            this.singleExit = 0;
            this.frontPreload = 0.002;
            this.frontShareCmd = PROBE_SHARE;
            this.frontLoadedLatch = false;
            this.frontLoadFilt = 0;
                    this.frontLossActive = false;
          }
          // 持续接触下的脚位漂移只更新几何锚点，不重置已经建立的换重权限/进度。
        }
        this.loadInT = Math.min(LOAD_IN_TIME, this.loadInT + dt);
        planted.time += dt;
        frontAnchorError = Math.hypot(wf.footX - planted.front.x, wf.footZ - planted.front.z);
        frontAligned = frontAnchorError <= alignTol;
      } else {
        this.frontOffT += dt;
        // 短暂接触抖动只撤该拍分力并冻结换重；持续失联才撤销权限、重新确认。
        if (this.frontOffT >= CONTACT_LOSS_DEBOUNCE) {
          this.frontLost = true;
          this.frontLossActive = true;
          this.loadInT = Math.max(0, this.loadInT - dt * 4);
        }
      }
      const bothLoaded = frontNow && sf.contact && sf.fz + wf.fz > 0.5 * weight;
      const actualShare = sf.fz + wf.fz > 1e-6 ? wf.fz / (sf.fz + wf.fz) : 0;
      const frontWeight = wf.fz / weight;
      if (frontNow) {
        const prevFiltered = this.frontLoadFilt;
        this.frontLoadFilt += (frontWeight - prevFiltered) * (1 - Math.exp(-dt / 0.050));
        const desiredShare = Math.max(PROBE_SHARE, this.frontShareCmd);
        this.frontPreload = clamp(this.frontPreload + 0.16 * (desiredShare - actualShare) * dt, 0.0005, 0.010);
        if (bothLoaded && frontAligned && this.transferT > dt && frontWeight >= PROBE_SHARE) {
          this.frontLoadedLatch = true;
        }
      }
      const frontConfirmed = bothLoaded && frontAligned;
      const exitTarget = frontConfirmed ? smooth(this.loadInT / LOAD_IN_TIME) : 0;
      const tau = frontConfirmed ? 0.10 : 0.06;
      this.singleExit += (exitTarget - this.singleExit) * (1 - Math.exp(-dt / tau));
      if (frontConfirmed) this.transferT = Math.min(SETTLE_TIME, this.transferT + dt);
    } else if (!planted) {
      this.singleExit = 0;
    }
    let authority = this.singleExit;
    let loadCap = planted && wf.contact ? smooth(this.loadInT / LOAD_IN_TIME) : 0;
    let transferU = planted ? smooth(this.transferT / SETTLE_TIME) : 0;
    if (handoff) {
      if (handoffWeightPhase) {
        transferU = 1 - smooth(this.phaseT / HANDOFF_WEIGHT);
        authority = 1;
        loadCap = 1;
      } else {
        transferU = 0;
        authority = 0;
        loadCap = 0;
      }
    }
    const weightCenter = planted ? {
      x: mix(planted.rear.x, planted.front.x, FRONT_SHARE),
      z: mix(planted.rear.z, planted.front.z, FRONT_SHARE),
    } : null;
    const balanceTarget = planted && weightCenter ? {
      x: mix(planted.comAtContact.x, weightCenter.x + 0.008, transferU),
      z: mix(planted.comAtContact.z, weightCenter.z, transferU),
    } : undefined;
    const xRef = mix(plan.pelvis[0], stanceFoot.x - 0.012, shiftU);
    const zRef = mix(plan.pelvis[2], stanceFoot.z + sign * lean, shiftU);
    const hipGoal: V3 = planted && weightCenter ? [
      mix(planted.hipAtContact[0], weightCenter.x - 0.020, transferU),
      mix(planted.hipAtContact[1], plan.pelvis[1] - 0.025, transferU),
      mix(planted.hipAtContact[2], weightCenter.z, transferU),
    ] : [xRef, hip[1], zRef];
    const prev = this.lastRef;
    this.lastRef = { x: xRef, z: zRef };
    const hipRef = {
      x: xRef, z: zRef, vx: prev ? (xRef - prev.x) / dt : 0, vz: prev ? (zRef - prev.z) / dt : 0,
      roll: -sign * shiftU * 0.060 * (1 - transferU), yaw: plan.pelvisYaw,
    };
    const carryWeight = this.carry ? 1 - smooth(clamp(this.poseT / ENTRY_CARRY, 0, 1)) : 0;
    const carry = this.carry && carryWeight > 0
      ? { weight: carryWeight, cpX: this.carry.cpX, cpZ: this.carry.cpZ, swingShare: this.carry.swingShare }
      : undefined;

    // 控制目标先于支撑求解。反馈微调的是关节，不改变锁定的落点。
    const entryBlend = smooth(time / ENTRY_BLEND);
    const footFeedback = handoff ? 1.25
      : (lowering ? 1.25 : 0.75) * smooth((elapsedShift - SHIFT) / 0.5 + (raisedU > 0 ? 1 : 0))
        * (1 - smooth(returnU / 0.1));
    // 先抬脚获得净空，再前伸。下降阶段锁定实测悬停点的两个水平坐标。
    const lanes = this.lanes!;
    const phases = legPhases(side, this.phase, wf.contact, wf.footX >= sf.footX,
      this.phase === 'lift' && raisedU >= 1, !!planted, this.frontLoadedLatch);
    const forwardAllowed = (this.phase === 'lift' || this.phase === 'single') && !wf.contact
      && sf.contact && sf.gripLevel !== 'lost';
    if (forwardAllowed) this.strideT += dt;
    const reachU = this.phase === 'prepare' || this.phase === 'shift' || this.phase === 'return' ? 0
      : this.phase === 'lift' || this.phase === 'single'
        ? smooth(clamp((this.strideT - 0.18 * LIFT) / (0.82 * LIFT), 0, 1)) : 1;
    const finalSwingZ = lanes[sideSwing];
    const leadX = this.stepMode === 'repeat' ? REPEAT_LEAD_X : SWING_REACH_X;
    let targetSwingX = mix(swingFoot.x, stanceFoot.x + leadX, reachU);
    let targetSwingZ = mix(swingFoot.z, finalSwingZ, reachU);
    // 后续步卸载后让后膝随载荷屈曲，避免固定地面锚点把后膝推直、重新增载。
    const rearLoad = wf.fz / weight;
    const preLift = this.stepMode === 'repeat' && !this.emergencyLand
      && (this.phase === 'shift' || this.phase === 'lift')
      ? 0.020 * smooth(clamp((0.15 - rearLoad) / 0.15, 0, 1)) : 0;
    let reachY = swingFoot.y + Math.max(CLEARANCE * raisedU, preLift);
    if (this.phase === 'land' && !planted) {
      const from = this.landingStart ?? [targetSwingX, reachY, targetSwingZ];
      targetSwingX = landTarget.x;
      targetSwingZ = landTarget.z;
      reachY = mix(from[1], landTarget.y - 0.002, landU);
    } else if (lowering || planted) {
      targetSwingX = planted?.front.x ?? landTarget.x;
      targetSwingZ = planted?.front.z ?? landTarget.z;
      reachY = (planted?.front.y ?? landTarget.y) - (planted ? this.frontPreload : CONTACT_PRELOAD);
      // 失联时从实测脚位继续下放，尽快重新接地；不允许悬在空中等待。
      if (planted && !wf.contact) reachY = Math.min(reachY, wf.footY - 0.008);
    }
    if (handoff && planted) {
      if (handoffFootPhase) {
        targetSwingX = mix(planted.front.x, swingFoot.x, handoffFootU);
        targetSwingZ = mix(planted.front.z, swingFoot.z, handoffFootU);
        reachY = swingFoot.y + HANDOFF_CLEARANCE * Math.sin(Math.PI * handoffFootU);
      } else {
        targetSwingX = planted.front.x;
        targetSwingZ = planted.front.z;
        reachY = planted.front.y - this.frontPreload;
      }
    }
    // 双脚错开时，防止支撑腿逆解追随骨盆上浮，反复把膝盖推到伸直极限。
    const legBase: V3 = [hip[0], Math.min(hip[1], this.supportHeight), hip[2]];
    const swingSolution = plan.path.solve(legBase, pq, reachY,
      (targetSwingX - swingFoot.x) + clamp(footFeedback * (targetSwingX - wf.footX), -0.015, 0.015),
      (targetSwingZ - swingFoot.z) + clamp(footFeedback * (targetSwingZ - wf.footZ), -0.015, 0.015));
    const landingReach = plan.path.solve(hip, pq, landTarget.y + 0.002,
      landTarget.x - swingFoot.x, landTarget.z - swingFoot.z).reachError;
    const approachReach = plan.path.solve(hip, pq, swingFoot.y + 0.002,
      targetSwingX - swingFoot.x, targetSwingZ - swingFoot.z).reachError;

    // 前脚即将接触时让后膝多屈一点，避免靠伸直前膝才够到地面。
    const knee = -0.425 * Math.sqrt(shiftU) - (lowering || planted ? 0.13 * landU : 0);
    const hipRollTarget = (zRef - plan.pelvis[2]) / 0.8;
    // 后续步以当前支撑脚为基准保持与首步相同的支撑髋仰角，避免取旧骨盆位置导致骨盆前俯。
    const hipPitchRefX = this.stepMode === 'repeat' ? xRef + 0.012 : plan.pelvis[0];
    const hipPitchTarget = -0.48 * knee + (hipPitchRefX - xRef) / 0.8;
    const stanceSolution = this.stepMode === 'repeat' && plan.stancePath
      ? plan.stancePath.solve(legBase, pq, plan.stanceFoot.y) : null;
    const targetHip0 = this.stepMode === 'repeat' && stanceSolution ? stanceSolution.angles[0][0]! : hipRollTarget;
    const targetKneeFlex = this.stepMode === 'repeat' && stanceSolution ? -stanceSolution.angles[1][2]! : -knee;
    const target = computeSingleLegPostureTarget({
      stance: side, restFootZ: stanceFoot.z, restFootY: swingFoot.y,
      restSwingZ: swingFoot.z, restSwingX: swingFoot.x,
      swingTargetX: targetSwingX, swingTargetZ: targetSwingZ,
      trunkPitchTargetRad: pitchTarget,
      stanceHipAxis0Rad: targetHip0, stanceKneeFlexRad: targetKneeFlex,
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
      landingReachError: lowering ? landingReach : 0,
    });

    // 一经接重就保留实测脚位，瞬时离地时撤销该脚分力并恢复尚需的单脚修正。
    const handoffDouble = handoffWeightPhase;
    const swingAllowed = handoff ? handoffDouble
      : this.phase === 'prepare' || this.phase === 'shift' || this.phase === 'return' || !!planted
        || (this.phase === 'lift' && liftU < 0.13);
    // 从实测卸载接近离地开始接管单脚权重；已建锚后随接重权限恢复双支撑。
    const unloadU = wf.contact
      ? smooth(clamp((0.04 - wf.fz / weight) / 0.04, 0, 1))
      : (sf.contact ? 1 : 0);
    const unloadPhase = this.phase === 'single' || this.phase === 'land'
      || this.phase === 'settle' || this.phase === 'hold';
    const singleTarget = unloadPhase && !planted ? unloadU : 0;
    this.singleBlendCmd += (singleTarget - this.singleBlendCmd) * (1 - Math.exp(-dt / 0.070));
    const singleBlend = handoff ? (handoffDouble ? 0 : 1)
      : planted ? 1 - authority : this.singleBlendCmd;
    const support = solveSingleLegSupport(w, st, {
      stance: sf, swing: wf,
      stanceRef: planted ? planted.rear : this.carryRefs?.stance ?? stanceFoot,
      swingRef: planted ? planted.front : this.carryRefs?.swing ?? landTarget,
      stanceJoints: stanceLeg, swingJoints: swingLeg,
      hipRef, hip, hipAngle: pelvisAngles, hipOmega: [omega.x, omega.y, omega.z],
      blend: entryBlend, swingAllowed, singleBlend,
      swingLimit: handoff ? (handoffDouble ? 1 : 0) : planted ? loadCap : 1,
      swingProbeShare: handoff ? 0 : planted && wf.contact ? PROBE_SHARE : 0, returnU,
      balanceTarget, doubleBlend: handoff ? (handoffDouble ? 1 : 0) : authority,
      carry,
    }, this.ff);
    if (carry && carryWeight <= 0) this.carry = null;
    if (planted && !handoff) this.frontShareCmd = support.swingShare;

    // Stage2 把姿态、世界系上身回正和 Stage1 力矩合成现有执行器的 qRef/PD/前馈。
    const s2 = buildStandStage2(w, plan.q, time, dt, false, ENTRY_BLEND);
    const poseBlend = this.stepMode === 'repeat' ? smooth(this.poseT / REPEAT_POSE_BLEND) : entryBlend;
    const cmd = (index: number, goal: number, kp: number, kd: number): void => {
      const d = b.dofs[index]!;
      s2.qRef[index] = clamp(mix(plan.q[index]!, goal, poseBlend), d.min, d.max);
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
      // 后续步支撑脚已有落地姿态，用实测足俯仰闭环把支撑脚压平，避免累计前倾滚出阈值。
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
      } else if (stanceSolution) {
        // 后续步支撑脚用固定锚点逆解，并用实测足俯仰闭环把脚掌压平，避免换侧/移重把支撑脚推滑。
        leg.forEach((axes, j) => axes.forEach((di, axis) => {
          const d = b.dofs[di]!;
          s2.qRef[di] = clamp(stanceSolution.angles[j]![axis]!, d.min, d.max);
        }));
      }
      if (this.stepMode === 'repeat') {
        // 接重后两只脚都回落到各自的 planted 锚点同一套 IK；否则旧支撑脚仍用旧 plan 目标，下一次交接会再跳。
        if (planted) {
          const u = smooth(clamp(planted.time / 0.15, 0, 1));
          if (isSwing && wf.contact) {
            const goal = planted.frontPath.solve(legBase, pq, planted.front.y - this.frontPreload);
            leg.forEach((axes, j) => axes.forEach((di, axis) => {
              const d = b.dofs[di]!;
              s2.qRef[di] = mix(s2.qRef[di]!, clamp(goal.angles[j]![axis]!, d.min, d.max), u);
            }));
          } else if (!isSwing) {
            const goal = planted.rearPath.solve(legBase, pq, planted.rear.y - CONTACT_PRELOAD);
            leg.forEach((axes, j) => axes.forEach((di, axis) => {
              const d = b.dofs[di]!;
              s2.qRef[di] = mix(s2.qRef[di]!, clamp(goal.angles[j]![axis]!, d.min, d.max), u);
            }));
          }
        }
      } else {
        const plantedIKWeight = planted
          ? (handoff ? (handoffWeightPhase ? 1 : handoffPlantedFade)
            : wf.contact ? smooth(planted.time / 0.9) * smooth(Math.min(1, this.singleExit / 0.6)) : 0)
          : 0;
        if (planted && plantedIKWeight > 0) {
          const path = isSwing ? planted.frontPath : planted.rearPath;
          const foot = isSwing ? planted.front : planted.rear;
          // 前脚用载荷闭环预压，后脚保持 2 mm 基准，避免 IK 接管抬高脚掌造成卸载。
          const goal = path.solve(legBase, pq,
            foot.y - (isSwing ? this.frontPreload : CONTACT_PRELOAD));
          leg.forEach((axes, j) => axes.forEach((di, axis) => {
            const d = b.dofs[di]!;
            s2.qRef[di] = mix(s2.qRef[di]!, clamp(goal.angles[j]![axis]!, d.min, d.max), plantedIKWeight);
          }));
        }
      }
    }
    const cw = chest.angvel();
    // 上身相对质心从移重前采样，移重/抬腿/单支撑/下降/接重全程参与；接触时连续继承。
    const upperBody = plan.upper.balance(w, stepPose, entryBlend);
    for (const [key, share] of [['spine1', 0.4], ['spine2', 0.35], ['spine3', 0.25]] as const) {
      const x = b.dofByName(key, 0), y = b.dofByName(key, 1), z = b.dofByName(key, 2);
      const d = b.dofs[z]!;
      this.ff[x] = this.ff[x]! + share * entryBlend * (-160 * chestAngles[0] - 10 * cw.x);
      s2.qRef[z] = clamp(s2.qRef[z]! + share * (pitchTarget + 3 * DEG), d.min, d.max);
      this.ff[z] = this.ff[z]! + share * entryBlend * (-160 * (chestAngles[2] - pitchTarget) - 10 * cw.z);
      if (upperBody) addWorldMoment(w, this.ff, [x, y, z], [upperBody.rollMoment, 0, upperBody.pitchMoment], share * entryBlend);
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
      issues: this.phase === 'single' || this.phase === 'lift' || lowering ? assessment.issues : [], result: this.result,
      swingContact: wf.contact, swingY: wf.footY, swingTilt: wf.footTilt,
      swingClearance: assessment.swingClearanceM, horizontalError: assessment.horizontalErrorM,
      hipDrift: deltaHip, stanceLoad: sf.fz / weight, swingLoad: wf.fz / weight, target: swingFoot,
      swingTarget: { x: targetSwingX, y: reachY, z: targetSwingZ, yaw: swingFoot.yaw },
      emergencyLand: this.emergencyLand, copRef: support.copRef, copRequested: support.copRequested, swingSupportShare: support.swingShare,
      landingTarget: this.landingTarget ?? undefined,
      landingError: this.landingTarget ? landingError : undefined,
      landingReachError: lowering ? landingReach : this.phase === 'lift' || this.phase === 'single' ? approachReach : undefined,
      balanceTarget, motionRef: { x: xRef, z: zRef, vx: hipRef.vx, vz: hipRef.vz, roll: hipRef.roll }, upperBody,
      stepMode: this.stepMode, completedSteps: this.completedSteps,
      pendingSupport: this.pendingSupport, frontFootSide: this.frontFootSide,
      stepWidth: lanes.l - lanes.r, legPhases: phases,
      singleBlend, carryWeight: carry ? carryWeight : 0, strideT: this.strideT,
      pitchTargetRad: pitchTarget, frontLoaded: this.frontLoadedLatch,
      nextBlockers: this.repeatBlockers, pendingWaitT: this.pendingWaitT,
      frontPreload: this.frontPreload, authority, transferU, frontShareCmd: this.frontShareCmd,
      shiftBlockers: this.shiftBlockers,
    });

    // 实测接触和姿态决定切相，超时只报告失败。
    const stableSupport = supportFoot(sf, weight, 0.85);
    const holdLegal = assessment.legal;
    const reached = assessment.swingClearanceM >= CLEARANCE - 0.012 && holdLegal;

    const calm = Math.hypot(st.comVX, st.comVY, st.comVZ) < 0.07;
    const recovered = sf.contact && wf.contact && sf.fz >= 0.25 * weight && wf.fz >= 0.25 * weight
      && calm
      && Math.abs(chestAngles[0]) < 4 * DEG && Math.abs(pelvisAngles[0]) < 4 * DEG;
    if (this.phase === 'prepare' && this.phaseT >= (this.stepMode === 'repeat' ? PREPARE_REPEAT : PREPARE)) {
      this.setPhase('shift');
    } else if (this.phase === 'shift') {
      // 后续步的前脚已接重。捕获点在有效足底内且后脚已卸载，就允许起摆。
      // 延续剩余移重轨迹，避免到点前切相令髋参考突然跳到终点。
      const ready = this.stepMode === 'first' || canReleaseRear(st, sf, wf.fz / weight);
      const shiftBlk: string[] = [];
      if (!sf.contact) shiftBlk.push('support-contact');
      else {
        if (sf.fz < 0.85 * weight) shiftBlk.push(`support-load:${(100 * sf.fz / weight).toFixed(1)}`);
        if (sf.footTilt >= 5 * DEG) shiftBlk.push(`support-tilt:${(sf.footTilt / DEG).toFixed(1)}`);
      }
      if (!calm) shiftBlk.push(`calm:${(Math.hypot(st.comVX, st.comVY, st.comVZ) * 1000).toFixed(1)}`);
      if (!ready) shiftBlk.push(`ready:rear=${(100 * wf.fz / weight).toFixed(1)},slip=${sf.slip ? 1 : 0},grip=${sf.gripLevel}`);
      const hipZErr = hip[2] - hipRef.z;
      if (Math.abs(hipZErr) >= 0.02) shiftBlk.push(`hipz:${(hipZErr * 1000).toFixed(1)}`);
      this.shiftBlockers = shiftBlk;
      this.goodT = stableSupport && calm && ready && Math.abs(hip[2] - hipRef.z) < 0.02 ? this.goodT + dt : 0;
      if (this.goodT >= 0.10 && (this.stepMode === 'repeat' || this.phaseT >= SHIFT + 0.20)) {
        this.shiftAtLift = Math.min(this.phaseT, SHIFT);
        this.setPhase('lift');
      } else if (this.phaseT >= SHIFT + 1.2) {
        // 仍在偏载时直接交给站立会丢失当前的支撑目标，先沿移重轨迹回中。
        this.result = 'no-weight-transfer';
        this.setPhase('return');
      }
    } else if (this.phase === 'lift') {
      this.goodT = reached ? this.goodT + dt : 0;
      if (this.phaseT >= LIFT && this.goodT >= 0.12) {
        if (this.stepMode === 'first') this.supportHeight = hip[1];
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
        this.startLanding(wf, swingFoot, true);
      } else {
        const singleHold = this.stepMode === 'repeat' ? WALK_SINGLE_HOLD
          : walking || this.pendingSupport !== null ? PENDING_SINGLE_HOLD : HOLD;
        const landingReady = this.stepMode === 'repeat' && this.badT === 0 && this.phaseT >= 0.10
          && assessment.legal && assessment.horizontalErrorM <= 0.008
          && assessment.swingClearanceM >= CLEARANCE - 0.010
          && wf.footTilt < 5 * DEG;
        if (this.badT >= 2.50 || (this.badT === 0 && (this.phaseT >= singleHold || landingReady))) {
          if (this.badT >= 2.50) {
            this.result = sf.contact ? 'illegal-posture' : 'lost-support';
          }
          this.startLanding(wf, swingFoot, false);
        }
      }
    } else if (this.phase === 'land' && this.phaseT >= landDur) {
      this.setPhase('settle');
    } else if (this.phase === 'settle') {
      const forward = forwardStep(sideSwing, wf, sf)
        && (this.stepMode === 'first' || Math.abs(sign * (sf.footZ - wf.footZ) - (lanes.l - lanes.r)) <= 0.020);
      const steady = planted && this.transferT >= SETTLE_TIME && frontAligned && recovered
        && (forward || this.emergencyLand || this.result !== null || this.handoffReturning)
        && sf.footTilt < 6 * DEG && wf.footTilt < 6 * DEG;
      this.goodT = steady ? this.goodT + dt : 0;
      if (this.goodT >= 0.30) {
        this.result ??= this.frontLost || this.emergencyLand ? 'recovered-step' : 'held-step';
        if (this.handoffReturning) {
          this.handoffReturning = false;
          return this.finish('standing');
        }
        const normalStep = this.result === 'held-step' && !this.frontLost && !this.emergencyLand;
        if (normalStep) {
          if (this.stepMode === 'first') {
            // 只在首步稳定后按真实接地点修正一次。后续换侧继承同一中心线和步宽。
            this.lanes = { l: st.feet[0]!.footZ, r: st.feet[1]!.footZ };
          }
          this.completedSteps++;
          this.frontFootSide = sideSwing;
        } else {
          this.pendingSupport = null;
        }
        this.setPhase('hold');
        // 当帧发布刚完成的支撑侧和接重结果，下一帧才允许消费预约。
        this.publish({ ...this.last!, phase: 'hold', phaseT: 0, result: this.result,
          completedSteps: this.completedSteps, frontFootSide: this.frontFootSide,
          pendingSupport: this.pendingSupport, stepWidth: this.lanes!.l - this.lanes!.r });
      } else if (!planted && this.phaseT >= 1.8) {
        return this.finish('no-touchdown');
      } else if (this.phaseT >= 4.5) {
        return this.finish('unstable-landing');
      }
    } else if (this.phase === 'return' && this.handoff) {
      if (this.phaseT >= handoffFootEnd && wf.contact && sf.contact) {
        return this.finish('standing');
      }
      if (this.phaseT >= handoffFootEnd + 1.0) return this.finish('no-touchdown');
    } else if (this.phase === 'return') {
      this.goodT = this.phaseT >= RETURN && recovered ? this.goodT + dt : 0;
      if (this.goodT >= 0.35) {
        if (this.stepMode === 'first' && this.result === 'no-weight-transfer' && !this.retriedShift) {
          // 双脚已重新承重，按新的实测姿态重新规划一次，禁止在偏载时反复尝试。
          this.start(side);
          this.retriedShift = true;
        } else {
          return this.finish('no-weight-transfer');
        }
      }
      if (this.phaseT >= RETURN + 1.5) return this.finish('unstable-landing');
    }
    return { ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: supportSide, copRef: support.copRef, mode: 'singleLegV2' };
  }

  private tryStartRepeat(ctx: LowerBodyContext, support: SingleLegSide): boolean {
    const { world: w, stage0: st } = ctx;
    if (!st) return false;
    const swing: SingleLegSide = support === 'l' ? 'r' : 'l';
    const sf = st.feet[support === 'l' ? 0 : 1];
    const wf = st.feet[swing === 'l' ? 0 : 1];
    const weight = w.sk.massTotal * 9.81;
    const blockers: string[] = [];
    const checkFoot = (foot: Stage0FootState | undefined, name: string, tiltLimit: number): void => {
      if (!foot || !foot.contact) blockers.push(`${name}-contact`);
      else {
        if (foot.fz < 0.18 * weight) blockers.push(`${name}-load:${(100 * foot.fz / weight).toFixed(1)}`);
        if (foot.footTilt >= tiltLimit) blockers.push(`${name}-tilt:${(foot.footTilt / DEG).toFixed(1)}`);
      }
    };
    checkFoot(sf, 'support', 5 * DEG);
    checkFoot(wf, 'swing', 6 * DEG);
    if (sf && wf && !forwardStep(support, sf, wf)) blockers.push('front-relation');
    const comSpeed = Math.hypot(st.comVX, st.comVY, st.comVZ);
    if (comSpeed >= 0.10) blockers.push(`com-speed:${(comSpeed * 1000).toFixed(1)}`);
    this.repeatBlockers = blockers;
    if (blockers.length > 0) return false;
    const b = w.body;
    const part = (key: string) => b.bodies[b.indexByKey.get(key)!]!;
    const pelvis = part('torso');
    const p = pelvis.translation();
    const hip: V3 = [p.x, p.y, p.z];
    const pq = pelvis.rotation();
    const yaw = worldAngles(pq)[1];
    if (!this.upperRef) this.upperRef = new SingleLegUpperBody(w);
    const prevPlanted = this.planted;
    const liveStanceFoot = captureFoot(sf, part('foot_' + support).rotation());
    const liveSwingFoot = captureFoot(wf, part('foot_' + swing).rotation());
    // 过渡沿用上一相固定锚点与预压后的目标高度，使同一只脚在换相前后由同一套 IK 参考解算。
    const stanceFoot: LandingFoot = prevPlanted
      ? { ...prevPlanted.front, y: prevPlanted.front.y - this.frontPreload }
      : liveStanceFoot;
    const swingFoot: LandingFoot = prevPlanted
      ? { ...prevPlanted.rear, y: prevPlanted.rear.y - CONTACT_PRELOAD }
      : liveSwingFoot;
    const stanceLeg = legIndices(w, support), swingLeg = legIndices(w, swing);
    const prev = this.last;
    const prevReq = prev?.copRequested;
    const prevSwingShare = prev?.swingSupportShare;
    const prevTotal = (prev?.stanceLoad ?? 0) + (prev?.swingLoad ?? 0);
    const measuredTotal = sf.fz + wf.fz;
    // 新摆脚就是上一相的支撑脚；接续上一相命令的支撑份额（旧摆脚份额的补），而不是实测载荷比。
    const carryShare = prev && Number.isFinite(prevSwingShare) ? clamp(1 - prevSwingShare!, 0, 1)
      : prev && prevTotal > 1e-6 ? clamp((prev.stanceLoad ?? 0) / prevTotal, 0, 1)
        : measuredTotal > 1e-6 ? clamp(wf.fz / measuredTotal, 0, 1) : 0;
    this.carry = prevReq ? { cpX: prevReq.x, cpZ: prevReq.z, swingShare: carryShare } : null;
    this.carryRefs = this.planted ? { stance: this.planted.front, swing: this.planted.rear } : null;
    this.plan = {
      q: new Float64Array(b.dofs.map(d => d.angle)), pelvis: hip, pelvisYaw: yaw,
      stanceFoot, swingFoot, stanceLeg, swingLeg,
      path: prevPlanted?.rearPath ?? new SingleLegFootPath(w, swing, swingLeg, swingFoot),
      stancePath: prevPlanted?.frontPath ?? new SingleLegFootPath(w, support, stanceLeg, stanceFoot),
      upper: this.upperRef,
    };
    this.side = support;
    this.stepMode = 'repeat';
    this.escapeT = 0;
    this.poseT = 0;
    this.result = null;
    this.emergencyLand = false;
    this.landingStart = this.landingTarget = null;
    this.loadInT = this.transferT = this.singleExit = this.frontOffT = 0;
    this.frontLost = this.frontLossActive = false;
    this.frontPreload = 0.002;
    this.frontShareCmd = PROBE_SHARE;
    this.frontLoadedLatch = false;
    this.frontLoadFilt = 0;
    this.strideT = 0;
    this.retriedShift = false;
    this.heldHip = null;
    this.lastRef = null;
    this.planted = null;
    this.handoff = this.handoffReturning = false;
    this.setPhase('prepare');
    return true;
  }

  private startLanding(swing: Stage0FootState, target: LandingFoot, emergency: boolean): void {
    if (emergency) this.pendingSupport = null;
    this.landingStart = [swing.footX, swing.footY, swing.footZ];
    this.landingTarget = { ...target, x: swing.footX, z: swing.footZ };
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
