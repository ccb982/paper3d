import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { buildStandStage2 } from '../standServo/standStage2';
import { solveStandStage1 } from '../standServo/standStage1';
import { computeFrontalFF, injectHipAbductionFF, injectTrunkLateralFF, resetFrontalFF, type FrontalFFOutput } from './frontalFF';
import { StandServoCommand } from '../standServo/standCommand';

export type SingleLegPhase = 'idle' | 'prepare' | 'shift' | 'lift' | 'single' | 'land';

export interface SingleLegOptions {
  prepareTime: number;
  latShift: number;
  shiftTime: number;
  liftHip: number;
  liftKnee: number;
  liftHike: number;
  liftFoot: number;
  liftTime: number;
  holdTime: number;
  landTime: number;
}

export const DEFAULT_SINGLE_LEG_OPTIONS: SingleLegOptions = {
  prepareTime: 0.5,
  latShift: 0.14,
  shiftTime: 0.8,
  liftHip: 0.78,
  liftKnee: 0.80,
  liftHike: 0.10,
  liftFoot: 0.0,
  liftTime: 0.7,
  holdTime: 10.0,
  landTime: 0.7,
};

export interface SingleLegState {
  phase: SingleLegPhase;
  active: boolean;
  stanceSide: 'l' | 'r' | null;
  swingSide: 'l' | 'r' | null;
  phaseT: number;
  shiftU: number;
  liftU: number;
  ramp: number;
  hipFF: number;
  spineFF: number;
}

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

const num = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
  const v = Number(env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export class SingleLegServoCommand implements LowerBodyCommand {
  readonly id = 'singleLeg' as const;
  readonly opt: SingleLegOptions;
  private readonly stand: StandServoCommand;
  private readonly qRef: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private readonly ff: Float64Array;
  private readonly tauGravity: Float64Array;
  private entryQ: Float64Array | null = null;
  private active = false;
  private phase: SingleLegPhase = 'idle';
  private stanceSide: 'l' | 'r' | null = null;
  private elapsed = 0;
  private phaseT = 0;
  private t = 0;
  private shiftU = 0;
  private liftU = 0;
  private ramp = 0;
  private hipFF = 0;
  private spineFF = 0;
  private frontal: FrontalFFOutput | null = null;
  private restFootZ: number | null = null;
  private targetAbd = 0;
  private latCmd = 0;
  private comZ0: number | null = null;
  private hipTrim = 0;
  private swingFreeT = 0;
  private stanceLostT = 0;

  constructor(private readonly n: number, opt: Partial<SingleLegOptions> = {}) {
    this.opt = { ...DEFAULT_SINGLE_LEG_OPTIONS, ...opt };
    this.stand = new StandServoCommand(n);
    this.qRef = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
  }

  start(stanceSide: 'l' | 'r'): void {
    this.active = true;
    this.stanceSide = stanceSide;
    this.phase = 'prepare';
    this.phaseT = 0;
    this.t = 0;
    this.elapsed = 0;
    this.entryQ = null;
    this.shiftU = 0;
    this.liftU = 0;
    this.ramp = 0;
    this.hipFF = 0;
    this.spineFF = 0;
    this.frontal = null;
    this.restFootZ = null;
    this.targetAbd = 0;
    this.latCmd = 0;
    this.comZ0 = null;
    this.hipTrim = 0;
    this.swingFreeT = 0;
    this.stanceLostT = 0;
  }

  stop(): void {
    this.active = false;
    this.phase = 'idle';
    this.stanceSide = null;
    this.phaseT = 0;
    this.t = 0;
    this.elapsed = 0;
    this.entryQ = null;
    this.shiftU = 0;
    this.liftU = 0;
    this.ramp = 0;
    this.hipFF = 0;
    this.spineFF = 0;
    this.frontal = null;
    this.restFootZ = null;
    this.targetAbd = 0;
    this.latCmd = 0;
    this.comZ0 = null;
    this.hipTrim = 0;
    this.swingFreeT = 0;
    this.stanceLostT = 0;
  }

  get isActive(): boolean {
    return this.active && this.phase !== 'idle';
  }

  state(): SingleLegState {
    return {
      phase: this.phase,
      active: this.active,
      stanceSide: this.stanceSide,
      swingSide: this.stanceSide === 'l' ? 'r' : this.stanceSide === 'r' ? 'l' : null,
      phaseT: this.phaseT,
      shiftU: this.shiftU,
      liftU: this.liftU,
      ramp: this.ramp,
      hipFF: this.hipFF,
      spineFF: this.spineFF,
    };
  }

  reset(): void {
    this.stand.reset();
    this.stop();
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const w = ctx.world;
    const body = w.body;
    const dt = Math.max(1e-5, ctx.dt);
    this.t += dt;
    this.phaseT += dt;
    if (!this.active || !this.stanceSide) return this.delegateStand(ctx);
    if (!this.entryQ) {
      this.entryQ = new Float64Array(this.n);
      for (let i = 0; i < this.n; i++) this.entryQ[i] = body.dofs[i]?.angle ?? 0;
      this.elapsed = 0;
      resetFrontalFF(w);
    }
    this.elapsed += dt;
    const stance = this.stanceSide;
    const swing: 'l' | 'r' = stance === 'l' ? 'r' : 'l';
    const st0: Stage0State | undefined = ctx.stage0 ?? (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0;
    const swingFoot = st0?.feet[swing === 'l' ? 0 : 1];
    const swingContact = !!swingFoot?.contact && swingFoot?.state !== 'airborne';

    const stanceFootIdx = stance === 'l' ? 0 : 1;
    const stanceFoot = st0?.feet[stanceFootIdx];
    const stanceContact = !!stanceFoot?.contact && stanceFoot?.state !== 'airborne';
    if (this.restFootZ === null && stanceFoot) {
      this.restFootZ = stanceFoot.footZ;
      this.comZ0 = st0?.comZ ?? 0;
      const hipDof = body.dofByName(`hip_${stance}`, 0);
      const hipZ = hipDof >= 0 ? (body.dofs[hipDof]!.anchorWorld[2] ?? 0) : 0;
      this.targetAbd = Math.max(1, w.sk.massTotal * 9.81) * Math.abs(this.restFootZ - hipZ);
    }
    this.swingFreeT = swingContact ? 0 : this.swingFreeT + dt;
    this.stanceLostT = stanceContact ? 0 : this.stanceLostT + dt;

    if (this.phase === 'prepare') {
      if (this.phaseT >= this.opt.prepareTime) { this.phase = 'shift'; this.phaseT = 0; }
    }
    if (this.phase === 'shift') {
      this.shiftU = smooth(this.phaseT / Math.max(1e-3, this.opt.shiftTime));
      const targetShZ = (this.restFootZ ?? stanceFoot?.footZ ?? 0) * num('SQC_SLS_COM_TARGET_FRAC', 0.9);
      const errSh = Math.abs((st0?.comZ ?? 0) - targetShZ);
      const settled = this.phaseT >= this.opt.shiftTime && errSh < Math.abs(num('SQC_SLS_SHIFT_TOL', 0.05));
      if (settled || this.phaseT >= this.opt.shiftTime + 1.2) { this.phase = 'lift'; this.phaseT = 0; }
    } else if (this.phase === 'lift') {
      this.shiftU = 1;
      this.liftU = smooth(this.phaseT / Math.max(1e-3, this.opt.liftTime));
      if (this.phaseT >= this.opt.liftTime * 0.8 && !swingContact) {
        this.phase = 'single'; this.phaseT = 0; this.liftU = 1;
      } else if (this.phaseT >= this.opt.liftTime + 1.5) {
        this.phase = 'land'; this.phaseT = 0;
      }
    } else if (this.phase === 'single') {
      this.shiftU = 1;
      this.liftU = 1;
      if (this.stanceLostT > 0.08) { this.phase = 'land'; this.phaseT = 0; }
      else if (this.phaseT >= this.opt.holdTime) { this.phase = 'land'; this.phaseT = 0; }
    } else if (this.phase === 'land') {
      this.shiftU = 1;
      this.liftU = 1 - smooth(this.phaseT / Math.max(1e-3, this.opt.landTime));
      if (this.phaseT >= this.opt.landTime && (swingContact || this.phaseT >= this.opt.landTime + 1.2)) {
        return this.finish(ctx);
      }
    }

    const rightingOn = num('SQC_SLS_RIGHTING', 1) !== 0;
    const s2 = buildStandStage2(w, this.entryQ, this.elapsed, dt, ctx.upperOnly === true, rightingOn ? undefined : 0.45, { skipHip: num('SQC_SLS_RIGHT_SKIP_HIP', 0) !== 0, skipSym: num('SQC_SLS_RIGHT_SKIP_SYM', 0) !== 0 });
    this.qRef.set(s2.qRef);
    this.kp.set(s2.kp);
    this.kd.set(s2.kd);
    this.ff.fill(0);
    this.tauGravity.fill(0);

    let support: LowerBodyOutput['support'] = 'none';
    let copRef: LowerBodyOutput['copRef'];
    if (st0) {
      const swingReleased = (this.phase === 'lift' && this.liftU > 0.05)
        || this.phase === 'single'
        || (this.phase === 'land' && this.liftU > 0.1);
      let s1Stage0 = st0;
      if (swingReleased && swingFoot) {
        const wi = swing === 'l' ? 0 : 1;
        const feet = [st0.feet[0], st0.feet[1]] as Stage0State['feet'];
        feet[wi] = { ...swingFoot, contact: false, state: 'airborne', active: false };
        s1Stage0 = { ...st0, feet };
      }
      if (num('SQC_SLS_S1_COP_BIAS', 0) !== 0 && (this.phase === 'shift' || this.phase === 'lift' || this.phase === 'single')) {
        const restZ = this.restFootZ ?? stanceFoot?.footZ ?? 0;
        const targetShZ = restZ * num('SQC_SLS_COM_TARGET_FRAC', 0.9);
        const biasU = this.phase === 'shift' ? smooth(this.phaseT / Math.max(1e-3, this.opt.shiftTime)) : 1;
        s1Stage0 = { ...s1Stage0, comZ: st0.comZ + (targetShZ - st0.comZ) * biasU, comVZ: 0 };
      }
      const s1 = solveStandStage1(w, s1Stage0, dt);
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

    const dir = stance === 'l' ? 1 : -1;
    const latSign = num('SQC_SLS_LAT_SIGN', 1) >= 0 ? 1 : -1;
    if (this.phase !== 'prepare') {
      const restZ = this.restFootZ ?? stanceFoot?.footZ ?? 0;
      const targetShZ = restZ * num('SQC_SLS_COM_TARGET_FRAC', 0.9);
      const shiftDist = dir * (targetShZ - (this.comZ0 ?? st0?.comZ ?? 0));
      const errZ = dir * (targetShZ - (st0?.comZ ?? 0));
      const velZ = dir * (st0?.comVZ ?? 0);
      const maxLat = Math.abs(num('SQC_SLS_LAT_MAX', 0.30));
      const desired = Math.max(-maxLat, Math.min(maxLat,
        num('SQC_SLS_LAT_KFF', 0.8) * shiftDist
        + num('SQC_SLS_LAT_KP', 0.5) * errZ
        - num('SQC_SLS_LAT_KD', 0.5) * velZ));
      const aLat = 1 - Math.exp(-dt / Math.max(0.02, Math.abs(num('SQC_SLS_LAT_LP', 0.10))));
      this.latCmd += (desired - this.latCmd) * aLat;
    } else {
      this.latCmd = 0;
    }
    const latDelta = dir * latSign * (this.latCmd + num('SQC_SLS_LAT_FF', 0) * (this.phase === 'prepare' ? 0 : 1));
    const swingTuck = Math.abs(num('SQC_SLS_SWING_TUCK', 0.05)) * this.liftU;
    const swingHike = Math.abs(num('SQC_SLS_SWING_HIKE', 0.10)) * this.liftU;
    for (const side of ['l', 'r'] as const) {
      const i = body.dofByName(`hip_${side}`, 0);
      if (i < 0 || !(this.kp[i]! > 0)) continue;
      if (side === swing) {
        const swingAdd = (-dir * swingTuck + dir * swingHike) * latSign;
        this.qRef[i] = this.qRef[i]! + latDelta * (1 - this.liftU) + swingAdd * this.liftU;
      } else {
        this.qRef[i] = this.qRef[i]! + latDelta;
      }
    }
    const spineLean = num('SQC_SLS_SPINE_LEAN', 0);
    if (spineLean !== 0) {
      for (const sn of ['spine1', 'spine2', 'spine3'] as const) {
        const i = body.dofByName(sn, 0);
        if (i >= 0) this.qRef[i] = (this.qRef[i] ?? 0) + dir * latSign * spineLean * this.shiftU;
      }
    }

    const liftHip = num('SQC_SLS_HIP_FLEX', this.opt.liftHip);
    const liftKnee = num('SQC_SLS_KNEE_FLEX', this.opt.liftKnee);
    const liftFoot = num('SQC_SLS_FOOT_COMP', this.opt.liftFoot);
    const setSwing = (name: string, ax: number, add: number, kp?: number, kd?: number): void => {
      const i = body.dofByName(name, ax);
      if (i < 0) return;
      this.qRef[i] = (this.qRef[i] ?? 0) + add;
      if (kp !== undefined) this.kp[i] = kp;
      if (kd !== undefined) this.kd[i] = kd;
    };
    setSwing(`hip_${swing}`, 2, liftHip * this.liftU);
    setSwing(`knee_${swing}`, 2, -liftKnee * this.liftU);
    setSwing(`foot_${swing}`, 2, liftFoot * this.liftU, 60, 5);

    const preload = !stanceContact ? 0
      : this.phase === 'prepare' ? 0
        : this.phase === 'shift' ? this.shiftU
          : this.phase === 'land' ? 1 - this.liftU : 1;
    const live = stanceContact && !swingContact && (
      this.phase === 'single' || (this.phase === 'lift' && this.liftU > 0.4)
      || (this.phase === 'land' && this.liftU > 0.15));
    if (st0 && (this.phase !== 'prepare' || this.latCmd !== 0)) {
      const f = computeFrontalFF({ world: w, dt, stage0: st0, stance, preload, live, targetAbd: this.targetAbd });
      this.frontal = f;
      this.spineFF = f.spineFF;
      this.ramp = preload;
      let trim = 0;
      if (stanceContact && this.phase !== 'prepare' && this.phase !== 'land') {
        const restZ = this.restFootZ ?? stanceFoot?.footZ ?? 0;
        const targetShZ = restZ * num('SQC_SLS_COM_TARGET_FRAC', 0.9);
        const e = st0.comZ - targetShZ;
        const cap = Math.abs(num('SQC_SLS_LAT_TRIM_CAP', 40));
        trim = Math.max(-cap, Math.min(cap,
          -num('SQC_SLS_LAT_TRIM_KP', 0) * e - num('SQC_SLS_LAT_TRIM_KD', 0) * st0.comVZ));
      }
      trim += num('SQC_SLS_HIP_TRIM_CONST', 0);
      this.hipTrim = trim;
      this.hipFF = f.hipFF + trim;
      injectHipAbductionFF(w, this.ff, stance, this.hipFF);
      injectTrunkLateralFF(w, this.ff, f.spineFF);
    } else {
      this.hipFF = 0;
      this.hipTrim = 0;
      this.spineFF = 0;
      this.frontal = null;
    }

    (globalThis as { __SQC_SLS_STATE?: unknown }).__SQC_SLS_STATE = {
      ...this.state(),
      t: +w.clock.toFixed(3),
      phaseT: +this.phaseT.toFixed(3),
      swingContact: swingContact ? 1 : 0,
      swingY: swingFoot ? +swingFoot.footY.toFixed(4) : null,
      support,
      latDelta: +latDelta.toFixed(4),
    };
    (globalThis as { __SQC_SLS_DBG?: unknown }).__SQC_SLS_DBG = {
      t: +w.clock.toFixed(3),
      phase: this.phase,
      stance,
      support,
      shiftU: +this.shiftU.toFixed(3),
      liftU: +this.liftU.toFixed(3),
      preload: +preload.toFixed(3),
      live: live ? 1 : 0,
      hipFF: +this.hipFF.toFixed(2),
      hipTrim: +this.hipTrim.toFixed(2),
      spineFF: +this.spineFF.toFixed(2),
      latCmd: +this.latCmd.toFixed(4),
      latDelta: +latDelta.toFixed(4),
      qRefHipL0: +(this.qRef[body.dofByName('hip_l', 0)] ?? 0).toFixed(4),
      qRefHipR0: +(this.qRef[body.dofByName('hip_r', 0)] ?? 0).toFixed(4),
      comZ: st0 ? +st0.comZ.toFixed(4) : null,
      comVZ: st0 ? +st0.comVZ.toFixed(3) : null,
      frontal: this.frontal,
    };

    return {
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support,
      copRef,
      mode: 'singleLegV2',
      kp: this.kp,
      kd: this.kd,
    };
  }

  private delegateStand(ctx: LowerBodyContext): LowerBodyOutput {
    return this.stand.step(ctx);
  }

  private finish(ctx: LowerBodyContext): LowerBodyOutput {
    this.active = false;
    this.phase = 'idle';
    const out: LowerBodyOutput = {
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support: 'both',
      mode: 'singleLegV2',
      kp: this.kp,
      kd: this.kd,
      delegate: true,
    };
    this.stand.reset();
    this.stanceSide = null;
    this.shiftU = 0;
    this.liftU = 0;
    this.entryQ = null;
    void ctx;
    return out;
  }
}
