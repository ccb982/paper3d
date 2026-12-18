import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import type { World } from '../world';
import { buildStandStage2 } from '../standServo/standStage2';
import { solveWalkStage1 } from './walkStage1';
import { computeFrontalFF, injectHipAbductionFF, injectTrunkLateralFF, resetFrontalFF, type FrontalFFOutput } from '../singleLegServo/frontalFF';
import { StandServoCommand } from '../standServo/standCommand';
import { baseAngFor } from '../servo/baseTable';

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
  stepLength: 0.16,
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

function landingIK(dx: number, drop: number): { hip: number; knee: number; shin: number } {
  const L1 = 0.416;
  const L2 = 0.383;
  const yd = Math.max(0.1, L1 + L2 - Math.max(0.001, drop));
  const d = Math.min(L1 + L2 - 1e-4, Math.hypot(dx, yd));
  const cosDelta = clamp((d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2), -1, 1);
  const delta = Math.acos(cosDelta);
  const beta = Math.atan2(dx, yd);
  const gamma = Math.atan2(L2 * Math.sin(delta), L1 + L2 * Math.cos(delta));
  const phi1 = beta + gamma;
  const phi2 = phi1 - delta;
  return { hip: phi1, knee: -delta, shin: phi2 };
}

export class WalkServoCommand implements LowerBodyCommand {
  readonly id = 'walk' as const;
  readonly opt: WalkOptions;
  private readonly stand: StandServoCommand;
  private readonly qRef: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private readonly ff: Float64Array;
  private readonly tauGravity: Float64Array;
  private entryQ: Float64Array | null = null;
  private walking = false;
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
  private targetAbd = 0;
  private hipFF = 0;
  private spineFF = 0;
  private frontal: FrontalFFOutput | null = null;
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
  private landedAbs: { side: 'l' | 'r'; hip2: number; knee2: number; foot2: number } | null = null;
  private swingHip0Offset = 0;
  private stanceBend = 0;
  private footLog: Array<Record<string, unknown>> = [];
  private logKey = '';
  private footLogRef: Array<Record<string, unknown>> | null = null;
  private landTarget: FootPoint | null = null;
  private landActual: FootPoint | null = null;
  private landErr: FootPoint | null = null;
  private landStatus = 'idle';
  private landTimeoutLogged = false;
  private transferStage: 'fwd' | 'lat' = 'fwd';
  private transferStartZ = 0;
  private transferElapsed = 0;

  constructor(private readonly n: number, opt: Partial<WalkOptions> = {}) {
    this.opt = { ...DEFAULT_WALK_OPTIONS, ...opt };
    this.stand = new StandServoCommand(n);
    this.qRef = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.refreshLanding();
  }

  private refreshLanding(): void {
    const extra = num('SQC_WALK_LAND_REACH_EXTRA', 0.03);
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
    this.targetAbd = 0;
    this.hipFF = 0;
    this.spineFF = 0;
    this.frontal = null;
    this.landTarget = null;
    this.landActual = null;
    this.landErr = null;
    this.landSpacing = null;
    this.landSettled = false;
    this.landNominal = null;
    this.landPrediction = null;
    this.landedAbs = null;
    this.landStatus = 'idle';
    this.swingHip0Offset = 0;
    this.stanceBend = 0;
    this.landTimeoutLogged = false;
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

  state(): WalkState {
    return {
      phase: this.phase,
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
    const laneHalf = Math.abs(num('SQC_WALK_STANCE_HALF_WIDTH', 0.16));
    const laneZ = (swingKey === 'l' ? 1 : -1) * laneHalf;
    this.landTarget = {
      x: (sf?.footX ?? 0) + stepLen,
      y: sf?.footY ?? wf?.footY ?? 0.068,
      z: num('SQC_WALK_LAND_TARGET_Z', laneZ),
    };
    this.landNominal = { ...this.landTarget };
    this.landActual = null;
    this.landErr = null;
    this.landSpacing = null;
    this.landSettled = false;
    this.landPrediction = null;
    this.landStatus = 'pending';
    this.landTimeoutLogged = false;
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
      const minStep = Math.abs(num('SQC_WALK_MIN_STEP_GAP', 0.12));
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

  private updateLandingPrediction(w: World, st0: Stage0State | undefined, sIdx: number, wIdx: number): void {
    if (!this.landTarget || !this.landNominal || !st0) return;
    if (this.phase !== 'swing' && this.phase !== 'reach') return;
    const sf = st0.feet[sIdx];
    const wf = st0.feet[wIdx];
    if (!sf || !wf) return;
    const swingKey = wIdx === 0 ? 'l' : 'r';
    const sideSign = swingKey === 'l' ? 1 : -1;
    const swingTime = Math.max(0.1, num('SQC_WALK_SWING_T', this.opt.swingTime));
    const reachTime = Math.max(0.1, num('SQC_WALK_REACH_T', this.opt.reachTime));
    const gate = Math.abs(num('SQC_WALK_LAND_GATE', 0.55));
    const rem = this.phase === 'swing'
      ? Math.max(0, swingTime - this.phaseT) + reachTime * gate
      : Math.max(0, gate - this.reachU) * reachTime;
    const horizon = Math.abs(num('SQC_WALK_PRED_HORIZON', 0.45));
    const T = clamp(rem, 0.04, Math.max(0.05, horizon));
    const omega = Math.sqrt(9.81 / Math.max(0.3, st0.comY));
    const icpX = st0.comX + (Number(st0.comVX) || 0) / omega;
    const icpZ = st0.comZ + (Number(st0.comVZ) || 0) / omega;
    const pX = sf.footX;
    const pZ = sf.footZ;
    const decay = Math.exp(omega * T);
    const dcmX = pX + (icpX - pX) * decay;
    const dcmZ = pZ + (icpZ - pZ) * decay;
    const nominalX = this.landNominal.x;
    const nominalZ = this.landNominal.z;
    const leadX = num('SQC_WALK_PRED_LEAD_X', 0.025);
    const leadZ = Math.abs(num('SQC_WALK_PRED_LEAD_Z', 0.025));
    const desDcmX = nominalX + leadX;
    const desDcmZ = nominalZ - sideSign * leadZ;
    const gainX = num('SQC_WALK_PRED_GAIN_X', 0.35);
    const gainZ = num('SQC_WALK_PRED_GAIN_Z', 0.0);
    const rawX = nominalX + gainX * (dcmX - desDcmX);
    const rawZ = nominalZ + gainZ * (dcmZ - desDcmZ);
    const minStep = Math.max(0.03, num('SQC_WALK_PRED_MIN_STEP', 0.10));
    const maxStep = Math.max(minStep + 0.02, num('SQC_WALK_PRED_MAX_STEP', 0.26));
    const leadMax = Math.max(0.04, num('SQC_WALK_FOOT_LEAD_MAX', 0.12));
    const backMax = Math.max(0.0, num('SQC_WALK_FOOT_BACK_MAX', 0.04));
    let minX = Math.max(sf.footX + minStep, st0.comX - backMax);
    let maxX = Math.min(sf.footX + maxStep, st0.comX + leadMax);
    if (minX > maxX) {
      const c = clamp(sf.footX + num('SQC_WALK_STEP_LEN', this.opt.stepLength), sf.footX + minStep, sf.footX + maxStep);
      minX = Math.min(c, Math.max(st0.comX - backMax, sf.footX + minStep));
      maxX = Math.max(minX, Math.min(st0.comX + leadMax, sf.footX + maxStep));
      if (minX > maxX) minX = maxX = st0.comX + 0.5 * (leadMax - backMax);
    }
    const laneMin = Math.abs(num('SQC_WALK_LANE_MIN', 0.10));
    const laneMax = Math.max(laneMin + 0.01, Math.abs(num('SQC_WALK_LANE_MAX', 0.20)));
    const laneLo = sideSign > 0 ? laneMin : -laneMax;
    const laneHi = sideSign > 0 ? laneMax : -laneMin;
    const minWidth = Math.abs(num('SQC_WALK_PRED_MIN_WIDTH', 0.26));
    const maxWidth = Math.max(minWidth + 0.02, Math.abs(num('SQC_WALK_MAX_WIDTH_GAP', 0.50)));
    const gapLo = sideSign > 0 ? sf.footZ + minWidth : sf.footZ - maxWidth;
    const gapHi = sideSign > 0 ? sf.footZ + maxWidth : sf.footZ - minWidth;
    let lo = Math.max(laneLo, gapLo);
    let hi = Math.min(laneHi, gapHi);
    if (lo > hi) {
      if (sideSign > 0) { lo = sf.footZ + minWidth; hi = Math.max(lo, sf.footZ + minWidth); }
      else { hi = sf.footZ - minWidth; lo = Math.min(hi, sf.footZ - minWidth); }
    }
    const targetX = clamp(rawX, minX, maxX);
    const targetZ = clamp(rawZ, lo, hi);
    const clampedX = Math.abs(targetX - rawX) > 1e-9;
    const clampedZ = Math.abs(targetZ - rawZ) > 1e-9;
    this.landTarget.x = targetX;
    this.landTarget.z = targetZ;
    this.landPrediction = {
      x: +targetX.toFixed(4),
      y: this.landTarget.y,
      z: +targetZ.toFixed(4),
      rawX: +rawX.toFixed(4),
      rawZ: +rawZ.toFixed(4),
      dcmX: +dcmX.toFixed(4),
      dcmZ: +dcmZ.toFixed(4),
      horizon: +T.toFixed(3),
      omega: +omega.toFixed(3),
      clamped: clampedX || clampedZ,
      inRange: !clampedX && !clampedZ,
      rangeX: [+minX.toFixed(4), +maxX.toFixed(4)],
      rangeZ: [+lo.toFixed(4), +hi.toFixed(4)],
      stepGap: +(targetX - sf.footX).toFixed(4),
      widthGap: +Math.abs(targetZ - sf.footZ).toFixed(4),
    };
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
      minStep: Math.abs(num('SQC_WALK_MIN_STEP_GAP', 0.12)),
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
      const hipDof = body.dofByName(`hip_${stance}`, 0);
      const hipZ = hipDof >= 0 ? (body.dofs[hipDof]!.anchorWorld[2] ?? 0) : 0;
      this.targetAbd = Math.max(1, w.sk.massTotal * 9.81) * Math.abs(stanceFoot.footZ - hipZ);
    }

    if (this.phase === 'prepare') {
      if (this.phaseT >= this.opt.prepareTime) { this.phase = 'shift'; this.phaseT = 0; }
    } else if (this.phase === 'shift') {
      this.shiftU = smooth(this.phaseT / Math.max(1e-3, num('SQC_WALK_SHIFT_T', this.opt.shiftTime)));
      const targetZ = (this.stanceZ0 ?? stanceFoot?.footZ ?? 0) * (this.stepCount > 0
        ? num('SQC_WALK_CYCLE_COM_FRAC', 0.80)
        : num('SQC_WALK_COM_TARGET_FRAC', 0.9));
      const errZ = Math.abs((st0?.comZ ?? 0) - targetZ);
      const settled = this.phaseT >= num('SQC_WALK_SHIFT_T', this.opt.shiftTime) && errZ < Math.abs(num('SQC_WALK_SHIFT_TOL', 0.04));
      if (settled || this.phaseT >= num('SQC_WALK_SHIFT_T', this.opt.shiftTime) + 1.2) {
        this.phase = 'swing'; this.phaseT = 0; this.swingU = 0;
        this.captureTakeoff(st0, sIdx, wIdx);
      }
    } else if (this.phase === 'swing') {
      this.shiftU = 1;
      this.swingU = smooth(this.phaseT / Math.max(1e-3, num('SQC_WALK_SWING_T', this.opt.swingTime)));
      if ((this.phaseT >= num('SQC_WALK_SWING_T', this.opt.swingTime) && !swingContact) || this.phaseT >= num('SQC_WALK_SWING_T', this.opt.swingTime) + 1.5) {
        this.phase = 'reach'; this.phaseT = 0; this.swingU = 1;
      }
    } else if (this.phase === 'reach') {
      this.swingU = 1;
      this.reachU = smooth(this.phaseT / Math.max(1e-3, num('SQC_WALK_REACH_T', this.opt.reachTime)));
      const found = swingContact && !!swingFoot?.flat;
      const gate = Math.abs(num('SQC_WALK_LAND_GATE', 0.55));
      if (this.reachU > gate && (found || (swingContact && this.phaseT > num('SQC_WALK_REACH_T', this.opt.reachTime) + 0.4))) {
        this.recordLanding(st0, wIdx, 'contact', sIdx);
        if (num('SQC_WALK_FREEZE_LAND', 0) !== 0) {
          const hi = body.dofByName(`hip_${swing}`, 2);
          const ki = body.dofByName(`knee_${swing}`, 2);
          const fi = body.dofByName(`foot_${swing}`, 2);
          if (hi >= 0 && ki >= 0 && fi >= 0) {
            this.landedAbs = {
              side: swing,
              hip2: body.dofs[hi]!.angle,
              knee2: body.dofs[ki]!.angle,
              foot2: body.dofs[fi]!.angle,
            };
          }
          const h0i = body.dofByName(`hip_${swing}`, 0);
          if (h0i >= 0) {
            const b0 = baseAngFor('stand', `hip_${swing}`, 0) ?? 0;
            this.swingHip0Offset = body.dofs[h0i]!.angle - b0;
          }
        }
        this.phase = 'accept'; this.phaseT = 0; this.reachU = 1;
      } else if (this.phaseT > num('SQC_WALK_REACH_T', this.opt.reachTime) + 1.0 && !swingContact && !this.landTimeoutLogged) {
        this.landTimeoutLogged = true;
        this.recordLanding(st0, wIdx, 'timeout');
      }
    } else if (this.phase === 'accept') {
      this.swingU = 1; this.reachU = 1;
      if (stanceContact && swingContact && this.phaseT >= num('SQC_WALK_ACCEPT_T', this.opt.acceptTime)) {
        this.recordLanding(st0, wIdx, 'settle', sIdx);
        const lastStep = this.stepCount + 1 >= Math.max(1, Math.round(num('SQC_WALK_MAX_STEPS', this.cycleMode ? 2 : this.opt.maxSteps)));
        if (lastStep) {
          this.phase = 'hold'; this.phaseT = 0; this.heelU = 0;
        } else {
          this.phase = 'heelOff'; this.phaseT = 0;
        }
      } else if (this.phaseT >= num('SQC_WALK_ACCEPT_T', this.opt.acceptTime) + 1.0) {
        this.phase = 'heelOff'; this.phaseT = 0;
      }
    } else if (this.phase === 'heelOff') {
      this.swingU = 1; this.reachU = 1;
      this.heelU = smooth(this.phaseT / Math.max(1e-3, num('SQC_WALK_HEEL_T', this.opt.heelTime)));
      if (this.phaseT >= num('SQC_WALK_HEEL_T', this.opt.heelTime)) {
        this.phase = 'hold'; this.phaseT = 0; this.heelU = 1;
      }
    } else if (this.phase === 'hold') {
      this.swingU = 1; this.reachU = 1; this.heelU = 1;
      const lastStepNow = this.stepCount + 1 >= Math.max(1, Math.round(num('SQC_WALK_MAX_STEPS', this.cycleMode ? 2 : this.opt.maxSteps)));
      if (lastStepNow && this.phaseT >= Math.max(0.05, num('SQC_WALK_END_HOLD_T', 0.2))) {
        this.stop();
      } else if (this.phaseT >= num('SQC_WALK_HOLD_T', this.opt.holdTime)) {
        const maxSteps = this.cycleMode ? 2 : this.opt.maxSteps;
        if (this.stepCount + 1 < Math.max(1, Math.round(num('SQC_WALK_MAX_STEPS', maxSteps)))) {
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
          this.comZ0 = 0;
          if (nsf) {
            const hipDof = body.dofByName(`hip_${this.stanceSide}`, 0);
            const hipZ = hipDof >= 0 ? (body.dofs[hipDof]!.anchorWorld[2] ?? 0) : 0;
            this.targetAbd = Math.max(1, w.sk.massTotal * 9.81) * Math.abs(nsf.footZ - hipZ);
          }
          this.captureTakeoff(st0, nsIdx, nwIdx);
        }
      }
    } else if (this.phase === 'transfer') {
      this.shiftU = 1;
      this.transferElapsed += dt;
      const tF = Math.max(0.1, num('SQC_WALK_TRANSFER_FWD_T', 0.9));
      const tL = Math.max(0.1, num('SQC_WALK_TRANSFER_T', this.opt.transferTime));
      const frontX = stanceFoot?.footX ?? 0;
      if (num('SQC_WALK_TRANSFER_DIAGONAL', 0) !== 0) {
        const tx = frontX * num('SQC_WALK_TRANSFER_FWD_RATIO', 0.9);
        const fracZ = this.stepCount > 0
          ? num('SQC_WALK_CYCLE_COM_FRAC', 0.80)
          : num('SQC_WALK_COM_TARGET_FRAC', 0.9);
        const tz = (this.stanceZ0 ?? stanceFoot?.footZ ?? 0) * fracZ;
        const tolX = Math.abs(num('SQC_WALK_TRANSFER_FWD_TOL', 0.015));
        const tolZ = Math.abs(num('SQC_WALK_TRANSFER_TOL_Z', 0.03));
        const vxOk = Math.abs(st0?.comVX ?? 0) < Math.abs(num('SQC_WALK_TRANSFER_VX_TOL', 0.25));
        const vzOk = Math.abs(st0?.comVZ ?? 0) < Math.abs(num('SQC_WALK_TRANSFER_VZ_TOL', 0.15));
        const fwdOk = (st0?.comX ?? 0) >= tx - tolX;
        const latOk = Math.abs((st0?.comZ ?? 0) - tz) < tolZ;
        const minT = Math.max(0.2, num('SQC_WALK_TRANSFER_MIN_T', 0.6));
        const hardT = Math.abs(num('SQC_WALK_TRANSFER_HARD_TIMEOUT', 4.0));
        const settled = this.phaseT >= minT && fwdOk && latOk && vxOk && vzOk;
        if (settled || this.phaseT >= hardT) {
          this.phase = 'swing'; this.phaseT = 0; this.swingU = 0; this.reachU = 0; this.heelU = 0;
        }
      } else if (this.transferStage === 'fwd') {
        const fwdTargetX = frontX * num('SQC_WALK_TRANSFER_FWD_RATIO', 0.9);
        const reached = (st0?.comX ?? 0) >= fwdTargetX - Math.abs(num('SQC_WALK_TRANSFER_FWD_TOL', 0.015));
        const fwdMinT = Math.max(0.05, num('SQC_WALK_TRANSFER_FWD_MIN_T', 0.15));
        if ((this.phaseT >= Math.min(tF, fwdMinT) && reached) || this.phaseT >= tF + Math.abs(num('SQC_WALK_TRANSFER_FWD_TIMEOUT', 0.9))) {
          this.transferStage = 'lat';
          this.phaseT = 0;
        }
      } else {
        const targetZ = (this.stanceZ0 ?? stanceFoot?.footZ ?? 0) * (this.stepCount > 0
          ? num('SQC_WALK_CYCLE_COM_FRAC', 0.80)
          : num('SQC_WALK_COM_TARGET_FRAC', 0.9));
        const latOk = Math.abs((st0?.comZ ?? 0) - targetZ) < Math.abs(num('SQC_WALK_TRANSFER_TOL_Z', 0.03));
        const latVelOk = Math.abs(st0?.comVZ ?? 0) < Math.abs(num('SQC_WALK_TRANSFER_VZ_TOL', 0.15));
        const fwdKeepOk = (st0?.comX ?? 0) >= frontX * num('SQC_WALK_TRANSFER_FWD_HOLD', 0.55);
        const settled = this.phaseT >= tL && latOk && latVelOk && fwdKeepOk;
        const requireLat = num('SQC_WALK_TRANSFER_REQUIRE_LAT', 1) !== 0;
        const hardTimeout = Math.abs(num('SQC_WALK_TRANSFER_HARD_TIMEOUT', 4.0));
        const timedOut = !requireLat
          ? this.phaseT >= tL + Math.abs(num('SQC_WALK_TRANSFER_TIMEOUT', 0.8))
          : this.phaseT >= hardTimeout;
        if (settled || timedOut) {
          this.phase = 'swing'; this.phaseT = 0; this.swingU = 0; this.reachU = 0; this.heelU = 0;
        }
      }
    }

    this.updateLandingPrediction(w, st0, sIdx, wIdx);

    const rightingOn = num('SQC_WALK_RIGHTING', 1) !== 0;
    const s2 = buildStandStage2(
      w, this.entryQ, this.elapsed, dt, ctx.upperOnly === true,
      rightingOn ? undefined : 0.45,
      { skipHip: num('SQC_WALK_RIGHT_SKIP_HIP', 0) !== 0, skipSym: num('SQC_WALK_RIGHT_SKIP_SYM', 0) !== 0 },
    );
    this.qRef.set(s2.qRef);
    this.kp.set(s2.kp);
    this.kd.set(s2.kd);
    this.ff.fill(0);
    this.tauGravity.fill(0);

    let support: LowerBodyOutput['support'] = 'none';
    let copRef: LowerBodyOutput['copRef'];
    const afterLanding = this.phase === 'accept' || this.phase === 'heelOff' || this.phase === 'hold';
    const inTransfer = this.phase === 'transfer';
    const inDouble = afterLanding || inTransfer;
    const frontFoot = inTransfer ? stanceFoot : swingFoot;
    const swingReleased = (this.phase === 'swing' && this.swingU > 0.02) || this.phase === 'reach';
    if (st0) {
      let copX: number | undefined;
      const diagTransfer = num('SQC_WALK_TRANSFER_DIAGONAL', 0) !== 0;
      if (inTransfer) {
        const tb = Math.abs(num('SQC_WALK_TRANSFER_BACK', 0.06));
        if (diagTransfer) {
          const fx = stanceFoot?.footX ?? 0;
          const tx = fx * num('SQC_WALK_TRANSFER_FWD_RATIO', 0.9);
          if (st0.comX < tx - 0.015) {
            copX = st0.comX - tb * clamp((tx - st0.comX) / 0.06, 0.3, 1);
          }
        } else if (this.transferStage === 'fwd') {
          copX = st0.comX - tb;
        }
      } else if (this.phase === 'prepare') {
        const apaBack = Math.abs(num('SQC_WALK_APA_BACK', 0.03));
        if (apaBack > 0) {
          const prepT = Math.max(0.05, num('SQC_WALK_PREPARE_T', this.opt.prepareTime));
          const ramp = smooth(clamp(this.phaseT / prepT, 0, 1));
          copX = st0.comX - apaBack * ramp;
        }
      } else if (this.phase === 'accept' || this.phase === 'heelOff' || this.phase === 'hold') {
        const holdBack = Math.abs(num('SQC_WALK_HOLD_BACK', 0));
        if (holdBack > 0) copX = st0.comX - holdBack;
      } else if (this.phase === 'swing' || this.phase === 'reach') {
        const swingBack = Math.abs(num('SQC_WALK_SWING_BACK', 0));
        if (swingBack > 0) copX = st0.comX - swingBack;
      }
      let copZ: number | undefined;
      if (num('SQC_WALK_COPZ', 0) !== 0) {
        const lead: 'l' | 'r' | null = afterLanding ? swing : (this.phase === 'transfer' ? stance : null);
        const trail: 'l' | 'r' | null = afterLanding ? stance : (this.phase === 'transfer' ? swing : null);
        if (lead && trail) {
          const lf = st0.feet[lead === 'l' ? 0 : 1];
          const tf = st0.feet[trail === 'l' ? 0 : 1];
          const leadFrac = Math.abs(num('SQC_WALK_COPZ_END_FRAC', 0.95));
          if (this.phase === 'transfer') {
            copZ = lf.footZ * leadFrac;
          } else {
            const accT = Math.max(0.08, num('SQC_WALK_ACCEPT_T', this.opt.acceptTime));
            const heelT = Math.max(0.05, num('SQC_WALK_HEEL_T', this.opt.heelTime));
            const holdT = Math.max(0.05, num('SQC_WALK_HOLD_T', this.opt.holdTime));
            const tot = Math.max(0.25, accT + heelT + holdT * 0.8);
            const t = this.phase === 'accept' ? this.phaseT
              : this.phase === 'heelOff' ? accT + this.phaseT
                : accT + heelT + this.phaseT;
            const u = smooth(clamp(t / tot, 0, 1));
            copZ = tf.footZ + (lf.footZ * leadFrac - tf.footZ) * u;
          }
        }
      }
      const s1 = solveWalkStage1(w, st0, dt, {
        releaseSwing: swingReleased ? swing : null,
        stanceSide: stance,
        copX,
        copZ,
      });
      this.ff.set(s1.tau);
      support = s1.support;
      copRef = { x: s1.copX, z: s1.copZ };
      if (ctx.upperOnly) {
        for (let i = 0; i < this.n; i++) {
          const d = body.dofs[i]!;
          if (/^(spine|neck)_/.test(d.name)) this.ff[i] = 0;
        }
      }
    } else {
      body.gravityComp(this.tauGravity, -9.81);
    }

    const maxStepsTotal = Math.max(1, Math.round(num('SQC_WALK_MAX_STEPS', this.cycleMode ? 2 : this.opt.maxSteps)));
    const hasMoreSteps = this.stepCount + 1 < maxStepsTotal;
    const terminalHold = afterLanding && !hasMoreSteps;
    const lateralZFrac = this.stepCount > 0
      ? num('SQC_WALK_CYCLE_COM_FRAC', 0.80)
      : num('SQC_WALK_COM_TARGET_FRAC', 0.9);
    const oldStanceTargetZ = (this.stanceZ0 ?? stanceFoot?.footZ ?? 0) * lateralZFrac;
    let lateralTargetZ = oldStanceTargetZ;
    if (terminalHold && st0) {
      lateralTargetZ = 0.5 * (st0.feet[0].footZ + st0.feet[1].footZ);
    }
    if (this.phase === 'transfer') {
      if (num('SQC_WALK_TRANSFER_DIAGONAL', 0) !== 0) {
        const b = smooth(clamp(this.phaseT / Math.max(0.2, num('SQC_WALK_TRANSFER_T', this.opt.transferTime)), 0, 1));
        lateralTargetZ = this.transferStartZ + (oldStanceTargetZ - this.transferStartZ) * b;
      } else if (this.transferStage === 'fwd') {
        lateralTargetZ = this.transferStartZ;
      } else {
        const tL = Math.max(0.1, num('SQC_WALK_TRANSFER_T', this.opt.transferTime));
        const b = smooth(this.phaseT / tL);
        lateralTargetZ = this.transferStartZ + (oldStanceTargetZ - this.transferStartZ) * b;
      }
    }
    if (this.phase !== 'prepare') {
      const shiftDist = lateralTargetZ - (this.comZ0 ?? st0?.comZ ?? 0);
      const errZ = lateralTargetZ - (st0?.comZ ?? 0);
      const maxLat = Math.abs(num('SQC_WALK_LAT_MAX', 0.30));
      const transferLatGain = this.phase === 'transfer'
        ? Math.max(0.2, num('SQC_WALK_TRANSFER_LAT_GAIN', 1))
        : 1;
      const desired = clamp(
        transferLatGain * (
          num('SQC_WALK_LAT_KFF', 0.8) * shiftDist
          + num('SQC_WALK_LAT_KP', this.cycleMode ? 1.0 : 0.5) * errZ
          - num('SQC_WALK_LAT_KD', this.cycleMode ? 0.8 : 0.5) * (st0?.comVZ ?? 0)
        ),
        -maxLat, maxLat,
      );
      const aLat = 1 - Math.exp(-dt / Math.max(0.02, Math.abs(num('SQC_WALK_LAT_LP', 0.10))));
      this.latCmd += (desired - this.latCmd) * aLat;
    } else {
      this.latCmd = 0;
    }
    const latDelta = this.latCmd;

    const dir = stance === 'l' ? 1 : -1;
    const liftHike = Math.abs(swing === 'r'
      ? num('SQC_WALK_HIKE_R', num('SQC_WALK_SWING_HIKE', this.opt.liftHike))
      : num('SQC_WALK_HIKE_L', num('SQC_WALK_SWING_HIKE', this.opt.liftHike)));
    const swingTuck = Math.abs(num('SQC_WALK_SWING_TUCK', this.opt.liftTuck));
    const swingRollK = num('SQC_WALK_SWING_ROLL_K', stance === 'l'
      ? num('SQC_WALK_ROLLK_L', 1.0)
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
      if (isSwingLeg && !inDouble) {
        const swingAdd = (-dir * swingTuck + dir * liftHike) * hikeU;
        const rollAdd = (this.phase === 'swing' || this.phase === 'reach') ? -swingRollK * chestRoll : 0;
        this.qRef[i] = base0 + swingAdd + rollAdd;
        this.swingHip0Offset = this.qRef[i]! - base0;
      } else {
        const holdOffset = isSwingLeg && afterLanding ? this.swingHip0Offset : 0;
        const latQ = (num('SQC_WALK_COPZ', 0) !== 0 && inDouble) ? 0 : latDelta;
        this.qRef[i] = this.qRef[i]! + latQ + holdOffset;
      }
      const hip0Max = isSwingLeg && !inDouble && (this.phase === 'swing' || this.phase === 'reach')
        ? Math.abs(num('SQC_WALK_SWING_HIP0_MAX', 0.45))
        : Math.abs(num('SQC_WALK_HIP0_MAX', 0.45));
      this.qRef[i] = clamp(this.qRef[i]!, base0 - hip0Max, base0 + hip0Max);
    }

    const setJ = (name: string, ax: number, add: number, kp?: number, kd?: number): void => {
      const i = body.dofByName(name, ax);
      if (i < 0) return;
      this.qRef[i] = (this.qRef[i] ?? 0) + add;
      if (kp !== undefined) this.kp[i] = kp;
      if (kd !== undefined) this.kd[i] = kd;
    };
    const setAbs = (name: string, ax: number, value: number, kp?: number, kd?: number): void => {
      const i = body.dofByName(name, ax);
      if (i < 0) return;
      this.qRef[i] = value;
      if (kp !== undefined) this.kp[i] = kp;
      if (kd !== undefined) this.kd[i] = kd;
    };

    const liftHip = this.stepCount > 0
      ? num('SQC_WALK_HIP_FLEX_NEXT', this.cycleMode ? 0.78 : num('SQC_WALK_HIP_FLEX', this.opt.liftHip))
      : num('SQC_WALK_HIP_FLEX', this.opt.liftHip);
    const liftKnee = this.stepCount > 0
      ? num('SQC_WALK_KNEE_FLEX_NEXT', this.cycleMode ? 0.85 : num('SQC_WALK_KNEE_FLEX', this.opt.liftKnee))
      : num('SQC_WALK_KNEE_FLEX', this.opt.liftKnee);
    const footLevel = num('SQC_WALK_FOOT_LEVEL', this.opt.footLevel);
    const heelPitch = num('SQC_WALK_HEEL_PITCH', this.opt.heelPitch);
    const heelKp = num('SQC_WALK_HEEL_KP', this.opt.heelKp);
    const heelKd = num('SQC_WALK_HEEL_KD', this.opt.heelKd);

    const applyLegPose = (side: 'l' | 'r', hipAdd: number, kneeAdd: number, footFlat: number): void => {
      const footAdd = footLevel >= 0 ? footFlat * footLevel : 0;
      const hipBase = baseAngFor('stand', `hip_${side}`, 2) ?? 0;
      const kneeBase = baseAngFor('stand', `knee_${side}`, 2) ?? 0;
      const footBase = baseAngFor('stand', `foot_${side}`, 2) ?? 0;
      setAbs(`hip_${side}`, 2, hipBase + hipAdd);
      setAbs(`knee_${side}`, 2, kneeBase + kneeAdd);
      setAbs(`foot_${side}`, 2, footBase + footAdd, 80, 8);
    };

    if (this.phase === 'swing' || this.phase === 'reach' || afterLanding) {
      let hipAdd: number;
      let kneeAdd: number;
      let footFlat: number;
      const liftFrac = clamp(num('SQC_WALK_SWING_LIFT_FRAC', 0), 0, 0.8);
      const useIK = num('SQC_WALK_IK_SWING', 0) !== 0;
      if (this.phase === 'swing' && useIK) {
        const stepLen = num('SQC_WALK_STEP_LEN', this.opt.stepLength);
        const landDrop = Math.max(0.002, num('SQC_WALK_LAND_DROP', this.opt.landDrop));
        const carryDrop = landDrop + Math.max(0.02, num('SQC_WALK_CARRY_CLEAR', 0.06));
        const ikLift = clamp(num('SQC_WALK_IK_LIFT_FRAC', 0.4), 0.15, 0.7);
        const dxCarry = stepLen + num('SQC_WALK_CARRY_DX_EXTRA', 0.04);
        if (this.swingU <= ikLift) {
          const u = smooth(this.swingU / ikLift);
          const ik = landingIK(0, landDrop + (carryDrop - landDrop) * u);
          hipAdd = ik.hip; kneeAdd = ik.knee; footFlat = -ik.shin;
        } else {
          const u = smooth((this.swingU - ikLift) / (1 - ikLift));
          const ik = landingIK(dxCarry * u, carryDrop);
          hipAdd = ik.hip; kneeAdd = ik.knee; footFlat = -ik.shin;
        }
      } else if (this.phase === 'reach' && useIK) {
        const stepLen = num('SQC_WALK_STEP_LEN', this.opt.stepLength);
        const landDrop = Math.max(0.002, num('SQC_WALK_LAND_DROP', this.opt.landDrop));
        const carryDrop = landDrop + Math.max(0.02, num('SQC_WALK_CARRY_CLEAR', 0.06));
        const dxCarry = stepLen + num('SQC_WALK_CARRY_DX_EXTRA', 0.04);
        const uDrop = smooth(clamp((this.reachU - 0.15) / 0.85, 0, 1));
        const ik = landingIK(dxCarry, carryDrop + (landDrop - carryDrop) * uDrop);
        hipAdd = ik.hip; kneeAdd = ik.knee; footFlat = -ik.shin;
      } else if (this.phase === 'swing') {
        if (liftFrac > 0) {
          const liftOnlyHip = Math.abs(num('SQC_WALK_LIFT_HIP', 0.30));
          const liftOnlyKnee = Math.abs(num('SQC_WALK_LIFT_KNEE', 0.85));
          if (this.swingU <= liftFrac) {
            const uLift = smooth(this.swingU / liftFrac);
            hipAdd = liftOnlyHip * uLift;
            kneeAdd = -liftOnlyKnee * uLift;
          } else {
            const uAdv = smooth((this.swingU - liftFrac) / (1 - liftFrac));
            hipAdd = liftOnlyHip + (liftHip - liftOnlyHip) * uAdv;
            kneeAdd = -liftOnlyKnee + (-liftKnee + liftOnlyKnee) * uAdv;
          }
        } else {
          const u = this.swingU;
          const hipDelay = clamp(num('SQC_WALK_SWING_HIP_DELAY', 0), 0, 0.6);
          const kneeLead = clamp(num('SQC_WALK_SWING_KNEE_LEAD', 0.95), 0.2, 1);
          const hipU = hipDelay > 0 ? smooth(clamp((u - hipDelay) / (1 - hipDelay), 0, 1)) : u;
          const kneeU = kneeLead < 1 ? smooth(clamp(u / kneeLead, 0, 1)) : u;
          hipAdd = liftHip * hipU;
          kneeAdd = -liftKnee * kneeU;
          const boost = Math.max(0, num('SQC_WALK_LIFT_KNEE_BOOST', 0.2));
          if (boost > 0) {
            const boostU = clamp(u / num('SQC_WALK_LIFT_KNEE_SPAN', 0.6), 0, 1);
            const bump = Math.sin(Math.PI * boostU);
            kneeAdd -= boost * bump * bump;
          }
        }
        footFlat = -(hipAdd + kneeAdd);
      } else if (this.phase === 'reach') {
        hipAdd = liftHip + (this.landHip - liftHip) * this.reachU;
        kneeAdd = -liftKnee + (this.landKnee + liftKnee) * this.reachU;
        if (this.reachU > 0.5 && stanceFoot && swingFoot && !swingContact) {
          const footErr = Math.max(0, swingFoot.footY - stanceFoot.footY - 0.005);
          const press = clamp(footErr / 0.06, 0, 1) * Math.abs(num('SQC_WALK_LAND_PRESS', this.opt.landPress));
          hipAdd -= press;
          kneeAdd += press;
        }
        footFlat = -(hipAdd + kneeAdd);
      } else {
        if (this.landedAbs && this.landedAbs.side === swing) {
          const hb = baseAngFor('stand', `hip_${swing}`, 2) ?? 0;
          const kb = baseAngFor('stand', `knee_${swing}`, 2) ?? 0;
          const fb = baseAngFor('stand', `foot_${swing}`, 2) ?? 0;
          hipAdd = this.landedAbs.hip2 - hb;
          kneeAdd = this.landedAbs.knee2 - kb;
          footFlat = (this.landedAbs.foot2 - fb) / Math.max(0.2, footLevel);
        } else {
          hipAdd = this.landHip;
          kneeAdd = this.landKnee;
          footFlat = -this.landShin;
        }
      }
      if (afterLanding) {
        const loadAmp = Math.max(0, num('SQC_WALK_LOAD_KNEE', 0.22));
        if (loadAmp > 0) {
          const acceptT = Math.max(0.08, num('SQC_WALK_ACCEPT_T', this.opt.acceptTime));
          let lf = 0;
          if (this.phase === 'accept') {
            lf = smooth(clamp(this.phaseT / acceptT, 0, 1));
          } else if (this.phase === 'heelOff') {
            lf = 1;
          } else if (this.phase === 'hold') {
            const holdT = Math.max(0.1, num('SQC_WALK_HOLD_T', this.opt.holdTime));
            lf = 1 - 0.5 * smooth(clamp(this.phaseT / holdT, 0, 1));
          }
          const dh = 0.45 * loadAmp * lf;
          const dk = -loadAmp * lf;
          hipAdd += dh;
          kneeAdd += dk;
          footFlat -= dh + dk;
        }
      }
      applyLegPose(swing, hipAdd, kneeAdd, footFlat);
      if (!afterLanding && num('SQC_WALK_STANCE_KNEE', 1) !== 0) {
        const bendBase = Math.max(0, num('SQC_WALK_STANCE_KNEE_FLEX', 0.22));
        const bendExtra = Math.max(0, num('SQC_WALK_STANCE_KNEE_REACH_EXTRA', 0.08));
        let kf = 0;
        if (this.phase === 'swing') {
          const ramp = Math.max(0.05, num('SQC_WALK_STANCE_KNEE_RAMP', 0.35));
          kf = bendBase * smooth(clamp(this.swingU / ramp, 0, 1));
        } else {
          kf = bendBase + bendExtra * smooth(this.reachU);
        }
        kf = clamp(kf, 0, 1.0);
        if (num('SQC_WALK_STANCE_KNEE_IK', 0) !== 0) {
          const L1 = 0.416;
          const L2 = 0.383;
          const d = Math.sqrt(L1 * L1 + L2 * L2 + 2 * L1 * L2 * Math.cos(kf));
          const ik = landingIK(0, Math.max(0.002, L1 + L2 - d));
          applyLegPose(stance, ik.hip, ik.knee, -ik.shin);
        } else {
          setJ(`knee_${stance}`, 2, -kf);
        }
      }
      if (this.phase === 'reach' && this.landTarget && swingFoot && this.reachU > 0.15) {
        const ex = this.landTarget.x - swingFoot.footX;
        const ez = this.landTarget.z - swingFoot.footZ;
        const cap = Math.abs(num('SQC_WALK_PLACE_MAX', 0.35));
        const hipDx = clamp(num('SQC_WALK_PLACE_KX', 0) * ex / 0.75, -cap, cap);
        const hipDz = clamp(-num('SQC_WALK_PLACE_KZ', 0) * ez / 0.70, -cap, cap);
        setJ(`hip_${swing}`, 2, hipDx);
        setJ(`hip_${swing}`, 0, hipDz);
      }
    } else if (inTransfer) {
      const tF = Math.max(0.1, num('SQC_WALK_TRANSFER_FWD_T', 0.9));
      const tL = Math.max(0.1, num('SQC_WALK_TRANSFER_T', this.opt.transferTime));
      const uT = smooth(this.transferElapsed / (tF + tL));
      if (num('SQC_WALK_TRANSFER_STANCE_POSE', 1) !== 0) {
        applyLegPose(stance, this.stanceLandHip * (1 - uT), this.stanceLandKnee * (1 - uT), -this.stanceLandShin * (1 - uT));
      }
      const transferHeel = num('SQC_WALK_TRANSFER_HEEL', 0);
      if (transferHeel !== 0) {
        const hU = this.transferStage === 'fwd' ? smooth(this.phaseT / tF) : 1;
        setJ(`foot_${swing}`, 2, transferHeel * hU, heelKp, heelKd);
      }
    }

    if (inDouble) {
      const frontX = frontFoot?.footX ?? ((stanceFoot?.footX ?? 0) + num('SQC_WALK_STEP_LEN', this.opt.stepLength));
      const frac = inTransfer
        ? num('SQC_WALK_TRANSFER_COM_FRAC', 0.8)
        : num('SQC_WALK_COM_FRONT_FRAC', 0.55);
      const targetX = frontX * frac;
      const eX = targetX - (st0?.comX ?? 0);
      const vX = st0?.comVX ?? 0;
      const fwdMax = Math.abs(num('SQC_WALK_FWD_MAX', 0.45));
      let fwdHip = clamp(
        num('SQC_WALK_FWD_BIAS', 0)
        + num('SQC_WALK_FWD_KP', 0) * eX
        - num('SQC_WALK_FWD_KD', 0) * vX,
        -fwdMax, fwdMax,
      );
      if (inTransfer) fwdHip *= num('SQC_WALK_TRANSFER_FWD_SIGN', 1) >= 0 ? 1 : -1;
      setJ(`hip_${swing}`, 2, fwdHip);
      setJ(`hip_${stance}`, 2, fwdHip);
    } else if ((this.phase === 'swing' || this.phase === 'reach') && num('SQC_WALK_SINGLE_FWD', 0) !== 0) {
      const stanceX = stanceFoot?.footX ?? 0;
      const targetX = stanceX * num('SQC_WALK_SINGLE_COM_FRAC', 0.6);
      const eX = targetX - (st0?.comX ?? 0);
      const vX = st0?.comVX ?? 0;
      const fwdMax = Math.abs(num('SQC_WALK_SINGLE_FWD_MAX', 0.35));
      const fwdHip = (num('SQC_WALK_SINGLE_FWD_SIGN', -1) >= 0 ? 1 : -1) * clamp(
        num('SQC_WALK_SINGLE_FWD_BIAS', 0.03)
        + num('SQC_WALK_SINGLE_FWD_KP', 1.5) * eX
        - num('SQC_WALK_SINGLE_FWD_KD', 1.0) * vX,
        -fwdMax, fwdMax,
      );
      setJ(`hip_${stance}`, 2, fwdHip);
    }

    if (afterLanding) {
      const hu = terminalHold ? 0 : (this.phase === 'heelOff' ? this.heelU : (this.phase === 'hold' ? 1 : 0));
      const heelAdd = heelPitch * hu;
      setJ(`foot_${stance}`, 2, heelAdd, heelKp, heelKd);
    }

    const leanAngle = num('SQC_WALK_LEAN', this.opt.leanAngle);
    if (leanAngle !== 0) {
      const leanU = this.phase === 'shift' || this.phase === 'prepare' ? 0
        : this.phase === 'swing' ? 0.35 * this.swingU
          : this.phase === 'reach' ? 0.35 + 0.65 * this.reachU : 1;
      const wts: Array<[string, number]> = [['spine1', 0.4], ['spine2', 0.35], ['spine3', 0.25]];
      for (const [nm, wt] of wts) {
        const i = body.dofByName(nm, 2);
        if (i >= 0) this.qRef[i] = (this.qRef[i] ?? 0) + leanAngle * wt * leanU;
      }
    }

    const preload = !stanceContact ? 0
      : this.phase === 'prepare' ? 0
        : this.phase === 'shift' ? this.shiftU : 1;
    const live = stanceContact && (
      (this.phase === 'swing' && this.swingU > 0.4)
      || (this.phase === 'reach' && !swingContact)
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
      });
      this.frontal = f;
      this.spineFF = f.spineFF;
      this.hipFF = f.hipFF;
      injectHipAbductionFF(w, this.ff, ffStance, this.hipFF);
      injectTrunkLateralFF(w, this.ff, f.spineFF);
    } else {
      this.hipFF = 0;
      this.spineFF = 0;
      this.frontal = null;
    }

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
      stance,
      swing,
      swingU: +this.swingU.toFixed(3),
      reachU: +this.reachU.toFixed(3),
      heelU: +this.heelU.toFixed(3),
      latDelta: +latDelta.toFixed(4),
      hipFF: +this.hipFF.toFixed(2),
      spineFF: +this.spineFF.toFixed(2),
      landHip: +this.landHip.toFixed(3),
      landKnee: +this.landKnee.toFixed(3),
      landShin: +this.landShin.toFixed(3),
      landStatus: this.landStatus,
      apa: +(Math.abs(num('SQC_WALK_APA_BACK', 0.03)) > 0 && (this.phase === 'prepare' || this.phase === 'shift') ? 1 : 0).toFixed(0),
      qHipL0: +(this.qRef[body.dofByName('hip_l', 0)] ?? NaN).toFixed(3),
      qHipR0: +(this.qRef[body.dofByName('hip_r', 0)] ?? NaN).toFixed(3),
      baseHipL0: +(baseAngFor('stand', 'hip_l', 0) ?? NaN).toFixed(3),
      baseHipR0: +(baseAngFor('stand', 'hip_r', 0) ?? NaN).toFixed(3),
    };

    return {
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
