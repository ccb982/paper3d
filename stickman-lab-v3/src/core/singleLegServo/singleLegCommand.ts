import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { buildStandStage2 } from '../standServo/standStage2';
import { solveStandStage1 } from '../standServo/standStage1';
import { computeFrontalFF, injectHipAbductionFF, injectTrunkLateralFF, resetFrontalFF, type FrontalFFOutput } from './frontalFF';
import { StandServoCommand } from '../standServo/standCommand';
import { computeSingleLegPostureTarget, assessSingleLegPosture } from './singleLegPosture';
import { solveSingleLegTemplate } from './singleLegTemplate';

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
  liftKnee: 1.32,
  liftHike: 0.10,
  liftFoot: -0.30,
  liftTime: 0.7,
  holdTime: 10.0,
  landTime: 0.7,
};

export type SingleLegDisturbanceSeverity = 'stable' | 'warn' | 'severe' | 'critical';
export interface SingleLegDisturbance {
  severity: SingleLegDisturbanceSeverity;
  direction: 'l' | 'r' | 'fwd' | 'back' | 'none';
  priority: 'support' | 'com' | 'attitude' | 'none';
  reasons: string[];
  comErrZ: number;
  comVZ: number;
  xcomMarginZ: number;
  trunkRoll: number;
  trunkPitch: number;
  trunkRollRate: number;
  trunkPitchRate: number;
  frictionUse: number;
  cwcMargin: number;
  slipSpeed: number;
  slip: boolean;
  gripState: string;
  supportOk: boolean;
}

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

const clampId = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

const priorityOf = (reasons: string[]): SingleLegDisturbance['priority'] => {
  if (reasons.some((r) => r === 'stance-lost' || r === 'grip-slipping' || r === 'grip-lost' || r === 'slip' || r === 'support-not-ok' || r === 'friction' || r === 'cwc')) return 'support';
  if (reasons.includes('xcom-margin') || reasons.includes('com-err') || reasons.includes('com-vel')) return 'com';
  if (reasons.includes('trunk-attitude') || reasons.includes('trunk-rate')) return 'attitude';
  return 'none';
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
  private stanceUnstableT = 0;
  private prevTrunkRoll = 0;
  private prevTrunkPitch = 0;
  private trunkRollRate = 0;
  private trunkPitchRate = 0;
  private disturbance: SingleLegDisturbance | null = null;
  private activeSpineLean = 0;
  private disturbanceScale = 1;
  private hipActive = 0;
  private trunkActive = 0;
  private comAWorld = 0;
  private preAct = 0;
  private pdCancelHip = 0;
  private pdCancelSpine = 0;
  private prevHipActiveCtl = 0;
  private prevTrunkActiveCtl = 0;
  private trunkUprightQ = 0;
  private hipReducedTau = 0;
  private comY0: number | null = null;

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
    this.stanceUnstableT = 0;
    this.prevTrunkRoll = 0;
    this.prevTrunkPitch = 0;
    this.trunkRollRate = 0;
    this.trunkPitchRate = 0;
    this.disturbance = null;
    this.activeSpineLean = 0;
    this.disturbanceScale = 1;
    this.hipActive = 0;
    this.trunkActive = 0;
    this.comAWorld = 0;
    this.preAct = 0;
    this.pdCancelHip = 0;
    this.pdCancelSpine = 0;
    this.prevHipActiveCtl = 0;
    this.prevTrunkActiveCtl = 0;
    this.trunkUprightQ = 0;
    this.hipReducedTau = 0;
    this.comY0 = null;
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
    this.stanceUnstableT = 0;
    this.prevTrunkRoll = 0;
    this.prevTrunkPitch = 0;
    this.trunkRollRate = 0;
    this.trunkPitchRate = 0;
    this.disturbance = null;
    this.activeSpineLean = 0;
    this.disturbanceScale = 1;
    this.hipActive = 0;
    this.trunkActive = 0;
    this.comAWorld = 0;
    this.preAct = 0;
    this.pdCancelHip = 0;
    this.pdCancelSpine = 0;
    this.prevHipActiveCtl = 0;
    this.prevTrunkActiveCtl = 0;
    this.trunkUprightQ = 0;
    this.hipReducedTau = 0;
    this.comY0 = null;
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
      this.comY0 = st0?.comY ?? null;
      const hipDof = body.dofByName(`hip_${stance}`, 0);
      const hipZ = hipDof >= 0 ? (body.dofs[hipDof]!.anchorWorld[2] ?? 0) : 0;
      this.targetAbd = Math.max(1, w.sk.massTotal * 9.81) * Math.abs(this.restFootZ - hipZ);
    }
    this.swingFreeT = swingContact ? 0 : this.swingFreeT + dt;
    this.stanceLostT = stanceContact ? 0 : this.stanceLostT + dt;

    const restZNow = this.restFootZ ?? stanceFoot?.footZ ?? 0;
    const targetFracNow = num('SQC_SLS_COM_TARGET_FRAC', 0.9);
    let targetShZNow = restZNow * targetFracNow;
    if (stanceFoot && Number.isFinite(stanceFoot.supportMinZ) && Number.isFinite(stanceFoot.supportMaxZ)
      && stanceFoot.supportMaxZ > stanceFoot.supportMinZ) {
      const halfSupport = 0.5 * (stanceFoot.supportMaxZ - stanceFoot.supportMinZ);
      targetShZNow = Math.max(stanceFoot.supportMinZ + 0.15 * halfSupport,
        Math.min(stanceFoot.supportMaxZ - 0.15 * halfSupport, targetShZNow));
    }
    const comErrZ = (st0?.comZ ?? 0) - targetShZNow;
    let trunkRoll = 0;
    let trunkPitch = 0;
    const trunkIdx = body.indexByKey.get('spine4');
    if (trunkIdx !== undefined) {
      const q = body.bodies[trunkIdx]!.rotation();
      trunkRoll = Math.atan2(2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.z * q.z));
      trunkPitch = Math.atan2(2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z));
    }
    if (dt > 0) {
      this.trunkRollRate += ((trunkRoll - this.prevTrunkRoll) / dt - this.trunkRollRate) * 0.35;
      this.trunkPitchRate += ((trunkPitch - this.prevTrunkPitch) / dt - this.trunkPitchRate) * 0.35;
    }
    this.prevTrunkRoll = trunkRoll;
    this.prevTrunkPitch = trunkPitch;
    let xcomMarginZ = 0;
    if (st0 && stanceFoot) {
      const omega = Math.sqrt(9.81 / Math.max(0.35, st0.comY));
      const xcomZ = st0.comZ + st0.comVZ / omega;
      xcomMarginZ = Math.min(xcomZ - stanceFoot.supportMinZ, stanceFoot.supportMaxZ - xcomZ);
    }
    const slip = !!stanceFoot?.slip;
    const gripState = stanceFoot?.gripState ?? 'unknown';
    const slipSpeed = stanceFoot?.slipSpeed ?? 0;
    const frictionUse = stanceFoot?.frictionUse ?? 0;
    const cwcMargin = stanceFoot?.cwcMargin ?? 0;
    const supportOk = stanceFoot ? !!stanceFoot.supportOk : stanceContact;
    const supportBad = !stanceContact || gripState === 'lost'
      || slipSpeed > Math.abs(num('SQC_SLS_SLIP_CRIT', 0.35));
    const supportFragile = gripState === 'slipping' || slip || !supportOk
      || frictionUse > Math.abs(num('SQC_SLS_FRICTION_WARN', 0.85))
      || cwcMargin < Math.abs(num('SQC_SLS_CWC_WARN', 0.05))
      || xcomMarginZ < Math.abs(num('SQC_SLS_XCOM_WARN', 0.02));
    const attitudeBad = Math.abs(trunkRoll) > num('SQC_SLS_TRUNK_WARN', 0.08)
      || Math.abs(trunkPitch) > num('SQC_SLS_TRUNK_WARN', 0.08);
    const reasons: string[] = [];
    if (!stanceContact) reasons.push('stance-lost');
    if (gripState === 'slipping') reasons.push('grip-slipping');
    if (gripState === 'lost') reasons.push('grip-lost');
    if (slip) reasons.push('slip');
    if (!supportOk) reasons.push('support-not-ok');
    if (frictionUse > Math.abs(num('SQC_SLS_FRICTION_WARN', 0.85))) reasons.push('friction');
    if (cwcMargin < Math.abs(num('SQC_SLS_CWC_WARN', 0.05))) reasons.push('cwc');
    if (xcomMarginZ < Math.abs(num('SQC_SLS_XCOM_WARN', 0.02))) reasons.push('xcom-margin');
    if (Math.abs(comErrZ) > Math.abs(num('SQC_SLS_COM_WARN', 0.035))) reasons.push('com-err');
    if (attitudeBad) reasons.push('trunk-attitude');
    let severity: SingleLegDisturbanceSeverity = 'stable';
    if (supportBad) severity = 'critical';
    else if (supportFragile || Math.abs(comErrZ) > 0.05 || Math.abs(trunkRoll) > 0.16) severity = 'severe';
    else if (reasons.length > 0) severity = 'warn';
    const priority = priorityOf(reasons);
    const direction: SingleLegDisturbance['direction'] = supportBad || supportFragile
      ? (stance === 'l' ? 'r' : 'l')
      : Math.abs(comErrZ) > Math.abs(num('SQC_SLS_COM_WARN', 0.035))
        ? (comErrZ > 0 ? (stance === 'l' ? 'l' : 'r') : (stance === 'l' ? 'r' : 'l'))
        : 'none';
    this.disturbance = {
      severity, direction, priority, reasons,
      comErrZ, comVZ: st0?.comVZ ?? 0, xcomMarginZ,
      trunkRoll, trunkPitch,
      trunkRollRate: this.trunkRollRate, trunkPitchRate: this.trunkPitchRate,
      frictionUse, cwcMargin, slipSpeed, slip, gripState, supportOk,
    };
    const supportGuardBad = !stanceContact || gripState === 'lost'
      || slipSpeed > Math.abs(num('SQC_SLS_SLIP_CRIT', 0.35))
      || xcomMarginZ < -Math.abs(num('SQC_SLS_XCOM_FALL', 0.04))
      || Math.abs(trunkRoll) > Math.abs(num('SQC_SLS_TRUNK_FALL', 0.45));
    this.stanceUnstableT = (this.phase === 'single' || (this.phase === 'lift' && (this.liftU > 0.05 || this.phaseT > 0.1)))
      && supportGuardBad
      ? this.stanceUnstableT + dt
      : 0;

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
      if (this.stanceUnstableT > Math.abs(num('SQC_SLS_UNSTABLE_LAND_T', 0.30))) {
        this.phase = 'land'; this.phaseT = 0;
      } else if (this.phaseT >= this.opt.liftTime * 0.8 && !swingContact) {
        this.phase = 'single'; this.phaseT = 0; this.liftU = 1;
      } else if (this.phaseT >= this.opt.liftTime + 1.5) {
        this.phase = 'land'; this.phaseT = 0;
      }
    } else if (this.phase === 'single') {
      this.shiftU = 1;
      this.liftU = 1;
      if (this.stanceLostT > 0.08 || this.stanceUnstableT > Math.abs(num('SQC_SLS_UNSTABLE_LAND_T', 0.16))) {
        this.phase = 'land'; this.phaseT = 0;
      } else if (this.phaseT >= this.opt.holdTime) {
        this.phase = 'land'; this.phaseT = 0;
      }
    } else if (this.phase === 'land') {
      this.shiftU = 1;
      this.liftU = 1 - smooth(this.phaseT / Math.max(1e-3, this.opt.landTime));
      if (this.phaseT >= this.opt.landTime && (swingContact || this.phaseT >= this.opt.landTime + 1.2)) {
        return this.finish(ctx);
      }
    }

    const dist = this.disturbance;
    const activeOn = !!dist && this.phase !== 'prepare' && this.phase !== 'idle';
    const distSeverity = dist?.severity === 'critical' ? 0.65
      : dist?.severity === 'warn' ? 1.15
        : dist?.severity === 'severe' ? 1.25
          : 1;
    this.disturbanceScale = activeOn ? distSeverity : 1;
    const rightingOn = num('SQC_SLS_RIGHTING', 1) !== 0;
    const s2 = buildStandStage2(w, this.entryQ, this.elapsed, dt, ctx.upperOnly === true, rightingOn ? undefined : 0.45, { skipHip: num('SQC_SLS_RIGHT_SKIP_HIP', 0) !== 0, skipSym: num('SQC_SLS_RIGHT_SKIP_SYM', 0) !== 0 });
    this.qRef.set(s2.qRef);
    this.kp.set(s2.kp);
    this.kd.set(s2.kd);
    if (num('SQC_SLS_POSTURE_PD', 1) !== 0 && num('SQC_SLS_HIP_REDUCED', 1) !== 0) {
      const pNow = computeSingleLegPostureTarget({ stance, restFootZ: this.restFootZ ?? stanceFoot?.footZ ?? 0 });
      const kIdx = body.dofByName(`knee_${stance}`, 2);
      if (kIdx >= 0) {
        this.qRef[kIdx] = -pNow.stanceKneeFlexRad;
        this.kp[kIdx] = Math.max(this.kp[kIdx] ?? 0, Math.abs(num('SQC_SLS_POSTURE_KNEE_KP', 300)));
        this.kd[kIdx] = Math.max(this.kd[kIdx] ?? 0, Math.abs(num('SQC_SLS_POSTURE_KNEE_KD', 20)));
      }
      for (const sn of ['spine1', 'spine2', 'spine3'] as const) {
        const si = body.dofByName(sn, 0);
        if (si >= 0) {
          this.qRef[si] = 0;
          this.kp[si] = Math.max(this.kp[si] ?? 0, Math.abs(num('SQC_SLS_POSTURE_SPINE_KP', 200)));
          this.kd[si] = Math.max(this.kd[si] ?? 0, Math.abs(num('SQC_SLS_POSTURE_SPINE_KD', 20)));
        }
      }
    }
    this.ff.fill(0);
    this.tauGravity.fill(0);

    let support: LowerBodyOutput['support'] = 'none';
    let copRef: LowerBodyOutput['copRef'];
    const templateSupport = st0 ? solveSingleLegTemplate({
      w,
      st0,
      stance,
      restFootZ: this.restFootZ ?? stanceFoot?.footZ ?? 0,
      trunkRoll,
      trunkRollRate: this.trunkRollRate,
    }) : null;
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
      const templateSupportOn = templateSupport && stanceFoot && !ctx.upperOnly && num('SQC_SLS_TEMPLATE_SUPPORT', 0) !== 0;
      let supportTargetForS1: { copX?: number; copZ?: number; fz?: number } | undefined;
      if (templateSupportOn) {
        supportTargetForS1 = {
          copX: stanceFoot!.footX,
          copZ: templateSupport!.copClampedZ,
          fz: templateSupport!.weight,
        };
      } else if (num('SQC_SLS_VERTICAL_SUPPORT', 1) !== 0 && st0 && !ctx.upperOnly) {
        const mNow = Math.max(1, w.sk.massTotal);
        const mgV = mNow * 9.81;
        const targetY = this.comY0 ?? st0.comY;
        const yErr = targetY - st0.comY;
        const vy = st0.comVY ?? 0;
        const kY = Math.abs(num('SQC_SLS_VERT_KP', 20));
        const dY = Math.abs(num('SQC_SLS_VERT_KD', 6));
        const fzDes = Math.max(0.4 * mgV, Math.min(1.6 * mgV, mgV + mNow * (kY * yErr - dY * vy)));
        supportTargetForS1 = { fz: fzDes };
      }
      const s1 = solveStandStage1(w, s1Stage0, dt, supportTargetForS1);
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
    const reducedHipMode = num('SQC_SLS_HIP_REDUCED', 1) !== 0 && !!st0
      && (this.phase === 'lift' || this.phase === 'single' || this.phase === 'land');
    const reducedKeepAdd = reducedHipMode && num('SQC_SLS_HIP_REDUCED_KEEP', 1) !== 0;
    const additiveOff = reducedHipMode && !reducedKeepAdd;
    if (this.phase !== 'prepare') {
      const restZ = this.restFootZ ?? stanceFoot?.footZ ?? 0;
      const targetShZ = restZ * num('SQC_SLS_COM_TARGET_FRAC', 0.9);
      const shiftDist = dir * (targetShZ - (this.comZ0 ?? st0?.comZ ?? 0));
      const errZ = dir * (targetShZ - (st0?.comZ ?? 0));
      const velZ = dir * (st0?.comVZ ?? 0);
      const maxLat = Math.abs(num('SQC_SLS_LAT_MAX', 0.30));
      const desiredRaw = num('SQC_SLS_LAT_KFF', 0.8) * shiftDist
        + num('SQC_SLS_LAT_KP', 0.5) * errZ
        - num('SQC_SLS_LAT_KD', 0.5) * velZ;
      const desired = Math.max(-maxLat, Math.min(maxLat, desiredRaw * this.disturbanceScale));
      const aLat = 1 - Math.exp(-dt / Math.max(0.02, Math.abs(num('SQC_SLS_LAT_LP', 0.10))));
      this.latCmd += (desired - this.latCmd) * aLat;
    } else {
      this.latCmd = 0;
    }
    const latDelta = additiveOff ? 0 : dir * latSign * (this.latCmd + num('SQC_SLS_LAT_FF', 0) * (this.phase === 'prepare' ? 0 : 1));
    const swingTuck = Math.abs(num('SQC_SLS_SWING_TUCK', 0.05)) * this.liftU;
    const swingHike = Math.abs(num('SQC_SLS_SWING_HIKE', 0.10)) * this.liftU;
    let swingLegalDq = 0;
    if (swingFoot) {
      const swSign = swing === 'l' ? 1 : -1;
      const swFootBody = body.indexByKey.get(`foot_${swing}`);
      const hipIdx = body.dofByName(`hip_${swing}`, 0);
      if (swFootBody !== undefined && hipIdx >= 0) {
        const sp = body.bodies[swFootBody]!.translation();
        const hipDof = body.dofs[hipIdx]!;
        const halfW = Math.max(0.06, Math.abs(this.restFootZ ?? 0.16));
        const minOwn = Math.abs(num('SQC_SLS_SWING_KIN_MIN_OWN', 0.02));
        const maxOwn = Math.abs(num('SQC_SLS_SWING_KIN_MAX_OWN', 0.90 * halfW));
        const own = sp.z * swSign;
        const targetZ = swSign * halfW * Math.abs(num('SQC_SLS_SWING_KIN_FRAC', 1.0));
        if (own < minOwn || own > maxOwn) {
          const ax = hipDof.axisWorld;
          const an = hipDof.anchorWorld;
          const rx = sp.x - (an[0] ?? 0);
          const ry = sp.y - (an[1] ?? 0);
          const dzPerDq = (ax[0] ?? 0) * ry - (ax[1] ?? 0) * rx;
          if (Math.abs(dzPerDq) > 1e-4) {
            const gain = num('SQC_SLS_SWING_KIN_GAIN', 4.0);
            const maxDq = Math.abs(num('SQC_SLS_SWING_KIN_MAXDQ', 1.0));
            swingLegalDq = Math.max(-maxDq, Math.min(maxDq, gain * (targetZ - sp.z) / dzPerDq));
          }
        }
      }
    }
    for (const side of ['l', 'r'] as const) {
      const i = body.dofByName(`hip_${side}`, 0);
      if (i < 0 || !(this.kp[i]! > 0)) continue;
      if (side === swing) {
        const swingAdd = (-dir * swingTuck + dir * swingHike) * latSign;
        this.qRef[i] = this.qRef[i]! + latDelta * (1 - this.liftU) + (swingAdd + swingLegalDq) * this.liftU;
      } else {
        this.qRef[i] = this.qRef[i]! + latDelta
          + dir * num('SQC_SLS_STANCE_HIP_QBIAS', 0) * (this.phase === 'lift' || this.phase === 'single' ? 1 : 0);
      }
    }
    const restZLean = this.restFootZ ?? stanceFoot?.footZ ?? 0;
    const targetZLean = restZLean * num('SQC_SLS_COM_TARGET_FRAC', 0.9);
    const errZLean = dir * (targetZLean - (st0?.comZ ?? 0));
    const velZLean = dir * (st0?.comVZ ?? 0);
    const autoSpineMax = Math.abs(num('SQC_SLS_SPINE_AUTO_MAX', 0.18));
    const autoSpineRaw = num('SQC_SLS_SPINE_AUTO_KP', 1.4) * errZLean
      - num('SQC_SLS_SPINE_AUTO_KD', 0.30) * velZLean;
    const autoSpine = additiveOff ? 0 : Math.max(-autoSpineMax, Math.min(autoSpineMax, autoSpineRaw * this.disturbanceScale));
    this.activeSpineLean = this.phase === 'prepare' ? 0 : autoSpine * this.shiftU;
    const spineLean = num('SQC_SLS_SPINE_LEAN', 0) + this.activeSpineLean;
    if (spineLean !== 0) {
      for (const sn of ['spine1', 'spine2', 'spine3'] as const) {
        const i = body.dofByName(sn, 0);
        if (i >= 0) {
          this.qRef[i] = (this.qRef[i] ?? 0) + dir * latSign * spineLean * this.shiftU;
          this.kp[i] = Math.max(this.kp[i] ?? 0, Math.abs(num('SQC_SLS_SPINE_AUTO_KP_PD', 240)));
          this.kd[i] = Math.max(this.kd[i] ?? 0, Math.abs(num('SQC_SLS_SPINE_AUTO_KD_PD', 36)));
        }
      }
    }

    if (!additiveOff && this.phase !== 'prepare') {
      const uprightQMax = Math.abs(num('SQC_SLS_TRUNK_UPRIGHT_Q_MAX', 0.06));
      const uprightQ = Math.max(-uprightQMax, Math.min(uprightQMax,
        Math.abs(num('SQC_SLS_TRUNK_UPRIGHT_Q_KP', 0.12)) * (dir * trunkRoll)
        + Math.abs(num('SQC_SLS_TRUNK_UPRIGHT_Q_KD', 0.02)) * (dir * this.trunkRollRate)));
      this.trunkUprightQ = uprightQ * this.shiftU;
      for (const sn of ['spine1', 'spine2', 'spine3'] as const) {
        const i = body.dofByName(sn, 0);
        if (i >= 0) {
          this.qRef[i] = (this.qRef[i] ?? 0) + this.trunkUprightQ;
          this.kp[i] = Math.max(this.kp[i] ?? 0, Math.abs(num('SQC_SLS_SPINE_AUTO_KP_PD', 240)));
          this.kd[i] = Math.max(this.kd[i] ?? 0, Math.abs(num('SQC_SLS_SPINE_AUTO_KD_PD', 36)));
        }
      }
    } else {
      this.trunkUprightQ = 0;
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
    const live = stanceContact && (
      this.phase === 'single'
      || (this.phase === 'lift' && this.liftU > 0.4 && !swingContact)
      || (this.phase === 'land' && this.liftU > 0.15));
    if (!additiveOff && st0 && (this.phase !== 'prepare' || this.latCmd !== 0)) {
      const f = computeFrontalFF({ world: w, dt, stage0: st0, stance, preload, live, targetAbd: this.targetAbd, hipShareOverride: num('SQC_SLS_HIP_SHARE_ACTIVE', 0.60) });
      this.frontal = f;
      this.ramp = preload;
      let trim = 0;
      if (stanceContact && this.phase !== 'prepare' && this.phase !== 'land') {
        const restZ = this.restFootZ ?? stanceFoot?.footZ ?? 0;
        const targetShZ = restZ * num('SQC_SLS_COM_TARGET_FRAC', 0.9);
        const e = st0.comZ - targetShZ;
        const cap = Math.abs(num('SQC_SLS_LAT_TRIM_CAP', 60));
        trim = Math.max(-cap, Math.min(cap,
          this.disturbanceScale * (-num('SQC_SLS_LAT_TRIM_KP', 35) * e - num('SQC_SLS_LAT_TRIM_KD', 6) * st0.comVZ)));
      }
      trim += num('SQC_SLS_HIP_TRIM_CONST', 0);
      let hipActive = 0;
      let trunkActive = 0;
      let comAWorld = 0;
      let preAct = 0;
      if (this.phase === 'shift' || this.phase === 'lift' || this.phase === 'single' || this.phase === 'land') {
        preAct = this.phase === 'shift'
          ? smooth(this.phaseT / Math.max(0.1, this.opt.shiftTime * Math.abs(num('SQC_SLS_PREACT_FRAC', 0.75)))) * Math.abs(num('SQC_SLS_PREACT_GAIN', 0.9))
          : 1;
        const targetShZ = targetShZNow;
        const omega = Math.sqrt(9.81 / Math.max(0.35, st0.comY));
        const dcmZ = st0.comZ + st0.comVZ / omega;
        const eD = targetShZ - dcmZ;
        const aMax = Math.abs(num('SQC_SLS_COM_A_MAX_FRAC_G', 0.36)) * 9.81;
        const kpA = Math.abs(num('SQC_SLS_COM_A_KP_FRAC', 0.80)) * omega * omega;
        const kdA = Math.abs(num('SQC_SLS_COM_A_KD_FRAC', 0.62)) * 2.0 * omega;
        comAWorld = Math.max(-aMax, Math.min(aMax, kpA * eD - kdA * st0.comVZ));
        const stanceSign = stance === 'l' ? 1 : -1;
        const aToward = comAWorld * stanceSign;
        const eToward = stanceSign * (targetShZ - st0.comZ);
        const velToward = stanceSign * st0.comVZ;
        const mass = Math.max(1, w.sk.massTotal);
        const lever = Math.max(0.3, st0.comY);
        const tauCom = mass * lever * aToward
          + mass * 9.81 * Math.abs(num('SQC_SLS_COM_A_TAU_P_FRAC', 0.116)) * eToward
          - mass * lever * omega * Math.abs(num('SQC_SLS_COM_A_TAU_D_FRAC', 0.18)) * velToward;
        const tauCap = Math.abs(num('SQC_SLS_COM_ACTIVE_TAU_CAP', 180));
        const tauActive = Math.max(-tauCap, Math.min(tauCap, tauCom * this.disturbanceScale * preAct));
        const hipIdxForCap = body.dofByName(`hip_${stance}`, 0);
        const hipMax = Math.max(20, body.dofs[hipIdxForCap]?.tauMax ?? 200);
        const hipActCap = Math.abs(num('SQC_SLS_HIP_ACTIVE_CAP_FRAC', 0.55)) * hipMax;
        const spineIdx = body.dofByName('spine1', 0);
        const spineMax = Math.max(20, body.dofs[spineIdx]?.tauMax ?? 114);
        const trunkActCap = Math.abs(num('SQC_SLS_TRUNK_ACTIVE_CAP_FRAC', 2.0)) * spineMax;
        const hipShareAct = Math.abs(num('SQC_SLS_HIP_ACTIVE_SHARE', 0.55));
        hipActive = Math.max(-hipActCap, Math.min(hipActCap, hipShareAct * tauActive));
        trunkActive = Math.max(-trunkActCap, Math.min(trunkActCap, (1 - hipShareAct) * tauActive * Math.abs(num('SQC_SLS_TRUNK_ACTIVE_GAIN', 1.25))));
        const rollAssist = spineMax * (
          Math.abs(num('SQC_SLS_TRUNK_ROLL_KP_FRAC', 0.526)) * (dir * trunkRoll)
          + Math.abs(num('SQC_SLS_TRUNK_ROLL_KD_FRAC', 0.105)) * (dir * this.trunkRollRate));
        trunkActive = Math.max(-trunkActCap, Math.min(trunkActCap, trunkActive + rollAssist));
        const rtdRate = Math.abs(num('SQC_SLS_RTD_RATE', 8.0));
        const maxHipStep = hipMax * rtdRate * dt;
        const maxTrunkStep = (spineMax / 0.40) * rtdRate * dt;
        hipActive = Math.max(this.prevHipActiveCtl - maxHipStep, Math.min(this.prevHipActiveCtl + maxHipStep, hipActive));
        trunkActive = Math.max(this.prevTrunkActiveCtl - maxTrunkStep, Math.min(this.prevTrunkActiveCtl + maxTrunkStep, trunkActive));
        this.prevHipActiveCtl = hipActive;
        this.prevTrunkActiveCtl = trunkActive;
      }
      this.preAct = preAct;
      this.hipTrim = trim;
      this.hipActive = hipActive;
      this.trunkActive = trunkActive;
      const activeSign = stance === 'l' ? 1 : -1;
      const hipTotal = f.hipFF + trim + activeSign * hipActive;
      const spineTotal = f.spineFF + activeSign * trunkActive;
      this.hipFF = hipTotal;
      this.spineFF = spineTotal;
      injectHipAbductionFF(w, this.ff, stance, hipTotal);
      injectTrunkLateralFF(w, this.ff, spineTotal);
      this.comAWorld = comAWorld;
      this.pdCancelHip = 0;
      this.pdCancelSpine = 0;
      const cancelOpposingPD = (idx: number, target: number): number => {
        if (idx < 0 || !Number.isFinite(target) || target === 0) return 0;
        const dof = body.dofs[idx];
        if (!dof) return 0;
        const kp = this.kp[idx] ?? 0;
        const kd = this.kd[idx] ?? 0;
        const pd = kp * ((this.qRef[idx] ?? 0) - dof.angle) - kd * dof.vel;
        if (pd * target < 0) {
          this.ff[idx] = (this.ff[idx] ?? 0) - pd;
          return pd;
        }
        return 0;
      };
      this.pdCancelHip = cancelOpposingPD(body.dofByName(`hip_${stance}`, 0), hipTotal);
      for (const [sn, wt] of [['spine1', 0.40], ['spine2', 0.35], ['spine3', 0.25]] as const) {
        this.pdCancelSpine += cancelOpposingPD(body.dofByName(sn, 0), spineTotal * wt);
      }
    } else {
      this.hipFF = 0;
      this.hipTrim = 0;
      this.hipActive = 0;
      this.trunkActive = 0;
      this.comAWorld = 0;
      this.preAct = 0;
      this.pdCancelHip = 0;
      this.pdCancelSpine = 0;
      this.prevHipActiveCtl = 0;
      this.prevTrunkActiveCtl = 0;
      this.trunkUprightQ = 0;
      this.hipReducedTau = 0;
      this.comY0 = null;
    this.comY0 = null;
      this.spineFF = 0;
      this.frontal = null;
    }

    const postureTarget = computeSingleLegPostureTarget({
      stance,
      restFootZ: this.restFootZ ?? stanceFoot?.footZ ?? 0,
    });
    const template = st0 ? solveSingleLegTemplate({
      w,
      st0,
      stance,
      restFootZ: this.restFootZ ?? stanceFoot?.footZ ?? 0,
      trunkRoll,
      trunkRollRate: this.trunkRollRate,
    }) : null;
    const postureHipIdx = body.dofByName(`hip_${stance}`, 0);
    const postureKneeIdx = body.dofByName(`knee_${stance}`, 2);
    const postureSpineIdx = body.dofByName('spine1', 0);
    const postureAssessment = assessSingleLegPosture({
      target: postureTarget,
      stanceHipAxis0Rad: postureHipIdx >= 0 ? (body.dofs[postureHipIdx]?.angle ?? 0) : 0,
      stanceKneeAxis2Rad: postureKneeIdx >= 0 ? (body.dofs[postureKneeIdx]?.angle ?? 0) : 0,
      spineAxis0Rad: postureSpineIdx >= 0 ? (body.dofs[postureSpineIdx]?.angle ?? 0) : 0,
      trunkRollRad: trunkRoll,
      swingFootZ: swingFoot?.footZ ?? 0,
      swingFootY: swingFoot?.footY ?? 0,
    });
    if (reducedHipMode) {
      const hipIdxR = body.dofByName(`hip_${stance}`, 0);
      const hipDofR = hipIdxR >= 0 ? body.dofs[hipIdxR] : undefined;
      if (hipDofR) {
        let errToStance = st0 ? dir * (targetShZNow - st0.comZ) : 0;
        const baseHipMag = Math.abs(num('SQC_SLS_HIP_REDUCED_TARGET', 0.13));
        const hipAngKp = num('SQC_SLS_HIP_REDUCED_ANG_KP', 2.0);
        const hipMag = Math.max(Math.abs(num('SQC_SLS_HIP_REDUCED_MIN', 0.05)),
          Math.min(Math.abs(num('SQC_SLS_HIP_REDUCED_MAX', 0.55)), baseHipMag + hipAngKp * errToStance));
        const targetHip = dir * hipMag;
        const kpR = Math.abs(num('SQC_SLS_HIP_REDUCED_KP', 600));
        const kdR = Math.abs(num('SQC_SLS_HIP_REDUCED_KD', 40));
        const kComR = Math.abs(num('SQC_SLS_HIP_REDUCED_COM_KP', 0));
        const kdComR = Math.abs(num('SQC_SLS_HIP_REDUCED_COM_KD', 0));
        const comSignR = num('SQC_SLS_HIP_REDUCED_COM_SIGN', 1) >= 0 ? 1 : -1;
        const tauComR = st0 ? comSignR * (kComR * (targetShZNow - st0.comZ) - kdComR * st0.comVZ) : 0;
        const pelvisRollR = st0 && Number.isFinite(st0.pelvisRoll) ? st0.pelvisRoll : trunkRoll;
        const tauRollR = -Math.abs(num('SQC_SLS_HIP_REDUCED_PELVIS_KP', 300)) * pelvisRollR
          - Math.abs(num('SQC_SLS_HIP_REDUCED_ROLL_KP', 300)) * trunkRoll
          - Math.abs(num('SQC_SLS_HIP_REDUCED_ROLL_KD', 80)) * this.trunkRollRate;
        const tauDes = kpR * (targetHip - hipDofR.angle) - kdR * hipDofR.vel + tauComR + tauRollR
          + num('SQC_SLS_HIP_REDUCED_BIAS', 0);
        const kpPd = this.kp[hipIdxR] ?? 0;
        const kdPd = this.kd[hipIdxR] ?? 0;
        const pdTerm = kpPd * ((this.qRef[hipIdxR] ?? 0) - hipDofR.angle) - kdPd * hipDofR.vel;
        this.ff[hipIdxR] = clampId(tauDes, -hipDofR.tauMax, hipDofR.tauMax) - pdTerm;
        this.hipReducedTau = tauDes;
      }
    } else this.hipReducedTau = 0;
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
      hipActive: +this.hipActive.toFixed(2),
      trunkActive: +this.trunkActive.toFixed(2),
      comAWorld: +this.comAWorld.toFixed(3),
      preAct: +this.preAct.toFixed(3),
      pdCancelHip: +this.pdCancelHip.toFixed(2),
      pdCancelSpine: +this.pdCancelSpine.toFixed(2),
      hipReducedTau: +this.hipReducedTau.toFixed(1),
      posture: { target: postureTarget, assessment: postureAssessment },
      template: template ? {
        omega: +template.omega.toFixed(3),
        dcmZ: +template.dcmZ.toFixed(4),
        targetComZ: +template.targetComZ.toFixed(4),
        copDesiredZ: +template.copDesiredZ.toFixed(4),
        copClampedZ: +template.copClampedZ.toFixed(4),
        cpErrorZ: +template.cpErrorZ.toFixed(4),
        cpRateZ: +template.cpRateZ.toFixed(3),
        hipStaticTorque: +template.hipStaticTorque.toFixed(1),
        hipDynamicTorque: +template.hipDynamicTorque.toFixed(1),
        hipTorque: +template.hipTorque.toFixed(1),
        hipLever: +template.hipLever.toFixed(4),
      } : null,
      trunkUprightQ: +this.trunkUprightQ.toFixed(4),
      spineFF: +this.spineFF.toFixed(2),
      latCmd: +this.latCmd.toFixed(4),
      latDelta: +latDelta.toFixed(4),
      qRefHipL0: +(this.qRef[body.dofByName('hip_l', 0)] ?? 0).toFixed(4),
      qRefHipR0: +(this.qRef[body.dofByName('hip_r', 0)] ?? 0).toFixed(4),
      comZ: st0 ? +st0.comZ.toFixed(4) : null,
      comVZ: st0 ? +st0.comVZ.toFixed(3) : null,
      targetShZ: +targetShZNow.toFixed(4),
      supportMinZ: stanceFoot && Number.isFinite(stanceFoot.supportMinZ) ? +stanceFoot.supportMinZ.toFixed(4) : null,
      supportMaxZ: stanceFoot && Number.isFinite(stanceFoot.supportMaxZ) ? +stanceFoot.supportMaxZ.toFixed(4) : null,
      disturbance: this.disturbance,
      activeSpineLean: +this.activeSpineLean.toFixed(4),
      disturbanceScale: +this.disturbanceScale.toFixed(2),
      stanceUnstableT: +this.stanceUnstableT.toFixed(3),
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
    this.disturbance = null;
    this.prevHipActiveCtl = 0;
    this.prevTrunkActiveCtl = 0;
    this.trunkUprightQ = 0;
    this.hipReducedTau = 0;
    this.comY0 = null;
    this.activeSpineLean = 0;
    this.stanceUnstableT = 0;
    this.shiftU = 0;
    this.liftU = 0;
    this.entryQ = null;
    void ctx;
    return out;
  }
}
