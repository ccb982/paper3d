import type { LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import { computeSupportCapabilitySnapshot } from '../servo/supportCapability';
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { World } from '../world';
import { qConj, qFromRotVec, qMul } from '../quat';
import { buildStandStage2 } from '../standServo/standStage2';
import { StandServoCommand } from '../standServo/standCommand';
import { getStandHomeFootYaw } from '../standServo/standRighting';
import {
  captureFoot, clamp, DEG, legIndices, mix, SingleLegFootPath, smooth, worldAngles,
  type LandingFoot, type LegIndices, type V3,
} from './singleLegFootPath';
import type { SingleLegSide } from './singleLegPosture';
import { addWorldMoment } from './singleLegSupport';
import { SingleLegUpperBody } from './singleLegUpperBody';
import type { SingleLegState } from './singleLegReducedCommand';
import { computeWalkStage2, type WalkStage2Result } from './walkStage2';
import { WalkStepMarkers } from '../walkServo/walkStepMarkers';
import type { StepKind, StepPlan } from '../walkServo/walkStepPlan';
import { planCruiseStep } from '../walkServo/stepPlanner';
import { planCruiseFoothold, planStopFoothold, predictCruiseTouchdown, type FootholdPlanResult, type StopFootholdResult } from '../walkServo/footholdPlanner';
import { WalkMomentumController, type MomentumLevel, type WalkMomentumOutput } from '../walkServo/walkMomentum';
import {
  initTurnGeometry, planTurnFootstep, resolveTurnOptions, resolveTurnYawAuthority, rotYaw, turnLegHeading, turnStepCount, turnYawAtStep, turnYawDoubleLead, turnYawHold, turnYawSwing, turnYawSwingRange,
  type TurnGeometry, type WalkTurnOptions,
} from '../walkServo/turnPlanner';
import { allocatePlantedYaw, PLANTED_YAW_HIP_MAX } from '../walkServo/turnYaw';
import { resolveTurnDoubleEnd, resolveTurnSingleSupportTarget } from '../walkServo/stepCommand';
import { allocateTwoFootCop, comCenterTarget, turnSupportInnerLocal } from '../walkServo/supportCommand';
import { solveWalkStage1 } from '../walkServo/walkStage1';
import { propose, PRI } from '../proposalBus';

const envNum = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const v = Number(env[k]);
  return Number.isFinite(v) ? v : d;
};
const G = 9.81;

interface EngineOutput {
  out: LowerBodyOutput;
  state: SingleLegState;
}

interface ContactAnchor {
  foot: LandingFoot;
  path: SingleLegFootPath;
  joints: LegIndices;
  capturedAt: number;
}

interface ContactWrench {
  side: SingleLegSide;
  foot: Stage0FootState;
  joints: LegIndices;
  share: number;
  cop: { x: number; z: number };
}

interface TurnTouchdownDebug {
  predicted: { x: number; z: number; vx: number; vz: number };
  captureX: number;
  captureZ: number;
  correctionX: number;
  correctionZ: number;
}
interface FootholdDebug {
  source: 'cruise' | 'stop' | 'turn';
  plan: StepPlan;
  prediction?: FootholdPlanResult['prediction'];
  turn?: TurnTouchdownDebug;
  stop?: { feasible: boolean; alignCovered: boolean; hull: { minX: number; maxX: number; minZ: number; maxZ: number } };
}

const other = (s: SingleLegSide): SingleLegSide => (s === 'l' ? 'r' : 'l');
const nlerpQ = (a: { x: number; y: number; z: number; w: number }, b: { x: number; y: number; z: number; w: number }, t: number) => {
  const sign = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  const x = mix(a.x, sign * b.x, t), y = mix(a.y, sign * b.y, t), z = mix(a.z, sign * b.z, t), w = mix(a.w, sign * b.w, t);
  const n = Math.hypot(x, y, z, w) || 1;
  return { x: x / n, y: y / n, z: z / n, w: w / n };
};
const sideSign = (s: SingleLegSide): number => (s === 'l' ? 1 : -1);
type P2 = { x: number; z: number };
const projectToPolygon = (p: P2, poly: readonly P2[]): P2 => {
  if (poly.length === 0) return p;
  if (poly.length === 1) return { x: poly[0]!.x, z: poly[0]!.z };
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  const ccw = area >= 0;
  if (poly.length >= 3) {
    let inside = true;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      const cr = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
      if ((ccw && cr < -1e-9) || (!ccw && cr > 1e-9)) { inside = false; break; }
    }
    if (inside) return p;
  }
  let best = { x: poly[0]!.x, z: poly[0]!.z }, bestD = Infinity;
  const nSeg = poly.length === 2 ? 1 : poly.length;
  for (let i = 0; i < nSeg; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const vx = b.x - a.x, vz = b.z - a.z;
    const vv = vx * vx + vz * vz;
    const t = vv > 1e-18 ? clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / vv, 0, 1) : 0;
    const c = { x: a.x + vx * t, z: a.z + vz * t };
    const dd = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
    if (dd < bestD) { bestD = dd; best = c; }
  }
  return best;
};

/**
 * Product fast walker. It uses the measured contact feet as anchors, a periodic
 * alternating swing schedule, and a capture-point support wrench. It is used
 * only by the new app request (targetSpeed > 0); the legacy walk buttons keep
 * using the original state machine.
 */
export class FastWalkEngine {
  private readonly ff: Float64Array;
  private readonly unusedGravity: Float64Array;
  private readonly w: World;
  private upperRef: SingleLegUpperBody | null = null;
  private planQ: Float64Array | null = null;
  private pelvis0: V3 = [0, 0, 0];
  private pelvisYaw0 = 0;
  private pelvisQ0 = { x: 0, y: 0, z: 0, w: 1 };
  private ikPos: V3 = [0, 0, 0];
  private ikQ = { x: 0, y: 0, z: 0, w: 1 };
  private ready = false;
  private t = 0;
  private phase: SingleLegState['phase'] = 'prepare';
  private phaseT = 0;
  private stance: SingleLegSide;
  private swing: SingleLegSide;
  private initialStanceSign: number;
  private lanes: { l: number; r: number } = { l: 0.065, r: -0.065 };
  private midZ = 0;
  private prepEnd = 1.2;
  private prepActive = true;
  private prepReadyT = 0;
  private walkStartT = 0;
  private prepZ0 = 0;
  private prepZ1 = 0;
  private prepV1 = 0;
  private xHold = 0;
  private groundY = 0;
  private anchors: Partial<Record<SingleLegSide, ContactAnchor>> = {};
  private mode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold' = 'prep';
  private modeT = 0;
  private transferGoodT = 0;
  private transferLostT = 0;
  private doubleGoodT = 0;
  private doublePhase: 'correct' | 'unload' | null = null;
  private correctedStepId = 0;
  private unloadT = 0;
  private unloadContactLost = 0;
  private readonly stage2Enabled: boolean;
  private stage2Last: WalkStage2Result | null = null;
  private gateDebug: unknown = null;
  private stage2Applied: unknown = null;
  private swingStartT = 0;
  private swingStart: V3 = [0, 0, 0];
  private swingYaw = 0;
  private swingTargetYaw = 0;
  private turnTouchSettleT = 0;
  /** 每只脚的标准朝向（世界初始站姿）；每个摆动步都朝它收敛，避免落地扭转逐步累积。 */
  private footYawRef: { l: number; r: number } = { l: 0, r: 0 };
  private swingTarget: { x: number; z: number } | null = null;
  private explicitPlan: StepPlan | null = null;
  private lastCapability = {
    copEdge: 0, copSaturated: false, frictionRatio: 0, torqueUtil: 0, xcomMargin: 0, throttle: 1,
  };
  private debugStopCause = '';
  private stopBiasActive = false;
  private alignLandingStep = false;
  private currentPlanKind: StepKind = 'cruise';
  private lastFoothold: FootholdDebug | null = null;
  private readonly momentumCtl = new WalkMomentumController();
  private lastMomentum: WalkMomentumOutput | null = null;
  private readonly armOverrides = new Set<number>();
  /** 横向 COM 参考的唯一相位源（prep 用 Hermite；行走用该相位钳在 π 的半周期正弦）。 */
  private latOmega = Math.PI / 0.915;
  private latAmp = 0.13;
  private latPhi = 0;
  private stepInterval = 0.82;
  private prevConfirmT = 0;
  private comY0 = 0.94;
  private comHeightRef = 0.93;
  private lastFyScale = 1;
  private completedSteps = 0;
  private readonly stepMarkers = new WalkStepMarkers();
  private readonly maxSteps: number;
  private frontFootSide: SingleLegSide | null = null;
  private stopRequested = false;
  private slipStop = false;
  private slipStopReason = '';
  private slipGoodT = 0;
  private slipDriftIgnore: Record<'l' | 'r', boolean> = { l: false, r: false };
  private slipAcc: Record<'l' | 'r', number> = { l: 0, r: 0 };
  private swingActive = false;
  private stepSwingStartZ = 0;
  private readonly alignMode: boolean;
  private readonly turnInput: WalkTurnOptions | null;
  private turnGeom: TurnGeometry | null = null;
  private turnDoubleStart: P2 | null = null;
  private turnReanchorStep = -1;
  private turnComI = { x: 0, z: 0 };
  private turnComIStep = -1;
  private turnStand: StandServoCommand | null = null;
  private turnStandPrimed = false;
  private footHalfX = 0.143;
  private footHalfZ = 0.095;
  /** 脚掌名义局部半长/半宽（沿脚朝向 / 侧向；由初始 AABB 与 home toe-out 反解）。 */
  private footLocalL = 0.139;
  private footLocalW = 0.04;
  private readonly turnMode: boolean;
  private T: number;
  private D: number;
  private S: number;
  private lastOut: LowerBodyOutput;
  private prevAnkleQ: Float64Array | null = null;
  private holdRiseStableT = 0;
  private standHandoffReady = false;

  constructor(w: World, stance: SingleLegSide, private readonly targetSpeed: number, stage2 = false, maxSteps = 0, alignPlan: StepPlan | null = null, turnOpts: WalkTurnOptions | null = null) {
    this.w = w;
    this.alignMode = alignPlan !== null;
    this.turnInput = turnOpts && alignPlan === null ? turnOpts : null;
    this.turnMode = this.turnInput !== null;
    this.stage2Enabled = !!stage2;
    this.maxSteps = this.alignMode ? 1 : this.turnMode ? turnStepCount(this.turnInput!) : Number.isFinite(maxSteps) && maxSteps > 0 ? Math.floor(maxSteps) : 0;
    this.stepMarkers.begin(this.maxSteps);
    if (alignPlan) this.explicitPlan = alignPlan;
    this.stance = stance;
    this.swing = other(stance);
    this.initialStanceSign = sideSign(stance);
    this.T = Math.max(0.55, envNum('SQC_FAST_STEP_T', 0.915));
    this.D = clamp(envNum('SQC_FAST_DS', 0.22), 0.05, this.T - 0.25);
    this.S = this.T - this.D;
    this.ff = new Float64Array(w.body.dofs.length);
    this.prevAnkleQ = new Float64Array(w.body.dofs.length).fill(NaN);
    this.unusedGravity = new Float64Array(w.body.dofs.length);
    this.lastOut = {
      qRef: new Float64Array(w.body.dofs.length), tauGravity: this.unusedGravity, ff: new Float64Array(w.body.dofs.length),
      support: 'both', mode: 'singleLegV2', delegate: true,
    };
  }

  requestStop(): void { if (!this.stopRequested) this.debugStopCause = this.debugStopCause || 'requestStop'; this.stopRequested = true; }
  requestStepPlan(plan: StepPlan | null): void { this.explicitPlan = plan; }
  requestStopWithAlign(align: boolean): void {
    if (!align) { this.requestStop(); return; }
    this.debugStopCause = 'requestStopAlign';
    this.stopRequested = true;
    this.stopBiasActive = true;
    // 停止落点由本步规划器按捕获点/可达范围求解；锁定后沿用原落点并从支撑侧制动。
  }

  private init(ctx: LowerBodyContext): boolean {
    const st = ctx.stage0;
    if (!st) return false;
    const { world: w } = ctx;
    const b = w.body;
    const sf = st.feet[this.stance === 'l' ? 0 : 1];
    const wf = st.feet[this.swing === 'l' ? 0 : 1];
    if (!sf || !wf || !sf.contact || !wf.contact || sf.footTilt > 8 * DEG || wf.footTilt > 8 * DEG) return false;
    const part = (key: string) => b.bodies[b.indexByKey.get(key)!]!;
    const pelvis = part('torso');
    const p = pelvis.translation();
    const pq = pelvis.rotation();
    const ang = worldAngles(pq);
    this.pelvisQ0 = { x: pq.x, y: pq.y, z: pq.z, w: pq.w };
    this.comY0 = st.comY;
    this.ikPos = [p.x, p.y, p.z];
    this.ikQ = { x: pq.x, y: pq.y, z: pq.z, w: pq.w };
    const stanceFoot = captureFoot(sf, part('foot_' + this.stance).rotation());
    const swingFoot = captureFoot(wf, part('foot_' + this.swing).rotation());
    const homeYaw = getStandHomeFootYaw(w);
    this.footYawRef = homeYaw
      ? { l: homeYaw.l, r: homeYaw.r }
      : {
          l: this.stance === 'l' ? stanceFoot.yaw : swingFoot.yaw,
          r: this.stance === 'r' ? stanceFoot.yaw : swingFoot.yaw,
        };
    if (this.turnMode && this.turnInput) {
      const fL = this.stance === 'l' ? stanceFoot : swingFoot;
      const fR = this.stance === 'r' ? stanceFoot : swingFoot;
      const ti = this.turnInput;
      const yawAuthority = {
        ...resolveTurnYawAuthority({
          ankleShare: envNum('SQC_FAST_TURN_ANKLE_SHARE', 0.2),
          ankleMax: envNum('SQC_FAST_TURN_ANKLE_MAX', 0.14),
          ankleRollComp: envNum('SQC_FAST_TURN_ANKLE_ROLL_COMP', 0.5),
          maxPlantTwist: envNum('SQC_FAST_TURN_MAX_PLANT_TWIST', 0.60),
          doubleLeadFrac: envNum('SQC_FAST_TURN_DOUBLE_YAW_LEAD_FRAC', 0.45),
        }),
        ...(ti.yawAuthority ?? {}),
      };
      const turnCfg: WalkTurnOptions = ti.mode === 'in-place'
        ? {
            ...ti,
            yawAuthority,
            turnWidth: ti.turnWidth ?? Math.max(0, envNum('SQC_FAST_TURN_WIDTH', 0.24)),
            narrowSteps: ti.narrowSteps ?? Math.max(1, Math.floor(envNum('SQC_FAST_TURN_NARROW_STEPS', 1))),
            widenSteps: ti.widenSteps ?? Math.max(0, Math.floor(envNum('SQC_FAST_TURN_WIDEN_STEPS', 2))),
          }
        : { ...ti, yawAuthority };
      this.turnGeom = initTurnGeometry({
        turn: turnCfg,
        footL: { x: fL.x, z: fL.z },
        footR: { x: fR.x, z: fR.z },
        footYawRef: this.footYawRef,
        pelvisYaw0: ang[1],
      });
    } else this.turnGeom = null;
    this.footHalfX = Math.max(0.05, sf.footX - sf.supportMinX, sf.supportMaxX - sf.footX, wf.footX - wf.supportMinX, wf.supportMaxX - wf.footX);
    this.footHalfZ = Math.max(0.03, sf.footZ - sf.supportMinZ, sf.supportMaxZ - sf.footZ, wf.footZ - wf.supportMinZ, wf.supportMaxZ - wf.footZ);
    {
      // 初始 Stage0 halfX/halfZ 是含 toe-out 的 AABB；反解出脚局部半长/半宽：
      //   hx = L·cosθ + W·sinθ, hz = L·sinθ + W·cosθ
      const th = Math.max(Math.abs(this.footYawRef.l), Math.abs(this.footYawRef.r), 0.08);
      const ct = Math.cos(th), st = Math.sin(th), c2 = Math.cos(2 * th) || 1;
      this.footLocalL = clamp((ct * this.footHalfX - st * this.footHalfZ) / c2, 0.08, 0.25);
      this.footLocalW = clamp((-st * this.footHalfX + ct * this.footHalfZ) / c2, 0.02, 0.15);
    }
    this.turnDoubleStart = null;
    this.turnReanchorStep = -1;
    this.turnTouchSettleT = 0;
    this.turnStandPrimed = false;
    this.turnStand?.stopTurn();
    this.turnStand?.reset();
    const groundY = (stanceFoot.y + swingFoot.y) * 0.5;
    // Use one source of truth for the nominal step width so the corridor and
    // swing-foot relative target cannot disagree or be capped below it.
    const width = clamp(envNum('SQC_FAST_CORRIDOR_WIDTH', envNum('SQC_FAST_WIDTH', 0.25)), 0.12, 0.35);
    // Keep the initial stance foot where it already is; only the swing foot
    // narrows to the requested fixed step width. The whole walking corridor is
    // offset toward that initial stance foot, with both foot polygons overlapping.
    if (this.stance === 'r') this.lanes = { r: stanceFoot.z, l: stanceFoot.z + width };
    else this.lanes = { l: stanceFoot.z, r: stanceFoot.z - width };
    this.midZ = (this.lanes.l + this.lanes.r) * 0.5 + envNum('SQC_FAST_MID_OFFSET', 0.004);
    // 横向 COM/骨盆摆幅必须让质心在单支撑期真正进入支撑脚横向范围（宽站距），
    // 默认跟名义步宽/2 走，而不是固定的 4.5cm。
    this.latAmp = clamp(envNum('SQC_FAST_LAT_AMP', width * 0.29 + 0.003), 0.045, 0.11);
    if (this.alignMode) {
      // 蹲下前微抬挪脚：COM 先压到支撑脚，摆动期不再做行走横向摆动。
      this.midZ = stanceFoot.z;
      this.latAmp = 0;
    }
    this.groundY = groundY;
    this.planQ = new Float64Array(b.dofs.map(d => d.angle));
    this.pelvis0 = [p.x, p.y, p.z];
    this.pelvisYaw0 = ang[1];
    this.anchors = {
      [this.stance]: {
        foot: stanceFoot, joints: legIndices(w, this.stance),
        path: new SingleLegFootPath(w, this.stance, legIndices(w, this.stance), stanceFoot), capturedAt: 0,
      },
      [this.swing]: {
        foot: swingFoot, joints: legIndices(w, this.swing),
        path: new SingleLegFootPath(w, this.swing, legIndices(w, this.swing), swingFoot), capturedAt: 0,
      },
    };
    this.ready = true;
    this.holdRiseStableT = 0;
    this.standHandoffReady = false;
    this.t = 0;
    this.mode = 'prep';
    this.modeT = 0;
    this.phase = 'prepare';
    this.phaseT = 0;
    this.prepEnd = this.alignMode
      ? Math.max(0.45, envNum('SQC_ALIGN_PREP_TIME', 0.9))
      : Math.max(0.25, envNum('SQC_FAST_PREP_TIME', 1.4));
    this.prepActive = true;
    this.prepReadyT = 0;
    this.walkStartT = 0;
    this.transferGoodT = 0;
    this.transferLostT = 0;
    this.doubleGoodT = 0;
    this.doublePhase = null;
    this.correctedStepId = 0;
    this.unloadT = 0;
    this.unloadContactLost = 0;
    this.stage2Last = null;
    this.stage2Applied = null;
    this.xHold = this.pelvis0[0];
    this.latOmega = Math.PI / this.T;
    this.stepInterval = envNum('SQC_FAST_INTERVAL_INIT', 0.82);
    this.prevConfirmT = 0;
    const off = this.alignMode ? 0 : envNum('SQC_FAST_PREP_FOOT_OFFSET', 0.008);
    this.prepZ0 = st.comZ;
    // Move the pelvis target over the initial stance foot so the measured DCM
    // genuinely enters that footprint before the swing starts.
    this.prepZ1 = stanceFoot.z + this.initialStanceSign * off;
    this.prepV1 = 0;
    this.latPhi = 0;
    this.frontFootSide = null;
    this.slipStop = false;
    this.slipStopReason = '';
    this.slipGoodT = 0;
    this.slipDriftIgnore = { l: false, r: false };
    this.slipAcc = { l: 0, r: 0 };
    this.completedSteps = 0;
    this.stepMarkers.begin(this.maxSteps);
    this.lastFoothold = null;
    this.lastMomentum = null;
    this.currentPlanKind = 'cruise';
    this.alignLandingStep = false;
    this.momentumCtl.reset();
    this.releaseArms();
    (globalThis as { __SQC_WALK_FINAL_HANDOFF?: unknown }).__SQC_WALK_FINAL_HANDOFF = 0;
    return true;
  }

  /** prep：从 COM 到初始支撑脚的 Hermite 横移（z / vz / az 全解析）。 */
  private prepLatAt(time: number): { z: number; vz: number; az: number } {
    const P = Math.max(0.05, this.prepEnd);
    const tt = clamp(time, 0, P);
    const u = tt / P;
    const u2 = u * u, u3 = u2 * u;
    const z = (2 * u3 - 3 * u2 + 1) * this.prepZ0 + (-2 * u3 + 3 * u2) * this.prepZ1
      + (u3 - 2 * u2 + u) * P * this.prepV1;
    const dz = ((6 * u2 - 6 * u) * (this.prepZ0 - this.prepZ1) + (3 * u2 - 4 * u + 1) * P * this.prepV1) / P;
    const d2z = ((12 * u - 6) * (this.prepZ0 - this.prepZ1) + (6 * u - 4) * P * this.prepV1) / (P * P);
    return { z, vz: dz, az: d2z };
  }

  /**
   * 行走横向 COM 参考的唯一公式：以 midZ 为中心、半周期正弦摆向当前支撑脚，
   * 相位钳在 π（停在脚间中线，长延迟不回摆）。dtAhead 用于同一相位源的外推诊断。
   */
  private oscLatAt(phiIn: number, stanceSign: number): { z: number; vz: number; az: number } {
    const phi = clamp(phiIn, 0, Math.PI);
    if (phi >= Math.PI - 1e-9) return { z: this.midZ, vz: 0, az: 0 };
    const A = this.latAmp, w = this.latOmega;
    return {
      z: this.midZ + stanceSign * A * Math.sin(phi),
      vz: stanceSign * A * w * Math.cos(phi),
      az: -stanceSign * A * w * w * Math.sin(phi),
    };
  }

  /** 当前相位源向未来 dt 秒外推（闭环绕行时用于触地横向预测；与 oscLatAt 同源）。 */
  private lateralAhead(dt: number, stance: SingleLegSide): { z: number; vz: number; az: number } {
    if (this.alignMode) return { z: this.midZ, vz: 0, az: 0 };
    return this.oscLatAt(this.latPhi + this.latOmega * Math.max(0, dt), sideSign(stance));
  }

  /**
   * 转向模式的 COM/身体中心参考：在“路径中心 + 随朝向旋转的局部横向摆动”上取
   * 位置与一二阶导数（世界系），供 2D DCM 跟踪与骨盆 IK 目标使用。
   */
  /** 转向腿 IK heading：把髋/踝 yaw 分工交给命令层 authority（非转向模式 = 0）。 */
  private turnSolveHeading(side: SingleLegSide, footYaw: number, pelvisYaw: number): number {
    if (!this.turnMode || !this.turnGeom) return 0;
    return turnLegHeading({
      footYaw, footYawRef: this.footYawRef[side],
      pelvisYaw, pelvisYaw0: this.pelvisYaw0,
      authority: this.turnGeom.authority,
    }).heading;
  }

  private turnRefNow(
    frameStance: SingleLegSide,
    latRef: { z: number; vz: number; az: number },
    feet?: readonly Stage0FootState[],
    com?: { x: number; z: number; vx?: number; vz?: number; dt?: number },
  ): { psi: number; psiD: number; psiDD: number; pos: P2; vel: P2; acc: P2; qYaw: number } | null {
    const geom = this.turnGeom;
    if (!this.turnMode || !geom) return null;
    const opt = geom.opt;
    // 统一的计划 yaw 轨迹（位置/速度/加速度）：摆动期 quintic，双支撑/停止期保持步目标。
    let yaw: { psi: number; psiD: number; psiDD: number };
    const leadFrac = opt.mode === 'in-place' ? clamp(geom.authority.doubleLeadFrac, 0, 0.8) : 0;
    const leadDur = Math.max(0.15, envNum('SQC_FAST_TURN_DOUBLE_YAW_T', 0.6));
    if (this.mode === 'swing') {
      const k = this.completedSteps + 1;
      const psi0 = turnYawAtStep(geom, Math.max(0, k - 1));
      const psi1 = turnYawAtStep(geom, k);
      const psiStart = k > 1 ? psi0 + (psi1 - psi0) * leadFrac : psi0;
      yaw = turnYawSwingRange(psiStart, psi1, this.modeT / Math.max(0.15, this.S), Math.max(0.15, this.S));
    } else if (this.mode === 'transfer') {
      yaw = turnYawHold(geom, this.completedSteps + 1);
    } else if (this.mode === 'double') {
      yaw = leadFrac > 0 && this.completedSteps < geom.stepCount
        ? turnYawDoubleLead(geom, this.completedSteps, this.modeT / leadDur, leadDur, leadFrac)
        : turnYawHold(geom, this.completedSteps);
    } else if (this.mode === 'hold') {
      yaw = turnYawHold(geom, this.completedSteps);
    } else {
      yaw = { psi: 0, psiD: 0, psiDD: 0 };
    }
    const { psi, psiD, psiDD } = yaw;
    if (opt.mode === 'in-place') {
      // 原地逐步转身（准静态 step-turn）：
      // 支撑/换重 COM 目标取在“当前/新支撑脚支撑多边形内、靠近两脚中点且留 margin”的点，
      // 而不是脚心——脚掌半宽约 9.5cm，这样每步 COM 只需在中心附近摆动几厘米，
      // 既保持单支撑在脚掌支撑内，又避免双支撑大行程换重过冲。
      const innerMargin = Math.max(0.005, envNum('SQC_FAST_TURN_INNER_MARGIN', 0.02));
      let P: P2 = { ...geom.center0 }, Pp: P2 = { x: 0, z: 0 }, Ppp: P2 = { x: 0, z: 0 };
      if (this.mode === 'double') {
        const newF = this.anchors[this.stance]?.foot;
        const oldF = this.anchors[this.swing]?.foot ?? newF;
        if (newF) {
          // 准静态换重终点由 stepCommand 决策：高 yaw/非末步用新脚脚心，否则朝旧脚留边内缘点。
          const { end } = resolveTurnDoubleEnd({
            newFoot: newF,
            oldFoot: oldF,
            center0: geom.center0,
            psi,
            isLastStep: this.completedSteps >= this.maxSteps,
            forceCenter: envNum('SQC_FAST_TURN_DOUBLE_TARGET_CENTER', 0) !== 0,
            centerAfterYaw: Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_CENTER_AFTER_YAW', 1.4)),
            innerMargin,
            localL: this.footLocalL,
            localW: this.footLocalW,
          });
          const startF = this.turnDoubleStart ?? { x: oldF?.x ?? end.x, z: oldF?.z ?? end.z };
          const dur = Math.max(0.25, envNum('SQC_FAST_TURN_SHIFT_T', 0.25));
          const u = clamp(this.modeT / dur, 0, 1);
          const s = u * u * u * (10 + u * (-15 + 6 * u));
          const frac = clamp(envNum('SQC_FAST_TURN_SHIFT_FRAC', 1), 0.5, 1);
          const dx = (end.x - startF.x) * frac, dz = (end.z - startF.z) * frac;
          P = { x: startF.x + dx * s, z: startF.z + dz * s };
          Pp = { x: 0, z: 0 };
          // COM 闭环回中（命令层目标修正）：把骨盆/CoP 目标按“实测 COM → 实测新支撑脚心”的误差拉回，
          // 抵消腿/躯干质量带来的静态 COM 偏移（yaw 旋转后该偏移方向也随支撑脚 yaw 改变）。
          let kCenter = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K', 0.4));
          const kCenterHi = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K_HI', kCenter));
          if (Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K_HI_YAW', 1.4))) kCenter = kCenterHi;
          // 后期微调档：换重基本停稳后提高回中增益（瞬态仍用低增益避免过冲振荡）。
          const kTrim = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K_TRIM', 0));
          const trimSpeed = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_TRIM_SPEED', 0.15));
          if (kTrim > 0 && com && Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_TRIM_YAW', 1.4))
            && this.modeT >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_TRIM_T', 0.25))
            && Math.hypot(com.vx ?? 0, com.vz ?? 0) <= trimSpeed) kCenter = kTrim;
          if (kCenter > 0 && com && this.modeT >= envNum('SQC_FAST_TURN_COM_CENTER_T', 0)) {
            const fm = feet?.[this.stance === 'l' ? 0 : 1];
            const fx = fm && fm.contact ? fm.footX : newF.x;
            const fz = fm && fm.contact ? fm.footZ : newF.z;
            const kdC = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_KD', 0.12));
            const capC = Math.max(0.01, envNum('SQC_FAST_TURN_COM_CENTER_CLAMP', 0.10));
            if (this.turnComIStep !== this.completedSteps) { this.turnComI = { x: 0, z: 0 }; this.turnComIStep = this.completedSteps; }
            const kiC = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_KI', 0));
            if (kiC > 0 && Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_KI_YAW', 1.4))) {
              const dtI = Math.max(1e-4, com.dt ?? 0.004);
              this.turnComI.x = clamp(this.turnComI.x + kiC * (fx - com.x) * dtI, -0.08, 0.08);
              this.turnComI.z = clamp(this.turnComI.z + kiC * (fz - com.z) * dtI, -0.08, 0.08);
            }
            P = comCenterTarget({
              base: P, foot: { x: fx, z: fz }, com, kp: kCenter, kd: kdC, clamp: capC,
              integ: { x: this.turnComI.x, z: this.turnComI.z },
            });
          }
        }
      } else {
        const side = this.mode === 'hold' ? this.stance : frameStance;
        const f = this.anchors[side]?.foot;
        // 单支撑/摆动期 COM 目标 = 当前支撑脚脚心；高 yaw 摆动期叠加摆动腿质量前馈（stepCommand）。
        const baseStance: P2 = f ? { x: f.x, z: f.z } : { ...geom.center0 };
        const swingFoot = (this.swingTarget ?? this.anchors[this.swing]?.foot) as P2 | null | undefined;
        const single = resolveTurnSingleSupportTarget({
          stanceFoot: baseStance,
          swingFoot: swingFoot ?? null,
          swingCompGain: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP', 0)),
          swingCompClamp: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP_CLAMP', 0.05)),
          minAbsPsi: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP_MIN_YAW', 1.4)),
          psi,
          enabled: this.mode === 'swing',
        });
        P = single.target;
        // 单支撑 COM 闭环回中（命令层目标修正）：抵消旋转后腿/躯干质量造成的 COM—脚心静偏移，
        // 否则大 yaw 角下 COM 会骑到脚掌边缘，落地后双支撑无解。
        const kCenterSwing = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_SWING_K', 0));
        if (kCenterSwing > 0 && com && this.mode === 'swing'
          && Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_SWING_MIN_YAW', 0))) {
          const fm = feet?.[side === 'l' ? 0 : 1];
          const fx = fm && fm.contact ? fm.footX : P.x;
          const fz = fm && fm.contact ? fm.footZ : P.z;
          P = {
            x: P.x + clamp(kCenterSwing * (fx - com.x), -0.06, 0.06),
            z: P.z + clamp(kCenterSwing * (fz - com.z), -0.06, 0.06),
          };
        }
      }
      return { psi, psiD, psiDD, pos: P, vel: Pp, acc: Ppp, qYaw: geom.pelvisYaw0 + psi };
    }
    // 行走圆弧：路径中心沿圆移动 + 随朝向旋转的局部横向摆动。
    const localLat = this.mode === 'prep' || this.mode === 'hold' ? 0 : latRef.z - this.midZ;
    const localLatD = this.mode === 'prep' || this.mode === 'hold' ? 0 : latRef.vz;
    const localLatDD = this.mode === 'prep' || this.mode === 'hold' ? 0 : latRef.az;
    const rel = { x: geom.center0.x - geom.circle.x, z: geom.center0.z - geom.circle.z };
    const R = (a: number, p: P2): P2 => rotYaw(a, p);
    const Rp = (a: number, p: P2): P2 => {
      const c = Math.cos(a), sn = Math.sin(a);
      return { x: -sn * p.x + c * p.z, z: -c * p.x - sn * p.z };
    };
    const rrel = R(psi, rel);
    const P: P2 = { x: geom.circle.x + rrel.x, z: geom.circle.z + rrel.z };
    const Ppath: P2 = Rp(psi, rel);
    const PpathDD: P2 = { x: -rrel.x, z: -rrel.z };
    const l0: P2 = { x: 0, z: 1 };
    const l = R(psi, l0);
    const lp = Rp(psi, l0);
    const lpp = { x: -l.x, z: -l.z };
    const pos = { x: P.x + l.x * localLat, z: P.z + l.z * localLat };
    const vel = {
      x: Ppath.x * psiD + l.x * localLatD + lp.x * localLat * psiD,
      z: Ppath.z * psiD + l.z * localLatD + lp.z * localLat * psiD,
    };
    const acc = {
      x: Ppath.x * psiDD + PpathDD.x * psiD * psiD + l.x * localLatDD
        + 2 * lp.x * localLatD * psiD + lpp.x * localLat * psiD * psiD + lp.x * localLat * psiDD,
      z: Ppath.z * psiDD + PpathDD.z * psiD * psiD + l.z * localLatDD
        + 2 * lp.z * localLatD * psiD + lpp.z * localLat * psiD * psiD + lp.z * localLat * psiDD,
    };
    return { psi, psiD, psiDD, pos, vel, acc, qYaw: geom.pelvisYaw0 + psi };
  }

  private copMarginFor(mode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold', stopRequested: boolean): number {
    if (mode === 'hold') return Math.max(0, envNum('SQC_FAST_HOLD_COP_MARGIN', 0.006));
    if (mode === 'swing') return Math.max(0, envNum('SQC_FAST_SINGLE_COP_MARGIN', 0.025));
    if (stopRequested) return Math.max(0, envNum('SQC_FAST_STOP_COP_MARGIN', 0.018));
    return Math.max(0, envNum('SQC_FAST_COP_MARGIN', 0.035));
  }

  private vPlanAt(time: number): { v: number; a: number } {
    if (this.prepActive) return { v: 0, a: 0 };
    const ramp = Math.max(0.2, envNum('SQC_FAST_ACCEL_T', 2.0));
    const t0 = time - this.walkStartT;
    const u = clamp(t0 / ramp, 0, 1);
    const s = smooth(u);
    const ds = u <= 0 || u >= 1 ? 0 : 30 * u * u * (1 - u) * (1 - u);
    return { v: this.targetSpeed * s, a: this.targetSpeed * ds / ramp };
  }

  private xTravelAt(time: number): number {
    if (this.prepActive) return 0;
    const ramp = Math.max(0.2, envNum('SQC_FAST_ACCEL_T', 2.0));
    const te = Math.max(0, time - this.walkStartT);
    const u = clamp(te / ramp, 0, 1);
    const integ = 2.5 * u ** 4 - 3 * u ** 5 + u ** 6;
    const base = this.targetSpeed * ramp * integ;
    return te <= ramp ? base : this.targetSpeed * ramp * 0.5 + this.targetSpeed * (te - ramp);
  }

  private footAnchor(side: SingleLegSide, foot: Stage0FootState, rotation: { x: number; y: number; z: number; w: number }, time: number, headingYaw?: number): ContactAnchor {
    const captured = captureFoot(foot, rotation);
    const joints = legIndices(this.w, side);
    const heading = headingYaw !== undefined ? headingYaw : (this.turnMode ? this.plannedTurnHeading() : 0);
    return {
      foot: captured, joints, capturedAt: time,
      path: new SingleLegFootPath(this.w, side, joints, captured, heading),
    };
  }
  private plannedTurnHeading(): number {
    if (!this.turnGeom) return 0;
    const k = (this.mode === 'swing' || this.mode === 'transfer') ? this.completedSteps + 1 : this.completedSteps;
    return turnYawAtStep(this.turnGeom, k);
  }

  private enterHold(): void {
    this.mode = 'hold';
    this.turnDoubleStart = null;
    this.modeT = 0;
    this.swingActive = false;
    this.swingTarget = null;
    // 保持动量控制器状态与躯干/摆臂控制，hold 阶段仍用 CoP/上身继续收敛角动量。
    this.setPhase('hold');
  }

  private releaseArms(): void {
    for (const dof of this.armOverrides) propose({ dof, kind: 'clear', pri: PRI.action, src: 'lowerCommand.walkArm' });
    this.armOverrides.clear();
  }

  private applyArmMomentum(mm: WalkMomentumOutput | null): void {
    if (!mm) return;
    for (const side of ['l', 'r'] as const) {
      const armPitch = side === 'l' ? mm.armPitchL : mm.armPitchR;
      for (const [key, axis, goal, kp, kd] of [
        ['elbow', 2, 0.24, 28, 1.8], ['elbow', 1, 0, 12, 0.5],
        ['shoulder', 0, side === 'l' ? 0.24 : -0.24, 30, 2.1],
        ['shoulder', 2, -0.035 + armPitch, 32, 2.6],
        ['shoulder', 1, 0, 10, 0.4],
      ] as const) {
        const dof = this.w.body.dofByName(key + '_' + side, axis);
        if (dof < 0) continue;
        this.armOverrides.add(dof);
        propose({ dof, kind: 'angle', pri: PRI.action, src: 'lowerCommand.walkArm', rad: goal, kp, kd });
      }
    }
  }

  private setPhase(phase: SingleLegState['phase']): void {
    this.phase = phase;
    this.phaseT = 0;
  }

  private setLeg(
    s2: ReturnType<typeof buildStandStage2>, joints: LegIndices, angles: [V3, V3, V3],
    kind: 'stance' | 'swing' | 'relaxed',
  ): void {
    const b = this.w.body;
    const gainRows: Array<[number, number, number]> = kind === 'swing'
      ? [[560, 16, 16], [120, 6, 6], [620, 12, 12], [140, 7, 7], [420, 8, 8], [140, 6, 6], [95, 2.5, 2.5], [75, 1.5, 1.5], [85, 2.0, 2.0]]
      : kind === 'relaxed'
        ? [[180, 10, 10], [80, 5, 5], [200, 9, 9], [150, 6, 6], [90, 5, 5], [200, 7, 7], [55, 1.2, 1.2], [50, 1.0, 1.0], [45, 1.0, 1.0]]
        : [[700, 19, 19], [130, 7, 7], [520, 15, 15], [420, 8, 8], [140, 6, 6], [620, 11, 11], [90, 1.5, 1.5], [70, 1.0, 1.0], [65, 1.2, 1.2]];
    const axesList = [joints[0], joints[1], joints[2]];
    for (let j = 0; j < 3; j++) {
      const axes = axesList[j]!;
      for (let ax = 0; ax < 3; ax++) {
        const di = axes[ax]!;
        const d = b.dofs[di]!;
        const r = gainRows[j * 3 + ax]!;
        let q = clamp(angles[j]![ax]!, d.min, d.max);
        if (j === 2 && this.prevAnkleQ && Number.isFinite(this.prevAnkleQ[di]!)) {
          const maxStep = Math.max(0.001, envNum('SQC_FAST_ANKLE_REF_RATE', 3600) * DEG) * Math.max(0.001, this.w.dt);
          q = clamp(q, this.prevAnkleQ[di]! - maxStep, this.prevAnkleQ[di]! + maxStep);
        }
        if (j === 2 && this.prevAnkleQ) this.prevAnkleQ[di] = q;
        s2.qRef[di] = q;
        let kpG = r[0], kdG = r[1];
        if (this.turnMode && ax === 1) {
          const yg = Math.max(1, envNum('SQC_FAST_TURN_YAW_GAIN', 1));
          kpG *= yg; kdG *= yg;
        }
        if (this.turnMode && j === 2 && ax !== 1) {
          // 转向踝平贴优先：提高踝 roll/pitch 跟踪与阻尼，避免支撑期被 yaw 反力矩掀翻。
          const fg = Math.max(1, envNum(kind === 'swing' ? 'SQC_FAST_TURN_SWING_FLAT_GAIN' : 'SQC_FAST_TURN_STANCE_FLAT_GAIN',
            kind === 'swing' ? 1.5 : 2.0));
          kpG *= fg; kdG *= Math.sqrt(fg);
        }
        s2.kp[di] = kpG; s2.kd[di] = kdG;
      }
    }
  }

  step(ctx: LowerBodyContext): EngineOutput {
    const { world: w, dt, stage0: st } = ctx;
    if (!st) return { out: this.lastOut, state: this.publishState(st as NonNullable<typeof st>, null) };
    const b = w.body;
    if (!this.ready && !this.init(ctx)) {
      const s2 = buildStandStage2(w, null, 0, dt, false, 0.45);
      b.gravityComp(this.ff, -G);
      const out: LowerBodyOutput = { ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: 'both', mode: 'singleLegV2' };
      this.lastOut = out;
      return { out, state: this.publishState(st, out) };
    }
    const weight = w.sk.massTotal * G;
    const part = (key: string) => b.bodies[b.indexByKey.get(key)!]!;
    const pelvis = part('torso');
    const p = pelvis.translation();
    const pq = pelvis.rotation();
    const hip: V3 = [p.x, p.y, p.z];
    const pelvisAngles = worldAngles(pq);
    const omega = pelvis.angvel();
    // 转向时所有躯干 roll/pitch 平衡控制（髋 FF、Stage2、脊柱、双支撑倾倒判据）都在
    // “当前朝向”局部系里计算：worldAngles 的 roll/pitch 轴是固定世界 x/z，转身后
    // 会混入 yaw 分量，把矢状面/冠状面控制算错。
    const turnCos = this.turnMode ? Math.cos(pelvisAngles[1]) : 1;
    const turnSin = this.turnMode ? Math.sin(pelvisAngles[1]) : 0;
    const toHeadingLocal = (qq: { x: number; y: number; z: number; w: number }) =>
      (this.turnMode ? worldAngles(qMul(qConj(qFromRotVec(0, pelvisAngles[1], 0)), qq)) : worldAngles(qq));
    const omegaToLocal = (ov: { x: number; y: number; z: number }) =>
      (this.turnMode ? { x: turnCos * ov.x - turnSin * ov.z, y: ov.y, z: turnSin * ov.x + turnCos * ov.z } : ov);
    const pelvisLocalAngles = this.turnMode ? toHeadingLocal(pq) : pelvisAngles;
    const omegaLocal = this.turnMode ? omegaToLocal(omega) : omega;
    const chestBody = part('spine4');
    const chestWorldAngles = worldAngles(chestBody.rotation());
    const chestWorldOmega = chestBody.angvel();
    const chestLocalAngles = this.turnMode ? toHeadingLocal(chestBody.rotation()) : chestWorldAngles;
    const chestLocalOmega = this.turnMode ? omegaToLocal(chestWorldOmega) : chestWorldOmega;
    // Freeze the physical leg roles for this physics frame. Any touchdown or
    // handover is committed only after this frame's IK, support and PD commands
    // have been written, so solutions can never be written to the opposite leg.
    const frameStance = this.stance;
    const frameSwing = this.swing;
    const sf = st.feet[frameStance === 'l' ? 0 : 1]!;
    const wf = st.feet[frameSwing === 'l' ? 0 : 1]!;
    let anchorStance = this.anchors[frameStance]!;
    const anchorSwing = this.anchors[frameSwing]!;
    // 转向双支撑重锚：触地瞬间确认的锚点可能落在尚在滑动/倾斜的脚上（实测可漂 2~9cm），
    // 等新支撑脚真正承重(>=25%)且放平(≤12°)后，用当前实测脚位/朝向重记锚点；
    // 否则双支撑的内缘目标/局部脚掌门控全程与真实脚位错位（大 yaw 时 COM 被拉到脚掌外）。
    if (this.turnMode && this.mode === 'double' && envNum('SQC_FAST_TURN_REANCHOR', 0) !== 0
      && this.turnReanchorStep !== this.completedSteps
      && this.modeT >= envNum('SQC_FAST_TURN_REANCHOR_T', 0)
      && sf.contact && sf.fz >= envNum('SQC_FAST_TURN_REANCHOR_FZ', 0.25) * weight
      && sf.footTilt <= envNum('SQC_FAST_TURN_REANCHOR_TILT', 12) * DEG) {
      const fb = part('foot_' + frameStance);
      this.anchors[frameStance] = this.footAnchor(frameStance, sf, fb.rotation(), this.t);
      anchorStance = this.anchors[frameStance]!;
      this.turnReanchorStep = this.completedSteps;
      (globalThis as { __SQC_FAST_TURN_REANCHOR?: unknown }).__SQC_FAST_TURN_REANCHOR = {
        t: +this.t.toFixed(3), step: this.completedSteps, side: frameStance,
        x: +sf.footX.toFixed(3), z: +sf.footZ.toFixed(3), tilt: +(sf.footTilt / DEG).toFixed(1),
      };
    }
    const stanceLegJoints = anchorStance.joints;
    const swingLegJoints = anchorSwing.joints;
    // 启动/第一步专用档：强动量 + 更高速度/DCM 跟踪增益 + 更宽的触地捕获余量。
    const startStep = this.completedSteps === 0;
    const copMarginNow = this.copMarginFor(this.mode, this.stopRequested);
    // 支撑脚锚点反馈：将脚相对世界锚点的实测漂移反号加入 IK 目标，主动拉回锚点（小幅限幅，避免振荡）。
    const stanceDriftGain = Math.max(0, envNum('SQC_FAST_STANCE_DRIFT_K', 0.35));
    const stanceDriftCap = Math.max(0, envNum('SQC_FAST_STANCE_DRIFT_CAP', 0.012));
    const stanceFixX = -clamp((sf.footX - anchorStance.foot.x) * stanceDriftGain, -stanceDriftCap, stanceDriftCap);
    const stanceFixZ = -clamp((sf.footZ - anchorStance.foot.z) * stanceDriftGain, -stanceDriftCap, stanceDriftCap);
    const swingFixX = 0, swingFixZ = 0;
    // 支撑脚有效滑移：接触且有载荷的脚出现锚点漂移或接触面切向速度超限，直接触发停止。
    if (!this.stopRequested) {
      // 2cm/0.08m/s 会把正常落地滚动和脚掌受力后的 2~3cm 锚点漂移误判成滑移并急停；
      // 真正滑移是持续数厘米以上的漂移，同时保留高切向速度的急停通道。
      const vLim = Math.max(0.05, envNum('SQC_WALK_SLIP_STOP_V', 0.55));
      const dLim = Math.max(0.005, envNum('SQC_WALK_SLIP_STOP_DRIFT', 0.035));
      const check = (sd: SingleLegSide, f: Stage0FootState, a: ContactAnchor, allowV: boolean, _allowDrift: boolean): string | null => {
        if (!f.contact || f.fz < 0.12 * weight) {
          // 卸载/离地期间允许随换步移动；重踏后重新从 0 计实际锚点漂移。
          this.slipDriftIgnore[sd] = true;
          this.slipAcc[sd] = 0;
          return null;
        }
        // 真正的滑移 = 承重脚相对世界锚点的水平位移；接触点切向速度只在位移已接近阈值时加速确认，
        // 避免脚绕接触边滚动（脚体转、锚点几乎不动、接触点速度短时很高）被误判为滑移。
        const drift = this.slipDriftIgnore[sd] ? 0 : Math.hypot(f.footX - a.foot.x, f.footZ - a.foot.z);
        this.slipAcc[sd] = Math.max(this.slipAcc[sd], drift);
        // 足体原点会随足跟/前掌滚动而移动；纯漂移必须同时有接触面切向速度，且脚掌接近放平，
        // 避免把正常落地滚动（倾斜中）当成真实滑移急停。
        const minSlipV = Math.max(0.01, envNum('SQC_WALK_SLIP_STOP_MIN_V', 0.15));
        const flatTol = Math.max(2, envNum('SQC_WALK_SLIP_FLAT_TILT', 8)) * DEG;
        const driftSlip = drift > dLim && f.slipSpeed > minSlipV && f.footTilt < flatTol;
        const fast = allowV && f.slipSpeed > vLim && drift > dLim * 0.75;
        if (driftSlip || fast) return `slip:${sd}:v=${f.slipSpeed.toFixed(2)}:drift=${drift.toFixed(3)}:tilt=${(f.footTilt / DEG).toFixed(1)}`;
        return null;
      };
      const checks: Array<string | null> = [];
      if (this.mode !== 'hold' && this.mode !== 'prep') {
        const bothAnchored = this.mode === 'double' || this.mode === 'transfer';
        checks.push(check(frameStance, sf, anchorStance, true, true));
        // 摆动脚一旦接触承重也要检查（落地瞬间高切向速度/持续滑移）；swing 期它没有新锚点，只看接触滑移速度。
        if (bothAnchored || wf.contact) checks.push(check(frameSwing, wf, anchorSwing, true, bothAnchored));
      }
      const hit = checks.find((q) => q !== null) ?? null;
      if (hit) {
        this.slipGoodT += dt;
        if (this.slipGoodT >= envNum('SQC_WALK_SLIP_STOP_T', 0.05)) {
          this.slipStop = true;
          this.debugStopCause = `slip:${hit}`;
          this.slipStopReason = hit;
          this.stopRequested = true;
          (globalThis as { __SQC_WALK_SLIP_STOP?: unknown }).__SQC_WALK_SLIP_STOP = {
            t: +this.t.toFixed(3), mode: this.mode, phase: this.phase, reason: hit,
            stance: frameStance, swing: frameSwing, completed: this.completedSteps,
          };
        }
      } else this.slipGoodT = 0;
    }
    this.t += dt;
    this.phaseT += dt;
    this.modeT += dt;
    if (this.mode !== 'prep') this.latPhi = Math.min(Math.PI, this.latPhi + this.latOmega * dt);

    // First and last steps are explicit boundaries. The final marker is armed
    // only while step N is in progress, so stop is requested on its confirmation.
    const stepMark = this.stepMarkers.mark(this.completedSteps);

    if (this.mode === 'prep' && stepMark.first) {
      const wpNow = Math.sqrt(G / Math.max(0.55, st.comY));
      const xiZ = st.comZ + st.comVZ / wpNow;
      const margin = envNum('SQC_FAST_PREP_MARGIN', 0.012);
      const zLo = Math.min(sf.supportMinZ, sf.supportMaxZ) + margin;
      const zHi = Math.max(sf.supportMinZ, sf.supportMaxZ) - margin;
      const dcmReady = xiZ >= zLo && xiZ <= zHi;
      const comInside = st.comZ >= zLo - margin * 0.5 && st.comZ <= zHi + margin * 0.5;
      // 首步准备：必须先把重心/载荷真正移到支撑脚，且支撑脚抓地与横向速度收敛，
      // 再允许抬另一只脚；否则二次蹲起后的偏载站姿直接进单支撑会摔。
      const firstStep = this.completedSteps === 0;
      const loadMin = envNum('SQC_FAST_PREP_LOAD_MIN', firstStep ? 0.65 : 0.55);
      const loadReady = sf.contact && sf.fz >= loadMin * weight;
      const gripReady = !firstStep || sf.gripOk !== false;
      const velReady = !firstStep || Math.hypot(st.comVX, st.comVZ) <= envNum('SQC_FAST_PREP_SPEED_MAX', 0.30);
      const dcmCap = envNum('SQC_FAST_PREP_DCM_MARGIN', firstStep ? 0.018 : margin);
      const xiZCap = st.comZ + st.comVZ / wpNow;
      const dcmCapReady = !firstStep || (xiZCap >= zLo + dcmCap && xiZCap <= zHi - dcmCap);
      const prepHold = 0;
      // 微抬挪脚：只要求 COM/DCM 已进入支撑脚、支撑脚已真正承重且速度收敛；
      // 不沿用完整行走首步的 gripOk/DCM 余量门控（宽站距压脚时足底会短时 degraded）。
      const alignLoadReady = sf.contact && sf.fz >= 0.50 * weight;
      const alignVelReady = Math.hypot(st.comVX, st.comVZ) <= 0.40;
      const readyNow = this.alignMode
        ? dcmReady && comInside && alignLoadReady && alignVelReady
        : dcmReady && dcmCapReady && comInside && loadReady && gripReady && velReady;
      this.prepReadyT = readyNow ? this.prepReadyT + dt : 0;
      (globalThis as { __SQC_FAST_PREP?: unknown }).__SQC_FAST_PREP = {
        t: +this.t.toFixed(2), align: this.alignMode ? 1 : 0,
        xiZ: +xiZ.toFixed(3), zLo: +zLo.toFixed(3), zHi: +zHi.toFixed(3),
        dcmReady, dcmCapReady, comInside, loadReady, gripReady, velReady, readyNow,
        comZ: +st.comZ.toFixed(3), comVZ: +st.comVZ.toFixed(2), comVX: +st.comVX.toFixed(2),
        fzS: +(sf.fz / weight).toFixed(2), gripOk: sf.gripOk !== false,
      };
      const minPrep = this.alignMode
        ? Math.max(0.3, envNum('SQC_ALIGN_PREP_MIN', 0.55))
        : Math.max(0.4, envNum('SQC_FAST_PREP_MIN', this.prepEnd));
      if (this.stopRequested) {
        this.enterHold();
      } else if (this.modeT >= minPrep && readyNow && this.prepReadyT >= prepHold) {
        this.prepActive = false;
        this.walkStartT = this.t;
        this.mode = 'swing';
        this.modeT = 0;
        this.swingStartT = this.t;
        this.swingStart = [wf.footX, wf.footY, wf.footZ];
        this.swingActive = true;
        this.alignLandingStep = false;
        this.currentPlanKind = 'cruise';
        this.lastFoothold = null;
        this.swingTarget = null;
        this.latPhi = clamp(this.latOmega * this.D, 0, Math.PI);
        this.setPhase('lift');
      }
    } else if (this.mode === 'swing') {
      const u = clamp(this.modeT / this.S, 0, 1);
      this.phase = u < 0.62 ? 'lift' : u < 0.93 ? 'single' : 'land';
    } else if (this.mode === 'double') {
      const stanceOk = sf.contact && sf.fz >= envNum('SQC_FAST_DOUBLE_STANCE_MIN', 0.52) * weight;
      const rearUnloaded = wf.fz <= envNum('SQC_FAST_DOUBLE_REAR_MAX', 0.24) * weight;
      this.unloadT += dt;
      if (this.stopRequested) {
        // Braking continues below with both feet planted; hold only after the
        // body has actually stopped (checked after this frame's commands).
        this.phase = 'settle';
      } else {
        const minDouble = envNum('SQC_FAST_DOUBLE_MIN_T', 0.06);
        const tiltOk = Math.abs(pelvisLocalAngles[0]) < envNum('SQC_FAST_DOUBLE_ROLL_MAX', 0.35)
          && Math.abs(pelvisLocalAngles[2]) < envNum('SQC_FAST_DOUBLE_PITCH_MAX', 0.35);
        const footTiltMax = this.turnMode ? envNum('SQC_FAST_TURN_DOUBLE_FOOT_TILT_MAX', 0.55) : envNum('SQC_FAST_DOUBLE_FOOT_TILT_MAX', 0.35);
        const feetOk = sf.footTilt < footTiltMax && (!wf.contact || wf.footTilt < footTiltMax);
        const lostOk = wf.contact || (sf.contact && sf.fz >= envNum('SQC_FAST_DOUBLE_STANCE_MIN', 0.52) * weight);
        // 重心交接门控：不能只看 fz，还要求 XCoM 已进入新支撑脚支撑区，避免 old 脚刚卸载就开始摆动。
        const omegaD = Math.sqrt(9.81 / Math.max(0.3, st.comY));
        const xcX = st.comX + st.comVX / omegaD;
        const xcZ = st.comZ + st.comVZ / omegaD;
        const xmD = envNum('SQC_FAST_DOUBLE_XCOM_MARGIN', 0.004);
        let xcomOk = sf.contact && xcX >= sf.supportMinX + xmD && xcX <= sf.supportMaxX - xmD
          && xcZ >= sf.supportMinZ + xmD && xcZ <= sf.supportMaxZ - xmD;
        if (this.turnMode) {
          // 转向/脚已随朝向旋转：Stage0 supportMin/Max 是旋转后脚掌的 AABB，对角方向比真实脚面大很多
          // （会把脚掌外的 XCoM 判成在支撑内）。改用新支撑脚局部矩形（脚长 L×脚宽 W）判定。
          const fa = this.anchors[frameStance]?.foot;
          if (fa && sf.contact) {
            const cX = Math.cos(fa.yaw), sX = Math.sin(fa.yaw);
            const dxX = xcX - sf.footX, dzX = xcZ - sf.footZ;
            const luX = cX * dxX - sX * dzX;
            const lvX = sX * dxX + cX * dzX;
            const latSlack = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_LAT_SLACK', 0.012));
            xcomOk = Math.abs(luX) <= Math.max(0.01, this.footLocalL - xmD)
              && Math.abs(lvX) <= Math.max(0.005, this.footLocalW - xmD + latSlack);
          } else xcomOk = false;
        }
        // 转向双支撑：换重完成前还必须把躯干 yaw 收到当前计划目标（含提前量），避免带着大 yaw 滞后抬脚。
        let yawGateRef = 0;
        if (this.turnMode && this.turnGeom) {
          if (this.turnGeom.opt.mode === 'in-place' && this.completedSteps < this.turnGeom.stepCount) {
            const lf = clamp(this.turnGeom.authority.doubleLeadFrac, 0, 0.8);
            const ld = Math.max(0.15, envNum('SQC_FAST_TURN_DOUBLE_YAW_T', 0.6));
            yawGateRef = this.pelvisYaw0 + turnYawDoubleLead(this.turnGeom, this.completedSteps, this.modeT / ld, ld, lf).psi;
          } else {
            yawGateRef = this.pelvisYaw0 + turnYawAtStep(this.turnGeom, this.completedSteps);
          }
        }
        const yawGateErr = this.turnMode ? Math.abs(Math.atan2(Math.sin(pelvisAngles[1] - yawGateRef), Math.cos(pelvisAngles[1] - yawGateRef))) : 0;
        const yawGateOk = !this.turnMode || yawGateErr <= envNum('SQC_FAST_TURN_DOUBLE_YAW_TOL', 0.10);
        // 转向换重完成后必须真正停稳再抬旧脚；只检查 XCoM 在支撑内会让高速穿过的重心
        // 带着残余速度进入下一步摆动，随后冲出支撑区。
        const comSpeed = Math.hypot(st.comVX, st.comVZ);
        const speedOk = !this.turnMode || comSpeed <= envNum('SQC_FAST_TURN_DOUBLE_COM_SPEED', 0.08);
        // 转向双支撑：COM 必须真正收进新支撑脚的脚掌局部范围（不是只落在 AABB 支撑矩形内），
        // 否则在边缘抬旧脚后单支撑会从脚心外开始倒立摆发散；XCoM 已进支撑 + 局部收拢才放行。
        let comOverOk = true;
        if (this.turnMode) {
          const nf = this.anchors[this.stance]?.foot;
          if (nf) {
            // 用实测脚心（sf）而非落地锚点算 COM 局部偏移：脚掌落死后会沉平滑 2~3cm，
            // 锚点固定记录在触地瞬间，用锚点会把已收进脚掌的 COM 误判为在脚掌外。
            const dxN = st.comX - sf.footX, dzN = st.comZ - sf.footZ;
            const cN = Math.cos(nf.yaw), sN = Math.sin(nf.yaw);
            const lf = cN * dxN - sN * dzN;
            const ll = sN * dxN + cN * dzN;
            comOverOk = Math.abs(lf) <= envNum('SQC_FAST_TURN_DOUBLE_COM_FWD_TOL', 0.06)
              && Math.abs(ll) <= envNum('SQC_FAST_TURN_DOUBLE_COM_LAT_TOL', 0.06);
          }
        }
        // 转向双支撑：XCoM 已进入新支撑脚 + COM 收拢 + yaw 到位即可抬旧脚；抬脚本身会把残余载荷转走。
        const rearGateOk = this.turnMode ? true : rearUnloaded;
        const stable = stanceOk && rearGateOk && lostOk && tiltOk && feetOk && xcomOk && comOverOk && yawGateOk && speedOk;
        this.gateDebug = { stanceOk, rearUnloaded, lostOk, tiltOk, feetOk, xcomOk, comOverOk, yawGateOk, yawGateErr: +(yawGateErr * 57.2958).toFixed(1), speedOk, comSpeed: +comSpeed.toFixed(3), xcX: +xcX.toFixed(3), xcZ: +xcZ.toFixed(3), stable, fzS: +(sf.fz / weight).toFixed(2), fzW: +(wf.fz / weight).toFixed(2), tiltS: +(sf.footTilt * 57.2958).toFixed(1), tiltW: +(wf.footTilt * 57.2958).toFixed(1), doubleGoodT: +this.doubleGoodT.toFixed(3), modeT: +this.modeT.toFixed(3) };
        this.doubleGoodT = stable ? this.doubleGoodT + dt : 0;
        const stableT = this.turnMode && this.turnGeom?.opt.mode === 'in-place'
          ? envNum('SQC_FAST_TURN_DOUBLE_STABLE_T', 0.025)
          : envNum('SQC_FAST_DOUBLE_STABLE_T', 0.025);
        if (this.modeT >= minDouble && this.doubleGoodT >= stableT) {
          if (!wf.contact) this.unloadContactLost++;
          this.swingStartT = this.t;
          this.swingStart = [wf.footX, wf.footY, wf.footZ];
          this.swingTarget = null;
          this.mode = 'swing';
          this.modeT = 0;
          this.swingActive = true;
          this.alignLandingStep = false;
          this.currentPlanKind = 'cruise';
          this.lastFoothold = null;
          this.correctedStepId = this.completedSteps;
          this.turnDoubleStart = null;
          this.turnStandPrimed = false;
          this.turnStand?.stopTurn();
          this.doublePhase = null;
          this.doubleGoodT = 0;
          this.setPhase('lift');
        }
      }
    } else if (this.mode === 'hold') {
      this.phase = 'hold';
    }

    // Desired pelvis/horizontal references（横向参考唯一来源：prep Hermite / 对齐 / 行走相位正弦）。
    const vp = this.vPlanAt(this.t);
    let latRef: { z: number; vz: number; az: number };
    if (this.mode === 'prep') {
      latRef = this.prepLatAt(this.t);
    } else if (this.alignMode) {
      // 微抬挪脚：COM 先压在支撑脚，晚期再移向两脚中点。
      const targetZ = Number.isFinite(this.explicitPlan?.targetZ) ? this.explicitPlan!.targetZ! : anchorSwing.foot.z;
      const mid = 0.5 * (anchorStance.foot.z + targetZ);
      const u = clamp(this.S > 1e-6 ? this.modeT / this.S : 0, 0, 1);
      let zt: number;
      if (this.mode === 'swing') zt = mix(anchorStance.foot.z, mid, smooth(clamp((u - 0.55) / 0.45, 0, 1)));
      else if (this.mode === 'transfer' || this.mode === 'double') {
        const otherZ = this.anchors[this.swing]?.foot.z ?? anchorStance.foot.z;
        zt = 0.5 * (anchorStance.foot.z + otherZ);
      } else {
        zt = 0.5 * (anchorStance.foot.z + (this.anchors[this.swing]?.foot.z ?? anchorStance.foot.z));
      }
      latRef = { z: zt, vz: 0, az: 0 };
    } else {
      latRef = this.oscLatAt(this.latPhi, sideSign(frameStance));
    }
    const turnRef = this.turnRefNow(frameStance, latRef, st.feet, { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ, dt });
    const turnPath = this.turnMode && turnRef !== null && this.mode !== 'prep' && this.mode !== 'hold' && envNum('SQC_FAST_TURN_PATH', 1) !== 0;
    const turnPlanHeading = turnRef ? turnRef.psi : 0;
    const turnActualHeading = this.turnMode && turnRef
      ? turnRef.psi + Math.atan2(
        Math.sin(pelvisAngles[1] - (this.pelvisYaw0 + turnRef.psi)),
        Math.cos(pelvisAngles[1] - (this.pelvisYaw0 + turnRef.psi)),
      )
      : 0;
    const inPlaceDouble = this.turnMode && this.turnGeom?.opt.mode === 'in-place' && this.mode === 'double';
    const standDelegateDouble = inPlaceDouble && envNum('SQC_FAST_TURN_DOUBLE_STAND', 0) !== 0;
    if (standDelegateDouble && !this.turnStandPrimed) {
      // 双支撑换重交给已验证的站立基元：双脚锚点固定，命令层用髋 yaw/roll + 踝平贴 PD
      // 把躯干转到计划 heading 并把 COM 压进新支撑脚支撑内缘；随后由 FastWalk 正常抬旧脚。
      // ★ 基元是开环一次写入：必须在 prime 时给「整个双支撑阶段的终点目标」
      //   （yaw lead 终点 + 新支撑脚内缘点），不能用 modeT≈0 时的 turnRef（=当前值，Δ≈0）。
      const stand = this.turnStand ?? (this.turnStand = new StandServoCommand(w.body.dofs.length));
      stand.reset();
      const geom = this.turnGeom;
      const leadFrac = clamp(geom?.authority.doubleLeadFrac ?? envNum('SQC_FAST_TURN_DOUBLE_YAW_LEAD_FRAC', 0.45), 0, 0.8);
      let plannedPsi = turnRef ? turnRef.psi : turnPlanHeading;
      let targetP = turnRef ? turnRef.pos : { x: st.comX, z: st.comZ };
      if (geom && this.completedSteps < geom.stepCount) {
        const psi0 = turnYawAtStep(geom, this.completedSteps);
        const psi1 = turnYawAtStep(geom, this.completedSteps + 1);
        plannedPsi = psi0 + (psi1 - psi0) * leadFrac;
        const newF = this.anchors[this.stance]?.foot;
        if (newF) targetP = { x: newF.x, z: newF.z };
      }
      const plannedWorldYaw = this.pelvisYaw0 + plannedPsi;
      const dYaw = Math.atan2(Math.sin(plannedWorldYaw - pelvisAngles[1]), Math.cos(plannedWorldYaw - pelvisAngles[1]));
      const hipCmd = clamp(-dYaw / 0.76, -0.65, 0.65);
      const yawA = pelvisAngles[1];
      const shiftLeft = clamp(
        (targetP.x - st.comX) * Math.sin(yawA) + (targetP.z - st.comZ) * Math.cos(yawA),
        -0.045, 0.045,
      );
      (globalThis as { __SQC_FAST_TURN_STAND_START?: unknown }).__SQC_FAST_TURN_STAND_START = {
        t: +this.t.toFixed(3), yawA: +(yawA * 57.2958).toFixed(1), com: [+st.comX.toFixed(3), +st.comZ.toFixed(3)],
        target: [+targetP.x.toFixed(3), +targetP.z.toFixed(3)], shiftLeft: +shiftLeft.toFixed(4),
        hipCmdDeg: +(hipCmd * 57.2958).toFixed(1), plannedYawDeg: +(plannedWorldYaw * 57.2958).toFixed(1),
      };
      stand.startTurn({
        hipYaw: hipCmd,
        duration: Math.max(0.2, envNum('SQC_FAST_TURN_STAND_DUR', 0.65)),
        ankleYawShare: envNum('SQC_FAST_TURN_ANKLE_SHARE', 0.2),
        ankleRollComp: envNum('SQC_FAST_TURN_ANKLE_ROLL_COMP', 0.5),
        comShiftLocalLeft: envNum('SQC_FAST_TURN_STAND_FLIP', 0) !== 0 ? -shiftLeft : shiftLeft,
      });
      this.turnStandPrimed = true;
    }
    const inPlaceHoldMode = inPlaceDouble && envNum('SQC_FAST_TURN_DOUBLE_HOLD', 0) !== 0;
    let inPlaceDoublePos = this.ikPos;
    let inPlaceDoubleQ = this.ikQ;
    let inPlaceDoubleHeading = turnPlanHeading;
    let doubleHipRollAdd = 0, doubleHipYawAdd = 0, doubleAnkleYawAdd = 0;
    let doubleYawHipAdd = 0, doubleYawAnkleAdd = 0;
    let inPlaceHipDrive = false;
    if (inPlaceDouble && !standDelegateDouble && envNum('SQC_FAST_TURN_DOUBLE_HIP_DRIVE', 0) !== 0) {
      // 站立基元验证过的命令方式（PD 仍唯一执行器）：
      //   · 骨盆平移：IK 目标跟随 turnRef.pos（双支撑换重轨迹），限幅 leadP
      //   · 髋/踝 yaw：命令层 allocatePlantedYaw 给出同向助力目标，直接做髋/踝 yaw qRef 偏置
      //   · COM 横向：按实际躯干 yaw 的局部左向闭环绕重（髋 roll qRef 偏置，带速度阻尼）
      inPlaceHipDrive = true;
      const leadP = Math.max(0.005, envNum('SQC_FAST_TURN_DOUBLE_LEAD', 0.06));
      inPlaceDoublePos = [
        hip[0] + clamp(this.ikPos[0] - hip[0], -leadP, leadP),
        hip[1],
        hip[2] + clamp(this.ikPos[2] - hip[2], -leadP, leadP),
      ];
      inPlaceDoubleQ = pq;
      inPlaceDoubleHeading = turnActualHeading;
      const yawNow = pelvisAngles[1];
      const lx = Math.sin(yawNow), lz = Math.cos(yawNow);
      const target = turnRef ? turnRef.pos : { x: st.comX, z: st.comZ };
      const errLeft = (target.x - st.comX) * lx + (target.z - st.comZ) * lz;
      const comLeftVel = st.comVX * lx + st.comVZ * lz;
      const kShift = Math.max(0, envNum('SQC_FAST_TURN_HIP_SHIFT_K', 2.0));
      const kdShift = Math.max(0, envNum('SQC_FAST_TURN_HIP_SHIFT_KD', 0.18));
      const maxShift = Math.max(0.01, envNum('SQC_FAST_TURN_HIP_SHIFT_MAX', 0.10));
      doubleHipRollAdd = clamp(kShift * errLeft - kdShift * comLeftVel, -maxShift, maxShift);
      const yawDelta = turnRef
        ? Math.atan2(Math.sin(turnRef.qYaw - yawNow), Math.cos(turnRef.qYaw - yawNow))
        : 0;
      const authority = this.turnGeom?.authority;
      const alloc = allocatePlantedYaw({
        desiredTorsoYawDelta: yawDelta,
        ankleShare: authority?.ankleShare ?? 0.2,
        ankleMax: authority?.ankleMax ?? 0.14,
        hipMax: Math.min(PLANTED_YAW_HIP_MAX, Math.max(0.02, envNum('SQC_FAST_TURN_HIP_YAW_MAX', 0.63))),
      });
      doubleHipYawAdd = alloc.hipDelta;
      doubleAnkleYawAdd = alloc.ankleDelta;
    } else if (inPlaceHoldMode) {
      inPlaceDoublePos = hip;
      inPlaceDoubleQ = pq;
      inPlaceDoubleHeading = turnActualHeading;
    } else if (inPlaceDouble) {
      const leadP = Math.max(0.005, envNum('SQC_FAST_TURN_DOUBLE_LEAD', 0.06));
      const leadY = Math.max(0.01, envNum('SQC_FAST_TURN_DOUBLE_YAW_LEAD', 0.12));
      const kdStop = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_VEL_GAIN', 0));
      if (turnRef && envNum('SQC_FAST_TURN_DOUBLE_COM_PD', 0) !== 0) {
        // 双支撑换重：用“目标骨盆位置 = 实际骨盆 + COM 位置/速度 PD 输出”驱动双腿，
        // 直接对 COG 欠阻尼/过冲做制动，而不是只跟踪一条开环斜坡。
        const kpC = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_COM_KP', 2.0));
        const kdC = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_COM_KD', 0.22));
        const ex = st.comX - turnRef.pos.x, ez = st.comZ - turnRef.pos.z;
        inPlaceDoublePos = [
          hip[0] + clamp(-kpC * ex - kdC * st.comVX, -leadP, leadP),
          hip[1] + clamp(this.ikPos[1] - hip[1], -leadP, leadP),
          hip[2] + clamp(-kpC * ez - kdC * st.comVZ, -leadP, leadP),
        ];
      } else {
        inPlaceDoublePos = [
          hip[0] + clamp(this.ikPos[0] - hip[0] - kdStop * st.comVX, -leadP, leadP),
          hip[1] + clamp(this.ikPos[1] - hip[1], -leadP, leadP),
          hip[2] + clamp(this.ikPos[2] - hip[2] - kdStop * st.comVZ, -leadP, leadP),
        ];
      }
      const yawTarget = worldAngles(this.ikQ)[1];
      const dy = Math.atan2(Math.sin(yawTarget - pelvisAngles[1]), Math.cos(yawTarget - pelvisAngles[1]));
      const dyc = clamp(dy, -leadY, leadY);
      inPlaceDoubleQ = qMul(qFromRotVec(0, dyc, 0), pq);
      inPlaceDoubleHeading = turnActualHeading + dyc;
      // 命令层 yaw 闭环补正：IK/踝在双支撑被脚底摩擦卡住时（如 CW 过转超 lead），
      // 用 allocatePlantedYaw 把剩余 yaw 误差分给髋/踝 yaw qRef（PD 出力）。
      const assistYaw = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_YAW_ASSIST', 0));
      if (assistYaw > 0 && turnRef) {
        const desired = Math.atan2(Math.sin(turnRef.qYaw - pelvisAngles[1]), Math.cos(turnRef.qYaw - pelvisAngles[1]));
        const auth = this.turnGeom?.authority;
        const allocYaw = allocatePlantedYaw({
          desiredTorsoYawDelta: desired * assistYaw,
          ankleShare: auth?.ankleShare ?? 0.2,
          ankleMax: auth?.ankleMax ?? 0.14,
          hipMax: Math.min(PLANTED_YAW_HIP_MAX, 0.45),
        });
        doubleYawHipAdd = allocYaw.hipDelta;
        doubleYawAnkleAdd = allocYaw.ankleDelta;
      }
    }
    const comX = st.comX, comY = st.comY, comZ = st.comZ;
    const comVX = st.comVX, comVY = st.comVY, comVZ = st.comVZ;
    const h = Math.max(0.55, comY);
    const wp = Math.sqrt(G / h);
    // Desired pelvis IK target: the legs pull the body along the planned forward
    // and lateral trajectory while the actual stance foot stays anchored.
    const xRef = this.xHold + this.xTravelAt(this.t);
    const leadCap = envNum('SQC_FAST_X_LEAD_CAP', 0.045);
    const lagCap = envNum('SQC_FAST_X_LAG_CAP', 0.070);
    // hold 以实测双脚中心为目标（锚点可能因脚体滚动/滑移与真实脚位差 2~4cm，
    // 若按锚点回中，交接给 StandCommand 时 COM 相对真实脚心偏移，站立会侧飘/偏载）。
    const feetMidX = 0.5 * (st.feet[0]!.footX + st.feet[1]!.footX);
    const feetMidZ = 0.5 * (st.feet[0]!.footZ + st.feet[1]!.footZ);
    const xDes = this.mode === 'hold'
      ? feetMidX - envNum('SQC_FAST_HOLD_X_BIAS', 0.02)
      : this.alignMode
        ? this.xHold
        : turnPath ? turnRef!.pos.x
          : clamp(xRef, hip[0] - lagCap, hip[0] + leadCap);
    const zDes = this.mode === 'hold' ? feetMidZ : turnPath ? turnRef!.pos.z : latRef.z;
    const crouch = envNum('SQC_FAST_CROUCH', 0.04) * smooth(clamp(this.t / Math.max(0.3, this.prepEnd * 0.9), 0, 1));
    const yDes = this.prepActive ? this.pelvis0[1] - crouch : this.mode === 'hold' ? this.pelvis0[1] : hip[1];
    const pelvisDes: V3 = [xDes, yDes, zDes];
    const qDes = this.turnMode && turnRef
      ? qMul(qFromRotVec(0, turnRef.psi * Math.max(0.5, envNum('SQC_FAST_TURN_QGAIN', 1)), 0), this.pelvisQ0)
      : this.pelvisQ0;
    if (this.turnMode && turnRef) {
      (globalThis as { __SQC_FAST_TURN?: unknown }).__SQC_FAST_TURN = {
        t: +this.t.toFixed(3), mode: this.mode, phase: this.phase, completed: this.completedSteps,
        psi: +turnRef.psi.toFixed(4), targetYaw: +Math.atan2(Math.sin(turnRef.qYaw), Math.cos(turnRef.qYaw)).toFixed(4),
        qDesYaw: +worldAngles(qDes)[1].toFixed(4), ikQYaw: +worldAngles(this.ikQ)[1].toFixed(4),
        pos: [+turnRef.pos.x.toFixed(3), +turnRef.pos.z.toFixed(3)],
        feetTarget: this.swingTarget ? { x: +this.swingTarget.x.toFixed(3), z: +this.swingTarget.z.toFixed(3) } : null,
      };
    }
    // One shared, continuous pelvis reference for anchored-leg IK. In double
    // support/transfer it follows measured pelvis; in prep/single support it
    // eases toward the planned trajectory, so the double->single handoff never
    // jumps the stance knee target.
    {
      const planned = this.mode === 'prep' || this.mode === 'swing' || this.mode === 'hold'
        || (this.turnMode && (this.mode === 'double' || this.mode === 'transfer'));
      let shiftX = 0, shiftZ = 0;
      if (this.mode === 'double' && this.stage2Enabled && this.stage2Last) {
        const r = this.stage2Last;
        const kp = envNum('SQC_FAST_STAGE2_PELVIS_K', 0.16);
        const kd = envNum('SQC_FAST_STAGE2_PELVIS_KD', 0.045);
        shiftX = clamp(-kp * r.residualX - kd * r.residualVX, -0.020, 0.030);
        shiftZ = clamp(-kp * r.residualZ - kd * r.residualVZ, -0.020, 0.020);
      }
      const targetPos: V3 = planned ? pelvisDes : [hip[0] + shiftX, hip[1], hip[2] + shiftZ];
      const targetQ = planned ? qDes : pq;
      const tau = Math.max(0.01, envNum('SQC_FAST_IK_TAU', 0.085));
      const alpha = 1 - Math.exp(-dt / tau);
      this.ikPos = [
        mix(this.ikPos[0], targetPos[0], alpha),
        mix(this.ikPos[1], targetPos[1], alpha),
        mix(this.ikPos[2], targetPos[2], alpha),
      ];
      this.ikQ = nlerpQ(this.ikQ, targetQ, alpha);
    }

    // Desired total CoP from LIPM tracking（提前计算：落点规划用同一拍的 CoP 预测触地状态）。
    const aPlan = vp.a;
    const velGainX = envNum('SQC_FAST_VEL_KX', 2.4) * (startStep ? envNum('SQC_FAST_START_VEL_K_GAIN', 1.25) : 1);
    let capThrottle = 1;
    {
      const f = st.capability?.feet[frameStance === 'l' ? 0 : 1];
      if (f) {
        const head = Math.min(f.copEdge / 0.02, f.frictionHeadroom, f.torqueHeadroom);
        if (this.mode === 'swing' && head < 0.5) capThrottle = clamp(0.85 + 0.15 * (head / 0.5), 0.85, 1);
      } else if (this.mode === 'swing') {
        const snap = (globalThis as { __SQC_SUPPORT_CAP?: { feet: Array<{ copEdge: number; frictionHeadroom: number; torqueHeadroom: number; captureHeadroom: number }> } }).__SQC_SUPPORT_CAP;
        const old = snap?.feet[frameStance === 'l' ? 0 : 1];
        if (old) {
          const head = Math.min(old.copEdge / 0.02, old.frictionHeadroom, old.torqueHeadroom);
          if (head < 0.5) capThrottle = clamp(0.85 + 0.15 * (head / 0.5), 0.85, 1);
        }
      }
    }
    let aCmdX = clamp((aPlan + velGainX * (vp.v - comVX)) * capThrottle, -1.4, 1.4);
    if (this.mode === 'prep') {
      const kpX = envNum('SQC_FAST_PREP_X_KP', 3.0);
      aCmdX = clamp(-velGainX * comVX + kpX * (this.xHold - comX), -1.4, 1.4);
    }
    let pX = comX - (h / G) * aCmdX;
    const kDcm = envNum('SQC_FAST_DCM_K', 1.4) * (startStep ? envNum('SQC_FAST_START_DCM_GAIN', 1.2) : 1);
    const xi = comZ + comVZ / wp;
    const xiDes = latRef.z + latRef.vz / wp;
    const xiDotDes = latRef.vz + latRef.az / wp;
    let pZ = xi - xiDotDes / wp + (kDcm / wp) * (xi - xiDes);
    if (this.mode === 'hold') {
      const kH = envNum('SQC_FAST_HOLD_KP', 6.0), dH = envNum('SQC_FAST_HOLD_KD', 8.0);
      pX = comX + (h / G) * clamp(kH * (comX - feetMidX) + dH * comVX, -1.6, 1.6);
      pZ = comZ + (h / G) * clamp(kH * (comZ - feetMidZ) + dH * comVZ, -1.6, 1.6);
    } else if (turnPath && turnRef) {
      // 转向：世界系 2D DCM 跟踪（路径中心 + 随朝向旋转的局部横向摆动）。
      const xiX = comX + comVX / wp, xiZ = comZ + comVZ / wp;
      const xiDX = turnRef.pos.x + turnRef.vel.x / wp;
      const xiDZ = turnRef.pos.z + turnRef.vel.z / wp;
      const xiDotDX = turnRef.vel.x + turnRef.acc.x / wp;
      const xiDotDZ = turnRef.vel.z + turnRef.acc.z / wp;
      pX = xiX - xiDotDX / wp + (kDcm / wp) * (xiX - xiDX);
      pZ = xiZ - xiDotDZ / wp + (kDcm / wp) * (xiZ - xiDZ);
    }

    // Swing target trajectory and IK.
    let swingTargetX = anchorSwing.foot.x;
    let swingTargetZ = anchorSwing.foot.z;
    let swingTargetY = this.groundY;
    let swingU = 0;
    let swingSolution: { angles: [V3, V3, V3]; reachError: number } | null = null;
    let stanceSolution: { angles: [V3, V3, V3]; reachError: number } = anchorStance.path.solve(
      this.ikPos, this.ikQ, anchorStance.foot.y, stanceFixX, stanceFixZ,
      this.turnSolveHeading(frameStance, anchorStance.foot.yaw, worldAngles(this.ikQ)[1]),
    );
    // 单支撑高 yaw：按“支撑脚实测心 → COM”的局部左向误差给支撑腿髋 roll qRef 偏置，
    // 把 COM 拉回支撑脚心（命令层姿态/移重，PD 出力）；避免 COM 骑脚宽边缘进入单支撑即倒。
    let singleHipRollAdd = 0;
    if (this.turnMode && this.mode === 'swing') {
      const kRoll = Math.max(0, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_K', 0));
      const psiNow = turnRef?.psi ?? 0;
      if (kRoll > 0 && Math.abs(psiNow) >= Math.max(0, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_MIN_YAW', 1.4))) {
        const fm = st.feet[frameStance === 'l' ? 0 : 1];
        const fx = fm && fm.contact ? fm.footX : anchorStance.foot.x;
        const fz = fm && fm.contact ? fm.footZ : anchorStance.foot.z;
        const lx = Math.sin(pelvisAngles[1]), lz = Math.cos(pelvisAngles[1]);
        const errLeft = (fx - st.comX) * lx + (fz - st.comZ) * lz;
        const maxRoll = Math.max(0.01, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_MAX', 0.09));
        singleHipRollAdd = clamp(kRoll * errLeft, -maxRoll, maxRoll);
      }
    }

    const stopIntent = this.stopRequested || this.stopBiasActive || this.slipStop
      || (this.maxSteps > 0 && this.completedSteps >= this.maxSteps - 1);
    let beginTransfer = false;
    let pendingAnchor: ContactAnchor | null = null;
    if (this.mode === 'swing' && this.swingActive) {
      const uRaw = this.modeT / this.S;
      swingU = clamp(uRaw, 0, 1);
      const remaining = Math.max(0, this.S - this.modeT);
      const tLand = this.t + remaining;
      const vLand = this.vPlanAt(tLand).v;
      const firstStepSwing = this.completedSteps === 0 && this.walkStartT > 0;
      // 首步前向 lead 由当前 COM/XCoM 与支撑脚距离前向计算，并限制摆动飞行期内可捕获范围。
      const baseWidth = clamp(envNum('SQC_FAST_CORRIDOR_WIDTH', envNum('SQC_FAST_WIDTH', 0.25)), 0.12, 0.35);
      const width = firstStepSwing
        ? clamp(envNum('SQC_FAST_FIRST_STEP_WIDTH', baseWidth), 0.12, 0.35)
        : baseWidth;
      const relGain = firstStepSwing ? 1 : envNum('SQC_FAST_REL_WIDTH_GAIN', 0.0);
      const stanceFootForWidth = st.feet[frameStance === 'l' ? 0 : 1]!.footZ;
      const relativeZ = stanceFootForWidth - sideSign(frameStance) * width;
      const corridorZ = this.lanes[this.swing];
      const laneZ = mix(corridorZ, relativeZ, relGain);
      const minLead = envNum('SQC_FAST_MIN_LEAD', 0.10);
      const omegaF = Math.sqrt(G / Math.max(0.3, st.comY));
      const xcomFirstLead = clamp(0.06 + 0.45 * Math.max(0, (comX + comVX / omegaF) - anchorStance.foot.x), 0.08, 0.16);
      const maxLead = firstStepSwing
        ? Math.min(envNum('SQC_FAST_MAX_LEAD', 0.34), envNum('SQC_FAST_FIRST_LEAD_MAX', xcomFirstLead))
        : envNum('SQC_FAST_MAX_LEAD', 0.34);
      const clearance = envNum('SQC_FAST_CLEARANCE', 0.055);
      const footholdOn = Number(envNum('SQC_WALK_FOOTHOLD', 1)) !== 0;
      const capMargin = Math.max(0, envNum('SQC_FAST_SINGLE_COP_MARGIN', 0.025));
      const sfX0 = Math.max(sf.supportMinX + capMargin, Number.isFinite(sf.cwc?.copMinX) ? sf.cwc.copMinX! : -Infinity);
      const sfX1 = Math.min(sf.supportMaxX - capMargin, Number.isFinite(sf.cwc?.copMaxX) ? sf.cwc.copMaxX! : Infinity);
      const sfZ0 = Math.max(sf.supportMinZ + capMargin, Number.isFinite(sf.cwc?.copMinZ) ? sf.cwc.copMinZ! : -Infinity);
      const sfZ1 = Math.min(sf.supportMaxZ - capMargin, Number.isFinite(sf.cwc?.copMaxZ) ? sf.cwc.copMaxZ! : Infinity);
      const project = (x: number, z: number): { x: number; z: number } => ({
        x: clamp(x, Math.min(sfX0, sfX1), Math.max(sfX0, sfX1)),
        z: clamp(z, Math.min(sfZ0, sfZ1), Math.max(sfZ0, sfZ1)),
      });
      const footHalfX = Math.max(0.05, sf.supportMaxX - sf.footX, sf.footX - sf.supportMinX);
      const footHalfZ = Math.max(0.03, sf.supportMaxZ - sf.footZ, sf.footZ - sf.supportMinZ);
      let planNow = this.turnMode && this.turnGeom
        ? planTurnFootstep(this.turnGeom, frameSwing, this.completedSteps + 1, {
            x: anchorStance.foot.x, z: anchorStance.foot.z, yaw: anchorStance.foot.yaw,
          })
        : this.explicitPlan && this.explicitPlan.side === frameSwing ? this.explicitPlan : null;
      let footholdDbg: FootholdDebug | null = null;
      let targetXPlan: number;
      let targetZPlan: number;
      if (planNow) {
        const yaw0 = anchorStance.foot.yaw;
        const fx = Math.cos(yaw0), fz = -Math.sin(yaw0), lx = -fz, lz = fx;
        targetXPlan = Number.isFinite(planNow.targetX) ? planNow.targetX! : anchorStance.foot.x + fx * planNow.forward + lx * planNow.lateral;
        targetZPlan = Number.isFinite(planNow.targetZ) ? planNow.targetZ! : anchorStance.foot.z + fz * planNow.forward + lz * planNow.lateral;
        if (this.turnMode && this.turnGeom) {
          // 转向落点预测（与直行共用 predictCruiseTouchdown）：预测触地 COM/速度与捕获点。
          // 原地：COM 保持在旧支撑脚上，落点由旋转槽位给定，预测仅作诊断/换重参考；
          // 圆弧：把触地捕获点偏差限幅叠加到规划落点，保留圆弧意图。
          const omegaP = Math.sqrt(G / Math.max(0.3, comY));
          const isArc = this.turnGeom.opt.mode === 'arc';
          const vRefEnd = isArc ? this.turnGeom.opt.forwardSpeed : 0;
          const predicted = predictCruiseTouchdown({
            com: { x: comX, z: comZ, vx: comVX, vz: comVZ },
            comY, remaining,
            vRefStart: vp.v, vRefEnd, aRef: aPlan,
            velocityGain: velGainX,
            copMinX: Math.min(sfX0, sfX1), copMaxX: Math.max(sfX0, sfX1),
            nominalZ: targetZPlan, nominalVZ: 0,
            maxAccel: envNum('SQC_FAST_ACCEL_MAX', 1.4),
          });
          const captureX = predicted.x + predicted.vx / omegaP;
          const captureZ = predicted.z + predicted.vz / omegaP;
          let corrX = 0, corrZ = 0;
          const capInPlace = Math.max(0, envNum('SQC_FAST_TURN_INPLACE_CAPTURE_CORR', 0));
          if (isArc || capInPlace > 0) {
            // 落地预测参与落点：把触地捕获点偏差有界叠加到槽位落点（原地也支持，保留槽位意图）
            const cap = isArc ? Math.max(0, envNum('SQC_FAST_TURN_CAPTURE_CORR', 0.035)) : capInPlace;
            corrX = clamp(captureX - targetXPlan, -cap, cap);
            corrZ = clamp(captureZ - targetZPlan, -cap, cap);
            targetXPlan += corrX;
            targetZPlan += corrZ;
            planNow.targetX = targetXPlan;
            planNow.targetZ = targetZPlan;
          }
          footholdDbg = {
            source: 'turn', plan: planNow,
            turn: {
              predicted: { x: predicted.x, z: predicted.z, vx: predicted.vx, vz: predicted.vz },
              captureX, captureZ, correctionX: corrX, correctionZ: corrZ,
            },
          };
        }
      } else if (stopIntent) {
        // 停止/急停步：触地捕获点 + 可达范围共同决定落点（并排对齐或制动步），不再固定对齐。
        const bk = envNum('SQC_FAST_FINAL_BRAKE_K', 2.4);
        const copBrake = project(
          comX + (h / G) * clamp(bk * comVX, -1.4, 1.4),
          comZ + (h / G) * clamp(bk * comVZ, -1.4, 1.4),
        );
        const res: StopFootholdResult = planStopFoothold({
          side: frameSwing,
          stanceSide: frameStance,
          stance: { x: anchorStance.foot.x, z: anchorStance.foot.z, yaw: anchorStance.foot.yaw },
          swingYaw: anchorSwing.foot.yaw,
          com: { x: comX, z: comZ, vx: comVX, vz: comVZ },
          comY,
          remaining,
          copSwing: copBrake,
          minLead,
          maxLead,
          laneZ,
          targetWidth: clamp(Math.abs(this.lanes.l - this.lanes.r), 0.12, 0.42),
          widthAxisYaw: this.pelvisYaw0,
          footHalfX,
          footHalfZ,
          stanceFootHalfX: footHalfX,
          stanceFootHalfZ: footHalfZ,
          stopMargin: envNum('SQC_WALK_STOP_MARGIN', 0.010),
          capability: st.capability,
          nominalFoot: { x: anchorStance.foot.x + Math.max(minLead, vLand * (this.T + this.D) * 0.5), z: laneZ },
        });
        planNow = res.plan;
        targetXPlan = planNow.targetX!;
        targetZPlan = planNow.targetZ!;
        footholdDbg = {
          source: 'stop', plan: planNow, prediction: res.prediction,
          stop: { feasible: res.stopFeasible, alignCovered: res.alignCovered, hull: res.hull },
        };
      } else {
        // 单一巡航落点链：闭环触地预测 → 捕获点落点 → 腿长/步幅可行域投影。
        // 旧的 nominal 推演仅在关闭 foothold 时作为显式 fallback 使用。
        const copSwing = project(pX, pZ);
        const tTD = this.t + remaining;
        const nominalDisplacement = this.xTravelAt(tTD) - this.xTravelAt(this.t);
        const vNomAtTD = this.vPlanAt(tTD).v;
        const latTD = this.lateralAhead(remaining, frameStance);
        const omegaP = Math.sqrt(G / Math.max(0.3, comY));
        // 闭环触地预测：按真实速度跟踪律 + 支撑脚 CoP 可行域积分，替代开环恒定 CoP 外推。
        const predictedTouchdown = predictCruiseTouchdown({
          com: { x: comX, z: comZ, vx: comVX, vz: comVZ },
          comY, remaining,
          vRefStart: vp.v, vRefEnd: vNomAtTD, aRef: aPlan,
          velocityGain: velGainX,
          copMinX: Math.min(sfX0, sfX1), copMaxX: Math.max(sfX0, sfX1),
          nominalZ: latTD.z, nominalVZ: latTD.vz,
          maxAccel: envNum('SQC_FAST_ACCEL_MAX', 1.4),
        });
        const copTransfer = {
          x: mix(anchorStance.foot.x, predictedTouchdown.x + predictedTouchdown.vx / omegaP, 0.5),
          z: laneZ,
        };
        const res: FootholdPlanResult | null = footholdOn
          ? planCruiseFoothold({
              side: frameSwing,
              stanceSide: frameStance,
              stance: { x: anchorStance.foot.x, z: anchorStance.foot.z, yaw: anchorStance.foot.yaw },
              com: { x: comX, z: comZ, vx: comVX, vz: comVZ },
              comY,
              copSwing,
              copTransfer,
              remaining,
              transferTime: this.D,
              swingTime: this.S,
              nominalTouchdown: { x: comX + nominalDisplacement, z: latTD.z, vx: vNomAtTD, vz: latTD.vz },
              predictedTouchdown,
              lateralNow: { z: latRef.z, vz: latRef.vz },
              lateralDecay: Math.exp(-kDcm * remaining),
              lateralPlaceGain: envNum('SQC_WALK_LATERAL_PLACE_GAIN', 0.6),
              maxLateralShift: envNum('SQC_WALK_LATERAL_PLACE_MAX', 0.06),
              minLead, maxLead, laneZ,
              footHalfX, footHalfZ,
              nextStepLead: clamp(vNomAtTD * (this.T + this.D) * 0.5, minLead, maxLead),
              desiredVX: vNomAtTD,
              captureMargin: envNum('SQC_WALK_CAPTURE_MARGIN', 0.018) + (startStep ? envNum('SQC_WALK_START_CAPTURE_BOOST', 0.008) : 0),
              speedGain: envNum('SQC_WALK_CAPTURE_SPEED_GAIN', 0.18),
              frontReach: envNum('SQC_FAST_FRONT_REACH', 0.30),
              backReach: envNum('SQC_FAST_BACK_REACH', 0.22),
              capability: st.capability,
            })
          : null;
        if (res) {
          planNow = res.plan;
          targetXPlan = planNow.targetX!;
          targetZPlan = planNow.targetZ!;
          footholdDbg = { source: 'cruise', plan: planNow, prediction: res.prediction };
        } else {
          const nominal = planCruiseStep({
            side: frameSwing,
            stance: { x: anchorStance.foot.x, z: anchorStance.foot.z, yaw: anchorStance.foot.yaw },
            comX, comY, comVX, vLand, remaining,
            minLead, maxLead,
            width, relativeZ, corridorZ, relWidthGain: relGain,
            placeKv: envNum('SQC_FAST_PLACE_KV', 0.12), stepHorizon: this.T + this.D,
            landY: this.groundY, clearance,
            maxFeedback: envNum('SQC_FAST_CRUISE_FB', 0.025),
          });
          planNow = nominal;
          targetXPlan = nominal.targetX ?? anchorStance.foot.x + nominal.forward;
          targetZPlan = nominal.targetZ ?? laneZ;
        }
      }
      if (planNow) {
        if (planNow.targetY === undefined) planNow.targetY = this.groundY;
        if (planNow.clearance === undefined) planNow.clearance = clearance;
        if (planNow.kind !== 'turn') {
          // 普通/停止/对齐步：摆动脚朝向固定回标准脚朝向，不继承上一落地被扭歪的实测 yaw。
          const yawErr = this.footYawRef[frameSwing] - anchorSwing.foot.yaw;
          planNow.yaw = Math.atan2(Math.sin(yawErr), Math.cos(yawErr));
        }
      }
      const lockU = 0.62;
      if (this.turnMode || this.explicitPlan || !this.swingTarget || swingU < lockU) {
        this.swingTarget = { x: targetXPlan, z: targetZPlan };
        this.currentPlanKind = planNow?.kind ?? 'cruise';
        this.alignLandingStep = this.currentPlanKind !== 'cruise';
        this.lastFoothold = footholdDbg;
      }
      swingTargetX = this.swingTarget!.x;
      swingTargetZ = this.swingTarget!.z;
      const yawTargetWorld = planNow && Number.isFinite(planNow.targetYaw)
        ? planNow.targetYaw!
        : anchorSwing.foot.yaw + (planNow?.yaw ?? 0);
      this.swingTargetYaw = yawTargetWorld;
      const clear = planNow?.clearance ?? clearance;
      const landY = planNow?.targetY ?? this.groundY;
      // 单支撑支撑脚已丢抓地/大倾角/滑移时，允许提前结束摆动把摆动脚快速放地接重（默认关）。
      let stanceLossAbort = false;
      if (this.turnMode && envNum('SQC_FAST_TURN_STANCE_LOSS_ABORT', 0) !== 0 && swingU > envNum('SQC_FAST_TURN_STANCE_LOSS_MIN_U', 0.2)
        && Math.abs(turnRef?.psi ?? 0) >= envNum('SQC_FAST_TURN_STANCE_LOSS_MIN_PSI', 0)) {
        const fm = st.feet[frameStance === 'l' ? 0 : 1];
        const tiltLim = envNum('SQC_FAST_TURN_STANCE_LOSS_TILT', 0.15);
        const slipLim = envNum('SQC_FAST_TURN_STANCE_LOSS_SLIP', 0.12);
        stanceLossAbort = !!fm && (!fm.contact || fm.gripOk === false || (fm.footTilt ?? 0) > tiltLim || (fm.slipSpeed ?? 0) > slipLim);
      }
      const bump = Math.pow(Math.sin(Math.PI * swingU), 2);
      swingTargetY = landY + (stanceLossAbort ? 0 : clear) * bump - envNum('SQC_FAST_LAND_PRE', 0.002) * smooth(clamp((swingU - 0.75) / 0.25, 0, 1));
      if (uRaw > 1 || stanceLossAbort) swingTargetY = landY - envNum('SQC_FAST_LAND_PUSH', 0.006);
      const x0 = this.swingStart[0], z0 = this.swingStart[2];
      const sx = mix(x0, swingTargetX, smooth(swingU));
      const sz = mix(z0, swingTargetZ, smooth(swingU));
      // 摆动期脚朝向从起摆实测 yaw 平滑转到本步目标 yaw（转向步不再瞬间扭脚）。
      const pathYaw = anchorSwing.foot.yaw + (yawTargetWorld - anchorSwing.foot.yaw) * smooth(swingU);
      const path = new SingleLegFootPath(w, this.swing, anchorSwing.joints, {
        x: x0, y: this.swingStart[1], z: z0, yaw: pathYaw,
      }, this.turnSolveHeading(this.swing, pathYaw, worldAngles(pq)[1]));
      // Swing foot must hit its world target from the measured pelvis pose,
      // otherwise a small pelvis tracking offset leaves the foot hovering.
      swingSolution = path.solve(hip, pq, swingTargetY, sx - x0, sz - z0);
      // Stance foot stays on its measured anchor during single support.
      stanceSolution = anchorStance.path.solve(
        this.ikPos, this.ikQ, anchorStance.foot.y, stanceFixX, stanceFixZ,
        this.turnSolveHeading(frameStance, anchorStance.foot.yaw, worldAngles(this.ikQ)[1]),
      );
      if (singleHipRollAdd !== 0) {
        const a = stanceSolution.angles;
        stanceSolution = {
          reachError: stanceSolution.reachError,
          angles: [
            [a[0]![0]! + singleHipRollAdd, a[0]![1]!, a[0]![2]!],
            a[1]!, a[2]!,
          ],
        };
      }
      // Actual touchdown event.
      const alignLand = this.alignLandingStep;
      // 微抬预对齐一步可能跨 8~12cm；路径在 u<1 就触地，常停在距目标 2.5~3.5cm 处，
      // 2.5cm 容差会让脚已踏地承重却永不接重、卡在 land 直到超时。
      const alignTouchErr = envNum('SQC_FAST_ALIGN_TOUCH_ERR', this.alignMode ? 0.04 : 0.03);
      // 触地判据用「到达本步规划落点」而不是固定前向 lead：低速/回收步的落点可能
      // 只比支撑脚前几厘米甚至在其后方，固定 lead 门限会让脚永远不算触地。
      // 前向与横向分开容差：横向通道漂移几厘米不该阻止已经落到目标 x 的脚接重，
      // 否则脚会在地面干等/滑移，反而拖倒支撑期。横向由下一步落点继续修回。
      const xErr = Math.abs(wf.footX - swingTargetX);
      const zErr = Math.abs(wf.footZ - swingTargetZ);
      // 停止对齐步也用前向/横向分开容差：脚已经落在目标附近但横向差几厘米时若不接重，
      // 摆动腿会在地面空等，COM 继续前移越过支撑区后倒。预对齐(alignMode)仍用紧容差保精度。
      const passed = this.turnMode && this.currentPlanKind === 'turn'
        ? xErr <= envNum('SQC_FAST_TURN_TOUCH_X_ERR', 0.06) && zErr <= envNum('SQC_FAST_TURN_TOUCH_Z_ERR', 0.08)
        : alignLand
          ? (this.alignMode
            ? Math.hypot(xErr, zErr) <= alignTouchErr
            : xErr <= envNum('SQC_FAST_ALIGN_TOUCH_X_ERR', 0.035) && zErr <= envNum('SQC_FAST_ALIGN_TOUCH_Z_ERR', 0.07))
          : xErr <= envNum('SQC_FAST_TOUCH_X_ERR', 0.035) && zErr <= envNum('SQC_FAST_TOUCH_Z_ERR', 0.09);
      const heightOk = wf.footY <= this.groundY + envNum('SQC_FAST_TOUCH_Y', 0.012);
      // 触地允许脚掌带一定俯仰/滚动（落地先着踵/前掌很正常）；12° 会把已压在目标
      // 位置上、fz 已承重的脚判成未触地，脚在地上滑等直至 COM 越过支撑后倒。
      const touchTiltDeg = this.turnMode && this.currentPlanKind === 'turn'
        ? envNum('SQC_FAST_TURN_TOUCH_TILT', 18)
        : envNum('SQC_FAST_TOUCH_TILT', 22);
      const tiltOk = wf.footTilt <= touchTiltDeg * DEG;
      const slipOk = wf.slipSpeed <= envNum('SQC_FAST_TOUCH_SLIP_MAX', 0.08);
      const touchMinU = this.turnMode
        ? envNum('SQC_FAST_TURN_TOUCH_MIN_U', 0.80)
        : envNum('SQC_FAST_TOUCH_MIN_U', 0.80);
      const footRot = b.bodies[b.indexByKey.get('foot_' + frameSwing)!]!.rotation();
      const actualFootYaw = worldAngles(footRot)[1];
      const touchYawErr = Math.abs(Math.atan2(Math.sin(actualFootYaw - yawTargetWorld), Math.cos(actualFootYaw - yawTargetWorld)));
      const yawOk = !(this.turnMode && this.currentPlanKind === 'turn')
        || touchYawErr <= envNum('SQC_FAST_TURN_TOUCH_YAW', 0.22);
      const passedEff = stanceLossAbort ? true : passed;
      const touchBase = stanceLossAbort
        ? (swingU > envNum('SQC_FAST_TURN_STANCE_LOSS_TOUCH_U', 0.2) && (wf.contact || this.turnMode) && heightOk)
        : (swingU > touchMinU && (wf.contact || this.turnMode) && passedEff && heightOk && tiltOk && slipOk && yawOk);
      // 转向步落地稳定：必须在接触后连续保持「位置/朝向到点 + 脚掌放平 + 低滑移」一段时间，
      // 才登记触地/换重，锚点也在这一稳定姿态捕获（避免触地瞬间倾斜/滑动脚被记成 anchor）。
      let turnTouchSettled = true;
      if (this.turnMode && this.currentPlanKind === 'turn') {
        this.turnTouchSettleT = stanceLossAbort ? 0 : (touchBase ? this.turnTouchSettleT + dt : 0);
        turnTouchSettled = stanceLossAbort ? true : this.turnTouchSettleT >= Math.max(0, envNum('SQC_FAST_TURN_TOUCH_SETTLE_T', 0));
      }
      if (touchBase && turnTouchSettled) {
        // Register the physical touchdown only; load acceptance and role swap
        // are committed after the frame's commands are written.
        pendingAnchor = this.footAnchor(frameSwing, wf, footRot, this.t);
        beginTransfer = true;
        this.turnTouchSettleT = 0;
      }
    } else if (this.mode === 'prep') {
      swingSolution = null;
    } else if (this.mode === 'transfer' || this.mode === 'double' || this.mode === 'hold') {
      // Both feet are planted. Solve both legs from the measured pelvis so a
      // small posture-height offset cannot pull the newly landed foot off the ground.
      stanceSolution = inPlaceDouble
        ? anchorStance.path.solve(
            inPlaceDoublePos, inPlaceDoubleQ, anchorStance.foot.y, stanceFixX, stanceFixZ,
            this.turnSolveHeading(frameStance, anchorStance.foot.yaw, worldAngles(inPlaceDoubleQ)[1]),
          )
        : anchorStance.path.solve(
            this.ikPos, this.ikQ, anchorStance.foot.y, stanceFixX, stanceFixZ,
            this.turnSolveHeading(frameStance, anchorStance.foot.yaw, worldAngles(this.ikQ)[1]),
          );
      if (inPlaceHipDrive) {
        const a = stanceSolution.angles;
        stanceSolution = {
          reachError: stanceSolution.reachError,
          angles: [
            [a[0]![0]! + doubleHipRollAdd, a[0]![1]! + doubleHipYawAdd, a[0]![2]!],
            a[1]!,
            [a[2]![0]!, a[2]![1]! + doubleAnkleYawAdd, a[2]![2]!],
          ],
        };
      } else if (doubleYawHipAdd !== 0 || doubleYawAnkleAdd !== 0) {
        const a = stanceSolution.angles;
        stanceSolution = {
          reachError: stanceSolution.reachError,
          angles: [
            [a[0]![0]!, a[0]![1]! + doubleYawHipAdd, a[0]![2]!],
            a[1]!,
            [a[2]![0]!, a[2]![1]! + doubleYawAnkleAdd, a[2]![2]!],
          ],
        };
      }
      swingSolution = null;
    }

    // 停止/急停阶段：摆动期与双支撑期都允许用 CoP 制动（落点已由捕获点规划）。
    if (stopIntent && this.mode === 'swing') {
      const bk = envNum('SQC_FAST_FINAL_BRAKE_K', 2.4);
      pX = comX + (h / G) * clamp(bk * comVX, -1.4, 1.4);
      pZ = comZ + (h / G) * clamp(bk * comVZ, -1.4, 1.4);
    }
    if (this.stopRequested && (this.mode === 'double' || this.mode === 'transfer')) {
      const stopBrake = envNum('SQC_FAST_STOP_BRAKE_K', 2.4);
      pX = comX + (h / G) * clamp(stopBrake * comVX, -1.4, 1.4);
      pZ = comZ + (h / G) * clamp(stopBrake * comVZ, -1.4, 1.4);
    }
    if (this.alignMode && this.mode !== 'hold') {
      // 蹲下前微抬挪脚：目标速度=0，用专门的 COM 位置/速度 PD 把重心钉在支撑脚/两脚中点，
      // 避免大横向挪脚时 COM 前漂 5~6cm，随后 hold 前倾失控。
      const alignTargetX = this.mode === 'swing'
        ? anchorStance.foot.x
        : 0.5 * (anchorStance.foot.x + (this.anchors[this.swing]?.foot.x ?? anchorStance.foot.x));
      const kpA = envNum('SQC_ALIGN_X_KP', 8), kdA = envNum('SQC_ALIGN_X_KD', 8);
      pX = comX + (h / G) * clamp(kpA * (comX - alignTargetX) + kdA * comVX, -1.6, 1.6);
    }
    const stage2 = this.stage2Enabled && !inPlaceHipDrive && (this.mode === 'double' || this.mode === 'hold')
      ? computeWalkStage2({
          w, st, phase: `double.${this.doublePhase ?? 'correct'}`,
          stanceSide: frameStance, swingSide: frameSwing, stance: sf, swing: wf,
          xRef: this.turnMode && turnRef ? turnRef.pos.x : sf.footX - envNum('SQC_FAST_DOUBLE_TARGET_BACK', 0.015),
          zRef: this.turnMode && turnRef ? turnRef.pos.z : 0.5 * (sf.footZ + wf.footZ),
          plannedVX: this.turnMode && turnRef ? turnRef.vel.x : ((this.mode === 'hold' || this.stopRequested) ? 0 : vp.v),
          plannedVZ: this.turnMode && turnRef ? turnRef.vel.z : 0,
          pelvisAngles: [pelvisLocalAngles[0]!, pelvisAngles[1]!, pelvisLocalAngles[2]!],
          chestAngles: [chestLocalAngles[0]!, chestWorldAngles[1]!, chestLocalAngles[2]!],
          omega: { x: omegaLocal.x, y: omega.y, z: omegaLocal.z }, weight,
        })
      : null;
    this.stage2Last = stage2;
    if (stage2) {
      pX += envNum('SQC_FAST_STAGE2_COP_GAIN', 1) * stage2.copDX;
      pZ += envNum('SQC_FAST_STAGE2_COP_GAIN', 1) * stage2.copDZ;
    }
    if (inPlaceHipDrive && turnRef) {
      // 双支撑换重基元：CoP 直接放在换重目标点（新脚支撑内），由髋 roll/yaw PD 平移/转体。
      const blend = clamp(envNum('SQC_FAST_TURN_HD_COP_BLEND', 1), 0, 1);
      pX = mix(pX, turnRef.pos.x, blend);
      pZ = mix(pZ, turnRef.pos.z, blend);
    }
    // 全身动量控制强度档位（单一来源）：hold > 停止双支撑/启动/第一步 > 正常行走。
    // 停止末步仍在单腿摆动时支撑区窄，回落 normal 档但控制仍保持生效。
    const momentumLevel: MomentumLevel = this.mode === 'hold'
      ? 'hold'
      : (stopIntent && this.mode === 'swing')
        ? 'normal'
        : (stopIntent || this.mode === 'prep' || startStep)
          ? 'strong'
          : 'normal';
    let turnYawMomentCap: number | undefined;
    if (this.turnMode) {
      const mu = Math.max(0.1, envNum('SQC_STAGE0_MU', 0.8));
      const safety = clamp(envNum('SQC_FAST_TURN_YAW_FRICTION_SAFETY', 0.65), 0.1, 1);
      const feetForYaw = this.mode === 'swing' ? [frameStance] : [frameStance, frameSwing];
      let budget = 0;
      const budgetRows: Array<Record<string, number | string>> = [];
      for (const sd of feetForYaw) {
        const idx = sd === 'l' ? 0 : 1;
        const f = st.feet[idx]!;
        // 用 Stage0 的摩擦利用率（切向力 / μN）估算 yaw 摩擦矩预算；
        // 不能直接用 supportCapability.frictionHeadroom（其 ft 含法向 fy，恒为 0）。
        const use = Math.max(0, Number.isFinite(f.frictionUse) ? f.frictionUse : 0);
        const head = clamp(1 - 0.85 * use, 0.15, 1);
        const fz = Math.max(0, f.fz ?? f.sensor?.fz ?? 0);
        const rYaw = 0.6 * Math.max(f.halfX ?? 0.06, f.halfZ ?? 0.04);
        budget += mu * fz * rYaw * head * safety;
        budgetRows.push({ sd, fz: +fz.toFixed(0), head: +head.toFixed(2), rYaw: +rYaw.toFixed(3), use: +use.toFixed(2) });
      }
      turnYawMomentCap = Math.min(envNum('SQC_FAST_TURN_YAW_MOMENT_MAX', 32), budget);
      (globalThis as { __SQC_FAST_TURN_YAW_BUDGET?: unknown }).__SQC_FAST_TURN_YAW_BUDGET = { rows: budgetRows, budget: +budget.toFixed(2), cap: +turnYawMomentCap.toFixed(2) };
    }
    const momentum = (this.alignMode || inPlaceHipDrive) ? null : this.momentumCtl.step({
      dt,
      mode: this.mode,
      stance: frameStance, swing: frameSwing,
      swingU: this.mode === 'swing' ? swingU : 0,
      vRef: vp.v, aRef: vp.a,
      comZ, comVZ, latZ: latRef.z, latVz: latRef.vz, latAz: latRef.az,
      momentum: st.momentum, capability: st.capability, weight,
      stopRequested: stopIntent,
      pelvisYaw: pelvisAngles[1],
      pelvisYawRef: this.turnMode && turnRef ? turnRef.qYaw : (this.turnMode ? pelvisAngles[1] : this.pelvisYaw0),
      pelvisOmegaY: omega.y,
      pelvisOmegaRef: this.turnMode && turnRef ? turnRef.psiD : undefined,
      pelvisAlphaRef: this.turnMode && turnRef ? turnRef.psiDD : undefined,
      turnYaw: this.turnMode,
      yawMomentCap: turnYawMomentCap,
      level: momentumLevel,
    });
    this.lastMomentum = momentum;
    if (this.turnMode && turnRef) {
      (globalThis as { __SQC_FAST_TURN_YAW?: unknown }).__SQC_FAST_TURN_YAW = {
        t: +this.t.toFixed(3), mode: this.mode, phase: this.phase,
        yawCap: +(turnYawMomentCap ?? 0).toFixed(2),
        yawErr: +Math.atan2(Math.sin(pelvisAngles[1] - turnRef.qYaw), Math.cos(pelvisAngles[1] - turnRef.qYaw)).toFixed(3),
        omegaErr: +(omega.y - turnRef.psiD).toFixed(3),
        alphaRef: +turnRef.psiDD.toFixed(3),
        gy: +(momentum?.groundYawMoment ?? 0).toFixed(2),
        gate: +(momentum?.capabilityGate ?? 0).toFixed(2),
        headZ: +Math.abs(pelvisAngles[1]).toFixed(3),
      };
    }
    if (momentum) {
      pX += momentum.copAngularX;
      pZ += momentum.copAngularZ;
    }
    const basePX = pX, basePZ = pZ;
    // Allocate total CoP over actual contacts through their real support polygon.
    const envPoly = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const polyOn = this.turnMode || String(envPoly.SQC_FAST_POLY ?? '0') === '1';
    const contacts: Array<{ side: SingleLegSide; f: Stage0FootState; joints: LegIndices; poly: P2[] }> = [];
    const forceBothDouble = this.turnMode && this.turnGeom?.opt.mode === 'in-place' && this.mode === 'double';
    for (const s of [frameStance, frameSwing] as const) {
      if (this.turnMode && this.mode === 'swing' && s === frameSwing) continue;
      const f = st.feet[s === 'l' ? 0 : 1]!;
      if (!f.contact && !forceBothDouble) continue;
      let poly: P2[] = [];
      if (polyOn && Array.isArray(f.supportPolygon) && f.supportPolygon.length > 0) {
        poly = f.supportPolygon.map((q) => ({ x: q.x, z: q.z }));
      } else {
        const cm = copMarginNow;
        const x0 = Math.max(f.supportMinX + cm, Number.isFinite(f.cwc?.copMinX) ? f.cwc.copMinX : -Infinity);
        const x1 = Math.min(f.supportMaxX - cm, Number.isFinite(f.cwc?.copMaxX) ? f.cwc.copMaxX : Infinity);
        const z0 = Math.max(f.supportMinZ + cm, Number.isFinite(f.cwc?.copMinZ) ? f.cwc.copMinZ : -Infinity);
        const z1 = Math.min(f.supportMaxZ - cm, Number.isFinite(f.cwc?.copMaxZ) ? f.cwc.copMaxZ : Infinity);
        poly = [
          { x: Math.min(x0, x1), z: Math.min(z0, z1) },
          { x: Math.max(x0, x1), z: Math.min(z0, z1) },
          { x: Math.max(x0, x1), z: Math.max(z0, z1) },
          { x: Math.min(x0, x1), z: Math.max(z0, z1) },
        ];
      }
      contacts.push({ side: s, f, joints: this.anchors[s]!.joints, poly });
    }
    // First isolate the real polygon to true single support only.  In double
    // support the old rectangle lets the shared CoP span the gap between feet;
    // replacing both feet independently needs the joint continuous allocator.
    const usePoly = polyOn && contacts.length === 1 && this.mode !== 'prep';
    if (!usePoly) {
      for (const c of contacts) {
        const f = c.f;
        const cm = copMarginNow;
        const x0 = Math.max(f.supportMinX + cm, Number.isFinite(f.cwc?.copMinX) ? f.cwc.copMinX : -Infinity);
        const x1 = Math.min(f.supportMaxX - cm, Number.isFinite(f.cwc?.copMaxX) ? f.cwc.copMaxX : Infinity);
        const z0 = Math.max(f.supportMinZ + cm, Number.isFinite(f.cwc?.copMinZ) ? f.cwc.copMinZ : -Infinity);
        const z1 = Math.min(f.supportMaxZ - cm, Number.isFinite(f.cwc?.copMaxZ) ? f.cwc.copMaxZ : Infinity);
        c.poly = [
          { x: Math.min(x0, x1), z: Math.min(z0, z1) },
          { x: Math.max(x0, x1), z: Math.min(z0, z1) },
          { x: Math.max(x0, x1), z: Math.max(z0, z1) },
          { x: Math.min(x0, x1), z: Math.max(z0, z1) },
        ];
      }
    }
    const clampPt = (x: number, z: number, poly: readonly P2[]): P2 => projectToPolygon({ x, z }, poly);
    const allocAt = (tx: number, tz: number): { wrenches: ContactWrench[]; total: { x: number; z: number } } => {
      let list: ContactWrench[] = [];
      if (contacts.length === 1) {
        const c = contacts[0]!;
        list = [{ side: c.side, foot: c.f, joints: c.joints, share: 1, cop: clampPt(tx, tz, c.poly) }];
      } else if (contacts.length === 2) {
        const [c1, c2] = contacts as [typeof contacts[number], typeof contacts[number]];
        // 支撑交接份额必须由实际 LIPM/CoP 目标在两脚之间的投影决定，不能用固定前后份额硬切；
        // 两脚投影/迭代 CoP 分配统一由 supportCommand.allocateTwoFootCop 计算。
        let share2Min = 0, share2Max = 1;
        if (this.mode === 'transfer' || this.mode === 'double') {
          share2Min = this.stopRequested ? 0.15 : 0.0;
          share2Max = this.stopRequested ? 0.85 : 0.98;
        } else if (this.mode === 'hold') {
          const m = envNum('SQC_FAST_HOLD_MIN_SHARE', 0.15);
          share2Min = m; share2Max = 1 - m;
        } else if (this.mode === 'prep') {
          const minShare = envNum('SQC_FAST_PREP_MIN_SHARE', 0.22);
          share2Min = minShare; share2Max = 1 - minShare;
        }
        const alloc = allocateTwoFootCop({
          target: { x: tx, z: tz }, poly1: c1.poly, poly2: c2.poly,
          share2Min, share2Max, iterate: this.turnMode,
        });
        list = [
          { side: c1.side, foot: c1.f, joints: c1.joints, share: alloc.share1, cop: alloc.cop1 },
          { side: c2.side, foot: c2.f, joints: c2.joints, share: alloc.share2, cop: alloc.cop2 },
        ];
      }
      const total = list.reduce((acc, q) => ({ x: acc.x + q.share * q.cop.x, z: acc.z + q.share * q.cop.z }), { x: 0, z: 0 });
      return { wrenches: list, total };
    };
    // 原地转向双支撑：把期望 CoP 部分预压到新支撑脚（仍在双脚支撑凸包内），
    // 提前给新脚建立法向载荷/摩擦，避免未加载的新脚在 IK 拉动骨盆时被拖走。
    const allocPre = inPlaceDouble && turnRef
      ? clamp(envNum('SQC_FAST_TURN_DOUBLE_PRELOAD', 0), 0, 1)
      : 0;
    const allocAtTurn = (tx: number, tz: number) => allocAt(
      allocPre > 0 && turnRef ? mix(tx, turnRef.pos.x, allocPre) : tx,
      allocPre > 0 && turnRef ? mix(tz, turnRef.pos.z, allocPre) : tz,
    );
    const baseAlloc = allocAtTurn(basePX, basePZ);
    const finalAlloc = stage2 ? allocAtTurn(pX, pZ) : baseAlloc;
    const wrenches = finalAlloc.wrenches;
    const totalCop = finalAlloc.total;
    if (this.turnMode) {
      (globalThis as { __SQC_FAST_TURN_COP?: unknown }).__SQC_FAST_TURN_COP = {
        t: +this.t.toFixed(3), mode: this.mode, completed: this.completedSteps,
        pDes: [+pX.toFixed(3), +pZ.toFixed(3)], cop: [+totalCop.x.toFixed(3), +totalCop.z.toFixed(3)],
        w: wrenches.map((q) => ({
          s: q.side, sh: +q.share.toFixed(3), cop: [+q.cop.x.toFixed(3), +q.cop.z.toFixed(3)],
        })),
        feet: st.feet.map((f) => ({
          c: f.contact ? 1 : 0, fz: +f.fz.toFixed(0), x: +f.footX.toFixed(3), z: +f.footZ.toFixed(3),
          cop: [+f.copX.toFixed(3), +f.copZ.toFixed(3)],
        })),
      };
    }
    if (stage2) {
      const approvedX = finalAlloc.total.x - baseAlloc.total.x;
      const approvedZ = finalAlloc.total.z - baseAlloc.total.z;
      this.stage2Applied = {
        requested: { copX: stage2.copDX, copZ: stage2.copDZ },
        base: { x: baseAlloc.total.x, z: baseAlloc.total.z },
        corrected: { x: finalAlloc.total.x, z: finalAlloc.total.z },
        approved: { copX: approvedX, copZ: approvedZ },
        remaining: { copX: stage2.copDX - approvedX, copZ: stage2.copDZ - approvedZ },
      };
    } else this.stage2Applied = null;
    const hf = envNum('SQC_FAST_HFACTOR', 0) + (forceBothDouble ? envNum('SQC_FAST_TURN_DOUBLE_HFACTOR', 0) : 0);
    const reactionX = weight * hf * (comX - totalCop.x) / h;
    const reactionZ = weight * hf * (comZ - totalCop.z) / h;
    // Vertical support-force regulator: if the pelvis vaults too high, reduce
    // the commanded vertical support slightly so gravity lowers it with the
    // stance foot still planted, rather than bending the leg and lifting the foot.
    const comHeightRef = this.comY0 - envNum('SQC_FAST_COM_DROP', 0.025);
    const hKp = envNum('SQC_FAST_HEIGHT_KP', 60);
    const hKd = envNum('SQC_FAST_HEIGHT_KD', 12);
    const fyScale = this.prepActive ? 1 : clamp(1 - (hKp * (comY - comHeightRef) + hKd * comVY) / G, 0.55, 1.25);
    this.comHeightRef = comHeightRef;
    this.lastFyScale = fyScale;

    // Stage1-style support wrench applied through the actual contact legs.
    b.gravityComp(this.ff, -G);
    const hipRollTarget = envNum('SQC_FAST_HIP_ROLL_T', 0);
    const hipPitchTarget = envNum('SQC_FAST_HIP_PITCH_T', 0);
    const hipRollFF = 420 * (pelvisLocalAngles[0] - hipRollTarget) + 34 * omegaLocal.x;
    const hipPitchFF = 420 * (pelvisLocalAngles[2] - hipPitchTarget) + 34 * omegaLocal.z;
    const yawKp = envNum('SQC_FAST_YAW_KP', 220);
    const yawKd = envNum('SQC_FAST_YAW_KD', 30);
    let contactYaw: number;
    if (this.turnMode) {
      // 转向：双支撑基元由髋 yaw 命令直接转体时，不再叠加接触 yaw 矩以免两套转向写手对抗。
      contactYaw = inPlaceHipDrive ? 0 : (this.lastMomentum?.groundYawMoment ?? 0);
    } else {
      const yawPd = yawKp * (pelvisAngles[1] - this.pelvisYaw0) + yawKd * omega.y;
      contactYaw = clamp(yawPd + (this.lastMomentum?.groundYawMoment ?? 0), -60, 60);
    }
    const hdNoWrench = inPlaceHipDrive && envNum('SQC_FAST_TURN_HD_NO_WRENCH', 0) !== 0;
    const stage1On = envNum('SQC_FAST_WALK_STAGE1', 1) !== 0;
    if (stage1On) {
      const targets = hdNoWrench ? [] : wrenches.filter((q) => q.share > 1e-5).map((q) => {
        let ankleGain = Math.max(0, envNum('SQC_FAST_STANCE_ANKLE_FF_GAIN', 1.0));
        const lowGain = Math.max(0, envNum('SQC_FAST_STANCE_ANKLE_FF_LOW_GAIN', 1.0));
        if (lowGain < 1) {
          const fq = st.feet[q.side === 'l' ? 0 : 1];
          const lowMargin = Math.max(0, envNum('SQC_FAST_STANCE_ANKLE_FF_LOW_MARGIN', 0.18));
          if (fq && fq.contact && fq.cwcMargin < lowMargin) ankleGain *= lowGain;
        }
        return {
          side: q.side,
          fz: q.share * weight * fyScale,
          copX: q.cop.x, copZ: q.cop.z,
          fx: q.share * reactionX,
          fzLat: q.share * reactionZ * fyScale,
          contactYaw: q.share * contactYaw,
          ankleGain,
        };
      });
      const s1 = solveWalkStage1({ w, st, targets, yawAware: this.turnMode });
      for (let i = 0; i < this.ff.length; i++) this.ff[i]! += s1.tau[i]!;
      for (const q of wrenches) {
        if (hdNoWrench || q.share <= 1e-5) continue;
        this.ff[q.joints[0][0]] = this.ff[q.joints[0][0]]! + q.share * hipRollFF;
        this.ff[q.joints[0][2]] = this.ff[q.joints[0][2]]! + q.share * hipPitchFF;
      }
      (globalThis as { __SQC_WALK_STAGE1?: unknown }).__SQC_WALK_STAGE1 = {
        t: +this.t.toFixed(3), mode: this.mode, completed: this.completedSteps,
        feasible: s1.feasible, reason: s1.reason, margins: s1.margins, perFoot: s1.perFoot, yawFrame: s1.yawFrame,
      };
    } else {
      for (const q of wrenches) {
        if (hdNoWrench) continue;
        if (q.share <= 1e-5) continue;
        const wfz = q.share * weight * fyScale;
        const fx = q.share * reactionX;
        const fz = q.share * reactionZ * fyScale;
        const gain = 1;
        let ankleFfGain = Math.max(0, envNum('SQC_FAST_STANCE_ANKLE_FF_GAIN', 1.0));
        const lowGain = Math.max(0, envNum('SQC_FAST_STANCE_ANKLE_FF_LOW_GAIN', 1.0));
        if (lowGain < 1) {
          const fq = st.feet[q.side === 'l' ? 0 : 1];
          const lowMargin = Math.max(0, envNum('SQC_FAST_STANCE_ANKLE_FF_LOW_MARGIN', 0.18));
          if (fq && fq.contact && fq.cwcMargin < lowMargin) ankleFfGain *= lowGain;
        }
        for (const axes of [q.joints[0], q.joints[1], q.joints[2]]) {
          const anchor = b.dofs[axes[0]]!.anchorWorld;
          const rx = q.cop.x - anchor[0]!, ry = -anchor[1]!, rz = q.cop.z - anchor[2]!;
          const rowGain = axes === q.joints[2] ? gain * ankleFfGain : gain;
          addWorldMoment(w, this.ff, axes, [
            rz * wfz - ry * fz,
            rx * fz - rz * fx + q.share * contactYaw,
            ry * fx - rx * wfz,
          ], rowGain);
        }
        this.ff[q.joints[0][0]] = this.ff[q.joints[0][0]]! + gain * q.share * hipRollFF;
        this.ff[q.joints[0][2]] = this.ff[q.joints[0][2]]! + gain * q.share * hipPitchFF;
      }
    }

    // Base output and leg PD/IK targets.
    const s2 = buildStandStage2(w, this.planQ, this.t, dt, false, 0.45);
    if ((this.mode === 'double' || this.mode === 'hold') && stage2) {
      const g2 = envNum('SQC_FAST_STAGE2_POSTURE_GAIN', 0.35);
      const apply = (sol: { angles: [V3, V3, V3]; reachError: number }) => ({
        reachError: sol.reachError,
        angles: [
          [sol.angles[0]![0]! + g2 * stage2.hipRollDelta, sol.angles[0]![1]!, sol.angles[0]![2]! + g2 * stage2.hipPitchDelta],
          sol.angles[1]!,
          [sol.angles[2]![0]! + g2 * stage2.ankleRollDelta, sol.angles[2]![1]!, sol.angles[2]![2]! + g2 * stage2.anklePitchDelta],
        ] as [V3, V3, V3],
      });
      stanceSolution = apply(stanceSolution);
    }
    this.setLeg(s2, stanceLegJoints, stanceSolution.angles, 'stance');
    if (this.mode !== 'prep' && this.mode !== 'hold') {
      const sideGain = frameStance === 'l' ? envNum('SQC_FAST_SINGLE_ANKLE_L', envNum('SQC_FAST_SINGLE_ANKLE_GAIN', 1.0))
        : envNum('SQC_FAST_SINGLE_ANKLE_R', envNum('SQC_FAST_SINGLE_ANKLE_GAIN', 1.0));
      const ag = this.mode === 'double' ? envNum('SQC_FAST_DOUBLE_ANKLE_GAIN', 1.0) : sideGain;
      const damp = envNum('SQC_FAST_STANCE_ANKLE_DAMP', 1.0);
      if (ag !== 1 || damp !== 1) {
        for (const ax of stanceLegJoints[2]) {
          s2.kp[ax] = (s2.kp[ax] ?? 0) * ag;
          s2.kd[ax] = (s2.kd[ax] ?? 0) * Math.sqrt(ag) * damp;
        }
      }
      // 支撑脚保持平贴/朝向：单独加强脚 roll/yaw 与 pitch 的目标跟踪，避免踝被支撑力掀翻导致接触点滑移。
      const fRollG = Math.max(0.5, envNum('SQC_FAST_STANCE_FOOT_ROLL_GAIN', 1.0));
      const fPitchG = Math.max(0.5, envNum('SQC_FAST_STANCE_FOOT_PITCH_GAIN', 1.0));
      const fIdx = stanceLegJoints[2];
      const f0 = fIdx[0]!, f2 = fIdx[2]!;
      if (fRollG !== 1) {
        if (s2.kp[f0] !== undefined) s2.kp[f0] = s2.kp[f0]! * fRollG;
        if (s2.kd[f0] !== undefined) s2.kd[f0] = s2.kd[f0]! * Math.sqrt(fRollG);
        const f1 = fIdx[1]!;
        if (s2.kp[f1] !== undefined) s2.kp[f1] = s2.kp[f1]! * fRollG;
        if (s2.kd[f1] !== undefined) s2.kd[f1] = s2.kd[f1]! * Math.sqrt(fRollG);
      }
      if (fPitchG !== 1) {
        if (s2.kp[f2] !== undefined) s2.kp[f2] = s2.kp[f2]! * fPitchG;
        if (s2.kd[f2] !== undefined) s2.kd[f2] = s2.kd[f2]! * Math.sqrt(fPitchG);
      }
    }
    if (swingSolution) {
      this.setLeg(s2, swingLegJoints, swingSolution.angles, 'swing');
    } else if (this.mode === 'transfer' || this.mode === 'double' || this.mode === 'hold') {
      const heldRotQ = this.mode === 'hold' ? this.ikQ : inPlaceDouble ? inPlaceDoubleQ : pq;
      const heldHeading = this.turnSolveHeading(frameSwing, anchorSwing.foot.yaw, worldAngles(heldRotQ)[1]);
      const solBase = this.mode === 'hold'
        ? anchorSwing.path.solve(this.ikPos, this.ikQ, anchorSwing.foot.y, 0, 0, heldHeading)
        : inPlaceDouble
          ? anchorSwing.path.solve(inPlaceDoublePos, inPlaceDoubleQ, anchorSwing.foot.y, swingFixX, swingFixZ, heldHeading)
          : anchorSwing.path.solve(hip, pq, anchorSwing.foot.y, swingFixX, swingFixZ, heldHeading);
      const sol = inPlaceHipDrive
        ? {
            reachError: solBase.reachError,
            angles: [
              [solBase.angles[0]![0]! + doubleHipRollAdd, solBase.angles[0]![1]! + doubleHipYawAdd, solBase.angles[0]![2]!],
              solBase.angles[1]!,
              [solBase.angles[2]![0]!, solBase.angles[2]![1]! + doubleAnkleYawAdd, solBase.angles[2]![2]!],
            ] as [V3, V3, V3],
          }
        : (doubleYawHipAdd !== 0 || doubleYawAnkleAdd !== 0)
          ? {
              reachError: solBase.reachError,
              angles: [
                [solBase.angles[0]![0]!, solBase.angles[0]![1]! + doubleYawHipAdd, solBase.angles[0]![2]!],
                solBase.angles[1]!,
                [solBase.angles[2]![0]!, solBase.angles[2]![1]! + doubleYawAnkleAdd, solBase.angles[2]![2]!],
              ] as [V3, V3, V3],
            }
          : solBase;
      const heldAngles = (this.mode === 'double' || this.mode === 'hold') && stage2
        ? (() => {
            const g2 = envNum('SQC_FAST_STAGE2_POSTURE_GAIN', 0.2);
            const a = sol.angles;
            return [
              [a[0]![0]! + g2 * stage2.hipRollDelta, a[0]![1]!, a[0]![2]! + g2 * stage2.hipPitchDelta],
              a[1]!,
              [a[2]![0]! + g2 * stage2.ankleRollDelta, a[2]![1]!, a[2]![2]! + g2 * stage2.anklePitchDelta],
            ] as [V3, V3, V3];
          })()
        : sol.angles;
      this.setLeg(s2, swingLegJoints, heldAngles, 'stance');
    } else if (this.mode === 'prep') {
      const sol = anchorSwing.path.solve(
        this.ikPos, this.ikQ, anchorSwing.foot.y, 0, 0,
        this.turnSolveHeading(frameSwing, anchorSwing.foot.yaw, worldAngles(this.ikQ)[1]),
      );
      this.setLeg(s2, swingLegJoints, sol.angles, 'stance');
    } else {
      this.setLeg(s2, swingLegJoints, stanceSolution.angles, 'relaxed');
    }
    // Stage0 足底平贴任务：支撑/接触脚的目标踝角追加 Stage0 修正，抑制支撑力把脚踝掀翻。

    // Torso/chest balance, matching the legacy walker's upper-body candidate path.
    const cw = chestWorldOmega;
    const pitchTarget = -2.5 * DEG;
    if (!this.upperRef) this.upperRef = new SingleLegUpperBody(w);
    const upperBody = this.upperRef.balance(w, envNum('SQC_FAST_UPPER_FORWARD', 0.5), 1);
    const stopUpper = this.stopRequested || this.mode === 'hold';
    const upperGain = envNum('SQC_FAST_UPPER_GAIN', 1.0)
      * (stopUpper ? envNum('SQC_FAST_STOP_UPPER_GAIN', 1.8) : 1.0);
    const spineK = 160 * (stopUpper ? envNum('SQC_FAST_STOP_SPINE_GAIN', 1.4) : 1.0);
    const spineD = 10 * (stopUpper ? envNum('SQC_FAST_STOP_SPINE_GAIN', 1.4) : 1.0);
    const pitchCmd = pitchTarget + (this.lastMomentum?.trunkPitch ?? 0);
    // 转向时胸段保持被动跟随骨盆（脊柱相对目标 0），避免上身内扭矩先于地面 yaw 矩把
    // 骨盆反推向反方向；转向的净角动量由 contactYaw（groundYawMoment）从脚下施加。
    const trunkYawTarget = this.turnMode ? pelvisAngles[1] : (this.lastMomentum?.trunkYaw ?? 0);
    const trunkYawLocal = this.turnMode ? 0 : trunkYawTarget;
    const spineYawK = envNum('SQC_FAST_SPINE_YAW_K', 90);
    const spineYawD = envNum('SQC_FAST_SPINE_YAW_D', 8);
    const chestYawErr = this.turnMode
      ? Math.atan2(Math.sin(chestWorldAngles[1] - pelvisAngles[1]), Math.cos(chestWorldAngles[1] - pelvisAngles[1]))
      : chestWorldAngles[1] - trunkYawTarget;
    for (const [key, share] of [['spine1', 0.4], ['spine2', 0.35], ['spine3', 0.25]] as const) {
      const x = b.dofByName(key, 0), y = b.dofByName(key, 1), z = b.dofByName(key, 2);
      const d = b.dofs[z]!;
      const dy = b.dofs[y]!;
      const tg = (this.mode === 'double' || this.mode === 'hold') && stage2 ? envNum('SQC_FAST_STAGE2_TRUNK_GAIN', 1) : 0;
      this.ff[x] = this.ff[x]! + share * (-spineK * chestLocalAngles[0] - spineD * chestLocalOmega.x + tg * 160 * (stage2?.trunkRollDelta ?? 0));
      s2.qRef[z] = clamp(s2.qRef[z]! + share * (pitchCmd + 2 * DEG), d.min, d.max);
      this.ff[z] = this.ff[z]! + share * (-spineK * (chestLocalAngles[2] - pitchCmd) - spineD * chestLocalOmega.z + tg * 160 * (stage2?.trunkPitchDelta ?? 0));
      if (y >= 0 && dy) {
        s2.qRef[y] = clamp(s2.qRef[y]! + share * trunkYawLocal, dy.min, dy.max);
        this.ff[y] = this.ff[y]! + share * (-spineYawK * chestYawErr - spineYawD * cw.y);
      }
      addWorldMoment(w, this.ff, [x, y, z], [upperGain * upperBody.rollMoment, 0, upperGain * upperBody.pitchMoment], share);
    }
    this.applyArmMomentum(this.lastMomentum);

    const supportSide: LowerBodyOutput['support'] = wrenches.length >= 2 ? 'both' : wrenches[0]?.side ?? 'none';
    if (this.mode === 'hold') {
      const centerErr = Math.hypot(st.comX - feetMidX, st.comZ - feetMidZ);
      // 正常计划停止必须等 COM 真正收回双支撑内且速度收敛后再交给 StandCommand；
      // 之前为防 hold 死等把速度/中心一起放宽到 0.45m/s、8cm，会让行走末步在 COM 仍远离脚中线时
      // 就宣告 standing，随后蹲下预对齐阶段直接后倒（“行走后蹲起爆”）。急停(slipStop)才保留放宽。
      const stopGate = this.stopRequested || this.slipStop;
      // 交接给 StandCommand 前把 COM 收回双支撑中心且速度基本归零；否则站立首秒的残余速度会变成 5~8cm 漂移。
      const centerLimit = this.slipStop ? 0.08
        : this.turnMode ? envNum('SQC_FAST_TURN_READY_CENTER', 0.022)
          : this.stopRequested ? envNum('SQC_FAST_STOP_READY_CENTER', 0.035) : envNum('SQC_FAST_STAND_READY_CENTER', 0.015);
      const speedLimit = this.slipStop ? 0.45
        : this.turnMode ? envNum('SQC_FAST_TURN_READY_SPEED', 0.02)
          : this.stopRequested ? envNum('SQC_FAST_STOP_READY_SPEED', 0.04) : envNum('SQC_FAST_STAND_READY_SPEED', 0.06);
      const centerOk = centerErr <= centerLimit;
      const turnReadyOk = !this.turnMode
        || (Math.abs(omega.y) <= envNum('SQC_FAST_TURN_READY_YAW_RATE', 0.15)
          && sf.footTilt < envNum('SQC_FAST_TURN_READY_FOOT_TILT', 12) * DEG
          && wf.footTilt < envNum('SQC_FAST_TURN_READY_FOOT_TILT', 12) * DEG);
      const standUpOk = sf.contact && wf.contact
        && Math.abs(st.comY - this.comY0) <= (stopGate ? 0.30 : envNum('SQC_FAST_STAND_READY_COM_TOL', 0.03))
        && Math.hypot(st.comVX, st.comVZ) <= speedLimit
        && Math.abs(st.comVY) <= (stopGate ? 0.45 : 0.12)
        && Math.abs(pelvisLocalAngles[0]) < (stopGate ? 0.30 : 0.20) && Math.abs(pelvisLocalAngles[2]) < (stopGate ? 0.30 : 0.20)
        && centerOk && turnReadyOk;
      this.holdRiseStableT = standUpOk ? this.holdRiseStableT + dt : 0;
      const readyT = this.turnMode ? envNum('SQC_FAST_TURN_READY_T', 0.35) : envNum('SQC_FAST_STAND_READY_T', 0.15);
      if (this.holdRiseStableT >= readyT) {
        if (!this.standHandoffReady) this.releaseArms();
        this.standHandoffReady = true;
      }
    } else {
      this.holdRiseStableT = 0;
    }
    const out: LowerBodyOutput = {
      ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: supportSide,
      copRef: totalCop, mode: 'singleLegV2',
    };
    if (this.standHandoffReady) {
      out.delegate = true;
      (globalThis as { __SQC_WALK_FINAL_HANDOFF?: unknown }).__SQC_WALK_FINAL_HANDOFF = 1;
      const sfH = st.feet[frameStance === 'l' ? 0 : 1]!;
      const wfH = st.feet[frameSwing === 'l' ? 0 : 1]!;
      (globalThis as { __SQC_STAND_HANDOFF_SNAPSHOT?: unknown }).__SQC_STAND_HANDOFF_SNAPSHOT = {
        t: +this.t.toFixed(4), copX: totalCop.x, copZ: totalCop.z,
        comX: st.comX, comZ: st.comZ, comY: st.comY, comVX: st.comVX, comVZ: st.comVZ,
        fzL: sfH.fz / weight, fzR: wfH.fz / weight,
        shareL: finalAlloc.wrenches.find(q => q.side === 'l')?.share ?? 0,
        shareR: finalAlloc.wrenches.find(q => q.side === 'r')?.share ?? 0,
      };
    }
    this.lastOut = out;
    let confirmTransfer = false;
    let cancelTransfer = false;
    if (this.mode === 'transfer') {
      const denom = sf.fz + wf.fz;
      const shareNew = denom > 1e-6 ? wf.fz / denom : 0;
      // 对齐停止步/急停步双足并排，最终是 50/50 支撑；不能等新脚达到 58% 才确认，
      // 否则新脚永远到不了门槛，旧支撑脚在长等待中承重漂移触发误报 slip-stop。
      const alignTransfer = this.currentPlanKind === 'align';
      // 横向参考在触地时回到两脚中线（50/50 分配），确认门槛与计划的对称载荷一致；
      // 旧 58% 是为旧正弦在触地时偏向新脚补偿的硬门槛。
      const confirmShare = envNum(alignTransfer ? 'SQC_FAST_ALIGN_CONFIRM_SHARE' : 'SQC_FAST_TRANSFER_CONFIRM_SHARE', alignTransfer ? 0.35 : 0.50);
      const softTurnTransfer = this.turnMode && this.turnGeom?.opt.mode === 'in-place';
      const confirmT = softTurnTransfer
        ? envNum('SQC_FAST_TURN_TRANSFER_CONFIRM_T', 0.10)
        : envNum(alignTransfer ? 'SQC_FAST_ALIGN_CONFIRM_T' : 'SQC_FAST_TRANSFER_CONFIRM_T', alignTransfer ? 0.025 : 0.045);
      // 转向落脚稳定门控：必须连续满足「脚掌放平 + 切向速度低 + 停在计划落点/朝向 + 有接触载荷」
      // 才 confirmTransfer 并捕获锚点；旧实现触地即确认，锚点记在倾斜/滑动/偏离中的脚上，
      // 随后脚掌沉平滑 2~9cm，双支撑目标与实测脚位错位、COM 被拉向脚掌外。
      let turnSettleOk = false;
      if (softTurnTransfer) {
        const fb = part('foot_' + frameSwing);
        const actualYaw = worldAngles(fb.rotation())[1];
        const tgtX = this.swingTarget?.x ?? anchorSwing.foot.x;
        const tgtZ = this.swingTarget?.z ?? anchorSwing.foot.z;
        const sxE = Math.abs(wf.footX - tgtX);
        const szE = Math.abs(wf.footZ - tgtZ);
        const yawE = Math.abs(Math.atan2(Math.sin(actualYaw - this.swingTargetYaw), Math.cos(actualYaw - this.swingTargetYaw)));
        const poseOk = sxE <= envNum('SQC_FAST_TURN_SETTLE_X_ERR', 0.045)
          && szE <= envNum('SQC_FAST_TURN_SETTLE_Z_ERR', 0.06)
          && yawE <= envNum('SQC_FAST_TURN_SETTLE_YAW', 0.16);
        const flatOk = wf.footTilt < envNum('SQC_FAST_TURN_TRANSFER_TILT', 8) * DEG;
        const slipOkT = wf.slipSpeed < envNum('SQC_FAST_TURN_TRANSFER_SLIP', 0.12);
        const loadOkT = wf.fz >= envNum('SQC_FAST_TURN_SETTLE_LOAD', 0) * weight;
        turnSettleOk = sf.contact && wf.contact && poseOk && flatOk && slipOkT && loadOkT;
        (globalThis as { __SQC_FAST_TURN_SETTLE?: unknown }).__SQC_FAST_TURN_SETTLE = {
          t: +this.t.toFixed(3), step: this.completedSteps, sxE: +sxE.toFixed(3), szE: +szE.toFixed(3),
          yawE: +yawE.toFixed(3), tilt: +(wf.footTilt / DEG).toFixed(1), slip: +wf.slipSpeed.toFixed(3),
          fzFrac: +(wf.fz / weight).toFixed(2), poseOk, flatOk, slipOkT, loadOkT, loaded: turnSettleOk,
          tgtX: +tgtX.toFixed(3), tgtZ: +tgtZ.toFixed(3), fx: +wf.footX.toFixed(3), fz: +wf.footZ.toFixed(3),
          yawTgt: +this.swingTargetYaw.toFixed(3), yawAct: +actualYaw.toFixed(3),
        };
      }
      const loaded = softTurnTransfer
        ? turnSettleOk
        : sf.contact && wf.contact && wf.footTilt < 12 * DEG && shareNew >= confirmShare;
      if (loaded) {
        this.transferGoodT += dt;
        this.transferLostT = 0;
      } else {
        this.transferGoodT = 0;
        this.transferLostT = wf.contact ? 0 : this.transferLostT + dt;
      }
      if (this.transferGoodT >= confirmT) confirmTransfer = true;
      else if (this.transferLostT >= envNum('SQC_FAST_TRANSFER_CANCEL_T', 0.05)) cancelTransfer = true;
    }
    if (beginTransfer && this.turnMode && !confirmTransfer && envNum('SQC_FAST_TURN_CONFIRM_NOW', 1) !== 0) {
      // 转向步落地即确认（换重由随后的双支撑阶段闭环完成，不沿用直行 transfer 载荷门槛）。
      // 可设 SQC_FAST_TURN_CONFIRM_NOW=0 改为软门控（等脚掌放平/切向收敛再捕获锚点，实验）。
      confirmTransfer = true;
    }
    const state = this.publishState(st, out, {
      swingTargetX, swingTargetY, swingTargetZ, swingU, stanceSolution, swingSolution,
      vPlan: vp.v, lat: latRef, pX, pZ, totalCop, wrenches, weight,
      torso: [hip[0], hip[1], hip[2]], pelvisDes,
      footL: { x: st.feet[0]!.footX, y: st.feet[0]!.footY, z: st.feet[0]!.footZ },
      footR: { x: st.feet[1]!.footX, y: st.feet[1]!.footY, z: st.feet[1]!.footZ },
    }, frameStance, frameSwing);

    // Commit any state transition at the end of the physics frame.
    if (confirmTransfer) {
      const candidate = frameSwing;
      const old = frameStance;
      const footRot = b.bodies[b.indexByKey.get('foot_' + candidate)!]!.rotation();
      this.anchors[candidate] = this.footAnchor(candidate, wf, footRot, this.t);
      if (this.turnMode) { this.turnDoubleStart = { x: st.comX, z: st.comZ }; this.turnTouchSettleT = 0; }
      this.slipDriftIgnore[candidate] = false;
      this.slipAcc[candidate] = 0;
      this.frontFootSide = candidate;
      this.alignLandingStep = false;
      if (this.explicitPlan?.side === candidate) this.explicitPlan = null;
      const confirmed = this.stepMarkers.confirm(this.completedSteps);
      this.completedSteps++;
      if (confirmed.stopNow) { this.debugStopCause = 'stepMarkerStopNow'; this.stopRequested = true; }
      this.stance = candidate;
      this.swing = old;
      this.mode = 'double';
      this.doublePhase = 'correct';
      this.modeT = 0;
      this.doubleGoodT = 0;
      this.unloadT = 0;
      this.swingTarget = null;
      this.swingActive = false;
      this.transferGoodT = 0;
      this.transferLostT = 0;
      if (this.prevConfirmT > 0) {
        const measured = clamp(this.t - this.prevConfirmT, 0.45, 1.5);
        this.stepInterval = mix(this.stepInterval, measured, envNum('SQC_FAST_INTERVAL_BLEND', 0.5));
      } else {
        this.stepInterval = clamp(envNum('SQC_FAST_INTERVAL_INIT', 0.82), 0.45, 1.5);
      }
      this.prevConfirmT = this.t;
      this.latOmega = Math.PI / Math.max(0.45, this.stepInterval);
      this.latPhi = 0;
      this.setPhase('settle');
    } else if (cancelTransfer) {
      this.transferGoodT = 0;
      this.transferLostT = 0;
      this.mode = 'swing';
      this.modeT = this.S * 0.88;
      this.swingActive = true;
      this.setPhase('land');
    } else if (beginTransfer) {
      if (pendingAnchor) this.anchors[frameSwing] = pendingAnchor;
      this.mode = 'transfer';
      this.modeT = 0;
      this.transferGoodT = 0;
      this.transferLostT = 0;
      this.setPhase('settle');
    }
    {
      // 进入静止 hold 前必须真的被双支撑捕获：XCoM 在双脚支撑凸包内。
      // 否则 CoP 物理上只能落在支撑边缘，再怎么给目标也只会继续前/后倒。
      const fL = st.feet[0]!, fR = st.feet[1]!;
      const wH = Math.sqrt(G / Math.max(0.3, st.comY));
      const xcXH = st.comX + st.comVX / wH;
      const xcZH = st.comZ + st.comVZ / wH;
      const hx0 = Math.min(fL.supportMinX, fR.supportMinX), hx1 = Math.max(fL.supportMaxX, fR.supportMaxX);
      const hz0 = Math.min(fL.supportMinZ, fR.supportMinZ), hz1 = Math.max(fL.supportMaxZ, fR.supportMaxZ);
      const capturedH = xcXH >= hx0 + 0.004 && xcXH <= hx1 - 0.004 && xcZH >= hz0 + 0.004 && xcZH <= hz1 - 0.004;
      if (this.stopRequested && this.mode === 'double' && fL.contact && fR.contact
        && Math.hypot(st.comVX, st.comVZ) <= envNum('SQC_FAST_STOP_SPEED', 0.28)
        && Math.abs(st.comVY) <= 0.12
        && Math.abs(pelvisAngles[0]) < 0.22 && Math.abs(pelvisAngles[2]) < 0.22
        && capturedH) {
        this.enterHold();
      }
    }
    if (this.turnStandPrimed && this.turnStand && this.mode === 'double' && this.turnMode && this.turnGeom?.opt.mode === 'in-place') {
      const standOut = this.turnStand.step(ctx);
      this.lastOut = standOut;
      return { out: standOut, state };
    }
    return { out, state };
  }

  private publishState(
    st: NonNullable<LowerBodyContext['stage0']>, out: LowerBodyOutput | null,
    extra?: {
      swingTargetX: number; swingTargetY: number; swingTargetZ: number; swingU: number;
      stanceSolution: { angles: [V3, V3, V3]; reachError: number };
      swingSolution: { angles: [V3, V3, V3]; reachError: number } | null;
      vPlan: number; lat: { z: number; vz: number; az: number }; pX: number; pZ: number;
      totalCop: { x: number; z: number }; wrenches: ContactWrench[]; weight: number;
      torso: V3; pelvisDes: V3; footL: { x: number; y: number; z: number }; footR: { x: number; y: number; z: number };
    },
    frameStance: SingleLegSide = this.stance,
    frameSwing: SingleLegSide = this.swing,
  ): SingleLegState {
    const sf = st.feet[frameStance === 'l' ? 0 : 1]!;
    const wf = st.feet[frameSwing === 'l' ? 0 : 1]!;
    const weight = extra?.weight ?? this.w.sk.massTotal * G;
    const state = {
      phase: this.standHandoffReady ? 'done' : this.phase, active: !this.standHandoffReady, stanceSide: frameStance, swingSide: frameSwing,
      phaseT: this.phaseT, shiftU: 0, liftU: this.mode === 'swing' ? extra?.swingU ?? 0 : 0,
      support: out?.support ?? 'both', legal: true, issues: [], result: this.standHandoffReady ? 'standing' : this.mode === 'hold' ? 'held-step' : null,
      swingContact: wf.contact, swingY: wf.footY, swingTilt: wf.footTilt,
      swingClearance: Math.max(0, wf.footY - this.groundY ? wf.footY - this.groundY : 0),
      horizontalError: extra ? Math.hypot(wf.footX - extra.swingTargetX, wf.footZ - extra.swingTargetZ) : 0,
      hipDrift: 0, stanceLoad: sf.fz / weight, swingLoad: wf.fz / weight,
      target: { ...this.anchors[frameSwing]?.foot ?? { x: wf.footX, y: wf.footY, z: wf.footZ, yaw: 0 } },
      swingTarget: extra ? { x: extra.swingTargetX, y: extra.swingTargetY, z: extra.swingTargetZ, yaw: 0 } : undefined,
      emergencyLand: false, copRef: out?.copRef, copRequested: extra?.totalCop,
      swingSupportShare: extra?.wrenches.find(q => q.side === frameSwing)?.share ?? 0,
      landingTarget: extra ? { x: extra.swingTargetX, y: extra.swingTargetY, z: extra.swingTargetZ, yaw: 0 } : undefined,
      landingError: extra ? Math.hypot(wf.footX - extra.swingTargetX, wf.footZ - extra.swingTargetZ) : undefined,
      stepMode: 'repeat', completedSteps: this.completedSteps, pendingSupport: null,
      slipStop: this.slipStop, slipStopReason: this.slipStopReason || undefined,
      frontFootSide: this.frontFootSide, stepWidth: this.lanes.l - this.lanes.r,
      singleBlend: extra?.wrenches.length === 1 ? 1 : 0, carryWeight: 0,
      balanceTarget: extra ? { x: extra.pX, z: extra.pZ } : undefined,
      motionRef: extra ? { x: st.comX, z: extra.lat.z, vx: extra.vPlan, vz: extra.lat.vz, roll: 0 } : undefined,
      fastDebug: extra ? {
        mode: this.mode, swingU: extra.swingU, vPlan: extra.vPlan, stopReq: this.stopRequested ? 1 : 0, stopCause: this.debugStopCause,
        stepMarker: this.stepMarkers.mark(this.completedSteps),
        lat: extra.lat, pDes: { x: extra.pX, z: extra.pZ }, cop: extra.totalCop,
        stanceReach: extra.stanceSolution.reachError, swingReach: extra.swingSolution?.reachError ?? null,
        wrenches: extra.wrenches.map(q => ({ side: q.side, share: q.share, cop: q.cop })),
      } : null,
    } as unknown as SingleLegState;
    if (extra) {
      const stepMarker = this.stepMarkers.mark(this.completedSteps);
      (globalThis as { __SQC_WALK_STEP_MARKERS?: unknown }).__SQC_WALK_STEP_MARKERS = stepMarker;
      const omegaM = Math.sqrt(9.81 / Math.max(0.3, st.comY));
      const xcomX = st.comX + st.comVX / omegaM;
      const xcomZ = st.comZ + st.comVZ / omegaM;
      const supMinX = Math.min(sf.supportMinX, wf.supportMinX), supMaxX = Math.max(sf.supportMaxX, wf.supportMaxX);
      const supMinZ = Math.min(sf.supportMinZ, wf.supportMinZ), supMaxZ = Math.max(sf.supportMaxZ, wf.supportMaxZ);
      const sb = this.mode === 'swing' ? sf : { supportMinX: supMinX, supportMaxX: supMaxX, supportMinZ: supMinZ, supportMaxZ: supMaxZ, copX: st.comX, copZ: st.comZ };
      const cmCap = this.copMarginFor(this.mode, this.stopRequested);
      const copEdge = this.mode === 'swing'
        ? Math.min(sf.copX - (sf.supportMinX + cmCap), (sf.supportMaxX - cmCap) - sf.copX, sf.copZ - (sf.supportMinZ + cmCap), (sf.supportMaxZ - cmCap) - sf.copZ)
        : 0.02;
      const cw = sf.sensor.contactWrench;
      const mu = Math.max(0.1, envNum('SQC_FAST_FOOT_MU', 0.8));
      const frictionRatio = sf.contact && sf.sensor.fz > 5 ? Math.hypot(cw.fx, cw.fy) / (mu * sf.sensor.fz) : 0;
      const executor = this.w.executor;
      let torqueUtil = 0;
      for (const nm of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r'] as const) {
        for (const ax of [0, 2]) {
          const ii = this.w.body.dofByName(nm, ax);
          if (ii < 0) continue;
          const d = this.w.body.dofs[ii]!;
          torqueUtil = Math.max(torqueUtil, Math.abs(executor.appliedLast(ii)) / Math.max(1, d.tauMax));
        }
      }
      const xcomMargin = Math.min(xcomX - sb.supportMinX, sb.supportMaxX - xcomX, xcomZ - sb.supportMinZ, sb.supportMaxZ - xcomZ);
      const edgeN = clamp((copEdge + 0.003) / 0.02, 0, 1);
      const thr = this.mode === 'swing'
        ? clamp(Math.min(edgeN, 0.25 + 0.75 * clamp(1 - frictionRatio, 0, 1), 0.25 + 0.75 * clamp(1 - torqueUtil / 0.85, 0, 1)), 0.9, 1)
        : 1;
      this.lastCapability = { copEdge, copSaturated: this.mode === 'swing' && copEdge <= 0.001, frictionRatio, torqueUtil, xcomMargin, throttle: thr };
      const cap = this.lastCapability;
      const capSnap = st.capability ?? computeSupportCapabilitySnapshot(st, {
        t: this.t,
        appliedTorque: (nm, ax) => { const ii = this.w.body.dofByName(nm, ax); return ii >= 0 ? executor.appliedLast(ii) : 0; },
        tauMax: (nm, ax) => { const ii = this.w.body.dofByName(nm, ax); return ii >= 0 ? this.w.body.dofs[ii]!.tauMax : 1; },
      });
      (globalThis as { __SQC_SUPPORT_CAP?: unknown }).__SQC_SUPPORT_CAP = capSnap;
      (globalThis as { __SQC_FAST_WALK?: unknown }).__SQC_FAST_WALK = {
        t: +this.t.toFixed(3), mode: this.mode, phase: this.phase,
        stance: frameStance, swing: frameSwing, completed: this.completedSteps, frontSide: this.frontFootSide,
        stop: { requested: this.stopRequested ? 1 : 0, bias: this.stopBiasActive ? 1 : 0, slip: this.slipStop ? 1 : 0, cause: this.debugStopCause, slipReason: this.slipStopReason },
        com: [st.comX, st.comY, st.comZ].map(v => +v.toFixed(3)),
        vel: [st.comVX, st.comVY, st.comVZ].map(v => +v.toFixed(3)),
        momentum: {
          mass: +this.w.sk.massTotal.toFixed(1),
          linear: +Math.hypot(st.comVX, st.comVZ).toFixed(3) * this.w.sk.massTotal,
          omega: +omegaM.toFixed(3), xcomX: +xcomX.toFixed(3), xcomZ: +xcomZ.toFixed(3),
          captureMarginX: +(Math.min(xcomX - supMinX, supMaxX - xcomX)).toFixed(3),
          captureMarginZ: +(Math.min(xcomZ - supMinZ, supMaxZ - xcomZ)).toFixed(3),
          finalBrake: +( (this.maxSteps > 0 && this.completedSteps >= this.maxSteps - 1 && this.mode === 'swing') || this.stopBiasActive ? 1 : 0),
          capability: {
            copEdge: +cap.copEdge.toFixed(4), copSaturated: cap.copSaturated ? 1 : 0,
            frictionRatio: +cap.frictionRatio.toFixed(3), torqueUtil: +cap.torqueUtil.toFixed(3),
            xcomMargin: +cap.xcomMargin.toFixed(4), throttle: +cap.throttle.toFixed(3),
          },
          firstStep: this.completedSteps === 0 ? { prep: this.mode === 'prep' ? 1 : 0, loadL: +sf.fz.toFixed(0), loadR: +wf.fz.toFixed(0), speed: +Math.hypot(st.comVX, st.comVZ).toFixed(2), gripOk: sf.gripOk ? 1 : 0 } : null,
          angular: st.momentum ? {
            L: [st.momentum.angular.x, st.momentum.angular.y, st.momentum.angular.z].map(v => +v.toFixed(2)),
            norm: +st.momentum.angularNorm.toFixed(4),
            rate: [st.momentum.angularRate.x, st.momentum.angularRate.y, st.momentum.angularRate.z].map(v => +v.toFixed(2)),
            cmp: { x: +st.momentum.cmp.x.toFixed(3), z: +st.momentum.cmp.z.toFixed(3) },
            upperCom: [st.momentum.upperCom.x, st.momentum.upperCom.y, st.momentum.upperCom.z].map(v => +v.toFixed(3)),
            upperAngular: [st.momentum.upperAngular.x, st.momentum.upperAngular.y, st.momentum.upperAngular.z].map(v => +v.toFixed(2)),
          } : null,
          control: this.lastMomentum ? {
            gate: +this.lastMomentum.capabilityGate.toFixed(2),
            ldotDes: [this.lastMomentum.ldotDes.x, this.lastMomentum.ldotDes.y, this.lastMomentum.ldotDes.z].map(v => +v.toFixed(2)),
            ldotUsed: [this.lastMomentum.ldotUsed.x, this.lastMomentum.ldotUsed.y, this.lastMomentum.ldotUsed.z].map(v => +v.toFixed(2)),
            copAngular: { x: +this.lastMomentum.copAngularX.toFixed(4), z: +this.lastMomentum.copAngularZ.toFixed(4) },
            groundYawMoment: +this.lastMomentum.groundYawMoment.toFixed(2),
            armPitch: [+this.lastMomentum.armPitchL.toFixed(3), +this.lastMomentum.armPitchR.toFixed(3)],
            trunkYaw: +this.lastMomentum.trunkYaw.toFixed(3),
            trunkPitch: +this.lastMomentum.trunkPitch.toFixed(3),
          } : null,
        },
        foothold: this.lastFoothold ? {
          source: this.lastFoothold.source,
          kind: this.lastFoothold.plan.kind,
          target: { x: +(this.lastFoothold.plan.targetX ?? 0).toFixed(3), z: +(this.lastFoothold.plan.targetZ ?? 0).toFixed(3) },
          comPlan: this.lastFoothold.plan.comPlan,
          prediction: this.lastFoothold.prediction ? {
            touchX: +this.lastFoothold.prediction.touchdown.x.toFixed(3),
            touchVx: +this.lastFoothold.prediction.touchdown.vx.toFixed(3),
            xcomX: +this.lastFoothold.prediction.xcomTouchdown.x.toFixed(3),
            xcomZ: +this.lastFoothold.prediction.xcomTouchdown.z.toFixed(3),
            deltaX: +this.lastFoothold.prediction.deltaX.toFixed(4),
            correctionX: +this.lastFoothold.prediction.correctionX.toFixed(4),
            nextCatchMarginX: +this.lastFoothold.prediction.nextCatchMarginX.toFixed(4),
            lateralMarginZ: +this.lastFoothold.prediction.lateralMarginZ.toFixed(4),
            feasible: this.lastFoothold.prediction.feasible,
            reasons: this.lastFoothold.prediction.reasons,
          } : null,
          turn: this.lastFoothold.turn ? {
            touchX: +this.lastFoothold.turn.predicted.x.toFixed(3),
            touchZ: +this.lastFoothold.turn.predicted.z.toFixed(3),
            touchVx: +this.lastFoothold.turn.predicted.vx.toFixed(3),
            touchVz: +this.lastFoothold.turn.predicted.vz.toFixed(3),
            captureX: +this.lastFoothold.turn.captureX.toFixed(3),
            captureZ: +this.lastFoothold.turn.captureZ.toFixed(3),
            correctionX: +this.lastFoothold.turn.correctionX.toFixed(4),
            correctionZ: +this.lastFoothold.turn.correctionZ.toFixed(4),
          } : null,
          stop: this.lastFoothold.stop ?? null,
        } : null,
        latDes: { z: +extra.lat.z.toFixed(3), vz: +extra.lat.vz.toFixed(3) },
        pDes: { x: +extra.pX.toFixed(3), z: +extra.pZ.toFixed(3) },
        cop: { x: +extra.totalCop.x.toFixed(3), z: +extra.totalCop.z.toFixed(3) },
        stanceReach: +extra.stanceSolution.reachError.toFixed(4),
        swingReach: extra.swingSolution ? +extra.swingSolution.reachError.toFixed(4) : null,
        swingU: +extra.swingU.toFixed(2),
        swingTarget: { x: +extra.swingTargetX.toFixed(3), y: +extra.swingTargetY.toFixed(3), z: +extra.swingTargetZ.toFixed(3) },
        landingError: extra.swingSolution ? +Math.hypot(wf.footX - extra.swingTargetX, wf.footZ - extra.swingTargetZ).toFixed(4) : null,
        substate: this.mode === 'double' ? 'double' : null,
        stepMarker,
        correctedStepId: this.correctedStepId,
        unloadContactLost: this.unloadContactLost,
        stage2: this.stage2Enabled ? { active: !!this.stage2Last, result: this.stage2Last, applied: this.stage2Applied } : { active: false },
        gate: this.gateDebug,
        height: { comY: +st.comY.toFixed(3), ref: +this.comHeightRef.toFixed(3), scale: +this.lastFyScale.toFixed(3) },
        contacts: { stance: sf.contact, swing: wf.contact },
        fz: [sf.fz / weight, wf.fz / weight].map(v => +v.toFixed(2)),
        torso: extra.torso.map(v => +v.toFixed(3)),
        pelvisDes: extra.pelvisDes.map(v => +v.toFixed(3)),
        footL: { x: +extra.footL.x.toFixed(3), y: +extra.footL.y.toFixed(3), z: +extra.footL.z.toFixed(3) },
        footR: { x: +extra.footR.x.toFixed(3), y: +extra.footR.y.toFixed(3), z: +extra.footR.z.toFixed(3) },
        actualCop: { l: [+st.feet[0]!.copX.toFixed(3), +st.feet[0]!.copZ.toFixed(3)], r: [+st.feet[1]!.copX.toFixed(3), +st.feet[1]!.copZ.toFixed(3)] },
        pelvisAng: worldAngles(this.w.body.bodies[this.w.body.indexByKey.get('torso')!]!.rotation()).map(v => +(v * 57.2958).toFixed(1)),
        gripFeet: {
          l: { c: st.feet[0]!.contact, grip: st.feet[0]!.gripLevel, why: st.feet[0]!.gripReason, tilt: +(st.feet[0]!.footTilt * 57.2958).toFixed(1), slip: +st.feet[0]!.slipSpeed.toFixed(3), mu: +st.feet[0]!.frictionUse.toFixed(2), copM: +st.feet[0]!.copMarginNorm.toFixed(3), fz: +(st.feet[0]!.fz / weight).toFixed(2), x: +st.feet[0]!.footX.toFixed(3), z: +st.feet[0]!.footZ.toFixed(3) },
          r: { c: st.feet[1]!.contact, grip: st.feet[1]!.gripLevel, why: st.feet[1]!.gripReason, tilt: +(st.feet[1]!.footTilt * 57.2958).toFixed(1), slip: +st.feet[1]!.slipSpeed.toFixed(3), mu: +st.feet[1]!.frictionUse.toFixed(2), copM: +st.feet[1]!.copMarginNorm.toFixed(3), fz: +(st.feet[1]!.fz / weight).toFixed(2), x: +st.feet[1]!.footX.toFixed(3), z: +st.feet[1]!.footZ.toFixed(3) },
        },
        joints: extra ? (() => {
          const out: Record<string, unknown> = {};
          for (const side of ['l','r'] as const) {
            const j = legIndices(this.w, side);
            const sol = side === frameStance ? extra.stanceSolution : extra.swingSolution;
            const mk = (joint: number) => [...j[joint]!].map((di, ax) => ({
              n: this.w.body.dofs[di]!.name + '/' + this.w.body.dofs[di]!.axis,
              a: +(this.w.body.dofs[di]!.angle * 57.2958).toFixed(1),
              t: sol ? +(sol.angles[joint]![ax]! * 57.2958).toFixed(1) : null,
            }));
            out[side] = { role: side === frameStance ? 'stance' : 'swing', hip: mk(0), knee: mk(1), foot: mk(2) };
          }
          return out;
        })() : null,
      };
    }
    return state;
  }
}
