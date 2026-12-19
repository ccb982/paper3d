import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import type { World } from '../world';
import { buildStandStage2 } from '../standServo/standStage2';
import { solveWalkStage1 } from './walkStage1';
import { computeFrontalFF, injectHipAbductionFF, injectTrunkLateralFF, resetFrontalFF, type FrontalFFOutput } from '../singleLegServo/frontalFF';
import { WalkPoseWriter } from './walkWriters';
import { GaitPhaseClock, humanPhaseFromPhi } from './walkGaitPhase';
import { planAcceptPhasePose, planHeelOffPhasePose, planHoldPhasePose, planReachPhasePose, planSwingPhasePose } from './walkPlan';
import { buildBalancePlan, computeResidual, normalizeInitialSpacing, predictAcceptTrajectory, predictHeelOffTrajectory, predictHoldTrajectory, predictLandingTrajectory, predictPrepareTrajectory, predictShiftTrajectory, predictTransferTrajectory, sampleTrajectoryAt, type BalancePlan, type CommittedPlan, type PhaseTrajectory, type PredictionResidual, type StageHandoff } from './walkPredict';
import { decideWalkPhase, type WalkPhaseDecision, type TransferDecision, type WalkDecisionConfig, type WalkObservation } from './walkDecision';
import { StandServoCommand } from '../standServo/standCommand';
import { baseAngFor } from '../servo/baseTable';
import { landingIK, swingLegIK, validateTerminalKneeExtension } from './walkFootIK';
import { phaseSettleStatus as settleStatus, resolveSwingRelease, resolveTrunkCommand } from './walkPhaseGuard';
import { buildPhaseGaitVars, type PhaseGaitVars } from './walkGaitVars';
import { solvePhaseBody, type PhaseBodySolution } from './walkPhaseSolve';

export type WalkPhase = 'idle' | 'prepare' | 'shift' | 'swing' | 'reach' | 'accept' | 'heelOff' | 'hold' | 'transfer';

export interface WalkOptions {
  prepareTime: number;
  shiftTime: number;
  swingTime: number;
  reachTime: number;
  acceptTime: number;
  heelTime: number;
  holdTime: number;
  transferTime: number;
  liftHip: number;
  liftKnee: number;
  liftHike: number;
  liftTuck: number;
  swingRollK: number;
  stepLength: number;
  landDrop: number;
  footLevel: number;
  landPress: number;
  leanAngle: number;
  heelPitch: number;
  heelKp: number;
  heelKd: number;
  maxSteps: number;
}

export const DEFAULT_WALK_OPTIONS: WalkOptions = {
  prepareTime: 0.35,
  shiftTime: 0.8,
  swingTime: 1.0,
  reachTime: 0.65,
  acceptTime: 0.16,
  heelTime: 0.55,
  holdTime: 1.0,
  transferTime: 1.0,
  liftHip: 0.65,
  liftKnee: 0.75,
  liftHike: 0.20,
  liftTuck: 0.0,
  swingRollK: 1.5,
  stepLength: 0.24,
  landDrop: 0.025,
  footLevel: 1,
  landPress: 0.5,
  leanAngle: 0.12,
  heelPitch: 0.30,
  heelKp: 180,
  heelKd: 12,
  maxSteps: 1,
};

export interface WalkState {
  phase: WalkPhase;
  phaseLabel: string;
  active: boolean;
  walking: boolean;
  stanceSide: 'l' | 'r' | null;
  swingSide: 'l' | 'r' | null;
  phaseT: number;
  stepCount: number;
  heelU: number;
  reachU: number;
  swingU: number;
  hipFF: number;
  spineFF: number;
}

interface FootPoint { x: number; y: number; z: number }

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
  const v = Number(env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export class WalkServoCommand implements LowerBodyCommand {
  readonly id = 'walk' as const;
  readonly opt: WalkOptions;
  private readonly stand: StandServoCommand;
  private readonly qRef: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private readonly ff: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly poseWriter: WalkPoseWriter;
  private entryQ: Float64Array | null = null;
  private walking = false;
  private stableTime = 0;
  private originX = 0;
  private originZ = 0;
  private readonly fromPose: Float64Array;
  private readonly fromKp: Float64Array;
  private readonly fromKd: Float64Array;
  private readonly fromFF: Float64Array;
  private blendDuration = 0;
  private cycleMode = false;
  private phase: WalkPhase = 'idle';
  private stanceSide: 'l' | 'r' = 'r';
  private swingSide: 'l' | 'r' = 'l';
  private phaseT = 0;
  private t = 0;
  private elapsed = 0;
  private stepCount = 0;
  private swingU = 0;
  private reachU = 0;
  private heelU = 0;
  private shiftU = 0;
  private latCmd = 0;
  private comZ0: number | null = null;
  private stanceZ0: number | null = null;
  private prevFeetPos: { l: [number, number, number]; r: [number, number, number] } | null = null;
  private currentTrajectory: PhaseTrajectory | null = null;
  private committed: CommittedPlan | null = null;
  private lastHandoff: StageHandoff | null = null;
  private lastResidual: PredictionResidual | null = null;
  private settlingPhase = false;
  private lastSettlePhase: WalkPhase = 'idle';
  private balancePlan: BalancePlan | null = null;
  private gaitVars: PhaseGaitVars | null = null;
  private phaseBody: PhaseBodySolution | null = null;
  private swingReleasedLatch = false;
  private swingReleaseHold = false;
  private lastStage1Info: { activeL: boolean; activeR: boolean; contactOkL: boolean; contactOkR: boolean; loadFeasible: boolean; copResidual: number; copResidualX: number; copResidualZ: number } | null = null;
  private targetAbd = 0;
  private hipFF = 0;
  private spineFF = 0;
  private landHip = 0;
  private landKnee = 0;
  private landShin = 0;
  private stanceLandHip = 0;
  private stanceLandKnee = 0;
  private stanceLandShin = 0;
  private landSpacing: { step: number; width: number } | null = null;
  private landSettled = false;
  private landNominal: { x: number; y: number; z: number } | null = null;
  private landPrediction: Record<string, unknown> | null = null;
  private swingHip0Offset = 0;
  private lastTransferDecision: TransferDecision | null = null;
  private decisionLog = '';
  private readonly gaitClock = new GaitPhaseClock();
  private gaitContactSide: 'l' | 'r' = 'l';
  private footLog: Array<Record<string, unknown>> = [];
  private logKey = '';
  private footLogRef: Array<Record<string, unknown>> | null = null;
  private landTarget: FootPoint | null = null;
  private landActual: FootPoint | null = null;
  private landErr: FootPoint | null = null;
  private landStatus = 'idle';
  private transferStage: 'fwd' | 'lat' = 'fwd';
  private transferStartZ = 0;
  private transferElapsed = 0;

  constructor(private readonly n: number, opt: Partial<WalkOptions> = {}) {
    this.opt = { ...DEFAULT_WALK_OPTIONS, ...opt };
    this.stand = new StandServoCommand(n);
    this.qRef = new Float64Array(n);
    this.fromPose = new Float64Array(n);
    this.fromKp = new Float64Array(n);
    this.fromKd = new Float64Array(n);
    this.fromFF = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.poseWriter = new WalkPoseWriter(this.qRef, this.kp, this.kd);
    this.refreshLanding();
  }

  private refreshLanding(): void {
    const extra = num('SQC_WALK_LAND_REACH_EXTRA', 0.10);
    const extraNext = num('SQC_WALK_LAND_REACH_EXTRA_NEXT', 0);
    const dx = num('SQC_WALK_STEP_LEN', this.opt.stepLength) + (this.stepCount === 0 ? extra : extraNext);
    const ik = landingIK(dx, num('SQC_WALK_LAND_DROP', this.opt.landDrop));
    this.landHip = ik.hip;
    this.landKnee = ik.knee;
    this.landShin = ik.shin;
  }

  setCycleMode(on: boolean): void {
    this.cycleMode = on;
  }

  setWalking(on: boolean, stanceSide: 'l' | 'r' = 'r'): void {
    if (on) {
      this.resetInternal(true);
      delete (globalThis as { __SQC_WALK_RESULT?: unknown }).__SQC_WALK_RESULT;
      this.walking = true;
      this.phase = 'prepare';
      this.stanceSide = stanceSide === 'l' ? 'l' : 'r';
      this.swingSide = this.stanceSide === 'l' ? 'r' : 'l';
      this.refreshLanding();
    } else {
      this.walking = false;
      this.phase = 'idle';
      this.resetInternal(true);
    }
  }

  stop(): void {
    this.walking = false;
    this.phase = 'idle';
    this.resetInternal(true);
    this.entryQ = null;
  }

  private resetInternal(clearLog = false): void {
    this.phaseT = 0;
    this.t = 0;
    this.elapsed = 0;
    this.stepCount = 0;
    this.swingU = 0;
    this.reachU = 0;
    this.heelU = 0;
    this.shiftU = 0;
    this.latCmd = 0;
    this.comZ0 = null;
    this.stanceZ0 = null;
    this.prevFeetPos = null;
    this.currentTrajectory = null;
    this.committed = null;
    this.lastHandoff = null;
    this.lastResidual = null;
    this.settlingPhase = false;
    this.lastSettlePhase = 'idle';
    this.balancePlan = null;
    this.gaitVars = null;
    this.phaseBody = null;
    this.lastStage1Info = null;
    this.swingReleasedLatch = false;
    this.swingReleaseHold = false;
    this.targetAbd = 0;
    this.hipFF = 0;
    this.spineFF = 0;
    this.landTarget = null;
    this.landActual = null;
    this.landErr = null;
    this.landSpacing = null;
    this.landSettled = false;
    this.landNominal = null;
    this.landPrediction = null;
    this.landStatus = 'idle';
    this.stableTime = 0;
    this.blendDuration = 0;
    this.swingHip0Offset = 0;
    this.gaitClock.reset();
    this.lastTransferDecision = null;
    this.transferStage = 'fwd';
    this.transferStartZ = 0;
    this.transferElapsed = 0;
    this.logKey = '';
    this.entryQ = null;
    if (clearLog) {
      this.footLog = [];
      this.footLogRef = this.footLog;
      const g = globalThis as { __SQC_WALK_FOOT_LOG?: Array<Record<string, unknown>> };
      g.__SQC_WALK_FOOT_LOG = this.footLog;
    }
  }

  reset(): void {
    this.stand.reset();
    this.stop();
  }

  get isActive(): boolean {
    return this.walking && this.phase !== 'idle';
  }

  private currentPhaseLabel(): string {
    if (!this.walking || this.phase === 'idle') return 'idle';
    return `${this.stepCount === 0 ? 'warmup' : 'steady'}.${this.phase}`;
  }

  private predictionLead(): number {
    return Math.max(0, Math.min(0.2, Math.abs(num('SQC_WALK_PRED_LOOKAHEAD', 0.05))));
  }

  private sampleControlPrediction(): ReturnType<typeof sampleTrajectoryAt> {
    if (!this.currentTrajectory) return null;
    const elapsed = this.phaseT - (this.currentTrajectory.stampedAt ?? 0) + this.predictionLead();
    return sampleTrajectoryAt(this.currentTrajectory, elapsed);
  }

  state(): WalkState {
    return {
      phase: this.phase,
      phaseLabel: this.currentPhaseLabel(),
      active: this.walking && this.phase !== 'idle',
      walking: this.walking,
      stanceSide: this.stanceSide,
      swingSide: this.swingSide,
      phaseT: this.phaseT,
      stepCount: this.stepCount,
      heelU: this.heelU,
      reachU: this.reachU,
      swingU: this.swingU,
      hipFF: this.hipFF,
      spineFF: this.spineFF,
    };
  }

  private footInfo(st0: Stage0State | undefined, side: 'l' | 'r'): Record<string, unknown> | null {
    const f = st0?.feet[side === 'l' ? 0 : 1];
    if (!f) return null;
    return {
      x: +f.footX.toFixed(4), y: +f.footY.toFixed(4), z: +f.footZ.toFixed(4),
      contact: f.contact ? 1 : 0, flat: f.flat ? 1 : 0, state: f.state,
      grip: f.gripState, fz: +Number(f.fz || 0).toFixed(1),
    };
  }

  private captureTakeoff(st0: Stage0State | undefined, sIdx: number, wIdx: number): void {
    const sf = st0?.feet[sIdx];
    const wf = st0?.feet[wIdx];
    const stepLen = num('SQC_WALK_STEP_LEN', this.opt.stepLength);
    const swingKey = wIdx === 0 ? 'l' : 'r';
    const { widthTarget } = normalizeInitialSpacing(sf?.footZ ?? 0, wf?.footZ ?? 0, stepLen);
    const relLaneZ = (swingKey === 'l' ? 1 : -1) * widthTarget;
    this.landTarget = {
      x: (sf?.footX ?? 0) + stepLen,
      y: sf?.footY ?? wf?.footY ?? 0.068,
      z: num('SQC_WALK_LAND_TARGET_Z', (sf?.footZ ?? 0) + relLaneZ),
    };
    this.landNominal = { ...this.landTarget };
    this.landActual = null;
    this.landErr = null;
    this.landSpacing = null;
    this.landSettled = false;
    this.landPrediction = null;
    this.landStatus = 'pending';
  }

  private recordLanding(st0: Stage0State | undefined, wIdx: number, kind: 'contact' | 'settle' | 'timeout', sIdx?: number): void {
    if (!this.landTarget) return;
    if (kind === 'timeout') {
      if (this.landStatus === 'pending') this.landStatus = 'no-contact';
      return;
    }
    const wf = st0?.feet[wIdx];
    if (!wf) return;
    const actual = { x: wf.footX, y: wf.footY, z: wf.footZ };
    const err = {
      x: actual.x - this.landTarget.x,
      y: actual.y - this.landTarget.y,
      z: actual.z - this.landTarget.z,
    };
    const tx = Math.abs(num('SQC_WALK_LAND_TOL_X', 0.08));
    const ty = Math.abs(num('SQC_WALK_LAND_TOL_Y', 0.04));
    const tz = Math.abs(num('SQC_WALK_LAND_TOL_Z', 0.10));
    const sf = sIdx !== undefined && st0 ? st0.feet[sIdx] : undefined;
    let gapOk = true;
    if (sf && kind === 'settle') {
      const stepGap = wf.footX - sf.footX;
      const widthGap = Math.abs(wf.footZ - sf.footZ);
      this.landSpacing = { step: +stepGap.toFixed(4), width: +widthGap.toFixed(4) };
      const minStep = Math.abs(num('SQC_WALK_MIN_STEP_GAP', 0.11));
      const maxStep = Math.abs(num('SQC_WALK_MAX_STEP_GAP', 0.40));
      const minWidth = Math.abs(num('SQC_WALK_MIN_WIDTH_GAP', 0.22));
      const maxWidth = Math.abs(num('SQC_WALK_MAX_WIDTH_GAP', 0.50));
      gapOk = stepGap >= minStep && stepGap <= maxStep && widthGap >= minWidth && widthGap <= maxWidth;
    } else if (kind === 'contact') {
      this.landSpacing = null;
    }
    this.landActual = actual;
    this.landErr = err;
    this.landSettled = kind === 'settle';
    const spotOk = Math.abs(err.x) <= tx && Math.abs(err.y) <= ty && Math.abs(err.z) <= tz;
    this.landStatus = spotOk && gapOk ? 'landed' : 'wrong-spot';
  }

  private updatePhasePrediction(obs: WalkObservation, st0: Stage0State | undefined, sIdx: number, wIdx: number): void {
    if (!st0) return;
    if (this.currentTrajectory && this.currentTrajectory.phase === this.phase) {
      const sample = sampleTrajectoryAt(this.currentTrajectory, this.phaseT - (this.currentTrajectory.stampedAt ?? 0));
      if (sample) {
        this.lastResidual = computeResidual(
          obs,
          { comX: sample.comX, comZ: sample.comZ, dcmX: sample.dcmX, dcmZ: sample.dcmZ, loadShareSwing: sample.loadShareSwing },
          { obsX: obs.swingFoot.x, obsZ: obs.swingFoot.z, predX: this.landTarget?.x, predZ: this.landTarget?.z },
        );
      }
    }
    let traj: PhaseTrajectory | null = null;
    if ((this.phase === 'swing' || this.phase === 'reach') && this.landTarget && this.landNominal) {
      const swingKey = wIdx === 0 ? 'l' : 'r';
      traj = predictLandingTrajectory(obs, this.phase, {
        stanceX: st0.feet[sIdx]?.footX ?? 0,
        stanceZ: st0.feet[sIdx]?.footZ ?? 0,
        swingKey,
        phaseT: this.phaseT,
        reachU: this.reachU,
        nominalX: this.landNominal.x,
        nominalZ: this.landNominal.z,
        committed: this.committed,
      });
      if (traj.landingTarget) { this.landTarget.x = traj.landingTarget.x; this.landTarget.z = traj.landingTarget.z; }
      if (traj.landingPrediction) this.landPrediction = { ...traj.landingPrediction, y: this.landTarget.y };
    } else if (this.phase === 'transfer') {
      traj = predictTransferTrajectory(obs, 0.35);
    } else if (this.phase === 'hold') {
      traj = predictHoldTrajectory(obs);
    } else if (this.phase === 'accept') {
      traj = predictAcceptTrajectory(obs, Math.max(0.08, num('SQC_WALK_ACCEPT_T', this.opt.acceptTime)));
    } else if (this.phase === 'heelOff') {
      traj = predictHeelOffTrajectory(obs, Math.max(0.08, num('SQC_WALK_HEEL_T', this.opt.heelTime)));
    } else if (this.phase === 'prepare') {
      traj = predictPrepareTrajectory(obs, Math.max(0.08, num('SQC_WALK_PREPARE_T', this.opt.prepareTime)));
    } else if (this.phase === 'shift') {
      traj = predictShiftTrajectory(obs, Math.max(0.08, num('SQC_WALK_SHIFT_T', this.opt.shiftTime)));
    }
    if (traj) {
      traj.stampedAt = this.phaseT;
      this.currentTrajectory = traj;
    }
  }

  private updateFootState(w: World, st0: Stage0State | undefined): void {
    const g = globalThis as {
      __SQC_WALK_FEET?: unknown;
      __SQC_WALK_LANDING?: unknown;
      __SQC_WALK_FOOT_LOG?: Array<Record<string, unknown>>;
    };
    const l = this.footInfo(st0, 'l');
    const r = this.footInfo(st0, 'r');
    const spacingLimits = {
      minStep: Math.abs(num('SQC_WALK_MIN_STEP_GAP', 0.11)),
      maxStep: Math.abs(num('SQC_WALK_MAX_STEP_GAP', 0.40)),
      minWidth: Math.abs(num('SQC_WALK_MIN_WIDTH_GAP', 0.22)),
      maxWidth: Math.abs(num('SQC_WALK_MAX_WIDTH_GAP', 0.50)),
    };
    const landing = {
      status: this.landStatus,
      settled: this.landSettled,
      target: this.landTarget ? { ...this.landTarget } : null,
      actual: this.landActual ? { ...this.landActual } : null,
      err: this.landErr ? { ...this.landErr } : null,
      spacing: this.landSpacing ? { ...this.landSpacing } : null,
      spacingLimits,
      prediction: this.landPrediction ? { ...this.landPrediction } : null,
    };
    g.__SQC_WALK_FEET = {
      t: +w.clock.toFixed(3),
      phase: this.phase,
      stance: this.stanceSide,
      swing: this.swingSide,
      l,
      r,
      target: landing.target,
      actual: landing.actual,
      err: landing.err,
      spacing: landing.spacing,
      prediction: landing.prediction,
      landStatus: this.landStatus,
    };
    g.__SQC_WALK_LANDING = landing;
    const key = `${this.phase}|${this.stanceSide}|${this.swingSide}|${this.landStatus}`;
    if (key !== this.logKey || this.footLogRef !== this.footLog) {
      this.logKey = key;
      this.footLogRef = this.footLog;
      this.footLog.push({
        t: +w.clock.toFixed(3),
        phase: this.phase,
        stance: this.stanceSide,
        swing: this.swingSide,
        landStatus: this.landStatus,
        target: landing.target,
        actual: landing.actual,
        err: landing.err,
        spacing: landing.spacing,
        l,
        r,
      });
      if (this.footLog.length > 240) this.footLog.shift();
      g.__SQC_WALK_FOOT_LOG = this.footLog;
    }
  }

  // Finish all writers using the same observation. The next control tick is
  // the first to observe the new phase, leg roles and prediction window.
  private commitPhase(pd: WalkPhaseDecision, obs: WalkObservation, w: World, st0?: Stage0State): void {
    if (pd.transfer?.action === 'toLat') {
      this.transferStage = 'lat';
      this.phaseT = 0;
      this.currentTrajectory = null;
      return;
    }
    if (!pd.advance || !pd.next || pd.next === 'stand') return;
    const next = pd.next;
    if (this.currentTrajectory) {
      this.lastHandoff = {
        fromPhase: obs.phase, toPhase: next, event: this.decisionLog, tActual: this.t,
        actualEnd: {
          comX: obs.comX, comZ: obs.comZ, comVX: obs.comVX, comVZ: obs.comVZ,
          dcmX: obs.dcmX, dcmZ: obs.dcmZ,
          support: { minX: obs.supportMinX, maxX: obs.supportMaxX, minZ: obs.supportMinZ, maxZ: obs.supportMaxZ },
          loadShareSwing: obs.loadShareSwing, trunkRoll: obs.trunkRoll, trunkPitch: obs.trunkPitch,
          trunkLateral: obs.trunkLateral, trunkSagittal: obs.trunkSagittal,
          trunkAngVel: [obs.trunkAngVelX, obs.trunkAngVelY, obs.trunkAngVelZ],
          supportLateral: obs.supportLateral, supportSagittal: obs.supportSagittal,
          relativeLateral: obs.relativeLateral, relativeSagittal: obs.relativeSagittal,
          slipStance: obs.slipStance, slipSwing: obs.slipSwing,
          lastStage1: this.lastStage1Info ? { ...this.lastStage1Info } : null,
        },
        committed: this.currentTrajectory.committed, predictionError: this.lastResidual ?? undefined,
      };
      this.committed = this.currentTrajectory.committed;
    }
    this.currentTrajectory = null;
    this.lastResidual = null;
    this.fromPose.set(this.qRef);
    this.fromKp.set(this.kp);
    this.fromKd.set(this.kd);
    this.fromFF.set(this.ff);
    this.blendDuration = next === 'accept' ? 0.15 : next === 'transfer' || next === 'hold' ? 0.2 : 0.06;
    this.phase = next;
    this.phaseT = 0;
    this.stableTime = 0;
    if (next === 'swing') {
      this.swingReleasedLatch = true;
      this.swingReleaseHold = false;
      this.gaitClock.reset(0.12);
      this.gaitContactSide = this.stanceSide;
      this.swingU = this.reachU = this.heelU = 0;
      this.captureTakeoff(st0, this.stanceSide === 'l' ? 0 : 1, this.swingSide === 'l' ? 0 : 1);
    } else if (next === 'reach') {
      this.swingU = 1;
      this.reachU = 0;
    } else if (next === 'accept') {
      this.reachU = 1;
      this.gaitClock.reset(0);
      this.gaitContactSide = this.swingSide;
    } else if (next === 'transfer') {
      this.beginTransfer(w, st0);
    }
  }

  private blendEntry(dt: number): void {
    if (this.phaseT > this.blendDuration) return;
    const u = smooth((this.phaseT - dt) / this.blendDuration);
    const v = smooth((this.phaseT - dt) / Math.min(0.04, this.blendDuration));
    for (let i = 0; i < this.n; i++) {
      this.qRef[i] = this.fromPose[i] + u * (this.qRef[i] - this.fromPose[i]);
      if (Number.isFinite(this.fromKp[i])) this.kp[i] = this.fromKp[i] + u * (this.kp[i] - this.fromKp[i]);
      if (Number.isFinite(this.fromKd[i])) this.kd[i] = this.fromKd[i] + u * (this.kd[i] - this.fromKd[i]);
      this.ff[i] = this.fromFF[i] + v * (this.ff[i] - this.fromFF[i]);
    }
  }

  private beginTransfer(w: World, st0: Stage0State | undefined): void {
    this.stepCount += 1;
    const prevStance = this.stanceSide;
    this.stanceSide = this.swingSide;
    this.swingSide = prevStance;
    this.phase = 'transfer';
    this.phaseT = 0;
    this.transferStage = 'fwd';
    this.transferStartZ = st0?.comZ ?? 0;
    this.transferElapsed = 0;
    this.swingU = 0;
    this.reachU = 0;
    this.heelU = 0;
    this.stanceLandHip = this.landHip;
    this.stanceLandKnee = this.landKnee;
    this.stanceLandShin = this.landShin;
    this.refreshLanding();
    const nsIdx = this.stanceSide === 'l' ? 0 : 1;
    const nwIdx = this.swingSide === 'l' ? 0 : 1;
    const nsf = st0?.feet[nsIdx];
    this.stanceZ0 = nsf?.footZ ?? null;
    this.originX = 0.5 * ((nsf?.footX ?? 0) + (st0?.feet[nwIdx]?.footX ?? 0));
    this.originZ = 0.5 * ((nsf?.footZ ?? 0) + (st0?.feet[nwIdx]?.footZ ?? 0));
    this.comZ0 = this.originZ;
    if (nsf) {
      const hipDof = w.body.dofByName(`hip_${this.stanceSide}`, 0);
      const hipZ = hipDof >= 0 ? (w.body.dofs[hipDof]!.anchorWorld[2] ?? 0) : 0;
      this.targetAbd = Math.max(1, w.sk.massTotal * 9.81) * Math.abs(nsf.footZ - hipZ);
    }
    this.lastTransferDecision = null;
  }

  private delegateStand(ctx: LowerBodyContext): LowerBodyOutput {
    return this.stand.step(ctx);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const w = ctx.world;
    const body = w.body;
    const dt = Math.max(1e-5, ctx.dt);
    this.t += dt;
    this.phaseT += dt;
    if (!this.walking || this.phase === 'idle') return this.delegateStand(ctx);
    if (!this.entryQ) {
      this.entryQ = new Float64Array(this.n);
      for (let i = 0; i < this.n; i++) this.entryQ[i] = body.dofs[i]?.angle ?? 0;
      this.elapsed = 0;
      resetFrontalFF(w);
    }
    this.elapsed += dt;

    const stance = this.stanceSide;
    const swing = this.swingSide;
    const st0: Stage0State | undefined = ctx.stage0 ?? (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0;
    const sIdx = stance === 'l' ? 0 : 1;
    const wIdx = swing === 'l' ? 0 : 1;
    const stanceFoot = st0?.feet[sIdx];
    const swingFoot = st0?.feet[wIdx];
    const stanceContact = !!stanceFoot?.contact && stanceFoot?.state !== 'airborne';
    const swingContact = !!swingFoot?.contact && swingFoot?.state !== 'airborne';
    if (this.stanceZ0 === null && stanceFoot) {
      this.stanceZ0 = stanceFoot.footZ;
      this.comZ0 = st0?.comZ ?? 0;
      this.originX = st0?.comX ?? 0;
      this.originZ = this.comZ0;
      const hipDof = body.dofByName(`hip_${stance}`, 0);
      const hipZ = hipDof >= 0 ? (body.dofs[hipDof]!.anchorWorld[2] ?? 0) : 0;
      this.targetAbd = Math.max(1, w.sk.massTotal * 9.81) * Math.abs(stanceFoot.footZ - hipZ);
    }

    const maxStepsNow = Math.max(1, Math.round(num('SQC_WALK_MAX_STEPS', this.cycleMode ? 2 : this.opt.maxSteps)));
    const footObs = (f: typeof stanceFoot, side: 'l' | 'r') => {
      const x = f?.footX ?? 0, y = f?.footY ?? 0, z = f?.footZ ?? 0;
      const prev = this.prevFeetPos?.[side];
      const invDt = prev ? 1 / Math.max(1e-4, dt) : 0;
      const ff = f as (typeof f & { slipSpeed?: number; footTilt?: number; footRotationRate?: number; contactConfidence?: number; cwcMargin?: number; state?: string; gripState?: string });
      const contact = !!f?.contact && f?.state !== 'airborne';
      const fz = Number(f?.fz ?? 0);
      const grip = String(f?.gripState ?? '-');
      const slipSpeed = Number(ff?.slipSpeed ?? 0);
      const contactConfidence = Number(ff?.contactConfidence ?? 1);
      const cwcMargin = Number(ff?.cwcMargin ?? 0);
      const slip = grip === 'slipping' || grip === 'lost' || grip === 'rocking' || String(f?.state ?? '') === 'slipping' || slipSpeed > Math.abs(num('SQC_WALK_SLIP_SPEED', 0.10));
      const loadBearing = contact && fz > Math.max(1, 0.005 * 9.81 * 70);
      const trust = !contact || slip || !loadBearing ? 0.35 : Math.max(0.45, Math.min(1, contactConfidence));
      const rawMinX = Number((f as { supportMinX?: number } | undefined)?.supportMinX ?? x - 0.06);
      const rawMaxX = Number((f as { supportMaxX?: number } | undefined)?.supportMaxX ?? x + 0.06);
      const rawMinZ = Number((f as { supportMinZ?: number } | undefined)?.supportMinZ ?? z - 0.04);
      const rawMaxZ = Number((f as { supportMaxZ?: number } | undefined)?.supportMaxZ ?? z + 0.04);
      const cx = contact && f && (f as { copValid?: boolean }).copValid ? Number((f as { copX?: number }).copX ?? x) : x;
      const cz = contact && f && (f as { copValid?: boolean }).copValid ? Number((f as { copZ?: number }).copZ ?? z) : z;
      const supportMinX = cx + (rawMinX - cx) * trust;
      const supportMaxX = cx + (rawMaxX - cx) * trust;
      const supportMinZ = cz + (rawMinZ - cz) * trust;
      const supportMaxZ = cz + (rawMaxZ - cz) * trust;
      void cwcMargin;
      return {
        x, y, z,
        vx: prev ? (x - prev[0]) * invDt : 0,
        vy: prev ? (y - prev[1]) * invDt : 0,
        vz: prev ? (z - prev[2]) * invDt : 0,
        contact,
        flat: !!f?.flat,
        grip: String(grip),
        fz,
        copX: Number((f as { copX?: number } | undefined)?.copX ?? x),
        copZ: Number((f as { copZ?: number } | undefined)?.copZ ?? z),
        copValid: !!(f as { copValid?: boolean } | undefined)?.copValid,
        slipSpeed,
        footTilt: Number(ff?.footTilt ?? 0),
        rotationRate: Number(ff?.footRotationRate ?? 0),
        contactConfidence,
        cwcMargin,
        supportMinX, supportMaxX, supportMinZ, supportMaxZ,
      };
    };
    let trunkRoll = 0;
    let trunkPitch = 0;
    let trunkLateral = 0;
    let trunkSagittal = 0;
    let trunkAngVelX = 0, trunkAngVelY = 0, trunkAngVelZ = 0;
    const chestBiObs = body.indexByKey.get('spine4');
    if (chestBiObs !== undefined) {
      const cq = body.bodies[chestBiObs]!.rotation();
      const upx = 2 * (cq.x * cq.y - cq.w * cq.z);
      const upy = 1 - 2 * (cq.x * cq.x + cq.z * cq.z);
      const upz = 2 * (cq.w * cq.x + cq.y * cq.z);
      trunkSagittal = Math.atan2(upx, upy);
      trunkLateral = Math.atan2(upz, upy);
      trunkRoll = trunkLateral;
      trunkPitch = trunkSagittal;
      const av = body.bodies[chestBiObs]!.angvel();
      trunkAngVelX = av.x; trunkAngVelY = av.y; trunkAngVelZ = av.z;
    }
    const sn = st0?.supportNormal ?? [0, 1, 0];
    const supportSagittal = Math.atan2(sn[0], sn[1]);
    const supportLateral = Math.atan2(sn[2], sn[1]);
    const relativeSagittal = trunkSagittal - supportSagittal;
    const relativeLateral = trunkLateral - supportLateral;
    const obsStanceFoot = footObs(stanceFoot, stance);
    const obsSwingFoot = footObs(swingFoot, swing);
    const comY = st0?.comY ?? 0.9;
    const omega = Math.sqrt(9.81 / Math.max(0.3, comY));
    const dcmX = (st0?.comX ?? 0) + (st0?.comVX ?? 0) / omega;
    const dcmZ = (st0?.comZ ?? 0) + (st0?.comVZ ?? 0) / omega;
    const supportList = [stanceFoot, swingFoot].filter((f): f is NonNullable<typeof f> =>
      !!f && !!f.contact && f.state !== 'airborne');
    const sb = supportList.length > 0 ? supportList : (stanceFoot ? [stanceFoot] : []);
    const sbNum = (f: (typeof sb)[number], k: string, d: number): number => Number((f as unknown as Record<string, unknown>)[k] ?? d);
    const supMinX = sb.length > 0 ? Math.min(...sb.map((f) => sbNum(f, 'supportMinX', f.footX - 0.06))) : (stanceFoot?.footX ?? 0) - 0.06;
    const supMaxX = sb.length > 0 ? Math.max(...sb.map((f) => sbNum(f, 'supportMaxX', f.footX + 0.06))) : (stanceFoot?.footX ?? 0) + 0.06;
    const supMinZ = sb.length > 0 ? Math.min(...sb.map((f) => sbNum(f, 'supportMinZ', f.footZ - 0.04))) : (stanceFoot?.footZ ?? 0) - 0.04;
    const supMaxZ = sb.length > 0 ? Math.max(...sb.map((f) => sbNum(f, 'supportMaxZ', f.footZ + 0.04))) : (stanceFoot?.footZ ?? 0) + 0.04;
    const supportMarginX = Math.min(dcmX - supMinX, supMaxX - dcmX);
    const supportMarginZ = Math.min(dcmZ - supMinZ, supMaxZ - dcmZ);
    const trackSample = this.currentTrajectory && this.currentTrajectory.phase === this.phase
      ? this.sampleControlPrediction()
      : null;
    const obs: WalkObservation = {
      phase: this.phase as WalkObservation['phase'],
      stepKind: this.stepCount === 0 ? 'warmup' : 'steady',
      phaseT: this.phaseT,
      reachU: this.reachU,
      stepCount: this.stepCount,
      maxSteps: maxStepsNow,
      cycleMode: this.cycleMode,
      stanceSide: stance,
      swingSide: swing,
      comX: st0?.comX ?? 0,
      comZ: st0?.comZ ?? 0,
      comY,
      comVX: st0?.comVX ?? 0,
      comVZ: st0?.comVZ ?? 0,
      dcmX,
      dcmZ,
      supportMinX: supMinX,
      supportMaxX: supMaxX,
      supportMinZ: supMinZ,
      supportMaxZ: supMaxZ,
      supportMarginX,
      supportMarginZ,
      xcomInside: supportMarginX >= 0 && supportMarginZ >= 0,
      frameRollError: Number((st0 as { frameRollError?: number } | undefined)?.frameRollError ?? 0),
      stanceFoot: obsStanceFoot,
      swingFoot: obsSwingFoot,
      stanceZ0: this.stanceZ0 ?? stanceFoot?.footZ ?? 0,
      transferStage: this.transferStage,
      transferElapsed: this.transferElapsed,
      transferStartZ: this.transferStartZ,
      landFound: swingContact && !!swingFoot?.flat,
      landingX: this.landTarget?.x ?? swingFoot?.footX ?? 0,
      landingZ: this.landTarget?.z ?? swingFoot?.footZ ?? 0,
      originX: this.originX, originZ: this.originZ, stableTime: this.stableTime,
      loadShareSwing: Number(swingFoot?.fz ?? 0) / Math.max(1e-3, Number(stanceFoot?.fz ?? 0) + Number(swingFoot?.fz ?? 0)),
      trunkRoll,
      trunkPitch,
      trunkLateral,
      trunkSagittal,
      trunkAngVelX,
      trunkAngVelY,
      trunkAngVelZ,
      supportLateral,
      supportSagittal,
      relativeLateral,
      relativeSagittal,
      sensorHealth: Math.max(0, Math.min(1, obsStanceFoot.contactConfidence)),
      slipStance: String(stanceFoot?.gripState ?? '') === 'slipping' || String(stanceFoot?.gripState ?? '') === 'lost' || String(stanceFoot?.state ?? '') === 'slipping' || obsStanceFoot.slipSpeed > Math.abs(num('SQC_WALK_SLIP_SPEED', 0.10)),
      slipSwing: String(swingFoot?.gripState ?? '') === 'slipping' || String(swingFoot?.gripState ?? '') === 'lost' || String(swingFoot?.state ?? '') === 'slipping' || obsSwingFoot.slipSpeed > Math.abs(num('SQC_WALK_SLIP_SPEED', 0.10)),
      upperTrackX: trackSample?.upperX ?? (st0?.comX ?? 0),
      upperTrackZ: trackSample?.upperZ ?? (st0?.comZ ?? 0),
      upperLeanPredX: trackSample && Number.isFinite(trackSample.leanX) ? trackSample.leanX! : NaN,
      upperLeanPredZ: trackSample && Number.isFinite(trackSample.leanZ) ? trackSample.leanZ! : NaN,
    };
    this.prevFeetPos = {
      l: [body ? (st0?.feet[0]?.footX ?? 0) : 0, st0?.feet[0]?.footY ?? 0, st0?.feet[0]?.footZ ?? 0],
      r: [st0?.feet[1]?.footX ?? 0, st0?.feet[1]?.footY ?? 0, st0?.feet[1]?.footZ ?? 0],
    };
    const makeProfile = (kind: 'warmup' | 'steady') => ({
      prepareTime: Math.max(0.05, num('SQC_WALK_PREPARE_T', this.opt.prepareTime)),
      shiftTime: Math.max(0.05, num('SQC_WALK_SHIFT_T', this.opt.shiftTime)),
      shiftTol: Math.abs(num('SQC_WALK_SHIFT_TOL', 0.055)),
      shiftTimeout: 1.2,
      swingTime: Math.max(0.1, num(kind === 'warmup' ? 'SQC_WALK_SWING_T_WARMUP' : 'SQC_WALK_SWING_T_STEADY', num('SQC_WALK_SWING_T', this.opt.swingTime))),
      swingTimeout: 1.5,
      reachTime: Math.max(0.1, num(kind === 'warmup' ? 'SQC_WALK_REACH_T_WARMUP' : 'SQC_WALK_REACH_T_STEADY', num('SQC_WALK_REACH_T', this.opt.reachTime))),
      landGate: Math.abs(num('SQC_WALK_LAND_GATE', 0.55)),
      acceptTime: Math.max(0.05, num('SQC_WALK_ACCEPT_T', this.opt.acceptTime)),
      acceptLoadFrac: Math.max(0, num(kind === 'warmup' ? 'SQC_WALK_ACCEPT_LOAD_FRAC_WARMUP' : 'SQC_WALK_ACCEPT_LOAD_FRAC_STEADY', num('SQC_WALK_ACCEPT_LOAD_FRAC', kind === 'warmup' ? 0.12 : 0.50))),
      heelTime: Math.max(0.05, num('SQC_WALK_HEEL_T', this.opt.heelTime)),
      holdTime: Math.max(0.05, num(kind === 'warmup' ? 'SQC_WALK_HOLD_T_WARMUP' : 'SQC_WALK_HOLD_T_STEADY', num('SQC_WALK_HOLD_T', this.opt.holdTime))),
      endHoldTime: Math.max(0.05, num('SQC_WALK_END_HOLD_T', 0.2)),
      comTargetFrac: num(kind === 'warmup' ? 'SQC_WALK_COM_TARGET_FRAC' : 'SQC_WALK_STEADY_COM_TARGET_FRAC', num('SQC_WALK_COM_TARGET_FRAC', 0.9)),
      cycleComFrac: num(kind === 'warmup' ? 'SQC_WALK_CYCLE_COM_FRAC' : 'SQC_WALK_STEADY_CYCLE_COM_FRAC', num('SQC_WALK_CYCLE_COM_FRAC', 0.70)),
      hipFlex: kind === 'warmup'
        ? num('SQC_WALK_HIP_FLEX', this.opt.liftHip)
        : num('SQC_WALK_HIP_FLEX_NEXT', this.cycleMode ? 1.05 : num('SQC_WALK_HIP_FLEX', this.opt.liftHip)),
      kneeFlex: kind === 'warmup'
        ? num('SQC_WALK_KNEE_FLEX', this.opt.liftKnee)
        : num('SQC_WALK_KNEE_FLEX_NEXT', this.cycleMode ? 1.10 : num('SQC_WALK_KNEE_FLEX', this.opt.liftKnee)),
      hike: kind === 'warmup'
        ? num('SQC_WALK_HIKE_WARMUP', num('SQC_WALK_SWING_HIKE', this.opt.liftHike))
        : num('SQC_WALK_HIKE_STEADY', 0.32),
      swingTuck: num('SQC_WALK_SWING_TUCK', this.opt.liftTuck),
      hipDelay: num('SQC_WALK_SWING_HIP_DELAY', 0),
      kneeLead: num('SQC_WALK_SWING_KNEE_LEAD', 0.95),
      kneeBoost: num('SQC_WALK_LIFT_KNEE_BOOST', 0.2),
      stanceKneeFlex: num('SQC_WALK_STANCE_KNEE_FLEX', 0.22),
      stanceKneeExtra: num('SQC_WALK_STANCE_KNEE_REACH_EXTRA', 0.08),
      heelPitch: num('SQC_WALK_HEEL_PITCH', this.opt.heelPitch),
      heelKp: num('SQC_WALK_HEEL_KP', this.opt.heelKp),
      heelKd: num('SQC_WALK_HEEL_KD', this.opt.heelKd),
      leanForward: num('SQC_WALK_LEAN', this.opt.leanAngle),
      leanLateral: num('SQC_WALK_LEAN_Z', 0),
      leanFollowK: num('SQC_WALK_LEAN_FOLLOW_K', 2.0),
      leanMax: Math.abs(num('SQC_WALK_LEAN_MAX', 0.35)),
      hipShareBase: num('SQC_SLS_HIP_SHARE', 0.85),
      hipShareRollK: num('SQC_SLS_HIP_ROLL_K', 1.0),
      latKff: kind === 'warmup'
        ? num('SQC_WALK_LAT_KFF', 0.8)
        : num('SQC_WALK_STEADY_LAT_KFF', num('SQC_WALK_LAT_KFF', 0.8)),
      latKp: kind === 'warmup'
        ? num('SQC_WALK_LAT_KP', this.cycleMode ? 1.0 : 0.5)
        : num('SQC_WALK_STEADY_LAT_KP', num('SQC_WALK_LAT_KP', this.cycleMode ? 1.0 : 0.5)),
      latKd: kind === 'warmup'
        ? num('SQC_WALK_LAT_KD', this.cycleMode ? 0.8 : 0.5)
        : num('SQC_WALK_STEADY_LAT_KD', num('SQC_WALK_LAT_KD', this.cycleMode ? 0.8 : 0.5)),
      swingPlaceK: num(kind === 'warmup' ? 'SQC_WALK_SWING_PLACE_K_WARMUP' : 'SQC_WALK_SWING_PLACE_K_STEADY', num('SQC_WALK_SWING_PLACE_K', 0.7)),
      swingPlaceMax: Math.abs(num('SQC_WALK_SWING_PLACE_MAX', 0.65)),
    });
    const tFNow = Math.max(0.1, num('SQC_WALK_TRANSFER_FWD_T', 0.9));
    const tLNow = Math.max(0.1, num('SQC_WALK_TRANSFER_T', this.opt.transferTime));
    const decisionCfg: WalkDecisionConfig = {
      requireLat: num('SQC_WALK_TRANSFER_REQUIRE_LAT', 1) !== 0,
      profiles: { warmup: makeProfile('warmup'), steady: makeProfile('steady') },
      transfer: {
        fwdRatio: num('SQC_WALK_TRANSFER_FWD_RATIO', 0.9),
        fwdTol: Math.abs(num('SQC_WALK_TRANSFER_FWD_TOL', 0.015)),
        fwdT: tFNow,
        fwdMinT: Math.max(0.05, num('SQC_WALK_TRANSFER_FWD_MIN_T', 0.15)),
        fwdTimeout: Math.abs(num('SQC_WALK_TRANSFER_FWD_TIMEOUT', 0.9)),
        latTol: Math.abs(num('SQC_WALK_TRANSFER_TOL_Z', 0.03)),
        vzTol: Math.abs(num('SQC_WALK_TRANSFER_VZ_TOL', 0.15)),
        vxTol: Math.abs(num('SQC_WALK_TRANSFER_VX_TOL', 0.25)),
        fwdHoldRatio: num('SQC_WALK_TRANSFER_FWD_HOLD', 0.85),
        latT: tLNow,
        latTimeout: Math.abs(num('SQC_WALK_TRANSFER_TIMEOUT', 0.8)),
        hardTimeout: Math.abs(num('SQC_WALK_TRANSFER_HARD_TIMEOUT', 4.0)),
        cycleComFrac: num('SQC_WALK_CYCLE_COM_FRAC', 0.70),
        comTargetFrac: num('SQC_WALK_COM_TARGET_FRAC', 0.9),
        xcomMargin: num('SQC_WALK_TRANSFER_XCOM_MARGIN', -1),
        supportMarginX: Math.abs(num('SQC_WALK_TRANSFER_MARGIN_X', 0.02)),
        supportMarginZ: Math.abs(num('SQC_WALK_TRANSFER_MARGIN_Z', 0.012)),
        dcmGainX: num('SQC_WALK_TRANSFER_DCM_GAIN_X', 0.0),
        dcmGainZ: num('SQC_WALK_TRANSFER_DCM_GAIN_Z', 0.0),
        copKX: num('SQC_WALK_TRANSFER_COP_KX', 0.7),
        copKZ: num('SQC_WALK_TRANSFER_COP_KZ', 0.0),
      },
    };
    const profile = decisionCfg.profiles[obs.stepKind];
    // The clock drives interpolation only. It cannot authorize a transition.
    if (this.phase === 'shift') this.shiftU = smooth(this.phaseT / profile.shiftTime);
    if (this.phase === 'swing') {
      this.swingU = smooth(this.phaseT / profile.swingTime);
      this.gaitClock.reset(0.12 + 0.25 * clamp(this.phaseT / profile.swingTime, 0, 1));
    } else if (this.phase === 'reach') {
      obs.reachU = this.reachU = smooth(this.phaseT / profile.reachTime);
      this.gaitClock.reset(0.37 + 0.13 * clamp(this.phaseT / profile.reachTime, 0, 1));
    } else if (this.phase === 'accept') {
      this.gaitClock.reset(0.04 * clamp(this.phaseT / profile.acceptTime, 0, 1));
    } else if (this.phase === 'heelOff') {
      this.heelU = smooth(this.phaseT / profile.heelTime);
      this.gaitClock.reset(0.04 + 0.04 * clamp(this.phaseT / profile.heelTime, 0, 1));
    } else if (this.phase === 'transfer') {
      this.transferElapsed += dt;
      this.gaitClock.reset(0.08 + 0.04 * clamp(this.transferElapsed / (tFNow + tLNow), 0, 1));
    }
    const pd = decideWalkPhase(obs, decisionCfg);
    if (this.lastSettlePhase !== this.phase) {
      this.lastSettlePhase = this.phase;
    }
    this.settlingPhase = false;
    if (pd.transfer) this.lastTransferDecision = pd.transfer;
    const tgtNum = (k: string, d: number): number => {
      const v = Number(pd.targets[k]);
      return Number.isFinite(v) ? v : d;
    };
    this.updatePhasePrediction(obs, st0, sIdx, wIdx);
    const balanceSample = this.currentTrajectory && this.currentTrajectory.phase === this.phase
      ? this.sampleControlPrediction()
      : null;
    const balancePlan = buildBalancePlan(obs, pd.targets, balanceSample, this.lastResidual, this.phase, this.settlingPhase);
    this.balancePlan = balancePlan;
    this.gaitVars = buildPhaseGaitVars(obs, this.phase as WalkObservation['phase'], balanceSample, this.landTarget, this.committed);
    const hipWorldIdx = body.dofByName(`hip_${swing}`, 0);
    const hipWorldX = hipWorldIdx >= 0 ? (body.dofs[hipWorldIdx]!.anchorWorld[0] ?? NaN) : NaN;
    const hipWorldY = hipWorldIdx >= 0 ? (body.dofs[hipWorldIdx]!.anchorWorld[1] ?? NaN) : NaN;
    this.phaseBody = solvePhaseBody(obs, this.gaitVars, this.phase as WalkObservation['phase'], hipWorldX, hipWorldY);

    const rightingOn = num('SQC_WALK_RIGHTING', 1) !== 0;
    const s2 = buildStandStage2(
      w, this.entryQ, this.elapsed, dt, ctx.upperOnly === true,
      rightingOn ? undefined : 0.45,
      { skipHip: num('SQC_WALK_RIGHT_SKIP_HIP', 0) !== 0, skipSym: num('SQC_WALK_RIGHT_SKIP_SYM', 0) !== 0 },
    );
    this.qRef.set(s2.qRef);
    this.kp.set(s2.kp);
    this.kd.set(s2.kd);
    const spineBaselineRef = ['spine1', 'spine2', 'spine3'].map((nm) => ({
      sagittal: +(this.qRef[body.dofByName(nm, 2)] ?? NaN).toFixed(3),
      lateral: +(this.qRef[body.dofByName(nm, 0)] ?? NaN).toFixed(3),
    }));
    this.poseWriter.begin();
    this.tauGravity.fill(0);

    let support: LowerBodyOutput['support'] = 'none';
    let stage1Tau: Float64Array | null = null;
    let stage1Upper = false;
    let finalFrontal: FrontalFFOutput | null = null;
    let stage1Dbg: Record<string, unknown> | null = null;
    let finalFfStance: 'l' | 'r' = stance;
    let copRef: LowerBodyOutput['copRef'];
    const afterLanding = this.phase === 'accept' || this.phase === 'heelOff' || this.phase === 'hold';
    const inTransfer = this.phase === 'transfer';
    const inDouble = afterLanding || inTransfer;
    const swingRel = resolveSwingRelease({
      phase: this.phase as WalkObservation['phase'],
      phaseT: this.phaseT, swingU: this.swingU, loadShareSwing: obs.loadShareSwing,
      latch: this.swingReleasedLatch,
      lowLoad: Math.abs(num('SQC_WALK_SWING_RELEASE_LOAD', 0.15)),
      highLoad: Math.abs(num('SQC_WALK_SWING_REENGAGE_LOAD', 0.40)),
      graceT: Math.abs(num('SQC_WALK_SWING_LOAD_GRACE', 0.15)),
    });
    this.swingReleasedLatch = swingRel.latch;
    this.swingReleaseHold = swingRel.releaseHold;
    const swingReleased = swingRel.released;
    if (st0) {
      let copX: number | undefined;
      let copZ: number | undefined;
      if (inTransfer) {
        copX = this.lastTransferDecision?.copX;
        copZ = this.lastTransferDecision?.copZ;
      } else if (this.phase === 'prepare') {
        const apaBack = Math.abs(num('SQC_WALK_APA_BACK', 0.03));
        if (apaBack > 0) {
          const prepT = Math.max(0.05, num('SQC_WALK_PREPARE_T', this.opt.prepareTime));
          copX = st0.comX - apaBack * smooth(clamp(this.phaseT / prepT, 0, 1));
        }
      } else if (obs.stepKind === 'steady' && this.phase !== 'transfer' && (this.phase === 'accept' || this.phase === 'heelOff' || this.phase === 'hold' || this.settlingPhase)) {
        copX = balancePlan.copX;
        copZ = balancePlan.copZ;
      }
      const s1 = solveWalkStage1(w, st0, dt, {
        releaseSwing: swingReleased ? swing : null,
        stanceSide: stance,
        copX,
        copZ,
      });
      stage1Tau = s1.tau;
      this.lastStage1Info = {
        activeL: s1.activeL, activeR: s1.activeR,
        contactOkL: s1.contactOkL, contactOkR: s1.contactOkR,
        loadFeasible: s1.loadFeasible,
        copResidual: s1.copResidual, copResidualX: s1.copResidualX, copResidualZ: s1.copResidualZ,
      };
      stage1Upper = ctx.upperOnly === true;
      support = s1.support;
      copRef = { x: s1.copX, z: s1.copZ };
      stage1Dbg = {
        requestedCopX: +s1.requestedCopX.toFixed(3), requestedCopZ: +s1.requestedCopZ.toFixed(3),
        copX: +s1.copX.toFixed(3), copZ: +s1.copZ.toFixed(3),
        copResidualX: +s1.copResidualX.toFixed(3), copResidualZ: +s1.copResidualZ.toFixed(3),
        fzL: +s1.fzL.toFixed(1), fzR: +s1.fzR.toFixed(1), frontShare: s1.frontShare !== undefined ? +s1.frontShare.toFixed(3) : null,
        contactOkL: s1.contactOkL, contactOkR: s1.contactOkR, loadFeasible: s1.loadFeasible, reason: s1.reason,
      };
    } else {
      body.gravityComp(this.tauGravity, -9.81);
    }

    const maxStepsTotal = Math.max(1, Math.round(num('SQC_WALK_MAX_STEPS', this.cycleMode ? 2 : this.opt.maxSteps)));
    const hasMoreSteps = this.stepCount + 1 < maxStepsTotal;
    const terminalHold = afterLanding && !hasMoreSteps;
    const oldStanceTargetZ = tgtNum('targetZ', this.originZ + ((this.stanceZ0 ?? stanceFoot?.footZ ?? this.originZ) - this.originZ) * 0.8);
    let lateralTargetZ = oldStanceTargetZ;
    if ((terminalHold || this.settlingPhase) && st0) {
      lateralTargetZ = 0.5 * (st0.feet[0].footZ + st0.feet[1].footZ);
    }
    if (this.phase === 'transfer') {
      const tL = Math.max(0.1, num('SQC_WALK_TRANSFER_T', this.opt.transferTime));
      if (this.transferStage === 'fwd') lateralTargetZ = this.transferStartZ;
      else {
        const b = smooth(clamp(this.phaseT / tL, 0, 1));
        lateralTargetZ = this.transferStartZ + (tgtNum('targetZ', lateralTargetZ) - this.transferStartZ) * b;
      }
    }
    if (this.phase !== 'prepare') {
      const shiftDist = lateralTargetZ - (this.comZ0 ?? st0?.comZ ?? 0);
      const errZ = lateralTargetZ - (st0?.comZ ?? 0);
      const maxLat = Math.abs(num('SQC_WALK_LAT_MAX', 0.30));
      const useBalancedHip = obs.stepKind === 'steady' && this.balancePlan
        && (this.settlingPhase || this.phase === 'accept' || this.phase === 'heelOff' || this.phase === 'hold');
      const desired = useBalancedHip
        ? clamp(this.balancePlan!.hipLatDelta, -maxLat, maxLat)
        : clamp(
          tgtNum('latKff', 0.8) * shiftDist
          + tgtNum('latKp', this.cycleMode ? 1.0 : 0.5) * errZ
          - tgtNum('latKd', this.cycleMode ? 0.8 : 0.5) * (st0?.comVZ ?? 0),
          -maxLat, maxLat,
        );
      const aLat = 1 - Math.exp(-dt / Math.max(0.02, Math.abs(num('SQC_WALK_LAT_LP', 0.10))));
      this.latCmd += (desired - this.latCmd) * aLat;
    } else {
      this.latCmd = 0;
    }
    const latScale = (this.phase === 'transfer' && num('SQC_WALK_TRANSFER_COP_KZ', 0) > 0) ? Math.abs(num('SQC_WALK_TRANSFER_HIP0_SCALE', 1)) : 1;
    const latDelta = this.latCmd * latScale;

    const dir = stance === 'l' ? 1 : -1;
    const liftHike = Math.abs(tgtNum('liftHike', this.opt.liftHike));
    const swingTuck = tgtNum('swingTuck', this.opt.liftTuck);
    const swingRollK = num('SQC_WALK_SWING_ROLL_K', stance === 'l'
      ? num('SQC_WALK_ROLLK_L', this.opt.swingRollK)
      : num('SQC_WALK_ROLLK_R', this.opt.swingRollK));
    const hikeU = (this.phase === 'swing') ? this.swingU : (this.phase === 'reach' ? 1 : 0);
    const chestBi = body.indexByKey.get('spine4');
    let chestRoll = 0;
    if (chestBi !== undefined) {
      const cq = body.bodies[chestBi]!.rotation();
      const cvy = 1 - 2 * (cq.x * cq.x + cq.z * cq.z);
      const cvz = 2 * (cq.y * cq.z + cq.w * cq.x);
      chestRoll = Math.atan2(cvz, cvy);
    }
    for (const side of ['l', 'r'] as const) {
      const i = body.dofByName(`hip_${side}`, 0);
      if (i < 0 || !(this.kp[i]! > 0)) continue;
      const isSwingLeg = side === swing;
      const base0 = baseAngFor('stand', `hip_${side}`, 0) ?? 0;
      let hip0Val = this.qRef[i]!;
      if (isSwingLeg && !inDouble) {
        const swingAdd = (-dir * swingTuck + dir * liftHike) * hikeU;
        const rollAdd = (this.phase === 'swing' || this.phase === 'reach') ? -swingRollK * chestRoll : 0;
        let placeZ = 0;
        const kPlace = Math.max(0, tgtNum('swingPlaceK', 0));
        if (kPlace > 0 && this.landTarget && swingFoot) {
          const ez = this.landTarget.z - swingFoot.footZ;
          const capZ = Math.abs(tgtNum('swingPlaceMax', 0.30));
          placeZ = clamp(-kPlace * ez / 0.7, -capZ, capZ);
        }
        hip0Val = base0 + swingAdd + rollAdd + placeZ;
        this.swingHip0Offset = hip0Val - base0;
      } else {
        const holdOffset = isSwingLeg && afterLanding ? this.swingHip0Offset : 0;
        hip0Val = hip0Val + latDelta + holdOffset;
      }
      const hip0Max = isSwingLeg && !inDouble && (this.phase === 'swing' || this.phase === 'reach')
        ? Math.abs(num('SQC_WALK_SWING_HIP0_MAX', 0.45))
        : Math.abs(num('SQC_WALK_HIP0_MAX', 0.45));
      this.poseWriter.writeAbs(i, clamp(hip0Val, base0 - hip0Max, base0 + hip0Max), `hip0:${side}`);
    }

    const setJ = (name: string, ax: number, add: number, owner: string, kp?: number, kd?: number): void => {
      const i = body.dofByName(name, ax);
      if (i < 0) return;
      this.poseWriter.addAngle(i, add, owner, kp, kd);
    };
    const setAbs = (name: string, ax: number, value: number, owner: string, kp?: number, kd?: number): void => {
      const i = body.dofByName(name, ax);
      if (i < 0) return;
      this.poseWriter.writeAbs(i, value, owner, kp, kd);
    };

    const liftHip = tgtNum('liftHip', this.opt.liftHip);
    const liftKnee = tgtNum('liftKnee', this.opt.liftKnee);
    const footLevel = num('SQC_WALK_FOOT_LEVEL', this.opt.footLevel);
    const heelPitch = tgtNum('heelPitch', this.opt.heelPitch);
    const heelKp = tgtNum('heelKp', this.opt.heelKp);
    const heelKd = tgtNum('heelKd', this.opt.heelKd);

    const applyLegPose = (side: 'l' | 'r', hipAdd: number, kneeAdd: number, footFlat: number, driveFootPdf: boolean): void => {
      const footAdd = footLevel >= 0 ? footFlat * footLevel : 0;
      const hipBase = baseAngFor('stand', `hip_${side}`, 2) ?? 0;
      const kneeBase = baseAngFor('stand', `knee_${side}`, 2) ?? 0;
      const footBase = baseAngFor('stand', `foot_${side}`, 2) ?? 0;
      const owner = `leg:${side}`;
      setAbs(`hip_${side}`, 2, hipBase + hipAdd, owner);
      setAbs(`knee_${side}`, 2, kneeBase + kneeAdd, owner);
      if (!driveFootPdf) setAbs(`foot_${side}`, 2, footBase + footAdd, owner);
      else setAbs(`foot_${side}`, 2, footBase + footAdd, owner, 80, 8);
    };

    if (this.phase === 'swing' || this.phase === 'reach' || afterLanding) {
      let landHip = this.landHip;
      let landKnee = this.landKnee;
      let landShin = this.landShin;
      if (this.stepCount > 0 && this.landTarget && this.phase === 'reach') {
        const hipDof = body.dofByName(`hip_${swing}`, 0);
        const hipX = hipDof >= 0 ? (body.dofs[hipDof]!.anchorWorld[0] ?? NaN) : NaN;
        if (Number.isFinite(hipX)) {
          const ik = landingIK(clamp(this.landTarget.x - hipX, 0.02, 0.35), num('SQC_WALK_LAND_DROP', this.opt.landDrop));
          landHip = ik.hip; landKnee = ik.knee; landShin = ik.shin;
        }
      }
      const poseInput = {
        swingU: this.swingU,
        reachU: this.reachU,
        liftHip,
        liftKnee,
        hipDelay: tgtNum('hipDelay', 0),
        kneeLead: tgtNum('kneeLead', 0.95),
        kneeBoost: tgtNum('kneeBoost', 0.2),
        boostSpan: num('SQC_WALK_LIFT_KNEE_SPAN', 0.6),
        landHip,
        landKnee,
        landShin,
        stanceFootY: stanceFoot?.footY,
        swingFootY: swingFoot?.footY,
        swingContact,
        landPress: num('SQC_WALK_LAND_PRESS', this.opt.landPress),
        footLevel,
      };
      let pose = this.phase === 'swing' ? planSwingPhasePose(poseInput)
        : this.phase === 'reach' ? planReachPhasePose(poseInput)
          : this.phase === 'accept' ? planAcceptPhasePose(poseInput)
            : this.phase === 'heelOff' ? planHeelOffPhasePose(poseInput)
              : planHoldPhasePose(poseInput);
      if (this.stepCount > 0 && (this.phase === 'swing' || this.phase === 'reach') && this.currentTrajectory) {
        const trajSample = this.sampleControlPrediction();
        const footSampleX = this.gaitVars?.phase === this.phase ? this.gaitVars.footX : trajSample?.swingX;
        const footSampleY = this.gaitVars?.phase === this.phase ? this.gaitVars.footY : trajSample?.swingY;
        if (Number.isFinite(footSampleX) && Number.isFinite(footSampleY)) {
          const hipIdx = body.dofByName(`hip_${swing}`, 0);
          const hipX = hipIdx >= 0 ? (body.dofs[hipIdx]!.anchorWorld[0] ?? NaN) : NaN;
          const hipY = hipIdx >= 0 ? (body.dofs[hipIdx]!.anchorWorld[1] ?? NaN) : NaN;
          if (Number.isFinite(hipX) && Number.isFinite(hipY)) {
            const ik = swingLegIK(footSampleX! - hipX, hipY - footSampleY!);
            pose = { hipAdd: ik.hip, kneeAdd: ik.knee, footFlat: -(ik.hip + ik.knee) };
          }
        }
      }
      if (this.phase === 'reach' && this.landTarget && swingFoot && !swingContact) {
        const kx = Math.max(0, num('SQC_WALK_REACH_X_K', 1.8));
        if (kx > 0) {
          const ex = clamp(this.landTarget.x - swingFoot.footX, -0.15, 0.15);
          const capX = Math.abs(num('SQC_WALK_REACH_X_MAX', 0.22));
          const corr = clamp(kx * ex, -capX, capX);
          pose = { ...pose, hipAdd: pose.hipAdd + corr };
        }
      }
      if (this.stepCount > 0 && this.phase === 'reach') {
        const maxFlex = this.gaitVars?.phase === this.phase ? this.gaitVars.kneeFlexContactMax : Math.abs(num('SQC_WALK_TERMINAL_KNEE_FLEX', 0.28));
        if (maxFlex > 0) pose = validateTerminalKneeExtension(pose.hipAdd, pose.kneeAdd, maxFlex);
      }
      applyLegPose(swing, pose.hipAdd, pose.kneeAdd, pose.footFlat, true);
      if (!afterLanding && num('SQC_WALK_STANCE_KNEE', 1) !== 0) {
        const bendBase = Math.max(0, tgtNum('stanceKneeFlex', 0.22));
        const bendExtra = Math.max(0, tgtNum('stanceKneeExtra', 0.08));
        let kf = 0;
        if (this.phase === 'swing') {
          const ramp = Math.max(0.05, num('SQC_WALK_STANCE_KNEE_RAMP', 0.35));
          kf = bendBase * smooth(clamp(this.swingU / ramp, 0, 1));
        } else {
          kf = bendBase + bendExtra * smooth(this.reachU);
        }
        kf = clamp(kf, 0, 1.0);
        setJ(`knee_${stance}`, 2, -kf, `stanceKnee:${stance}`);
      }
    } else if (inTransfer) {
      const tF = Math.max(0.1, num('SQC_WALK_TRANSFER_FWD_T', 0.9));
      const tL = Math.max(0.1, num('SQC_WALK_TRANSFER_T', this.opt.transferTime));
      const uT = smooth(this.transferElapsed / (tF + tL));
      applyLegPose(stance, this.stanceLandHip * (1 - uT), this.stanceLandKnee * (1 - uT), -this.stanceLandShin * (1 - uT), false);
    }

    if (afterLanding) {
      const hu = terminalHold ? 0 : (this.phase === 'heelOff' ? this.heelU : (this.phase === 'hold' ? 1 : 0));
      const heelAdd = heelPitch * hu;
      setJ(`foot_${stance}`, 2, heelAdd, `heel:${stance}`, heelKp, heelKd);
    }

    const terminalUpperHandback = terminalHold;
    const trunkSel = resolveTrunkCommand({
      phase: this.phase as WalkObservation['phase'],
      stepKind: obs.stepKind,
      settlingPhase: this.settlingPhase,
      terminalHold,
      slipStance: obs.slipStance,
      slipSwing: obs.slipSwing,
      balanceLean: this.balancePlan ? { sagittal: this.balancePlan.trunkLeanX, lateral: this.balancePlan.trunkLeanZ } : null,
      decisionLean: { sagittal: tgtNum('leanForward', this.opt.leanAngle), lateral: tgtNum('leanLateral', 0) },
      previousStage1: this.lastStage1Info,
      copLimit: Math.abs(num('SQC_WALK_TRUNK_COP_LIMIT', 0.035)),
      faultScale: clamp(Math.abs(num('SQC_WALK_TRUNK_FAULT_SCALE', 0.6)), 0, 1),
    });
    const slipGuard = trunkSel.slipGuard;
    const plannedLeanF = trunkSel.plannedSagittal;
    const plannedLeanL = trunkSel.plannedLateral;
    const trunkSource = trunkSel.source;
    const leanAngle = trunkSel.selectedSagittal;
    const leanLateral = trunkSel.selectedLateral;
    const trunkSupportFault = trunkSel.supportFault;
    const trunkSupportScale = trunkSel.supportScale;
    const trunkContactFault = trunkSel.supportFaultReason === 'contact';
    const trunkCopLimit = Math.abs(num('SQC_WALK_TRUNK_COP_LIMIT', 0.035));
    const prevS1 = this.lastStage1Info;
    const wts: Array<[string, number]> = [['spine1', 0.4], ['spine2', 0.35], ['spine3', 0.25]];
    const steadyUpperLean = obs.stepKind === 'steady' && (this.phase === 'swing' || this.phase === 'reach');
    if (leanAngle !== 0) {
      const steadyUpper = steadyUpperLean;
      const leanU = steadyUpper ? Math.max(0.75, smooth(clamp(this.swingU / 0.35, 0, 1)))
        : this.phase === 'shift' || this.phase === 'prepare' ? 0
          : this.phase === 'swing' ? 0.35 * this.swingU
            : this.phase === 'reach' ? 0.35 + 0.65 * this.reachU : 1;
      const leanKp = num('SQC_WALK_LEAN_SPINE_KP', 120);
      const leanKd = num('SQC_WALK_LEAN_SPINE_KD', 20);
      for (const [nm, wt] of wts) {
        const i = body.dofByName(nm, 2);
        if (i >= 0) {
          const useGain = steadyUpper && leanKp > 0;
          this.poseWriter.addAngle(i, -leanAngle * wt * leanU, `lean:${nm}`, useGain ? leanKp : undefined, useGain ? leanKd : undefined);
        }
      }
    }
    if (leanLateral !== 0 && this.phase !== 'prepare') {
      const leanZU = this.phase === 'shift' ? this.shiftU
        : this.phase === 'swing' ? smooth(clamp(this.swingU, 0, 1))
          : this.phase === 'reach' ? 1
            : this.phase === 'transfer'
              ? smooth(clamp(this.phaseT / Math.max(0.2, num('SQC_WALK_TRANSFER_T', this.opt.transferTime)), 0, 1))
              : 1;
      const supportSide = (afterLanding ? swing : stance) === 'l' ? 1 : -1;
      const leanKpL = num('SQC_WALK_LEAN_SPINE_KP_LAT', 180);
      const leanKdL = num('SQC_WALK_LEAN_SPINE_KD_LAT', 28);
      for (const [nm, wt] of wts) {
        const i = body.dofByName(nm, 0);
        if (i >= 0) {
          const useGain = steadyUpperLean && leanKpL > 0;
          this.poseWriter.addAngle(i, supportSide * leanLateral * wt * leanZU, `lean:${nm}`, useGain ? leanKpL : undefined, useGain ? leanKdL : undefined);
        }
      }
    }

    const preload = !stanceContact ? 0
      : this.phase === 'prepare' ? 0
        : this.phase === 'shift' ? this.shiftU : 1;
    const live = stanceContact && (
      (this.phase === 'swing' && this.swingU > 0.4)
      || (this.phase === 'reach' && !swingContact)
      || (obs.stepKind === 'steady' && (this.phase === 'swing' || this.phase === 'reach'))
      || inDouble);
    if (st0 && (this.phase !== 'prepare' || this.latCmd !== 0)) {
      const ffStance: 'l' | 'r' = afterLanding ? swing : stance;
      const ffFoot = st0.feet[ffStance === 'l' ? 0 : 1];
      const ffContact = !!ffFoot?.contact && ffFoot?.state !== 'airborne';
      const f = computeFrontalFF({
        world: w, dt, stage0: st0, stance: ffStance,
        preload: ffContact ? preload : 0,
        live: live && ffContact,
        targetAbd: this.targetAbd,
        hipShareOverride: Number.isFinite(Number(pd.targets.hipShare)) ? Number(pd.targets.hipShare) : undefined,
      });
      this.spineFF = f.spineFF;
      this.hipFF = f.hipFF;
      finalFrontal = f;
      finalFfStance = ffStance;
    } else {
      this.hipFF = 0;
      this.spineFF = 0;
        finalFrontal = null;
    }

    this.ff.fill(0);
    if (stage1Tau) this.ff.set(stage1Tau);
    if (stage1Upper) {
      for (let i = 0; i < this.n; i++) {
        const d = body.dofs[i]!;
        if (/^(spine|neck)_/.test(d.name)) this.ff[i] = 0;
      }
    }
    let trunkFrontalSpineFF = 0;
    let hipTrim = 0;
    if (st0 && obs.stepKind === 'steady' && (this.phase === 'swing' || this.phase === 'reach') && stanceContact) {
      const targetZ = obs.stanceFoot.z * num('SQC_WALK_STANCE_COM_FRAC', 0.9);
      const cap = Math.abs(num('SQC_WALK_LAT_TRIM_CAP', 40));
      hipTrim = clamp(
        -num('SQC_WALK_LAT_TRIM_KP', 20) * (obs.comZ - targetZ)
        - num('SQC_WALK_LAT_TRIM_KD', 4) * obs.comVZ,
        -cap, cap,
      );
    }
    if (finalFrontal) {
      injectHipAbductionFF(w, this.ff, finalFfStance, this.hipFF + hipTrim);
      injectTrunkLateralFF(w, this.ff, finalFrontal.spineFF);
      trunkFrontalSpineFF = finalFrontal.spineFF;
    }
    let trunkIapFFs: number[] = [0, 0, 0];
    if (!terminalUpperHandback && !stage1Upper) {
      const steadyUpperFF = obs.stepKind === 'steady' && (this.phase === 'swing' || this.phase === 'reach');
      const kIap = Math.abs(num('SQC_WALK_SPINE_IAP_COMP', 100));
      if (steadyUpperFF && kIap > 0) {
        const ribs: Array<[string, number, number]> = [['spine1', 1, 0.4], ['spine2', 2, 0.35], ['spine3', 3, 0.25]];
        const supportSideF = (afterLanding ? swing : stance) === 'l' ? 1 : -1;
        const leanUF = Math.max(0.75, smooth(clamp(this.swingU / 0.35, 0, 1)));
        const leanZUF = this.phase === 'swing' ? smooth(clamp(this.swingU, 0, 1)) : 1;
        for (const [nm, rib, wt] of ribs) {
          const i2 = body.dofByName(nm, 2);
          if (i2 >= 0) {
            const addY = -leanAngle * wt * leanUF;
            const fAdd = kIap * rib * addY;
            this.ff[i2] = (this.ff[i2] ?? 0) + fAdd;
            trunkIapFFs[rib - 1] = +fAdd.toFixed(2);
          }
          const i0 = body.dofByName(nm, 0);
          const kIapLat = Math.abs(num('SQC_WALK_SPINE_IAP_COMP_LAT', 120));
          if (i0 >= 0 && leanLateral !== 0 && kIapLat > 0) {
            const addX = supportSideF * leanLateral * wt * leanZUF;
            this.ff[i0] = (this.ff[i0] ?? 0) + kIapLat * rib * addX;
          }
        }
      }
    }

    this.blendEntry(dt);
    if (this.phase === 'reach' && pd.advance) this.recordLanding(st0, wIdx, 'contact', sIdx);
    if (this.phase === 'reach' && pd.failed) this.recordLanding(st0, wIdx, 'timeout');
    if (this.phase === 'hold') {
      const steady = pd.constraints.settleOk && stanceContact && swingContact
        && obs.stanceFoot.slipSpeed < 0.10 && obs.swingFoot.slipSpeed < 0.10;
      this.stableTime = steady ? this.stableTime + dt : 0;
      if (!steady) pd.advance = false;
    }
    if (pd.advance && (this.phase === 'accept' || this.phase === 'heelOff' || this.phase === 'transfer')) {
      const quality = settleStatus(obs, this.phase);
      if (!quality.ok) {
        pd.advance = false;
        pd.reason = 'settle:' + quality.reason;
        this.settlingPhase = true;
      }
    }
    if (this.phase === 'accept' && pd.advance) {
      this.recordLanding(st0, wIdx, 'settle', sIdx);
      if (this.landStatus !== 'landed') {
        this.landSettled = false;
        pd.advance = false;
        pd.reason = 'wrong-spot';
      }
    }
    const deadline = this.phase === 'accept' ? profile.acceptTime + 1.5
      : this.phase === 'heelOff' ? profile.heelTime + 1.0
      : this.phase === 'transfer' ? decisionCfg.transfer.hardTimeout
      : this.phase === 'hold' ? 5 : Infinity;
    if (!pd.advance && this.phaseT >= deadline) pd.failed = true;
    this.decisionLog = this.phase + ':' + (pd.failed ? 'failed' : pd.advance ? pd.next : 'stay') + ':' + pd.reason;
    this.updateFootState(w, st0);

    (globalThis as { __SQC_WALK_STATE?: unknown }).__SQC_WALK_STATE = {
      ...this.state(),
      t: +w.clock.toFixed(3),
      phaseT: +this.phaseT.toFixed(3),
      support,
      swingContact: swingContact ? 1 : 0,
      stanceContact: stanceContact ? 1 : 0,
      swingX: swingFoot ? +swingFoot.footX.toFixed(3) : null,
      swingY: swingFoot ? +swingFoot.footY.toFixed(3) : null,
      swingZ: swingFoot ? +swingFoot.footZ.toFixed(3) : null,
      comX: st0 ? +st0.comX.toFixed(3) : null,
      comZ: st0 ? +st0.comZ.toFixed(3) : null,
    };
    (globalThis as { __SQC_WALK_DBG?: unknown }).__SQC_WALK_DBG = {
      t: +w.clock.toFixed(3),
      phase: this.phase,
      phaseLabel: this.currentPhaseLabel(),
      stepKind: obs.stepKind,
      stance,
      swing,
      swingU: +this.swingU.toFixed(3),
      swingReleased: swingReleased ? 1 : 0,
      swingReleasedLatch: this.swingReleasedLatch ? 1 : 0,
      swingReleaseHold: this.swingReleaseHold ? 1 : 0,
      loadShareSwing: +obs.loadShareSwing.toFixed(3),
      reachU: +this.reachU.toFixed(3),
      heelU: +this.heelU.toFixed(3),
      latDelta: +latDelta.toFixed(4),
      hipFF: +this.hipFF.toFixed(2),
      hipTrim: +hipTrim.toFixed(2),
      spineFF: +this.spineFF.toFixed(2),
      landHip: +this.landHip.toFixed(3),
      landKnee: +this.landKnee.toFixed(3),
      landShin: +this.landShin.toFixed(3),
      landStatus: this.landStatus,
      transferDecision: this.lastTransferDecision
        ? `${this.lastTransferDecision.action}:${this.lastTransferDecision.reason}`
        : null,
      decision: this.decisionLog,
      decisionConstraints: pd.constraints,
      lateralPriority: pd.constraints.lateralPriority,
      lateralDeviation: pd.constraints.lateralDeviation,
      gaitPhi: +this.gaitClock.phi.toFixed(3),
      gaitClockPhases: this.gaitClock.phases(),
      humanPhase: this.gaitContactSide === 'l'
        ? { l: humanPhaseFromPhi(this.gaitClock.phi), r: humanPhaseFromPhi(this.gaitClock.phi + 0.5) }
        : { r: humanPhaseFromPhi(this.gaitClock.phi), l: humanPhaseFromPhi(this.gaitClock.phi + 0.5) },
      relativePhi: +this.gaitClock.phi.toFixed(4),
      gaitContactSide: this.gaitContactSide,
      poseOwners: this.poseWriter.owners(),
      observation: {
        comX: +obs.comX.toFixed(3),
        comZ: +obs.comZ.toFixed(3),
        comVX: +obs.comVX.toFixed(3),
        comVZ: +obs.comVZ.toFixed(3),
        dcmX: +obs.dcmX.toFixed(3),
        dcmZ: +obs.dcmZ.toFixed(3),
        supportMinX: +obs.supportMinX.toFixed(3),
        supportMaxX: +obs.supportMaxX.toFixed(3),
        supportMinZ: +obs.supportMinZ.toFixed(3),
        supportMaxZ: +obs.supportMaxZ.toFixed(3),
        supportMarginX: +obs.supportMarginX.toFixed(3),
        supportMarginZ: +obs.supportMarginZ.toFixed(3),
        xcomInside: obs.xcomInside ? 1 : 0,
        stanceZ: +obs.stanceFoot.z.toFixed(3),
        swingZ: +obs.swingFoot.z.toFixed(3),
        stanceContact: obs.stanceFoot.contact ? 1 : 0,
        swingContact: obs.swingFoot.contact ? 1 : 0,
        targetX: +(pd.targets.targetX ?? NaN).toFixed(3),
        targetZ: +(pd.targets.targetZ ?? NaN).toFixed(3),
        copX: +(pd.targets.copX ?? NaN).toFixed(3),
        copZ: +(pd.targets.copZ ?? NaN).toFixed(3),
        landingX: +obs.landingX.toFixed(3),
        landingZ: +obs.landingZ.toFixed(3),
        comMinX: +(pd.targets.comMinX ?? NaN).toFixed(3),
        comMaxX: +(pd.targets.comMaxX ?? NaN).toFixed(3),
        comMinZ: +(pd.targets.comMinZ ?? NaN).toFixed(3),
        comMaxZ: +(pd.targets.comMaxZ ?? NaN).toFixed(3),
        comTargetX: +(pd.targets.comTargetX ?? NaN).toFixed(3),
        comTargetZ: +(pd.targets.comTargetZ ?? NaN).toFixed(3),
        loadShareSwing: +obs.loadShareSwing.toFixed(3),
        stanceFlat: obs.stanceFoot.flat ? 1 : 0,
        swingFlat: obs.swingFoot.flat ? 1 : 0,
        stanceFz: +obs.stanceFoot.fz.toFixed(1),
        swingFz: +obs.swingFoot.fz.toFixed(1),
        landSpacing: this.landSpacing,
        trunkRoll: +obs.trunkRoll.toFixed(3),
        trunkPitch: +obs.trunkPitch.toFixed(3),
        trunkLateral: +obs.trunkLateral.toFixed(3),
        trunkSagittal: +obs.trunkSagittal.toFixed(3),
        supportLateral: +obs.supportLateral.toFixed(3),
        supportSagittal: +obs.supportSagittal.toFixed(3),
        relativeLateral: +obs.relativeLateral.toFixed(3),
        relativeSagittal: +obs.relativeSagittal.toFixed(3),
        trunkAngVel: [+obs.trunkAngVelX.toFixed(3), +obs.trunkAngVelY.toFixed(3), +obs.trunkAngVelZ.toFixed(3)],
        sensorHealth: +obs.sensorHealth.toFixed(2),
        slipStance: obs.slipStance ? 1 : 0,
        slipSwing: obs.slipSwing ? 1 : 0,
        stanceFootV: [+obs.stanceFoot.vx.toFixed(3), +obs.stanceFoot.vy.toFixed(3), +obs.stanceFoot.vz.toFixed(3)],
        swingFootV: [+obs.swingFoot.vx.toFixed(3), +obs.swingFoot.vy.toFixed(3), +obs.swingFoot.vz.toFixed(3)],
        stanceConfidence: +obs.stanceFoot.contactConfidence.toFixed(2),
        swingConfidence: +obs.swingFoot.contactConfidence.toFixed(2),
        upperTrackX: +obs.upperTrackX.toFixed(3),
        upperTrackZ: +obs.upperTrackZ.toFixed(3),
        upperLeanPredX: Number.isFinite(obs.upperLeanPredX) ? +obs.upperLeanPredX.toFixed(3) : null,
        upperLeanPredZ: Number.isFinite(obs.upperLeanPredZ) ? +obs.upperLeanPredZ.toFixed(3) : null,
        predMarginX: +(pd.targets.predMarginX ?? NaN).toFixed(3),
        predMarginZ: +(pd.targets.predMarginZ ?? NaN).toFixed(3),
        predDcmErrorX: +(pd.targets.predDcmErrorX ?? NaN).toFixed(3),
        predDcmErrorZ: +(pd.targets.predDcmErrorZ ?? NaN).toFixed(3),
        ttbX: +(pd.targets.ttbX ?? NaN).toFixed(3),
        ttbZ: +(pd.targets.ttbZ ?? NaN).toFixed(3),
        predLeanBiasX: +(pd.targets.predLeanBiasX ?? NaN).toFixed(3),
        predLeanBiasZ: +(pd.targets.predLeanBiasZ ?? NaN).toFixed(3),
        leanF: +Number(Number.isFinite(leanAngle) ? leanAngle : NaN).toFixed(3),
        leanL: +Number(Number.isFinite(leanLateral) ? leanLateral : NaN).toFixed(3),
        spineRef: [
          +(this.qRef[body.dofByName('spine1', 2)] ?? NaN).toFixed(3),
          +(this.qRef[body.dofByName('spine2', 2)] ?? NaN).toFixed(3),
          +(this.qRef[body.dofByName('spine3', 2)] ?? NaN).toFixed(3),
        ],
      },
      prediction: {
        horizonT: +(pd.targets.previewT ?? 0).toFixed(3),
        predComX: +(pd.targets.predComX ?? NaN).toFixed(3),
        predComZ: +(pd.targets.predComZ ?? NaN).toFixed(3),
        predDcmX: +(pd.targets.predDcmX ?? NaN).toFixed(3),
        predDcmZ: +(pd.targets.predDcmZ ?? NaN).toFixed(3),
        comMinX: +(pd.targets.comMinX ?? NaN).toFixed(3),
        comMaxX: +(pd.targets.comMaxX ?? NaN).toFixed(3),
        comMinZ: +(pd.targets.comMinZ ?? NaN).toFixed(3),
        comMaxZ: +(pd.targets.comMaxZ ?? NaN).toFixed(3),
        comTargetX: +(pd.targets.comTargetX ?? NaN).toFixed(3),
        comTargetZ: +(pd.targets.comTargetZ ?? NaN).toFixed(3),
        upperMinX: +(pd.targets.upperMinX ?? NaN).toFixed(3),
        upperMaxX: +(pd.targets.upperMaxX ?? NaN).toFixed(3),
        upperMinZ: +(pd.targets.upperMinZ ?? NaN).toFixed(3),
        upperMaxZ: +(pd.targets.upperMaxZ ?? NaN).toFixed(3),
        upperTargetX: +(pd.targets.upperTargetX ?? NaN).toFixed(3),
        upperTargetZ: +(pd.targets.upperTargetZ ?? NaN).toFixed(3),
        upperMidX: +(pd.targets.upperMidX ?? NaN).toFixed(3),
        upperMidZ: +(pd.targets.upperMidZ ?? NaN).toFixed(3),
      },
      predictionTrajectory: this.currentTrajectory ? {
        phase: this.currentTrajectory.phase,
        t0: +this.currentTrajectory.t0.toFixed(3),
        tEnd: +this.currentTrajectory.tEnd.toFixed(3),
        sampleCount: this.currentTrajectory.samples.length,
        lastSample: this.currentTrajectory.samples[this.currentTrajectory.samples.length - 1] ?? null,
        events: this.currentTrajectory.events,
        feasible: this.currentTrajectory.feasible,
        reason: this.currentTrajectory.reason,
        landingTarget: this.currentTrajectory.landingTarget ?? null,
        landingRange: this.currentTrajectory.landingRange ?? null,
        upperWindow: this.currentTrajectory.upperWindow,
        committed: this.currentTrajectory.committed,
      } : null,
      predictionResidual: this.lastResidual,
      predictionHandoff: this.lastHandoff,
      committedPlan: this.committed,
      balancePlan: this.balancePlan,
      gaitVars: this.gaitVars,
      phaseBody: this.phaseBody,
      stage1: stage1Dbg,
      phaseCommand: {
        phase: this.currentPhaseLabel(),
        stepKind: obs.stepKind,
        footTask: this.gaitVars ? {
          x: +this.gaitVars.footX.toFixed(3), y: +this.gaitVars.footY.toFixed(3), z: +this.gaitVars.footZ.toFixed(3),
          clearance: +this.gaitVars.clearance.toFixed(3), stepGap: +this.gaitVars.stepGap.toFixed(3), widthGap: +this.gaitVars.widthGap.toFixed(3),
        } : null,
        jointVars: this.gaitVars ? {
          kneeFlexContactMax: +this.gaitVars.kneeFlexContactMax.toFixed(3), hipFlexMax: +this.gaitVars.hipFlexMax.toFixed(3),
        } : null,
        comTask: this.gaitVars ? {
          comX: +this.gaitVars.comX.toFixed(3), comZ: +this.gaitVars.comZ.toFixed(3),
          dcmX: +this.gaitVars.dcmX.toFixed(3), dcmZ: +this.gaitVars.dcmZ.toFixed(3),
          marginX: +this.gaitVars.marginX.toFixed(3), marginZ: +this.gaitVars.marginZ.toFixed(3),
          supportReady: this.gaitVars.supportReady, feasible: this.gaitVars.feasible, reason: this.gaitVars.reason,
        } : null,
        upperTask: {
          source: trunkSource,
          plannedSagittal: +plannedLeanF.toFixed(3), plannedLateral: +plannedLeanL.toFixed(3),
          outputSagittal: +leanAngle.toFixed(3), outputLateral: +leanLateral.toFixed(3),
        },
        supportTask: {
          copX: copRef?.x ?? null, copZ: copRef?.z ?? null,
          loadShareSwing: +obs.loadShareSwing.toFixed(3),
          stage1: stage1Dbg,
        },
        actuatorOutput: { mode: 'walkV1', support, hasFF: this.ff.some((v) => Math.abs(v) > 1e-9) },
      },
      trunkCmd: {
        source: trunkSource,
        plannedSagittal: +plannedLeanF.toFixed(4), plannedLateral: +plannedLeanL.toFixed(4),
        selectedSagittal: +leanAngle.toFixed(4), selectedLateral: +leanLateral.toFixed(4),
        supportFault: trunkSupportFault, supportScale: +trunkSupportScale.toFixed(3),
        supportFaultReason: !prevS1 ? null : trunkContactFault ? 'contact' : !prevS1.loadFeasible ? 'load' : prevS1.copResidual > trunkCopLimit ? 'cop-residual' : 'none',
        slipGuard, terminalHandback: terminalUpperHandback,
        baselineRef: spineBaselineRef,
        finalRef: ['spine1', 'spine2', 'spine3'].map((nm) => ({
          sagittal: +(this.qRef[body.dofByName(nm, 2)] ?? NaN).toFixed(3),
          lateral: +(this.qRef[body.dofByName(nm, 0)] ?? NaN).toFixed(3),
        })),
        frontalSpineFF: +trunkFrontalSpineFF.toFixed(2),
        iapCompFF: trunkIapFFs,
        leanSign: 'sagittal qRef delta = -lean (negative = forward flexion); lateral = supportSide * lean',
      },
      apa: +(Math.abs(num('SQC_WALK_APA_BACK', 0.03)) > 0 && (this.phase === 'prepare' || this.phase === 'shift') ? 1 : 0).toFixed(0),
      qHipL0: +(this.qRef[body.dofByName('hip_l', 0)] ?? NaN).toFixed(3),
      qHipR0: +(this.qRef[body.dofByName('hip_r', 0)] ?? NaN).toFixed(3),
      baseHipL0: +(baseAngFor('stand', 'hip_l', 0) ?? NaN).toFixed(3),
      baseHipR0: +(baseAngFor('stand', 'hip_r', 0) ?? NaN).toFixed(3),
    };

    const finished = pd.failed || (pd.advance && pd.next === 'stand');
    if (finished) {
      const status = pd.failed ? 'failed' : 'completed';
      (globalThis as { __SQC_WALK_RESULT?: unknown }).__SQC_WALK_RESULT = {
        status, reason: pd.reason, steps: this.stepCount + (this.landSettled ? 1 : 0), t: w.clock,
      };
    } else {
      this.commitPhase(pd, obs, w, st0);
    }
    return {
      delegate: !!finished,
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support,
      copRef,
      mode: 'walkV1',
      kp: this.kp,
      kd: this.kd,
    };
  }
}
