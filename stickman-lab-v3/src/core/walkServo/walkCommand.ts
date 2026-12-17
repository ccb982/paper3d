import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import type { World } from '../world';
import { buildStandStage2 } from '../standServo/standStage2';
import { solveStandStage1 } from '../standServo/standStage1';
import { computeFrontalFF, injectHipAbductionFF, injectTrunkLateralFF, resetFrontalFF, type FrontalFFOutput } from '../singleLegServo/frontalFF';
import { StandServoCommand } from '../standServo/standCommand';
import { baseAngFor } from '../servo/baseTable';

export type WalkPhase = 'idle' | 'prepare' | 'shift' | 'swing' | 'reach' | 'accept' | 'heelOff' | 'hold';

export interface WalkOptions {
  prepareTime: number;
  shiftTime: number;
  swingTime: number;
  reachTime: number;
  acceptTime: number;
  heelTime: number;
  holdTime: number;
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
  private footLog: Array<Record<string, unknown>> = [];
  private logKey = '';
  private footLogRef: Array<Record<string, unknown>> | null = null;
  private landTarget: FootPoint | null = null;
  private landActual: FootPoint | null = null;
  private landErr: FootPoint | null = null;
  private landStatus = 'idle';
  private landTimeoutLogged = false;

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
    const ik = landingIK(num('SQC_WALK_STEP_LEN', this.opt.stepLength), num('SQC_WALK_LAND_DROP', this.opt.landDrop));
    this.landHip = ik.hip;
    this.landKnee = ik.knee;
    this.landShin = ik.shin;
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
    this.landStatus = 'idle';
    this.landTimeoutLogged = false;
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
    this.landTarget = {
      x: (sf?.footX ?? 0) + stepLen,
      y: sf?.footY ?? wf?.footY ?? 0.068,
      z: num('SQC_WALK_LAND_TARGET_Z', -(sf?.footZ ?? 0) * num('SQC_WALK_STEP_WIDTH_FRAC', 0.75)),
    };
    this.landActual = null;
    this.landErr = null;
    this.landStatus = 'pending';
    this.landTimeoutLogged = false;
  }

  private recordLanding(st0: Stage0State | undefined, wIdx: number, kind: 'contact' | 'timeout'): void {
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
    this.landActual = actual;
    this.landErr = err;
    this.landStatus = Math.abs(err.x) <= tx && Math.abs(err.y) <= ty && Math.abs(err.z) <= tz ? 'landed' : 'wrong-spot';
  }

  private updateFootState(w: World, st0: Stage0State | undefined): void {
    const g = globalThis as {
      __SQC_WALK_FEET?: unknown;
      __SQC_WALK_LANDING?: unknown;
      __SQC_WALK_FOOT_LOG?: Array<Record<string, unknown>>;
    };
    const l = this.footInfo(st0, 'l');
    const r = this.footInfo(st0, 'r');
    const landing = {
      status: this.landStatus,
      target: this.landTarget ? { ...this.landTarget } : null,
      actual: this.landActual ? { ...this.landActual } : null,
      err: this.landErr ? { ...this.landErr } : null,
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
      const targetZ = (this.stanceZ0 ?? stanceFoot?.footZ ?? 0) * num('SQC_WALK_COM_TARGET_FRAC', 0.9);
      const errZ = Math.abs((st0?.comZ ?? 0) - targetZ);
      const settled = this.phaseT >= num('SQC_WALK_SHIFT_T', this.opt.shiftTime) && errZ < Math.abs(num('SQC_WALK_SHIFT_TOL', 0.05));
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
        this.recordLanding(st0, wIdx, 'contact');
        this.phase = 'accept'; this.phaseT = 0; this.reachU = 1;
      } else if (this.phaseT > num('SQC_WALK_REACH_T', this.opt.reachTime) + 1.0 && !swingContact && !this.landTimeoutLogged) {
        this.landTimeoutLogged = true;
        this.recordLanding(st0, wIdx, 'timeout');
      }
    } else if (this.phase === 'accept') {
      this.swingU = 1; this.reachU = 1;
      if (stanceContact && swingContact && this.phaseT >= num('SQC_WALK_ACCEPT_T', this.opt.acceptTime)) {
        this.phase = 'heelOff'; this.phaseT = 0;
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
      if (this.phaseT >= num('SQC_WALK_HOLD_T', this.opt.holdTime)) {
        if (this.stepCount + 1 < Math.max(1, Math.round(num('SQC_WALK_MAX_STEPS', this.opt.maxSteps)))) {
          this.stepCount += 1;
          const prevStance = this.stanceSide;
          this.stanceSide = this.swingSide;
          this.swingSide = prevStance;
          this.phase = 'swing';
          this.phaseT = 0;
          this.swingU = 0;
          this.reachU = 0;
          this.heelU = 0;
          this.stanceZ0 = null;
          this.comZ0 = null;
          this.targetAbd = 0;
          this.captureTakeoff(st0, this.stanceSide === 'l' ? 0 : 1, this.swingSide === 'l' ? 0 : 1);
        }
      }
    }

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
    const inDouble = this.phase === 'accept' || this.phase === 'heelOff' || this.phase === 'hold';
    const swingReleased = (this.phase === 'swing' && this.swingU > 0.02) || this.phase === 'reach';
    let s1Stage0: Stage0State | undefined = st0;
    if (st0) {
      if (swingReleased && swingFoot) {
        const feet = [st0.feet[0], st0.feet[1]] as Stage0State['feet'];
        feet[wIdx] = { ...swingFoot, contact: false, state: 'airborne', active: false };
        s1Stage0 = { ...st0, feet };
      }
      if (inDouble && num('SQC_WALK_STAGE1_BIAS', 1) !== 0) {
        const frontX = (swingFoot?.footX ?? st0?.comX ?? 0) * num('SQC_WALK_COM_FRONT_FRAC', 0.55);
        const baseSt0: Stage0State = s1Stage0 ?? st0;
        s1Stage0 = { ...baseSt0, comX: st0.comX + (frontX - st0.comX), comVX: 0 };
      }
      const s1 = solveStandStage1(w, s1Stage0 ?? st0, dt);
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

    const oldStanceTargetZ = (this.stanceZ0 ?? stanceFoot?.footZ ?? 0) * num('SQC_WALK_COM_TARGET_FRAC', 0.9);
    const lateralTargetZ = oldStanceTargetZ;
    if (this.phase !== 'prepare') {
      const shiftDist = lateralTargetZ - (this.comZ0 ?? st0?.comZ ?? 0);
      const errZ = lateralTargetZ - (st0?.comZ ?? 0);
      const maxLat = Math.abs(num('SQC_WALK_LAT_MAX', 0.30));
      const desired = clamp(
        num('SQC_WALK_LAT_KFF', 0.8) * shiftDist
        + num('SQC_WALK_LAT_KP', 0.5) * errZ
        - num('SQC_WALK_LAT_KD', 0.5) * (st0?.comVZ ?? 0),
        -maxLat, maxLat,
      );
      const aLat = 1 - Math.exp(-dt / Math.max(0.02, Math.abs(num('SQC_WALK_LAT_LP', 0.10))));
      this.latCmd += (desired - this.latCmd) * aLat;
    } else {
      this.latCmd = 0;
    }
    const latDelta = this.latCmd;

    const dir = stance === 'l' ? 1 : -1;
    const liftHike = Math.abs(num('SQC_WALK_SWING_HIKE', this.opt.liftHike));
    const swingTuck = Math.abs(num('SQC_WALK_SWING_TUCK', this.opt.liftTuck));
    const swingRollK = num('SQC_WALK_SWING_ROLL_K', this.opt.swingRollK);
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
      if (isSwingLeg && !inDouble) {
        const base = baseAngFor('stand', `hip_${side}`, 0) ?? 0;
        const swingAdd = (-dir * swingTuck + dir * liftHike) * hikeU;
        const rollAdd = (this.phase === 'swing' || this.phase === 'reach') ? -swingRollK * chestRoll : 0;
        this.qRef[i] = base + swingAdd + rollAdd;
      } else {
        this.qRef[i] = this.qRef[i]! + latDelta;
      }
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

    const liftHip = num('SQC_WALK_HIP_FLEX', this.opt.liftHip);
    const liftKnee = num('SQC_WALK_KNEE_FLEX', this.opt.liftKnee);
    const footLevel = num('SQC_WALK_FOOT_LEVEL', this.opt.footLevel);
    const heelPitch = num('SQC_WALK_HEEL_PITCH', this.opt.heelPitch);
    const heelKp = num('SQC_WALK_HEEL_KP', this.opt.heelKp);
    const heelKd = num('SQC_WALK_HEEL_KD', this.opt.heelKd);

    if (this.phase === 'swing' || this.phase === 'reach' || inDouble) {
      let hipAdd: number;
      let kneeAdd: number;
      let footFlat: number;
      if (this.phase === 'swing') {
        hipAdd = liftHip * this.swingU;
        kneeAdd = -liftKnee * this.swingU;
        footFlat = (liftKnee - liftHip) * this.swingU;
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
        hipAdd = this.landHip;
        kneeAdd = this.landKnee;
        footFlat = -this.landShin;
      }
      const footAdd = footLevel >= 0 ? footFlat * footLevel : 0;
      const hipBase = baseAngFor('stand', `hip_${swing}`, 2) ?? 0;
      const kneeBase = baseAngFor('stand', `knee_${swing}`, 2) ?? 0;
      const footBase = baseAngFor('stand', `foot_${swing}`, 2) ?? 0;
      setAbs(`hip_${swing}`, 2, hipBase + hipAdd);
      setAbs(`knee_${swing}`, 2, kneeBase + kneeAdd);
      setAbs(`foot_${swing}`, 2, footBase + footAdd, 80, 8);
      if (inDouble) {
        const frontX = swingFoot?.footX ?? ((stanceFoot?.footX ?? 0) + num('SQC_WALK_STEP_LEN', this.opt.stepLength));
        const targetX = frontX * num('SQC_WALK_COM_FRONT_FRAC', 0.55);
        const eX = targetX - (st0?.comX ?? 0);
        const vX = st0?.comVX ?? 0;
        const fwdMax = Math.abs(num('SQC_WALK_FWD_MAX', 0.45));
        const fwdHip = clamp(
          num('SQC_WALK_FWD_BIAS', 0.05)
          + num('SQC_WALK_FWD_KP', 1.5) * eX
          - num('SQC_WALK_FWD_KD', 1.2) * vX,
          -fwdMax, fwdMax,
        );
        setJ(`hip_${swing}`, 2, fwdHip);
        setJ(`hip_${stance}`, 2, fwdHip);
      }
    }

    if (inDouble) {
      const hu = this.phase === 'heelOff' ? this.heelU : (this.phase === 'hold' ? 1 : 0);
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
      const ffStance: 'l' | 'r' = inDouble ? swing : stance;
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
