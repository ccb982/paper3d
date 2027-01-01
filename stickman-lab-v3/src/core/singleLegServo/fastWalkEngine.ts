import type { LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import { computeSupportCapabilitySnapshot } from '../servo/supportCapability';
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { World } from '../world';
import { qConj, qFromRotVec, qMul } from '../quat';
import { buildStandStage2 } from '../standServo/standStage2';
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
import { armRolesOf, wholeStage0, wholeWeight, type CarryArmRoles, type WholeBodyState } from '../servo/wholeBody';
import { guardPose } from '../combat/handPoses';
import {
  initTurnGeometryForWalk, resolveTurnOptions, turnLegHeading, turnPlanSteps, turnStepCount, turnYawAtStep,
  type TurnGeometry, type WalkTurnOptions,
} from '../walkServo/turnPlanner';
import {
  resolveTurnDoubleYawAssist, PLANTED_YAW_HIP_MAX,
} from '../walkServo/turnYaw';
import { evaluateDoubleSupportGate, evaluateTouchdownGate } from '../walkServo/stepGate';
import { TurnCycleCoordinator } from '../walkServo/turnCycleCommand';
import { closeTurnCycle, makeTurnCycleBoundary, type TurnCycleBoundary } from '../walkServo/turnCycleBoundary';
import { leadingFoot, WalkCycle } from '../walkServo/walkCycle';
import { loadResponse, swingProfile } from '../walkServo/walkProfile';
import { evaluateTurnCycleHandoff, type TurnCycleHandoffResult } from '../walkServo/turnCycleHandoff';
import type { TurnCycleTimeline } from '../walkServo/turnCycleTimeline';
import { planMirroredTurnCycle } from '../walkServo/turnRightTurnExecutor';
import { predictCom, xcomPoint } from '../walkServo/predictCom';
import { resolveTurnSwingFoothold } from '../walkServo/turnFootstepCommand';
import { planArcCycleFootstep } from '../walkServo/walkTurnPlanner';
import {
  resolveTurnGaitReference, resolveTurnYawTarget, resolveWalkGaitReference, copTargetFromGaitReference,
  type GaitReference, type GaitTrackingGains,
} from '../walkServo/gaitReference';
import { allocateTwoFootCop, azrMargin, buildAllowableZmpRegion, estimateFootLocalHalfExtents, swingComCompensation } from '../walkServo/supportCommand';
import { soleMoment, solveWalkStage1, transferDrive } from '../walkServo/walkStage1';
import { propose, PRI } from '../proposalBus';

const envNum = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const v = Number(env[k]);
  return Number.isFinite(v) ? v : d;
};
const G = 9.81;
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

type CycleSampler = (t: number) => Pick<ReturnType<TurnCycleTimeline['sample']>, 'xcomRef' | 'xcomVelRef'>;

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
  private prepX0 = 0;
  private prepX1 = 0;
  private prepZ0 = 0;
  private prepZ1 = 0;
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
  private readonly turnCycleCtl = new TurnCycleCoordinator();
  private readonly cycle: WalkCycle | null;
  private cycleError: 'no-weight-transfer' | 'unavailable-gait' | null = null;
  private stage1Feedback: { copX: number; copZ: number; fz: number } | null = null;
  private turnBoundary: TurnCycleBoundary | null = null;
  private lastMomentum: WalkMomentumOutput | null = null;
  private readonly armOverrides = new Set<number>();
  private armRoles: CarryArmRoles = { l: 'free', r: 'free' };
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
  private carryTurnStop = false;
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
  /** 原地转向周期：摆动相位计划（从实测边界生成落点 + 支撑脚 XCoM 参考）。 */
  private turnSwingCycle: { sample: CycleSampler; plan?: StepPlan; target: { x: number; z: number; yaw: number } } | null = null;
  /** 弧线周期摆动落点名义基准（供摆中捕获修正每拍叠加，不改变名义弧几何）。 */
  private turnArcBase: { x: number; z: number } | null = null;
  /** 原地转向周期：落地后按实测双脚重规划的 load 相位时间线。 */
  private turnLoadCycle: { sample: CycleSampler; loadTime: number; stopping: boolean; trackingGain?: number } | null = null;
  /** load 双支撑髋姿态前馈积分（消除重心收拢的稳态残差）。 */
  private turnComIntegral = { x: 0, z: 0 };
  /** 周期目标步宽命令（随实测脚间距闭环修正：落脚系统性短差 → 指令相应加大）。 */
  private turnWidthCmd = 0.26;
  /** 周期 yaw 计划（每周期从实测身体 yaw 起步，增量 stepYaw，受支撑脚扭转能力限幅）。 */
  private turnCycleYaw = { active: false, base: 0, end: 0 };
  /** 摆动脚触地后冻结的目标位姿（停止摆动腿继续拉/压身体，等待接触重捕确认）。 */
  private turnSwingFreeze: { x: number; z: number; yaw: number } | null = null;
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
  /** 上一拍摆动腿 IK 触达超限（m）与自适应骨盆下压量（m）：正常落点不改变，仅在接近伸直时轻压骨盆帮助触地。 */
  private lastSwingReachError = 0;
  private swingDrop = 0;

  constructor(w: World, stance: SingleLegSide, private readonly targetSpeed: number, stage2 = false, maxSteps = 0, alignPlan: StepPlan | null = null, turnOpts: WalkTurnOptions | null = null) {
    this.w = w;
    this.alignMode = alignPlan !== null;
    this.turnInput = turnOpts && alignPlan === null ? turnOpts : null;
    this.turnMode = this.turnInput !== null;
    this.stage2Enabled = !!stage2;
    this.maxSteps = this.alignMode ? 1 : this.turnMode ? turnPlanSteps(this.turnInput!) : Number.isFinite(maxSteps) && maxSteps > 0 ? Math.floor(maxSteps) : 0;
    this.stepMarkers.begin(this.maxSteps);
    if (alignPlan) this.explicitPlan = alignPlan;
    this.stance = stance;
    this.swing = other(stance);
    this.initialStanceSign = sideSign(stance);
    this.T = Math.max(0.55, envNum('SQC_FAST_STEP_T', 0.915));
    const input = this.turnInput;
    this.cycle = input?.mode === 'arc' && input.cycles
      ? new WalkCycle(input.cycles, input.forwardSpeed!, input.radius!) : null;
    this.D = clamp(envNum('SQC_FAST_DS', 0.22), 0.05, this.T - 0.25);
    this.S = this.T - this.D;
    if (this.turnMode && this.turnInput?.mode === 'in-place') {
      // 原地转向摆动相位单独给更长步时（0.95s）：摆动脚横移 ~0.3m 时减少 PD 跟踪滞后，
      // 落点更贴目标、落脚横向短差更小、周期更稳。
      this.S = Math.max(this.S, Math.max(0.3, envNum('SQC_FAST_TURN_SWING_T', 0.95)));
      this.T = this.S + this.D;
    } else if (this.turnMode && this.turnInput?.mode === 'arc') {
      // 弧线周期同样按“每步重规划 + 换重 load”执行，摆动相位给足脚程（外脚一步 ~0.35m）。
      this.S = Math.max(this.S, envNum('SQC_FAST_TURN_ARC_SWING_T', 0.8));
      this.T = this.S + this.D;
    }
    this.ff = new Float64Array(w.body.dofs.length);
    this.prevAnkleQ = new Float64Array(w.body.dofs.length).fill(NaN);
    this.unusedGravity = new Float64Array(w.body.dofs.length);
    this.lastOut = {
      qRef: new Float64Array(w.body.dofs.length), tauGravity: this.unusedGravity, ff: new Float64Array(w.body.dofs.length),
      support: 'both', mode: 'singleLegV2', delegate: true,
    };
  }

  requestStop(): void { if (!this.stopRequested) this.debugStopCause = this.debugStopCause || 'requestStop'; this.stopRequested = true; if (this.turnMode && this.w.heldLoad) this.carryTurnStop = true; }
  requestStepPlan(plan: StepPlan | null): void { this.explicitPlan = plan; }
  requestStopWithAlign(align: boolean): void {
    if (!align) { this.requestStop(); return; }
    this.debugStopCause = 'requestStopAlign';
    this.stopRequested = true;
    this.stopBiasActive = true;
    if (this.turnMode && this.w.heldLoad) this.carryTurnStop = true;
    // 停止落点由本步规划器按捕获点/可达范围求解；锁定后沿用原落点并从支撑侧制动。
  }

  private init(ctx: LowerBodyContext): boolean {
    if (!ctx.stage0) return false;
    const { world: w } = ctx;
    this.armRoles = armRolesOf(ctx.stage0);
    const st = wholeStage0(ctx.stage0);
    const b = w.body;
    if (st.feet.some(f => !f.contact || f.footTilt > 8 * DEG)) return false;
    const part = (key: string) => b.bodies[b.indexByKey.get(key)!]!;
    const pelvis = part('torso');
    const p = pelvis.translation();
    const pq = pelvis.rotation();
    const ang = worldAngles(pq);
    // 取物起身后腰还在回正。用双脚的平均朝向判定前后脚，避免把并排宽站误作错步。
    const left = captureFoot(st.feet[0], part('foot_l').rotation());
    const right = captureFoot(st.feet[1], part('foot_r').rotation());
    const feetYaw = left.yaw + 0.5 * wrapPi(right.yaw - left.yaw);
    const front = this.cycle ? leadingFoot(st.feet, feetYaw) : null;
    if (front) {
      this.stance = front;
      this.swing = other(front);
      this.initialStanceSign = sideSign(front);
    }
    const sf = st.feet[this.stance === 'l' ? 0 : 1];
    const wf = st.feet[this.swing === 'l' ? 0 : 1];
    this.pelvisQ0 = { x: pq.x, y: pq.y, z: pq.z, w: pq.w };
    this.comY0 = st.comY;
    this.ikPos = [p.x, p.y, p.z];
    this.ikQ = { x: pq.x, y: pq.y, z: pq.z, w: pq.w };
    const stanceFoot = this.stance === 'l' ? left : right;
    const swingFoot = this.stance === 'l' ? right : left;
    const homeYaw = getStandHomeFootYaw(w);
    const measuredYaw = {
      l: this.stance === 'l' ? stanceFoot.yaw : swingFoot.yaw,
      r: this.stance === 'r' ? stanceFoot.yaw : swingFoot.yaw,
    };
    // 转向周期必须从当前实测脚朝向起步（直行仍用 home yaw 保持标准站姿）。
    this.footYawRef = this.turnMode
      ? measuredYaw
      : (homeYaw ? { l: homeYaw.l, r: homeYaw.r } : measuredYaw);
    if (this.turnMode && this.turnInput) {
      const fL = this.stance === 'l' ? stanceFoot : swingFoot;
      const fR = this.stance === 'r' ? stanceFoot : swingFoot;
      const ti = this.turnInput;
      const midX = 0.5 * (fL.x + fR.x), midZ = 0.5 * (fL.z + fR.z);
      const shiftX = st.whole ? st.whole.com.x - midX : 0;
      const shiftZ = st.whole ? st.whole.com.z - midZ : 0;
      this.turnGeom = initTurnGeometryForWalk({
        turn: ti,
        footL: { x: fL.x + shiftX, z: fL.z + shiftZ },
        footR: { x: fR.x + shiftX, z: fR.z + shiftZ },
        footYawRef: this.footYawRef,
        pelvisYaw0: ang[1],
      });
    } else this.turnGeom = null;
    this.footHalfX = Math.max(0.05, sf.footX - sf.supportMinX, sf.supportMaxX - sf.footX, wf.footX - wf.supportMinX, wf.supportMaxX - wf.footX);
    this.footHalfZ = Math.max(0.03, sf.footZ - sf.supportMinZ, sf.supportMaxZ - sf.footZ, wf.footZ - wf.supportMinZ, wf.supportMaxZ - wf.footZ);
    {
      const local = estimateFootLocalHalfExtents(this.footHalfX, this.footHalfZ, this.footYawRef);
      this.footLocalL = local.localL;
      this.footLocalW = local.localW;
    }
    this.turnDoubleStart = null;
    this.turnReanchorStep = -1;
    this.turnTouchSettleT = 0;
    if (this.turnMode && this.turnInput?.mode === 'in-place') {
      this.turnWidthCmd = clamp(envNum('SQC_FAST_TURN_CYCLE_WIDTH', 0.26), 0.16, 0.34);
    }
    this.turnSwingCycle = null;
    this.turnArcBase = null;
    this.turnLoadCycle = null;
    this.turnComIntegral = { x: 0, z: 0 };
    this.turnCycleYaw = { active: false, base: 0, end: 0 };
    this.turnSwingFreeze = null;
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
    this.carryTurnStop = false;
    this.t = 0;
    this.mode = 'prep';
    this.modeT = 0;
    this.phase = 'prepare';
    this.phaseT = 0;
    if (!this.stopRequested && this.cycle) this.openCycle(!!front);
    this.prepEnd = this.alignMode
      ? Math.max(0.45, envNum('SQC_ALIGN_PREP_TIME', 0.9))
      : Math.max(0.25, this.cycle?.row?.prepTime ?? envNum('SQC_FAST_PREP_TIME', 1.4));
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
    this.xHold = st.whole && !this.turnMode ? st.comX : this.pelvis0[0];
    this.latOmega = Math.PI / this.T;
    this.stepInterval = envNum('SQC_FAST_INTERVAL_INIT', 0.82);
    this.prevConfirmT = 0;
    const off = this.alignMode ? 0
      : (!this.cycle && this.turnMode && this.turnInput?.mode === 'arc' && !!st.whole ? -0.02 : envNum('SQC_FAST_PREP_FOOT_OFFSET', 0.008));
    // 移重以实测支撑脚为终点。转过身后两脚的前后错位也必须走完。
    const yaw = this.cycle ? this.pelvisYaw0 : 0;
    this.prepX0 = this.cycle ? st.comX : this.xHold;
    this.prepX1 = this.cycle ? stanceFoot.x + this.initialStanceSign * off * Math.sin(yaw) : this.xHold;
    this.prepZ0 = st.comZ;
    this.prepZ1 = stanceFoot.z + this.initialStanceSign * off * Math.cos(yaw);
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
    this.turnCycleCtl.reset(this.stance);
    this.stage1Feedback = null;
    this.turnBoundary = null;
    this.turnSwingCycle = null;
    this.turnArcBase = null;
    this.turnLoadCycle = null;
    this.turnComIntegral = { x: 0, z: 0 };
    this.turnCycleYaw = { active: false, base: 0, end: 0 };
    this.turnSwingFreeze = null;
    this.lastSwingReachError = 0;
    this.swingDrop = 0;
    this.turnWidthCmd = clamp(envNum('SQC_FAST_TURN_CYCLE_WIDTH', 0.26), 0.16, 0.34);
    // 双脚前后错开或偏载时，先用实测双支撑接重，避免按默认站姿拽斜脚掌。
    if (this.cycle?.row && !this.stopRequested && (this.turnInput?.cycles?.preload || front || Math.max(sf.footTilt, wf.footTilt) > 0.04)) {
      // 错步停稳时的骨盆倾斜不应成为整条新命令的中立角。IK 从实测姿态过渡到直立。
      this.pelvisQ0 = qFromRotVec(0, yaw, 0);
      // 当前物理平面为 y=0。倾斜会把脚踝抬高，后续落地目标按平贴时的踝高封顶。
      this.groundY = Math.min(groundY, w.sk.bodies[b.indexByKey.get('foot_' + this.stance)!]!.cy);
      this.beginTurnLoadCycle(st, yaw);
    }
    this.releaseArms();
    (globalThis as { __SQC_WALK_FINAL_HANDOFF?: unknown }).__SQC_WALK_FINAL_HANDOFF = 0;
    return true;
  }

  /** 双支撑起步。两个水平轴使用同一时钟，终点速度为零。 */
  private prepAt(time: number) {
    const P = Math.max(0.05, this.prepEnd);
    const tt = clamp(time, 0, P);
    const u = tt / P;
    const u2 = u * u, u3 = u2 * u;
    const s = 3 * u2 - 2 * u3, ds = 6 * u * (1 - u) / P;
    const dds = time < P ? (6 - 12 * u) / (P * P) : 0;
    const dx = this.prepX1 - this.prepX0, dz = this.prepZ1 - this.prepZ0;
    return { x: this.prepX0 + dx * s, vx: dx * ds, ax: dx * dds,
      z: this.prepZ0 + dz * s, vz: dz * ds, az: dz * dds };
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
    // 扭转余量相对于身体的标准外八计算。上段残留的两脚错角不能当作中立位。
    const neutral = this.pelvisYaw0 - sideSign(side) * 25 * DEG;
    const h = turnLegHeading({
      footYaw, footYawRef: neutral,
      pelvisYaw, pelvisYaw0: this.pelvisYaw0,
      authority: this.turnGeom.authority,
    }).heading;
    // IK 股骨参考系的“默认外八”只在默认站姿（脚 yaw = -sideSign·25°）时成立；
    // 把参考系平移回世界绝对朝向，使股骨相对于目标脚朝向固定内收 13°（与默认站姿一致），
    // 避免转身后再起转时（脚 yaw 非默认外八）IK 把相对 yaw 全压给超限的踝 yaw。
    return h + this.pelvisYaw0;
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

  private cycleBoundary(st: NonNullable<LowerBodyContext['stage0']>, bodyYaw: number) {
    return makeTurnCycleBoundary({
      feet: st.feet, stance: this.stance, swing: this.swing, bodyYaw,
      com: { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, comY: st.comY,
    });
  }

  private failCycle(): false {
    this.cycleError = 'unavailable-gait';
    this.debugStopCause = this.cycleError;
    this.stopRequested = true;
    return false;
  }

  private openCycle(staggeredStart = false): boolean {
    if (!this.cycle) return true;
    if (!this.cycle.open(this.completedSteps, this.stance, staggeredStart)) return this.failCycle();
    const row = this.cycle.row!;
    this.S = row.swingTime;
    this.D = row.ds;
    this.T = this.S + this.D;
    return true;
  }

  private startSwing(st: NonNullable<LowerBodyContext['stage0']>, yaw: number, foot: Stage0FootState): void {
    if (this.turnMode && !this.beginTurnSwingCycle(st, yaw)) {
      this.enterHold();
      return;
    }
    this.mode = 'swing';
    this.modeT = 0;
    this.swingStartT = this.t;
    this.swingStart = [foot.footX, foot.footY, foot.footZ];
    this.swingActive = true;
    this.swingTarget = null;
    this.alignLandingStep = false;
    this.currentPlanKind = 'cruise';
    this.lastFoothold = null;
    this.correctedStepId = this.completedSteps;
    this.turnDoubleStart = null;
    this.doublePhase = null;
    this.doubleGoodT = 0;
    this.setPhase('lift');
  }

  /** 原地转向周期方向（+1=CW/右转，-1=CCW/左转）；左右转只差这个符号。 */
  private turnCycleDirection(): 1 | -1 {
    const geom = this.turnGeom;
    const hd = geom ? turnYawAtStep(geom, this.completedSteps + 1) - turnYawAtStep(geom, this.completedSteps)
      : this.turnInput?.headingDelta ?? 1;
    return hd >= 0 ? 1 : -1;
  }

  /** 本周期步 yaw 增量（rad，正数；与 turnYawAtStep 一致，末步也精确收尾）。 */
  private turnCycleStepYaw(): number {
    const geom = this.turnGeom;
    if (!geom) return 0;
    const k = this.completedSteps;
    return Math.abs(turnYawAtStep(geom, k + 1) - turnYawAtStep(geom, k));
  }

  /** 摆动周期规划：从当前实测双脚/COM 重新生成落点与 swing 参考（每周期独立、不继承旧槽位）。 */
  private beginTurnSwingCycle(st: NonNullable<LowerBodyContext['stage0']>, yawNow: number): boolean {
    const geom = this.turnGeom;
    if (!geom) return false;
    const isArc = geom.opt.mode === 'arc';
    if (this.cycle) {
      const current = this.cycle.swing(this.cycleBoundary(st, yawNow), this.pelvisYaw0, this.t);
      if (!current) return this.failCycle();
      const { index, startYaw, endYaw, target, sample } = current;
      geom.cycle = { index, startYaw, endYaw };
      // 固定本步落点，平衡反馈只修正实际支撑与姿态，不重复执行直行的世界 X 预测。
      const plan: StepPlan = { ...current.plan, targetY: this.groundY };
      this.turnSwingCycle = { target, sample, plan };
      this.turnArcBase = this.turnLoadCycle = null;
      this.turnComIntegral = { x: 0, z: 0 };
      return true;
    }
    const direction = this.turnCycleDirection();
    const stepYaw = this.turnCycleStepYaw();
    const bodyYaw = this.pelvisYaw0 + turnYawAtStep(geom, this.completedSteps);
    // 周期落脚的脚朝向 = 计划身体朝向 + 小 toe-out（不再沿用初始站姿 ±25° 外八）：
    // 外八与转向方向相反时会把支撑脚窄轴转到身体前向，矢状 CoP 余量被脚宽卡死（总往前倒）。
    const toeSign = this.swing === 'l' ? -1 : 1;
    const toeOutMag = clamp(envNum('SQC_FAST_TURN_TOE_OUT', 0.05), 0, 0.25);
    let swingTargetYaw: number;
    let arcFootTarget: { x: number; z: number } | null = null;
    let targetWidth = this.turnWidthCmd;
    if (isArc) {
      // 弧线：落点从实测/锚定支撑脚 + 计划弧几何重建；步宽固定为弧线步宽（不按实测两脚斜距做宽闭环）。
      const arcW = clamp(envNum('SQC_FAST_TURN_ARC_WIDTH', 0.25), 0.14, 0.36);
      const stf = this.anchors[this.stance]?.foot;
      const sfMeas = st.feet[this.stance === 'l' ? 0 : 1]!;
      // 以实测支撑脚位置为锚（与原地周期同口径）；支撑脚打滑/沉降时落点随之更新，
      // 不能沿用触地时的旧锚点，否则落点相对真实支撑脚越偏越多。
      const sx = Number.isFinite(sfMeas?.footX) ? sfMeas.footX : (stf?.x ?? 0);
      const sz = Number.isFinite(sfMeas?.footZ) ? sfMeas.footZ : (stf?.z ?? 0);
      const arcNominal = planArcCycleFootstep({
        geom, side: this.swing, completedSteps: this.completedSteps,
        stance: { x: sx, z: sz }, width: arcW,
      });
      // 步间距（前向 step lead）控制：把新脚相对支撑脚的前向分量按比例收放（默认 1=按半径 R），
      // 防止弧线每步前向步距超出矢状 COM/CoP 换重能力。
      const leadScale = clamp(envNum('SQC_FAST_TURN_ARC_LEAD_SCALE', 0.6), 0, 1.2);
      const leadSagK = envNum('SQC_FAST_TURN_ARC_LEAD_SAG_K', 1.0);
      const leadMin = Math.max(0, envNum('SQC_FAST_TURN_ARC_LEAD_MIN', 0.03));
      const leadMax = Math.max(leadMin, envNum('SQC_FAST_TURN_ARC_LEAD_MAX', 0.14));
      const arcGeomTarget = (() => {
        const head = this.pelvisYaw0 + turnYawAtStep(geom, this.completedSteps + 1);
        const fx = Math.cos(head), fz = -Math.sin(head);
        const dx = arcNominal.x - sx, dz = arcNominal.z - sz;
        const fwdNom = dx * fx + dz * fz;
        let fwd = fwdNom * leadScale;
        if (leadSagK !== 0) {
          // 矢状 COM 闭环步距：新脚前向落点 = 标称步距 + k·(实测矢状 XCoM 相对支撑脚偏移)，
          // 即把前向落点放到“XCoM 前方固定余量”处（capture 式步间距控制），并限幅。
          const omegaS = Math.sqrt(G / Math.max(0.55, st.comY));
          const xiX = st.comX + st.comVX / omegaS;
          const xiZ = st.comZ + st.comVZ / omegaS;
          const xiF = (xiX - sx) * fx + (xiZ - sz) * fz;
          fwd = clamp(fwd + leadSagK * xiF, leadMin, leadMax);
        }
        if (Math.abs(fwd - fwdNom) < 1e-9) return arcNominal;
        return { x: arcNominal.x + (fwd - fwdNom) * fx, z: arcNominal.z + (fwd - fwdNom) * fz };
      })();
      // 弧线捕获修正：把摆动落点向当前实测 XCoM（相对支撑脚）方向平移（限幅）。
      // 单支撑期 COM 若已偏向摆动侧，固定弧几何落点会接不住；落点朝 XCoM 偏移若干，
      // 下一周期自然从实测边界继续收口（纯向量/标量律，左右镜像不变）。
      {
        const omegaC = Math.sqrt(G / Math.max(0.55, st.comY));
        const xiX = st.comX + st.comVX / omegaC;
        const xiZ = st.comZ + st.comVZ / omegaC;
        const cg = Math.max(0, envNum('SQC_FAST_TURN_ARC_CAPTURE_GAIN', 0));
        const cmax = Math.max(0, envNum('SQC_FAST_TURN_ARC_CAPTURE_MAX', 0.06));
        const cx = clamp(cg * (xiX - sx), -cmax, cmax);
        const cz = clamp(cg * (xiZ - sz), -cmax, cmax);
        arcFootTarget = { x: arcGeomTarget.x + cx, z: arcGeomTarget.z + cz };
      }
      targetWidth = arcW;
      // 弧线脚朝向：可用更大的外八（默认沿用 0.05rad 小 toe-out；调大可在收尾保持默认站姿朝向，
      // 便于同页下一轮转向从近默认外八站姿起步）。
      const toeArc = clamp(envNum('SQC_FAST_TURN_ARC_TOE_OUT', 25 * DEG), 0, 0.5);
      swingTargetYaw = bodyYaw + direction * stepYaw + toeSign * toeArc;
    } else {
      // 收尾步把脚朝向落回默认外八（±25° 相对最终身体朝向），让下一轮转向一开始就与默认站姿同构。
      const endToe = clamp(envNum('SQC_FAST_TURN_END_TOE_OUT', 25 * DEG), 0, 0.5);
      const endSteps = Math.max(1, Math.floor(envNum('SQC_FAST_TURN_END_TOE_STEPS', 2)));
      const endPhase = endToe > 1e-6 && this.completedSteps >= geom.stepCount - endSteps;
      const finalYaw = this.pelvisYaw0 + turnYawAtStep(geom, geom.stepCount);
      const stepsToEnd = geom.stepCount - 1 - this.completedSteps;
      const endFrac = stepsToEnd > 0
        ? clamp(envNum('SQC_FAST_TURN_END_TOE_PENULT_FRAC', 1), 0, 1)
        : 1;
      swingTargetYaw = endPhase
        ? (st.whole ? this.footYawRef[this.swing] + geom.opt.headingDelta : finalYaw + toeSign * endToe * endFrac)
        : bodyYaw + direction * stepYaw + toeSign * toeOutMag;
      const desiredW = clamp(envNum('SQC_FAST_TURN_CYCLE_WIDTH', 0.26), 0.16, 0.34);
      const measW = Math.hypot(st.feet[0]!.footX - st.feet[1]!.footX, st.feet[0]!.footZ - st.feet[1]!.footZ);
      if (this.completedSteps > 0) {
        // 宽距闭环：实测两脚间距持续小于目标（落脚横向短差）时，下周期目标步宽相应加大。
        const wGain = Math.max(0, envNum('SQC_FAST_TURN_WIDTH_I', 0.6));
        this.turnWidthCmd = clamp(this.turnWidthCmd + (desiredW - measW) * wGain, 0.14, 0.36);
      }
      targetWidth = this.turnWidthCmd;
      if (st.whole && geom.stepCount > geom.yawStepCount && this.completedSteps >= geom.yawStepCount) {
        targetWidth = 2 * geom.slotHalfWidth0;
      }
    }
    const loadTime = Math.max(0.3, envNum('SQC_FAST_TURN_LOAD_T', 0.9));
    const feet: readonly [Stage0FootState, Stage0FootState] = [st.feet[0]!, st.feet[1]!];
    const com = { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ };
    const plan = planMirroredTurnCycle({
      direction, bodyYaw, stepYaw, feet,
      stance: this.stance,
      com, comY: st.comY,
      transferTime: 0, swingTime: this.S, loadTime,
      captureMargin: Math.max(0, envNum('SQC_FAST_TURN_CAPTURE_MARGIN', 0.022)),
      swingTargetYaw,
      targetWidth,
      swingTarget: arcFootTarget ?? undefined,
    });
    const targetX = arcFootTarget ? arcFootTarget.x : plan.timeline.swingTarget.x;
    const targetZ = arcFootTarget ? arcFootTarget.z : plan.timeline.swingTarget.z;
    this.turnArcBase = arcFootTarget ? { x: targetX, z: targetZ } : null;
    this.turnSwingCycle = {
      sample: t => plan.timeline.sample(clamp(t, 0, this.S)),
      target: { x: targetX, z: targetZ, yaw: swingTargetYaw },
    };
    this.turnLoadCycle = null;
    this.turnComIntegral = { x: 0, z: 0 };
    return true;
  }

  /** 落地后根据实测双脚和重心重新生成换重参考。 */
  private beginTurnLoadCycle(st: NonNullable<LowerBodyContext['stage0']>, yawNow: number): void {
    const geom = this.turnGeom;
    if (!geom) return;
    this.turnComIntegral = { x: 0, z: 0 };
    this.turnSwingFreeze = null;
    this.turnSwingCycle = null;
    if (this.cycle?.row) {
      this.turnLoadCycle = this.cycle.load(this.cycleBoundary(st, yawNow), this.stopRequested, (this.w.heldLoad?.mass ?? 0) > 0);
      if (!this.turnLoadCycle) this.failCycle();
      return;
    }
    const direction = this.turnCycleDirection();
    const stepYaw = this.turnCycleStepYaw();
    const bodyYaw = this.pelvisYaw0 + turnYawAtStep(geom, this.completedSteps);
    const feet: readonly [Stage0FootState, Stage0FootState] = [st.feet[0]!, st.feet[1]!];
    const com = { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ };
    const captureMargin = Math.max(0, envNum('SQC_FAST_TURN_CAPTURE_MARGIN', 0.022));
    // 引擎此刻已换脚：this.stance=刚落地的新脚，this.swing=旧支撑脚；
    // 时间线语义为 stance=COM 当前所在旧支撑脚、swing=新支撑脚（load 目标）。
    // 末步 load：没有下一步摆动，终点直接取双脚中点（=hold 目标），省去 hold 内再横移半个站距。
    const lastLoad = this.stopRequested || this.completedSteps >= geom.stepCount;
    const loadEnd = lastLoad
      ? { x: 0.5 * (feet[0].footX + feet[1].footX), z: 0.5 * (feet[0].footZ + feet[1].footZ) }
      : undefined;
    const planOnce = (loadTime: number) => planMirroredTurnCycle({
      direction, bodyYaw, stepYaw, feet,
      stance: this.swing,
      com, comY: st.comY,
      transferTime: 0, swingTime: 0, loadTime,
      captureMargin,
      swingTargetYaw: geom.footYawRef[this.stance] + turnYawAtStep(geom, this.completedSteps),
      loadToMeasuredSwing: true,
      loadFromMeasuredXcom: true,
      loadEnd,
    });
    const baseLoadTime = Math.max(0.3, envNum('SQC_FAST_TURN_LOAD_T', 0.9));
    const probe = planOnce(baseLoadTime);
    // 最短可行 load 时长按真实接触凸包 AZR 反推；再留安全系数吸收 load 起点的 XCoM 偏差与反馈饱和。
    const planScale = Math.max(1, envNum('SQC_FAST_TURN_LOAD_PLAN_SCALE', 1.25));
    let loadTime = Math.max(baseLoadTime, Math.min(3.0, probe.timeline.minLoadTime * planScale));
    let plan = Math.abs(loadTime - baseLoadTime) < 1e-6 ? probe : planOnce(loadTime);
    if (!plan.timeline.loadFeasible) {
      loadTime = Math.min(4.0, Math.max(loadTime, probe.timeline.minLoadTime) + 0.5);
      plan = planOnce(loadTime);
    }
    this.turnLoadCycle = { sample: plan.timeline.sample, loadTime, stopping: lastLoad };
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
    if (!mm || this.w.combatArmsActive) return;
    if (!this.w.heldLoad) {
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
      return;
    }
    for (const side of ['l', 'r'] as const) {
      if (this.armRoles[side] === 'hold') continue;
      const armPitch = side === 'l' ? mm.armPitchL : mm.armPitchR;
      const gp = guardPose(side);
      const goals: Array<[string, number, number, number, number]> = [
        ['shoulder', 0, gp.shoulder0, 60, 8],
        ['shoulder', 1, gp.shoulder1, 60, 8],
        ['shoulder', 2, gp.shoulder2 + armPitch, 60, 8],
        ['elbow', 0, gp.elbow0, 45, 6],
        ['elbow', 1, gp.elbow1, 45, 6],
        ['elbow', 2, gp.elbow2, 45, 6],
        ['wrist', 0, gp.wrist0, 40, 5],
        ['wrist', 1, gp.wrist1, 40, 5],
        ['wrist', 2, gp.wrist2, 40, 5],
      ];
      for (const [key, axis, goal, kp, kd] of goals) {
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
        // 快步的髋膝要在触地前完成制动。只调摆腿，支撑腿和脚踝沿用各自控制。
        if (kind === 'swing' && j < 2 && this.cycle?.row) {
          kpG *= this.cycle.row.swingGains.kp;
          kdG *= this.cycle.row.swingGains.kd;
        }
        if (this.turnMode && ax === 1) {
          const yg = Math.max(1, envNum('SQC_FAST_TURN_YAW_GAIN', 1));
          kpG *= yg; kdG *= yg;
        }
        if (this.turnMode && j === 2 && ax !== 1) {
          // 转向踝平贴优先：提高踝 roll/pitch 跟踪与阻尼，避免支撑期被 yaw 反力矩掀翻。
          const stanceSwing = kind === 'stance' && this.mode === 'swing';
          const fg = Math.max(1, stanceSwing
            ? envNum('SQC_FAST_TURN_STANCE_SWING_FLAT_GAIN', 1.2)
            : envNum(kind === 'swing' ? 'SQC_FAST_TURN_SWING_FLAT_GAIN' : 'SQC_FAST_TURN_STANCE_FLAT_GAIN',
              kind === 'swing' ? 1.5 : 1.2));
          kpG *= fg; kdG *= Math.sqrt(fg);
        }
        s2.kp[di] = kpG; s2.kd[di] = kdG;
      }
    }
  }

  private carryPelvisTarget(wb: WholeBodyState, hipX: number, hipZ: number, comX: number, comZ: number): [number, number] {
    const mb = Math.max(1, wb.totalMass - wb.payloadMass);
    const bodyX = (wb.totalMass * comX - wb.payloadMass * wb.payload.x) / mb;
    const bodyZ = (wb.totalMass * comZ - wb.payloadMass * wb.payload.z) / mb;
    return [hipX + (bodyX - wb.bodyCom.x), hipZ + (bodyZ - wb.bodyCom.z)];
  }

  step(ctx: LowerBodyContext): EngineOutput {
    const { world: w, dt } = ctx;
    const rawSt = ctx.stage0;
    if (!rawSt) return { out: this.lastOut, state: this.publishState(rawSt as NonNullable<typeof rawSt>, null) };
    this.armRoles = armRolesOf(rawSt);
    const st = wholeStage0(rawSt);
    const b = w.body;
    if (!this.ready && !this.init(ctx)) {
      const s2 = buildStandStage2(w, null, 0, dt, false, 0.45);
      b.gravityComp(this.ff, -G);
      const out: LowerBodyOutput = { ...s2, ff: this.ff, tauGravity: this.unusedGravity, support: 'both', mode: 'singleLegV2' };
      this.lastOut = out;
      return { out, state: this.publishState(st, out) };
    }
    const weight = wholeWeight(w, rawSt);
    const part = (key: string) => b.bodies[b.indexByKey.get(key)!]!;
    const pelvis = part('torso');
    const p = pelvis.translation();
    const pq = pelvis.rotation();
    const hip: V3 = [p.x, p.y, p.z];
    const pelvisAngles = worldAngles(pq);
    const omega = pelvis.angvel();
    const carryStop = this.turnMode && this.carryTurnStop && (this.mode === 'prep' || this.mode === 'hold');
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

    let gait = this.cycle?.row;
    let measuredHandoff: TurnCycleHandoffResult | undefined;
    if (this.mode === 'prep' && stepMark.first) {
      const arcPrep = this.turnInput?.mode === 'arc';
      const xi = xcomPoint({ x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, st.comY);
      const poly = sf.supportPolygon;
      const comMargin = azrMargin({ x: st.comX, z: st.comZ }, poly);
      const xcomMargin = azrMargin(xi, poly);
      // 首次抬脚后只剩一只脚支撑。单轴包围盒会在旋转的脚掌两端误判。
      const dcmReady = xcomMargin >= 0;
      const comInside = comMargin >= 0;
      const dcmCapReady = xcomMargin >= (this.alignMode ? 0 : gait?.prepMargin ?? Math.max(0, envNum('SQC_FAST_PREP_DCM_MARGIN', 0.008)));
      const loadMin = this.turnMode ? gait?.prepShare ?? envNum('SQC_FAST_TURN_PREP_LOAD_MIN', 0.5)
        : this.alignMode ? 0.5 : envNum('SQC_FAST_PREP_LOAD_MIN', 0.65);
      const loadReady = sf.contact && sf.fz >= loadMin * weight;
      const gripReady = this.turnMode || this.alignMode
        ? sf.gripState !== 'slipping' && sf.gripState !== 'lost' && sf.gripLevel !== 'lost'
        : sf.gripOk !== false;
      const velReady = Math.hypot(st.comVX, st.comVZ) <= (this.alignMode ? 0.40 : arcPrep
        ? gait?.prepSpeed ?? envNum('SQC_FAST_TURN_ARC_PREP_SPEED_MAX', 0.09) : envNum('SQC_FAST_PREP_SPEED_MAX', 0.30));
      const prepHold = arcPrep ? gait?.prepHold ?? Math.max(0, envNum('SQC_FAST_TURN_ARC_PREP_HOLD', 0.05)) : 0;
      const readyNow = dcmCapReady && comInside && loadReady && gripReady && velReady;
      this.prepReadyT = readyNow ? this.prepReadyT + dt : 0;
      (globalThis as { __SQC_FAST_PREP?: unknown }).__SQC_FAST_PREP = {
        t: +this.t.toFixed(2), align: this.alignMode ? 1 : 0,
        stance: this.stance, loadTime: this.turnLoadCycle?.loadTime, heldMass: w.heldLoad?.mass ?? 0,
        xiX: +xi.x.toFixed(3), xiZ: +xi.z.toFixed(3),
        comMargin: +comMargin.toFixed(4), xcomMargin: +xcomMargin.toFixed(4),
        dcmReady, dcmCapReady, comInside, loadReady, gripReady, velReady, readyNow,
        comZ: +st.comZ.toFixed(3), comVZ: +st.comVZ.toFixed(2), comVX: +st.comVX.toFixed(2),
        fzS: +(sf.fz / weight).toFixed(2), gripOk: sf.gripOk !== false,
      };
      const minPrep = this.alignMode
        ? Math.max(0.3, envNum('SQC_ALIGN_PREP_MIN', 0.55))
        : Math.max(0.4, gait?.prepMin ?? envNum('SQC_FAST_PREP_MIN', this.prepEnd));
      const timeout = Math.max(minPrep + prepHold + 0.5, gait?.prepTimeout ?? envNum('SQC_FAST_TURN_ARC_PREP_MAX_T', 4));
      if (this.turnMode && !this.stopRequested && this.modeT > timeout && !(readyNow && this.prepReadyT >= prepHold)) {
        // 未能接重时双脚回中，交回站立并明确报告失败。禁止超时强行抬脚。
        this.cycleError = 'no-weight-transfer';
        this.debugStopCause = this.cycleError;
        this.stopRequested = true;
      }
      if (this.stopRequested) {
        this.enterHold();
      } else if (this.modeT >= minPrep && readyNow && this.prepReadyT >= prepHold) {
        this.prepActive = false;
        this.walkStartT = this.t;
        this.latPhi = clamp(this.latOmega * this.D, 0, Math.PI);
        this.startSwing(st, pelvisAngles[1], wf);
      }
    } else if (this.mode === 'swing') {
      const u = clamp(this.modeT / this.S, 0, 1);
      this.phase = u < 0.62 ? 'lift' : u < 0.93 ? 'single' : 'land';
    } else if (this.mode === 'double') {
      this.unloadT += dt;
      if (this.stopRequested) {
        if (gait && this.turnLoadCycle && !this.turnLoadCycle.stopping) {
          this.beginTurnLoadCycle(st, pelvisAngles[1]);
          this.modeT = 0;
        }
        // 停步在本帧支撑输出完成后检查双脚回中。
        this.phase = 'settle';
      } else if (this.cycle && gait) {
        const boundary = this.cycleBoundary(st, pelvisAngles[1]);
        const measured = this.cycle.handoff(boundary, this.pelvisYaw0, this.t, dt, {
          roll: pelvisLocalAngles[0], pitch: pelvisLocalAngles[2], weight,
        });
        if (measured) {
          measuredHandoff = measured.handoff;
          this.gateDebug = {
            stable: measuredHandoff.ready, handoffReady: measuredHandoff.ready, reasons: measuredHandoff.reasons,
            loadDone: !!this.turnLoadCycle && this.modeT >= this.turnLoadCycle.loadTime,
            azrMargin: measuredHandoff.xcomAzrMargin, xcomStanceMargin: measuredHandoff.xcomStanceMargin,
            comSpeed: measured.speed, speedOk: measured.speed <= gait.handoffSpeed,
            xcX: boundary.xcom.x, xcZ: boundary.xcom.z, fzS: sf.fz / weight, fzW: wf.fz / weight,
            tiltS: sf.footTilt / DEG, tiltW: wf.footTilt / DEG, doubleGoodT: measured.stableTime, modeT: this.modeT,
          };
          if (measuredHandoff.ready) {
            const next = this.turnInput?.cycles?.onHandoff?.(this.cycle.closedCount) ?? true;
            if (!next) this.requestStop();
            if (next && this.openCycle()) {
              if (!wf.contact) this.unloadContactLost++;
              gait = this.cycle.row;
              this.startSwing(st, pelvisAngles[1], wf);
            } else {
              this.turnComIntegral = { x: 0, z: 0 };
              // 上一步已被新脚接住。命令结束或缺表都用双脚锚点回中，避免再次施加换重初速。
              this.turnLoadCycle = null;
              this.enterHold();
            }
          }
        }
      } else {
        const minDouble = envNum('SQC_FAST_DOUBLE_MIN_T', 0.06);
        // 转向双支撑：门控 yaw 目标与参考共用同一命令层求解（含当前 ROM 收口），避免门控/参考分叉。
        let yawGateRef = 0;
        if (this.turnMode && this.turnGeom) {
          const yawT = resolveTurnYawTarget({
            geom: this.turnGeom,
            mode: this.mode,
            completedSteps: this.completedSteps,
            modeT: this.modeT,
            S: this.S,
            T: this.T,
          });
          yawGateRef = this.pelvisYaw0 + yawT.psi;
        }
        const yawGateErr = this.turnMode
          ? Math.abs(Math.atan2(Math.sin(pelvisAngles[1] - yawGateRef), Math.cos(pelvisAngles[1] - yawGateRef)))
          : 0;
        const yawDelta = Math.atan2(Math.sin(pelvisAngles[1] - this.pelvisYaw0), Math.cos(pelvisAngles[1] - this.pelvisYaw0));
        // 统一双支撑门控（行走/转向同类）：判据收口到 stepGate，转向仅通过 StepPlan/几何参数进入同一函数。
        const arcWalkGate = this.turnMode && this.turnGeom?.opt.mode === 'arc' && envNum('SQC_FAST_TURN_ARC_WALK_GATE', 1) !== 0;
        const gate = evaluateDoubleSupportGate({
          kind: arcWalkGate ? 'cruise' : this.currentPlanKind as StepKind,
          isTurnPlan: this.turnMode && !arcWalkGate,
          stance: sf,
          swing: wf,
          weight,
          pelvisRoll: pelvisLocalAngles[0] ?? 0,
          pelvisPitch: pelvisLocalAngles[2] ?? 0,
          comX: st.comX, comY: st.comY, comZ: st.comZ, comVX: st.comVX, comVZ: st.comVZ,
          stanceAnchorYaw: this.anchors[this.stance]?.foot.yaw ?? this.anchors[frameStance]?.foot.yaw ?? 0,
          footLocalL: this.footLocalL,
          footLocalW: this.footLocalW,
          yawDelta,
          yawGateErr,
          completedSteps: this.completedSteps,
          maxSteps: this.maxSteps,
        });
        const {
          stanceOk, rearUnloaded, rearGateOk, lostOk, tiltOk, feetOk,
          xcomOk, comOverOk, yawGateOk, speedOk, stable: gateStable, xcX, xcZ, comSpeed, azrMargin,
        } = gate;
        let stable = gateStable;
        let handoffReady = false;
        let loadDone = false;
        if (this.turnMode) {
          measuredHandoff = evaluateTurnCycleHandoff({
            feet: st.feet,
            com: { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ },
            comY: st.comY,
            stance: this.swing,
            swing: this.stance,
            margin: this.turnLoadCycle ? Math.max(0, envNum('SQC_FAST_TURN_HANDOFF_MARGIN', 0)) : 0,
          });
        }
        if (measuredHandoff && this.turnLoadCycle) {
          // 抬脚由实测交接门决定，loadDone 只记录参考是否已到终点。
          const hand = measuredHandoff;
          loadDone = this.modeT >= this.turnLoadCycle.loadTime - Math.max(0, envNum('SQC_FAST_TURN_LOAD_SETTLE_T', 0.04));
          // 在新支撑脚真正接重、重心可捕获且残余速度足够小时才允许继续。
          const isArcCycle = this.turnGeom?.opt.mode === 'arc';
          const arcHandoffSpeed = Math.max(0, envNum('SQC_FAST_TURN_ARC_HANDOFF_SPEED', 0.18));
          const arcSpeedOk = !isArcCycle || Math.hypot(st.comVX, st.comVZ) <= arcHandoffSpeed;
          if (!arcSpeedOk) hand.reasons.push('com-speed');
          if (!lostOk) hand.reasons.push('lost-support');
          if (!tiltOk) hand.reasons.push('body-tilt');
          if (!feetOk) hand.reasons.push('feet-tilt');
          hand.ready = hand.reasons.length === 0;
          handoffReady = hand.ready;
          stable = handoffReady;
        } else if (this.turnMode && this.turnGeom?.opt.mode === 'in-place') {
          handoffReady = !!measuredHandoff?.ready && stanceOk && lostOk && tiltOk && feetOk;
          if (handoffReady) stable = true;
        } else if (this.turnMode && this.turnGeom?.opt.mode === 'arc' && envNum('SQC_FAST_TURN_ARC_AZR_GATE', 1) !== 0) {
          // 弧线换重：新脚在 COM 路径侧向，不能要求 XCoM 先压进新脚单脚 AABB；
          // 几何安全域改判双脚公共 AZR（新脚承重、旧脚卸载、躯干/脚稳定仍必需）。
          const arcAzrOk = xcomOk || azrMargin >= -Math.max(0, envNum('SQC_FAST_TURN_ARC_AZR_SLACK', 0.0));
          stable = stanceOk && rearGateOk && lostOk && tiltOk && feetOk && arcAzrOk;
          handoffReady = stable;
        }
        this.gateDebug = { stanceOk, rearUnloaded, lostOk, tiltOk, feetOk, xcomOk, comOverOk, yawGateOk, yawGateErr: +(yawGateErr * 57.2958).toFixed(1), azrMargin: +azrMargin.toFixed(3), speedOk, comSpeed: +comSpeed.toFixed(3), xcX: +xcX.toFixed(3), xcZ: +xcZ.toFixed(3), stable, handoffReady, loadDone, fzS: +(sf.fz / weight).toFixed(2), fzW: +(wf.fz / weight).toFixed(2), tiltS: +(sf.footTilt * 57.2958).toFixed(1), tiltW: +(wf.footTilt * 57.2958).toFixed(1), doubleGoodT: +this.doubleGoodT.toFixed(3), modeT: +this.modeT.toFixed(3) };
        this.doubleGoodT = stable ? this.doubleGoodT + dt : 0;
        const stableT = this.turnMode && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc')
          ? envNum('SQC_FAST_TURN_DOUBLE_STABLE_T', 0.025)
          : envNum('SQC_FAST_DOUBLE_STABLE_T', 0.025);
        const ready = this.modeT >= minDouble && this.doubleGoodT >= stableT;
        if (ready && !this.stopRequested) {
          if (!wf.contact) this.unloadContactLost++;
          this.startSwing(st, pelvisAngles[1], wf);
        }
      }
    } else if (this.mode === 'hold') {
      this.phase = 'hold';
    }

    // Desired pelvis/horizontal references（横向参考唯一来源：prep Hermite / 对齐 / 行走相位正弦）。
    const vp = this.vPlanAt(this.t);
    const prepRef = this.mode === 'prep' ? this.prepAt(this.t) : null;
    let latRef: { z: number; vz: number; az: number };
    if (prepRef) {
      latRef = prepRef;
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
    let turnRef: GaitReference | null = null;
    if (this.turnMode && this.turnGeom) {
      const reference = resolveTurnGaitReference({
        mode: this.mode,
        completedSteps: this.completedSteps,
        maxSteps: this.maxSteps,
        modeT: this.modeT,
        S: this.S,
        T: this.T,
        geom: this.turnGeom,
        frameStance,
        stance: this.stance,
        swing: this.swing,
        anchors: this.anchors,
        swingTarget: this.swingTarget,
        feet: st.feet,
        com: { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ, dt },
        latRef,
        midZ: this.midZ,
        footLocalL: this.footLocalL,
        footLocalW: this.footLocalW,
        turnDoubleStart: this.turnDoubleStart,
        comI: { step: this.turnComIStep, x: this.turnComI.x, z: this.turnComI.z },
      });
      turnRef = reference.ref;
      this.turnComI = { x: reference.comI.x, z: reference.comI.z };
      this.turnComIStep = reference.comI.step;
    }
    // 原地转向周期：位置/XCoM/CoP 参考改由周期时间线驱动（左右共用镜像规划）。
    // 旧 resolveTurnGaitReference 只保留 yaw 波形（psi/qYaw），其 double COM 目标不再使用。
    const turnCycleMode = this.turnMode && !carryStop && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc');
    let turnCycleSample: ReturnType<CycleSampler> | null = null;
    if (turnCycleMode) {
      if (this.mode === 'swing' && this.turnSwingCycle) {
        // 相位锁定：swing 参考只允许在 swing 段内采样。触地延迟（modeT > swingTime）时绝不能
        // 滑进本周期计划里的 load 段——那会在单支撑阶段就把 XCoM 参考拉向新脚，直接摔。
        // 相位切换必须由事件驱动（触地确认→double load / handoff），不是时间驱动。
        turnCycleSample = this.turnSwingCycle.sample(this.modeT);
      } else if ((this.mode === 'double' || this.mode === 'prep') && this.turnLoadCycle) {
        turnCycleSample = this.turnLoadCycle.sample(clamp(this.modeT, 0, this.turnLoadCycle.loadTime));
      }
      if (turnRef && turnCycleSample) {
        const cycleYaw = Math.abs(turnRef.psi);
        // 摆动腿质量前馈：摆动脚伸向哪一侧，整机 COM 就被带向哪一侧；
        // 把 swing 期 XCoM 参考反向预偏置（朝支撑脚外侧），让 COM 留在支撑脚窄支撑面内。
        // 低 yaw 首步（初始站姿外八 25°）不启用，避免把 COM 推到初始支撑脚窄边外。
        if (this.mode === 'swing' && cycleYaw >= Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP_MIN_YAW', 0.8))) {
          const sfNow = st.feet[frameStance === 'l' ? 0 : 1];
          const wfNow = st.feet[frameSwing === 'l' ? 0 : 1];
          if (sfNow && wfNow) {
            const comp = swingComCompensation({
              stanceFoot: { x: sfNow.footX, z: sfNow.footZ },
              swingFoot: { x: wfNow.footX, z: wfNow.footZ },
              gain: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP', 0)),
              clamp: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP_CLAMP', 0.04)),
            });
            turnCycleSample.xcomRef.x += comp.x;
            turnCycleSample.xcomRef.z += comp.z;
          }
        }
        // 弧线矢状 COM 参考：摆动期把 XCoM 参考沿“本步前向步距”平滑前移一部分
        // （脚掌长轴方向 CoP 权限大；触地时 COM 已朝新脚前移，load 只需补横向/余量），
        // 解决弧线“原地等摆完再突然前移”导致的矢状滞后/后仰。
        const geomSag = this.turnGeom;
        const swingCycSag = this.turnSwingCycle;
        if (!this.cycle && geomSag?.opt.mode === 'arc' && this.mode === 'swing' && swingCycSag) {
          const prog = envNum('SQC_FAST_TURN_ARC_SAG_PROGRESS', 0);
          if (prog !== 0) {
            const target = swingCycSag.target;
            const stf = st.feet[frameStance === 'l' ? 0 : 1]!;
            const kNext = this.completedSteps + 1;
            const head = this.pelvisYaw0 + turnYawAtStep(geomSag, kNext);
            const fx = Math.cos(head), fz = -Math.sin(head);
            const lead = (target.x - stf.footX) * fx + (target.z - stf.footZ) * fz;
            const dur = Math.max(0.15, this.S);
            const u = clamp(this.modeT / dur, 0, 1);
            const su = u * u * u * (10 + u * (-15 + 6 * u));
            const dsu = u <= 0 || u >= 1 ? 0 : 30 * u * u * (1 - u) * (1 - u) / dur;
            const shift = prog * clamp(lead, -0.25, 0.35);
            turnCycleSample.xcomRef.x += shift * su * fx;
            turnCycleSample.xcomRef.z += shift * su * fz;
            turnCycleSample.xcomVelRef.x += shift * dsu * fx;
            turnCycleSample.xcomVelRef.z += shift * dsu * fz;
          }
        }
        turnRef = {
          ...turnRef,
          pos: { x: turnCycleSample.xcomRef.x, z: turnCycleSample.xcomRef.z },
          vel: { x: turnCycleSample.xcomVelRef.x, z: turnCycleSample.xcomVelRef.z },
          acc: { x: 0, z: 0 },
        };
      }
    }
    if (carryStop && turnRef) {
      const curRel = wrapPi(pelvisAngles[1] - this.pelvisYaw0);
      turnRef = {
        ...turnRef,
        pos: { x: st.comX, z: st.comZ },
        vel: { x: 0, z: 0 },
        acc: { x: 0, z: 0 },
        psi: curRel,
        psiD: 0,
        psiDD: 0,
        qYaw: pelvisAngles[1],
      };
      this.turnSwingCycle = null;
      this.turnLoadCycle = null;
    }
    if (this.turnMode && !carryStop && this.turnGeom) {
      const cyc = this.turnCycleCtl.update({
        engineMode: this.mode,
        measuredHandoff,
        closedSteps: this.cycle?.closedCount ?? this.completedSteps,
        // 只有触地确认后引擎才交换角色。交接评估仍以当前周期的起摆脚为准。
        stance: this.mode === 'double' ? this.swing : this.stance,
        swing: this.mode === 'double' ? this.stance : this.swing,
        stopRequested: this.stopRequested,
        stage1Residual: this.stage1Feedback ?? undefined,
      });
      (globalThis as { __SQC_TURN_CYCLE?: unknown }).__SQC_TURN_CYCLE = {
        t: +this.t.toFixed(3), mode: this.mode, phase: cyc.state.phase, stance: cyc.state.stance,
        swing: cyc.state.swing, cycles: cyc.state.cyclesCompleted, action: cyc.action,
        handoffReady: cyc.handoff.ready, reasons: cyc.handoff.reasons,
        feedback: cyc.feedback, current: this.cycle?.index, last: this.cycle?.last, contacts: this.completedSteps,
      };
    }
    const turnPath = this.turnMode && !carryStop && turnRef !== null && this.mode !== 'prep' && this.mode !== 'hold' && envNum('SQC_FAST_TURN_PATH', 1) !== 0;
    const turnPlanHeading = turnRef ? turnRef.psi : 0;
    const turnActualHeading = this.turnMode && turnRef
      ? turnRef.psi + Math.atan2(
        Math.sin(pelvisAngles[1] - (this.pelvisYaw0 + turnRef.psi)),
        Math.cos(pelvisAngles[1] - (this.pelvisYaw0 + turnRef.psi)),
      )
      : 0;
    const inPlaceDouble = (this.mode === 'prep' && !!this.turnLoadCycle) || this.turnMode && !carryStop && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc') && this.mode === 'double';
    // 原地周期双支撑 load：腿 IK 跟实测骨盆/旋转（两只脚钉在锚点，避免把轻载新脚拖离地/拖走），
    // 重心转移由时间线 XCoM 误差 → 双腿髋 roll/pitch 姿态前馈 + CoP 力共同完成。
    const loading = gait && this.mode === 'double' && !this.stopRequested && this.turnLoadCycle
      ? loadResponse(this.modeT, gait) : null;
    let inPlaceDoublePos = turnCycleMode ? hip : this.ikPos;
    let inPlaceDoubleQ = turnCycleMode ? pq : this.ikQ;
    let inPlaceDoubleHeading = turnPlanHeading;
    let doubleYawHipAdd = 0, doubleYawAnkleAdd = 0;
    if (inPlaceDouble && !turnCycleMode) {
      const leadP = Math.max(0.005, envNum('SQC_FAST_TURN_DOUBLE_LEAD', 0.06));
      const leadY = Math.max(0.01, envNum('SQC_FAST_TURN_DOUBLE_YAW_LEAD', 0.12));
      const kdStop = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_VEL_GAIN', 0));
      if (turnRef && envNum('SQC_FAST_TURN_DOUBLE_COM_PD', 0) !== 0) {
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
      const assistYaw = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_YAW_ASSIST', 0));
      if (assistYaw > 0 && turnRef) {
        const desired = Math.atan2(Math.sin(turnRef.qYaw - pelvisAngles[1]), Math.cos(turnRef.qYaw - pelvisAngles[1]));
        const allocYaw = resolveTurnDoubleYawAssist({
          desiredTorsoYawDelta: desired,
          assistGain: assistYaw,
          authority: this.turnGeom?.authority,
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
    const xRef = prepRef?.x ?? this.xHold + this.xTravelAt(this.t);
    const leadCap = envNum('SQC_FAST_X_LEAD_CAP', 0.045);
    const lagCap = envNum('SQC_FAST_X_LAG_CAP', 0.070);
    // hold 以实测双脚中心为目标（锚点可能因脚体滚动/滑移与真实脚位差 2~4cm，
    // 若按锚点回中，交接给 StandCommand 时 COM 相对真实脚心偏移，站立会侧飘/偏载）。
    const feetMidX = 0.5 * (st.feet[0]!.footX + st.feet[1]!.footX);
    const feetMidZ = 0.5 * (st.feet[0]!.footZ + st.feet[1]!.footZ);
    const holdBias = envNum('SQC_FAST_HOLD_X_BIAS', 0.02);
    let xDes = this.mode === 'hold'
      ? feetMidX - holdBias * turnCos
      : this.alignMode
        ? this.xHold
        : turnPath ? turnRef!.pos.x
          : clamp(xRef, hip[0] - lagCap, hip[0] + leadCap);
    let zDes = this.mode === 'hold' ? feetMidZ + holdBias * turnSin : turnPath ? turnRef!.pos.z : latRef.z;
    if (st.whole && (!this.turnMode || this.mode === 'hold')) {
      [xDes, zDes] = this.carryPelvisTarget(st.whole, hip[0], hip[2], xDes, zDes);
    }
    const crouch = envNum('SQC_FAST_CROUCH', 0.04) * smooth(clamp(this.t / Math.max(0.3, this.prepEnd * 0.9), 0, 1));
    // 转向时摆动腿 IK 触达超限才轻压骨盆（自适应、限幅），给触地留余量；普通行走/步态不改变骨盆高度。
    {
      const maxDrop = Math.max(0, envNum('SQC_FAST_SWING_LAND_DROP', 0.025));
      const targetDrop = this.turnMode && this.mode === 'swing' && this.lastSwingReachError > 0.0005
        ? clamp(this.lastSwingReachError + 0.002, 0, maxDrop)
        : 0;
      const aDrop = 1 - Math.exp(-dt / 0.05);
      this.swingDrop += (targetDrop - this.swingDrop) * aDrop;
      if (!this.turnMode || this.mode !== 'swing') this.swingDrop = 0;
    }
    const yDes = this.prepActive ? this.pelvis0[1] - crouch : this.mode === 'hold' ? this.pelvis0[1] : hip[1] - this.swingDrop;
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
        footL: +this.footLocalL.toFixed(3), footW: +this.footLocalW.toFixed(3),
        feetTarget: this.swingTarget ? { x: +this.swingTarget.x.toFixed(3), z: +this.swingTarget.z.toFixed(3) } : null,
      };
    }
    // One shared, continuous pelvis reference for anchored-leg IK. In double
    // support/transfer it follows measured pelvis; in prep/single support it
    // eases toward the planned trajectory, so the double->single handoff never
    // jumps the stance knee target.
    {
      // 原地转向周期 load（double）：骨盆参考跟时间线 XCoM 走（IK 把重心平稳带向新脚），
      // 同时脚锚点固定；配合 CoP 力反馈完成换重（纯 CoP 在双腿位置控制下无法决定 fz 分配）。
      const planned = this.mode === 'prep' || this.mode === 'swing' || this.mode === 'hold'
        || (this.turnMode && (this.mode === 'double' || this.mode === 'transfer') && !(turnCycleMode && this.mode === 'double'));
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
    const kDcm = envNum('SQC_FAST_DCM_K', 1.4) * (startStep ? envNum('SQC_FAST_START_DCM_GAIN', 1.2) : 1);
    // 周期时间线的 DCM 跟踪律：cop = xi - (xi_ref_dot + kDCM·ω·(xi_ref − xi))/ω，参考为 XCoM/capture 空间。
    let turnCycleCop: { x: number; z: number } | null = null;
    if (turnCycleSample) {
      const xiMeas = xcomPoint({ x: comX, z: comZ, vx: comVX, vz: comVZ }, comY);
      const kdcC = this.turnLoadCycle?.trackingGain ?? Math.max(0, envNum('SQC_FAST_TURN_CYCLE_DCM_K', kDcm));
      const ex = turnCycleSample.xcomRef.x - xiMeas.x;
      const ez = turnCycleSample.xcomRef.z - xiMeas.z;
      const xidX = turnCycleSample.xcomVelRef.x + kdcC * wp * ex;
      const xidZ = turnCycleSample.xcomVelRef.z + kdcC * wp * ez;
      turnCycleCop = { x: xiMeas.x - xidX / wp, z: xiMeas.z - xidZ / wp };
    }
    // 统一 CoP 跟踪：直行/对齐/保持/转向都先得到同一 GaitReference，再走同一 copTargetFromGaitReference。
    // 转向不另写 DCM 方程；差异只在参考来源（turnRef vs walkRef）与跟踪增益（DCM/直行/保持）。
    const comTrack = { x: comX, vx: comVX, z: comZ, vz: comVZ };
    let gaitRef: GaitReference;
    let trackingGains: GaitTrackingGains;
    if (turnCycleCop && turnRef) {
      gaitRef = { ...turnRef, copOverride: turnCycleCop };
      trackingGains = { kpX: kDcm * wp, kvX: wp + kDcm, kpZ: kDcm * wp, kvZ: wp + kDcm };
    } else if (turnPath && turnRef && this.mode !== 'prep' && this.mode !== 'hold') {
      gaitRef = turnRef;
      trackingGains = { kpX: kDcm * wp, kvX: wp + kDcm, kpZ: kDcm * wp, kvZ: wp + kDcm };
    } else if (this.mode === 'hold') {
      gaitRef = resolveWalkGaitReference({
        xRef: feetMidX, vRef: 0, aRef: 0,
        latRef: { z: feetMidZ, vz: 0, az: 0 }, pelvisYaw0: this.pelvisYaw0,
      });
      const kH = this.turnMode ? envNum('SQC_FAST_TURN_HOLD_KP', this.cycle?.startStop?.holdKp ?? 10.0) : envNum('SQC_FAST_HOLD_KP', 6.0);
      const dH = this.turnMode ? envNum('SQC_FAST_TURN_HOLD_KD', 10.0) : envNum('SQC_FAST_HOLD_KD', 8.0);
      trackingGains = { kpX: kH, kvX: dH, kpZ: kH, kvZ: dH, accClampX: 1.6, accClampZ: 1.6 };
    } else if (this.mode === 'prep') {
      gaitRef = resolveWalkGaitReference({
        xRef, vRef: prepRef!.vx, aRef: prepRef!.ax, latRef, pelvisYaw0: this.pelvisYaw0,
      });
      trackingGains = {
        kpX: this.turnMode ? kDcm * wp : envNum('SQC_FAST_PREP_X_KP', 3.0),
        kvX: this.turnMode ? wp + kDcm : velGainX,
        kpZ: kDcm * wp, kvZ: wp + kDcm, accClampX: 1.4,
      };
    } else {
      gaitRef = resolveWalkGaitReference({
        xRef, vRef: vp.v, aRef: aPlan * capThrottle, latRef, pelvisYaw0: this.pelvisYaw0,
      });
      trackingGains = {
        kpX: 0, kvX: velGainX * capThrottle,
        kpZ: kDcm * wp, kvZ: wp + kDcm, accClampX: 1.4,
      };
    }
    const copTarget = copTargetFromGaitReference(gaitRef, comTrack, wp, trackingGains);
    let pX = copTarget.x;
    let pZ = copTarget.z;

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
    let singleHipPitchAdd = 0;
    if (this.turnMode && this.mode === 'swing') {
      const kBaseRoll = Math.max(0, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_K', 1.5));
      const psiNow = turnRef?.psi ?? 0;
      const earlyYaw = Math.max(0, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_EARLY_YAW', 0));
      const kEarlyRoll = Math.max(0, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_K_EARLY', kBaseRoll));
      const kRoll = gait?.singleHipGain ?? (Math.abs(psiNow) <= earlyYaw ? kEarlyRoll : kBaseRoll);
      if (kRoll > 0 && (this.cycle || Math.abs(psiNow) >= Math.max(0, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_MIN_YAW', 0.35)))) {
        const fm = st.feet[frameStance === 'l' ? 0 : 1];
        const fx = fm && fm.contact ? fm.footX : anchorStance.foot.x;
        const fz = fm && fm.contact ? fm.footZ : anchorStance.foot.z;
        const lx = Math.sin(pelvisAngles[1]), lz = Math.cos(pelvisAngles[1]);
        const errLeft = (fx - st.comX) * lx + (fz - st.comZ) * lz;
        const maxRoll = gait?.hipLimit ?? Math.max(0.01, envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_MAX', 0.09));
        const kdRoll = clamp(envNum('SQC_FAST_TURN_SINGLE_HIP_ROLL_KD', 0), -2, 2);
        const velLeft = st.comVX * lx + st.comVZ * lz;
        singleHipRollAdd = clamp(kRoll * errLeft - kdRoll * velLeft, -maxRoll, maxRoll);
      }
      // 矢状面单支撑控制：与 lateral hip roll 对称，按“支撑脚实测心 - COM”在当前朝向 forward 上的误差
      // 给支撑腿髋 pitch qRef 偏置，避免旋转时只控左右不控前后。
      const kPitchDefault = this.turnGeom && this.turnGeom.stepCount <= 2 ? 2.0 : 1.5;
      const kPitch = gait?.singleHipGain ?? envNum('SQC_FAST_TURN_SINGLE_HIP_PITCH_K', kPitchDefault);
      if (kPitch !== 0) {
        const fm = st.feet[frameStance === 'l' ? 0 : 1];
        const fx = fm && fm.contact ? fm.footX : anchorStance.foot.x;
        const fz = fm && fm.contact ? fm.footZ : anchorStance.foot.z;
        const fwdX = Math.cos(pelvisAngles[1]), fwdZ = -Math.sin(pelvisAngles[1]);
        const errFwd = (fx - st.comX) * fwdX + (fz - st.comZ) * fwdZ;
        const maxPitch = gait?.hipLimit ?? Math.max(0.01, envNum('SQC_FAST_TURN_SINGLE_HIP_PITCH_MAX', 0.09));
        const kdPitch = clamp(envNum('SQC_FAST_TURN_SINGLE_HIP_PITCH_KD', 0), -2, 2);
        const velFwd = st.comVX * fwdX + st.comVZ * fwdZ;
        singleHipPitchAdd = clamp(kPitch * errFwd - kdPitch * velFwd, -maxPitch, maxPitch);
      }
    }
    // 原地周期双支撑 load：按时间线 XCoM 参考与实测 XCoM 的局部误差，给双腿髋 roll/pitch
    // 姿态前馈（与单支撑 singleHip*Add 同口径），把重心稳定带向新支撑脚。
    let doubleHipRollAdd = 0;
    let doubleHipPitchAdd = 0;
    if (inPlaceDouble && turnCycleSample) {
      const kpD = gait?.loadHipGain ?? Math.max(0, envNum('SQC_FAST_TURN_CYCLE_HIP_K', 2.0));
      const kdD = gait?.loadHipDamping ?? Math.max(0, envNum('SQC_FAST_TURN_CYCLE_HIP_KD', 0.25));
      const kiD = Math.max(0, envNum('SQC_FAST_TURN_CYCLE_HIP_KI', 0));
      if (kpD > 0 || kdD > 0 || kiD > 0) {
        const xiM = xcomPoint({ x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, st.comY);
        const exD0 = turnCycleSample.xcomRef.x - xiM.x;
        const ezD0 = turnCycleSample.xcomRef.z - xiM.z;
        if (kiD > 0) {
          const capI = Math.max(0.01, envNum('SQC_FAST_TURN_CYCLE_HIP_I_MAX', 0.045));
          this.turnComIntegral.x = clamp(this.turnComIntegral.x + exD0 * dt * kiD, -capI, capI);
          this.turnComIntegral.z = clamp(this.turnComIntegral.z + ezD0 * dt * kiD, -capI, capI);
        }
        const exD = exD0 + this.turnComIntegral.x;
        const ezD = ezD0 + this.turnComIntegral.z;
        const yawD = pelvisAngles[1];
        const fwdX = Math.cos(yawD), fwdZ = -Math.sin(yawD);
        const leftX = Math.sin(yawD), leftZ = Math.cos(yawD);
        const errF = exD * fwdX + ezD * fwdZ;
        const errL = exD * leftX + ezD * leftZ;
        const velF = st.comVX * fwdX + st.comVZ * fwdZ;
        const velL = st.comVX * leftX + st.comVZ * leftZ;
        const maxD = gait?.hipLimit ?? Math.max(0.01, envNum('SQC_FAST_TURN_CYCLE_HIP_MAX', 0.09));
        const rollMul = clamp(envNum('SQC_FAST_TURN_CYCLE_HIP_ROLL_MUL', 1), -2, 2);
        doubleHipPitchAdd = clamp(kpD * errF - kdD * velF, -maxD, maxD);
        doubleHipRollAdd = clamp(kpD * errL * rollMul - kdD * velL, -maxD, maxD);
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
      const clearance = gait?.clearance ?? envNum('SQC_FAST_CLEARANCE', 0.055);
      const capMargin = Math.max(0, envNum('SQC_FAST_SINGLE_COP_MARGIN', 0.025));
      const sfX0 = Math.max(sf.supportMinX + capMargin, Number.isFinite(sf.cwc?.copMinX) ? sf.cwc.copMinX! : -Infinity);
      const sfX1 = Math.min(sf.supportMaxX - capMargin, Number.isFinite(sf.cwc?.copMaxX) ? sf.cwc.copMaxX! : Infinity);
      let planNow: StepPlan | null = null;
      let footholdDbg: FootholdDebug | null = null;
      let targetXPlan: number;
      let targetZPlan: number;
      if (this.turnSwingCycle?.plan && !carryStop) {
        planNow = this.turnSwingCycle.plan;
        targetXPlan = this.turnSwingCycle.target.x;
        targetZPlan = this.turnSwingCycle.target.z;
        footholdDbg = { source: 'turn', plan: planNow };
      } else if (this.turnMode && !carryStop && this.turnGeom) {
        let cycleTgt: { x: number; z: number; yaw: number } | undefined;
        if (this.turnSwingCycle) {
          cycleTgt = this.turnSwingCycle.target;
          // 弧线摆中捕获闭环：把落点朝实测 XCoM 相对支撑脚的偏移平移（限幅），
          // 让摆脚落到 COM 正在去的方向（而非只按起摆时名义弧几何），落地换重自然闭合。
          if (this.turnGeom.opt.mode === 'arc' && this.turnArcBase) {
            const gainC = Math.max(0, envNum('SQC_FAST_TURN_ARC_CAP_GAIN', 0));
            const maxC = Math.max(0, envNum('SQC_FAST_TURN_ARC_CAP_MAX', 0.08));
            if (gainC > 0) {
              const omegaC = Math.sqrt(G / Math.max(0.55, comY));
              const xiX = comX + comVX / omegaC;
              const xiZ = comZ + comVZ / omegaC;
              const dxC = clamp(gainC * (xiX - anchorStance.foot.x), -maxC, maxC);
              const dzC = clamp(gainC * (xiZ - anchorStance.foot.z), -maxC, maxC);
              cycleTgt = {
                x: this.turnArcBase.x + dxC,
                z: this.turnArcBase.z + dzC,
                yaw: cycleTgt.yaw,
              };
              this.turnSwingCycle.target = cycleTgt;
            }
          }
        }
        const res = resolveTurnSwingFoothold({
          geom: this.turnGeom,
          side: frameSwing,
          completedSteps: this.completedSteps,
          stanceFoot: { x: anchorStance.foot.x, z: anchorStance.foot.z, yaw: anchorStance.foot.yaw },
          com: { x: comX, z: comZ, vx: comVX, vz: comVZ },
          comY, remaining,
          vRefStart: vp.v, aRef: aPlan, velocityGain: velGainX,
          copMinX: Math.min(sfX0, sfX1), copMaxX: Math.max(sfX0, sfX1),
          S: this.S, T: this.T,
          cycleTarget: cycleTgt,
        });
        planNow = res.plan;
        targetXPlan = res.targetX;
        targetZPlan = res.targetZ;
        footholdDbg = res.debug;
      } else {
        planNow = this.explicitPlan && this.explicitPlan.side === frameSwing ? this.explicitPlan : null;
        if (planNow) {
          const yaw0 = anchorStance.foot.yaw;
          const fx = Math.cos(yaw0), fz = -Math.sin(yaw0), lx = -fz, lz = fx;
          targetXPlan = Number.isFinite(planNow.targetX) ? planNow.targetX! : anchorStance.foot.x + fx * planNow.forward + lx * planNow.lateral;
          targetZPlan = Number.isFinite(planNow.targetZ) ? planNow.targetZ! : anchorStance.foot.z + fz * planNow.forward + lz * planNow.lateral;
        } else {
          targetXPlan = anchorSwing.foot.x;
          targetZPlan = anchorSwing.foot.z;
        }
      }
      if (!planNow) {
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
        const footholdOn = Number(envNum('SQC_WALK_FOOTHOLD', 1)) !== 0;
        const sfZ0 = Math.max(sf.supportMinZ + capMargin, Number.isFinite(sf.cwc?.copMinZ) ? sf.cwc.copMinZ! : -Infinity);
        const sfZ1 = Math.min(sf.supportMaxZ - capMargin, Number.isFinite(sf.cwc?.copMaxZ) ? sf.cwc.copMaxZ! : Infinity);
        const project = (x: number, z: number): { x: number; z: number } => ({
          x: clamp(x, Math.min(sfX0, sfX1), Math.max(sfX0, sfX1)),
          z: clamp(z, Math.min(sfZ0, sfZ1), Math.max(sfZ0, sfZ1)),
        });
        const footHalfX = Math.max(0.05, sf.supportMaxX - sf.footX, sf.footX - sf.supportMinX);
        const footHalfZ = Math.max(0.03, sf.supportMaxZ - sf.footZ, sf.footZ - sf.supportMinZ);
        if (stopIntent) {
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
      const profile = gait ? swingProfile(uRaw, gait) : null;
      const bump = profile?.lift ?? Math.pow(Math.sin(Math.PI * swingU), 2);
      const pre = envNum('SQC_FAST_LAND_PRE', 0.002);
      swingTargetY = landY + clear * bump - pre * smooth((swingU - 0.75) / 0.25);
      if (uRaw > 1) {
        const push = envNum('SQC_FAST_LAND_PUSH', 0.006);
        swingTargetY = landY - (profile ? mix(pre, push, profile.press) : push);
      }
      const x0 = this.swingStart[0], z0 = this.swingStart[2];
      const reach = profile?.reach ?? smooth(swingU);
      const sx = mix(x0, swingTargetX, reach);
      const sz = mix(z0, swingTargetZ, reach);
      // 摆动期脚朝向从起摆实测 yaw 平滑转到本步目标 yaw；目标 yaw 累计可能超过 ±π，
      // 必须按相对起摆脚的最短有符号差 wrap，否则 180°/360° 处会绕一整圈甩脚。
      const swingYawDelta = Math.atan2(
        Math.sin(yawTargetWorld - anchorSwing.foot.yaw),
        Math.cos(yawTargetWorld - anchorSwing.foot.yaw),
      );
      const pathYaw = anchorSwing.foot.yaw + swingYawDelta * smooth(swingU);
      const path = new SingleLegFootPath(w, this.swing, anchorSwing.joints, {
        x: x0, y: this.swingStart[1], z: z0, yaw: pathYaw,
      }, this.turnSolveHeading(this.swing, pathYaw, worldAngles(pq)[1]));
      // Swing foot must hit its world target from the measured pelvis pose,
      // otherwise a small pelvis tracking offset leaves the foot hovering.
      swingSolution = path.solve(hip, pq, swingTargetY, sx - x0, sz - z0);
      this.lastSwingReachError = swingSolution.reachError;
      // Stance foot stays on its measured anchor during single support.
      stanceSolution = anchorStance.path.solve(
        this.ikPos, this.ikQ, anchorStance.foot.y, stanceFixX, stanceFixZ,
        this.turnSolveHeading(frameStance, anchorStance.foot.yaw, worldAngles(this.ikQ)[1]),
      );
      if (singleHipRollAdd !== 0 || singleHipPitchAdd !== 0) {
        const a = stanceSolution.angles;
        stanceSolution = {
          reachError: stanceSolution.reachError,
          angles: [
            [a[0]![0]! + singleHipRollAdd, a[0]![1]!, a[0]![2]! + singleHipPitchAdd],
            a[1]!, a[2]!,
          ],
        };
      }
      // 查表步自行确认连续触地。其余步态沿用各自的通用触地门和锚点捕获方式。
      const footRot = b.bodies[b.indexByKey.get('foot_' + frameSwing)!]!.rotation();
      const actualFootYaw = worldAngles(footRot)[1];
      if (this.cycle && gait) {
        beginTransfer = this.cycle.touchdown(wf, actualFootYaw, this.groundY, this.t, dt);
      } else {
        const { touchBase } = evaluateTouchdownGate({
          kind: this.currentPlanKind as StepKind,
          isTurnPlan: this.turnMode, alignMode: this.alignMode, alignLandingStep: this.alignLandingStep, swingU,
          footX: wf.footX, footZ: wf.footZ, footY: wf.footY, groundY: this.groundY,
          targetX: swingTargetX, targetZ: swingTargetZ,
          footTilt: wf.footTilt, slipSpeed: wf.slipSpeed, contact: wf.contact, gripState: wf.gripState,
          actualFootYaw, targetFootYaw: yawTargetWorld,
        });
        let settled = true;
        if (this.turnMode && this.currentPlanKind === 'turn') {
          this.turnTouchSettleT = touchBase ? this.turnTouchSettleT + dt : 0;
          settled = this.turnTouchSettleT >= Math.max(0, envNum('SQC_FAST_TURN_TOUCH_SETTLE_T', 0.08));
        }
        if (touchBase && settled) {
          pendingAnchor = this.footAnchor(frameSwing, wf, footRot, this.t);
          // 脚尖或脚跟先落地时踝高偏大，锚点仍按平贴时的站高固定。
          pendingAnchor.foot.y = this.groundY;
          beginTransfer = true;
          this.turnTouchSettleT = 0;
        }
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
            loading?.reserve,
          )
        : anchorStance.path.solve(
            this.ikPos, this.ikQ, anchorStance.foot.y, stanceFixX, stanceFixZ,
            this.turnSolveHeading(frameStance, anchorStance.foot.yaw, worldAngles(this.ikQ)[1]),
          );
      if (doubleYawHipAdd !== 0 || doubleYawAnkleAdd !== 0) {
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
      if (doubleHipRollAdd !== 0 || doubleHipPitchAdd !== 0) {
        const a = stanceSolution.angles;
        stanceSolution = {
          reachError: stanceSolution.reachError,
          angles: [
            [a[0]![0]! + doubleHipRollAdd, a[0]![1]!, a[0]![2]! + doubleHipPitchAdd],
            a[1]!,
            a[2]!,
          ],
        };
      }
      swingSolution = null;
    }

    // 停止/急停阶段：摆动期与双支撑期都允许用 CoP 制动（落点已由捕获点规划）。
    // 原地转向周期由时间线参考闭环（包括最后一步的 swing/load），不再被制动式覆盖。
    if (stopIntent && this.mode === 'swing' && !turnCycleCop) {
      const bk = envNum('SQC_FAST_FINAL_BRAKE_K', 2.4);
      pX = comX + (h / G) * clamp(bk * comVX, -1.4, 1.4);
      pZ = comZ + (h / G) * clamp(bk * comVZ, -1.4, 1.4);
    }
    if (this.stopRequested && (this.mode === 'double' || this.mode === 'transfer') && !turnCycleCop) {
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
    const stage2 = this.stage2Enabled && (this.mode === 'double' || this.mode === 'hold')
      ? computeWalkStage2({
          w, st, phase: `double.${this.doublePhase ?? 'correct'}`,
          stanceSide: frameStance, swingSide: frameSwing, stance: sf, swing: wf,
          xRef: this.mode === 'hold' && this.turnMode ? feetMidX : turnRef ? turnRef.pos.x : sf.footX - envNum('SQC_FAST_DOUBLE_TARGET_BACK', 0.015),
          zRef: this.mode === 'hold' && this.turnMode ? feetMidZ : turnRef ? turnRef.pos.z : 0.5 * (sf.footZ + wf.footZ),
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
    let turnComYawGate = 1;
    if (this.turnMode && turnRef && this.mode === 'swing' && this.turnGeom?.opt.mode === 'in-place') {
      const sfNow = st.feet[frameStance === 'l' ? 0 : 1]!;
      const pred = predictCom({
        com: { x: comX, z: comZ, vx: comVX, vz: comVZ }, comY: st.comY,
        horizon: Math.max(0.05, envNum('SQC_FAST_TURN_COM_PRED_H', 0.35)),
        cop: { x: sfNow.footX, z: sfNow.footZ },
      });
      const wx = pred.predicted.x + pred.predicted.vx / pred.omega;
      const wz = pred.predicted.z + pred.predicted.vz / pred.omega;
      const c = sfNow.cwc;
      const minX = Number.isFinite(c?.copMinX) ? c!.copMinX! : sfNow.supportMinX;
      const maxX = Number.isFinite(c?.copMaxX) ? c!.copMaxX! : sfNow.supportMaxX;
      const minZ = Number.isFinite(c?.copMinZ) ? c!.copMinZ! : sfNow.supportMinZ;
      const maxZ = Number.isFinite(c?.copMaxZ) ? c!.copMaxZ! : sfNow.supportMaxZ;
      const m = Math.min(wx - minX, maxX - wx, wz - minZ, maxZ - wz);
      const half = Math.max(0.01, Math.min(0.5 * (maxX - minX), 0.5 * (maxZ - minZ)));
      const frac = m / half;
      const f0 = Math.max(0, envNum('SQC_FAST_TURN_COM_MARGIN_FRAC', 0.08));
      turnComYawGate = frac >= f0 ? 1 : clamp(frac / Math.max(1e-3, f0), 0.5, 1);
    }
    const momentum = this.alignMode ? null : this.momentumCtl.step({
      dt,
      mode: this.mode,
      stance: frameStance, swing: frameSwing,
      swingU: this.mode === 'swing' ? swingU : 0,
      cycleArms: w.heldLoad || w.combatArmsActive ? undefined : gait?.arms,
      vRef: vp.v, aRef: vp.a,
      comZ, comVZ, latZ: latRef.z, latVz: latRef.vz, latAz: latRef.az,
      momentum: st.momentum, capability: st.capability, weight,
      ...(w.combatArmsActive ? { armFree: { l: false, r: false } } : st.whole ? {
        armFree: { l: this.armRoles.l === 'free', r: this.armRoles.r === 'free' },
      } : {}),
      stopRequested: stopIntent,
      pelvisYaw: pelvisAngles[1],
      pelvisYawRef: this.turnMode && turnRef
        ? (turnComYawGate < 1 ? pelvisAngles[1] + wrapPi(turnRef.qYaw - pelvisAngles[1]) * turnComYawGate : turnRef.qYaw)
        : (this.turnMode ? pelvisAngles[1] : this.pelvisYaw0),
      pelvisOmegaY: omega.y,
      pelvisOmegaRef: this.turnMode && turnRef ? turnRef.psiD * turnComYawGate : undefined,
      pelvisAlphaRef: this.turnMode && turnRef ? turnRef.psiDD * turnComYawGate : undefined,
      turnYaw: this.turnMode,
      yawGains: gait?.yawGains,
      yawMomentCap: turnYawMomentCap !== undefined ? turnYawMomentCap * turnComYawGate : undefined,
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
        comGate: +turnComYawGate.toFixed(2),
        headZ: +Math.abs(pelvisAngles[1]).toFixed(3),
      };
    }
    if (momentum) {
      pX += momentum.copAngularX;
      pZ += momentum.copAngularZ;
    }
    if (this.turnMode && this.turnCycleCtl.feedback.saturated) {
      pX += this.turnCycleCtl.feedback.copBiasX;
      pZ += this.turnCycleCtl.feedback.copBiasZ;
    }
    // 本步的双支撑反馈一直有效到实际接住重量。宽站起步和后续闭步共用压力分配。
    const loadingFoot = this.mode === 'prep' || this.mode === 'double';
    const transfer = gait && loadingFoot && !this.stopRequested
      ? transferDrive(st, sf, wf.fz, this.modeT - (this.mode === 'prep' ? this.prepEnd
        : this.turnLoadCycle?.loadTime ?? gait.loadTime) - gait.transfer.extraTime, gait) : null;
    if (transfer) {
      pX += transfer.x;
      pZ += transfer.z;
    }
    const basePX = pX, basePZ = pZ;
    // Allocate total CoP over actual contacts through their real support polygon.
    const envPoly = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const polyOn = this.turnMode || String(envPoly.SQC_FAST_POLY ?? '0') === '1';
    // 原地转向周期：CoP 可行域 = 实际接触多边形 ∩ Stage0 公共 CWC（含随 tilt/grip 收缩的安全边距），
    // 与时间线可行性规划同口径；不再对旋转后的脚 AABB 再叠 double 3.5cm 内缩
    //（那会把窄轴方向的 CoP 权限压到 2cm 左右，load 推不动重心）。
    const turnCycleCwc = this.turnMode && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc')
      && (this.mode === 'swing' || this.mode === 'double' || (this.mode === 'prep' && !!this.turnLoadCycle))
      && envNum('SQC_FAST_TURN_CYCLE_CWC_POLY', 1) !== 0;
    const cwcPolyOf = (f: Stage0FootState): P2[] | null => {
      const c = f.cwc;
      if (!c || !Number.isFinite(c.copMinX) || !Number.isFinite(c.copMaxX) || !Number.isFinite(c.copMinZ) || !Number.isFinite(c.copMaxZ)) return null;
      if (!(c.copMaxX! > c.copMinX! && c.copMaxZ! > c.copMinZ!)) return null;
      return [
        { x: c.copMinX!, z: c.copMinZ! }, { x: c.copMaxX!, z: c.copMinZ! },
        { x: c.copMaxX!, z: c.copMaxZ! }, { x: c.copMinX!, z: c.copMaxZ! },
      ];
    };
    const clipHalfPlane = (pts: P2[], axis: 'x' | 'z', bound: number, keepGreater: boolean): P2[] => {
      const res: P2[] = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
        const va = (axis === 'x' ? a.x : a.z) - bound;
        const vb = (axis === 'x' ? b.x : b.z) - bound;
        const ina = keepGreater ? va >= 0 : va <= 0;
        const inb = keepGreater ? vb >= 0 : vb <= 0;
        if (ina) res.push(a);
        if (ina !== inb) {
          const t = va / (va - vb);
          res.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
        }
      }
      return res;
    };
    const turnCoPPolyOf = (f: Stage0FootState): P2[] | null => {
      const c = f.cwc;
      if (!c || !Number.isFinite(c.copMinX) || !Number.isFinite(c.copMaxX) || !Number.isFinite(c.copMinZ) || !Number.isFinite(c.copMaxZ)) return null;
      if (!(c.copMaxX! > c.copMinX! && c.copMaxZ! > c.copMinZ!)) return null;
      const hull = Array.isArray(f.supportPolygon) && f.supportPolygon.length >= 3
        ? f.supportPolygon.map((q) => ({ x: q.x, z: q.z }))
        : null;
      if (!hull) return null;
      let poly = hull;
      poly = clipHalfPlane(poly, 'x', c.copMinX!, true);
      poly = clipHalfPlane(poly, 'x', c.copMaxX!, false);
      poly = clipHalfPlane(poly, 'z', c.copMinZ!, true);
      poly = clipHalfPlane(poly, 'z', c.copMaxZ!, false);
      return poly.length >= 3 ? poly : null;
    };
    const contacts: Array<{ side: SingleLegSide; f: Stage0FootState; joints: LegIndices; poly: P2[] }> = [];
    const forceBothDouble = this.turnMode && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc') && this.mode === 'double';
    for (const s of [frameStance, frameSwing] as const) {
      if (this.turnMode && this.mode === 'swing' && s === frameSwing) continue;
      const f = st.feet[s === 'l' ? 0 : 1]!;
      if (!f.contact && (!forceBothDouble || (turnCycleCwc && !st.whole))) continue;
      let poly: P2[] = [];
      const cwcTurn = turnCycleCwc ? (turnCoPPolyOf(f) ?? cwcPolyOf(f)) : null;
      if (cwcTurn) {
        poly = cwcTurn;
      } else if (polyOn && Array.isArray(f.supportPolygon) && f.supportPolygon.length > 0) {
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
    const usePoly = polyOn && contacts.length === 1 && this.mode !== 'prep' && !turnCycleCwc;
    if (!usePoly && !turnCycleCwc) {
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
          // 触地即分配部分载荷，避免新脚在压力中心转移前再度离地。
          share2Max = this.stopRequested ? 0.85 : gait ? 1 - (loading?.minShare ?? gait.landingShare) : 0.98;
        } else if (this.mode === 'hold') {
          const m = envNum('SQC_FAST_HOLD_MIN_SHARE', 0.15);
          share2Min = m; share2Max = 1 - m;
        } else if (this.mode === 'prep') {
          // 弧线移重末期允许旧脚卸载。原地转向仍需双脚共同提供扭矩。
          const minShare = envNum('SQC_FAST_PREP_MIN_SHARE', 0.22)
            * (this.turnInput?.mode === 'arc' ? 1 - smooth(clamp(this.modeT / this.prepEnd, 0, 1)) : 1);
          share2Min = minShare; share2Max = 1 - minShare;
        }
        if (transfer) share2Max = Math.min(share2Max, 1 - transfer.minShare);
        const alloc = allocateTwoFootCop({
          target: { x: tx, z: tz }, poly1: c1.poly, poly2: c2.poly,
          centers: this.cycle && (this.mode === 'hold' || (this.mode === 'double' && this.stopRequested)
            || (this.mode === 'prep' && this.turnLoadCycle))
            ? [{ x: c1.f.footX, z: c1.f.footZ }, { x: c2.f.footX, z: c2.f.footZ }] : undefined,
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
        transfer,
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
      contactYaw = this.lastMomentum?.groundYawMoment ?? 0;
    } else {
      const yawPd = yawKp * (pelvisAngles[1] - this.pelvisYaw0) + yawKd * omega.y;
      contactYaw = clamp(yawPd + (this.lastMomentum?.groundYawMoment ?? 0), -60, 60);
    }
    const stage1On = envNum('SQC_FAST_WALK_STAGE1', 1) !== 0;
    if (stage1On) {
      // 换重中途收到停步时，旧脚可能已卸载。先由新脚维持水平支撑，待旧脚重新接触再按双脚回中。
      const activeSupport = this.mode === 'prep' && this.turnInput?.cycles?.preload && !this.stopRequested
        || this.mode === 'swing' && !this.stopRequested
        || this.mode === 'double' && (!this.stopRequested || !wf.contact);
      // 收脚时本步已闭合，仍用上一步的停步参数。双脚按同一总压力中心回中，
      // 由实际偏移和速度决定方向和制动，防止只剩竖直分力后停在偏载平衡点。
      const hold = this.mode === 'hold' && sf.contact && wf.contact ? this.cycle?.startStop : undefined;
      const driveGain = hold ? hold.holdGain * smooth(clamp(this.modeT / hold.holdRamp, 0, 1))
        : (gait?.supportGain ?? 0) * (activeSupport ? 1 : transfer?.gain ?? 0);
      const drive = driveGain > 0 ? { gain: driveGain, cop: totalCop } : undefined;
      const targets = wrenches.filter((q) => q.share > 1e-5).map((q) => {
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
          // 查表连续步由 Stage1 按本拍法向力求两轴水平分量。其余模式沿用原来的力指令。
          fx: drive ? undefined : q.share * reactionX,
          fzLat: drive ? undefined : q.share * reactionZ * fyScale,
          contactYaw: q.share * contactYaw,
          ankleGain,
        };
      });
      const s1 = solveWalkStage1({ w, st, targets, drive, yawAware: this.turnMode });
      for (let i = 0; i < this.ff.length; i++) this.ff[i]! += s1.tau[i]!;
      for (const q of wrenches) {
        if (q.share <= 1e-5) continue;
        this.ff[q.joints[0][0]] = this.ff[q.joints[0][0]]! + q.share * hipRollFF;
        this.ff[q.joints[0][2]] = this.ff[q.joints[0][2]]! + q.share * hipPitchFF;
      }
      // 命令层饱和闭环：残差 = 期望总 CoP(pX,pZ) − 支撑层实际可达总 CoP（按 fz 加权的裁剪 CoP）。
      // Stage1 内部 residual 只比较“已分配给单脚后的目标”，看不到分配器把 pDes 投影掉的损失。
      {
        let fzSum = 0, aX = 0, aZ = 0;
        for (const pf of s1.perFoot) {
          if (pf.fz <= 1e-6) continue;
          fzSum += pf.fz;
          aX += pf.fz * pf.copClippedX;
          aZ += pf.fz * pf.copClippedZ;
        }
        this.stage1Feedback = fzSum > 1e-6
          ? { copX: pX - aX / fzSum, copZ: pZ - aZ / fzSum, fz: s1.residual.fz }
          : { copX: s1.residual.copX, copZ: s1.residual.copZ, fz: s1.residual.fz };
      }
      (globalThis as { __SQC_WALK_STAGE1?: unknown }).__SQC_WALK_STAGE1 = {
        t: +this.t.toFixed(3), mode: this.mode, completed: this.completedSteps,
        feasible: s1.feasible, reason: s1.reason, margins: s1.margins, perFoot: s1.perFoot, yawFrame: s1.yawFrame,
        residual: s1.residual, maxReachableCop: s1.maxReachableCop,
      };
    } else {
      for (const q of wrenches) {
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
    } else if (this.mode === 'transfer' || this.mode === 'double' || this.mode === 'hold' || inPlaceDouble) {
      const heldRotQ = this.mode === 'hold' ? this.ikQ : inPlaceDouble ? inPlaceDoubleQ : pq;
      const heldHeading = this.turnSolveHeading(frameSwing, anchorSwing.foot.yaw, worldAngles(heldRotQ)[1]);
      const solBase = this.mode === 'hold'
        ? anchorSwing.path.solve(this.ikPos, this.ikQ, anchorSwing.foot.y, 0, 0, heldHeading)
        : inPlaceDouble
          ? anchorSwing.path.solve(inPlaceDoublePos, inPlaceDoubleQ, anchorSwing.foot.y, swingFixX, swingFixZ, heldHeading)
          : anchorSwing.path.solve(hip, pq, anchorSwing.foot.y, swingFixX, swingFixZ, heldHeading);
      const sol = (doubleYawHipAdd !== 0 || doubleYawAnkleAdd !== 0)
        ? {
            reachError: solBase.reachError,
            angles: [
              [solBase.angles[0]![0]!, solBase.angles[0]![1]! + doubleYawHipAdd, solBase.angles[0]![2]!],
              solBase.angles[1]!,
              [solBase.angles[2]![0]!, solBase.angles[2]![1]! + doubleYawAnkleAdd, solBase.angles[2]![2]!],
            ] as [V3, V3, V3],
          }
        : solBase;
      const heldAngles0 = (this.mode === 'double' || this.mode === 'hold') && stage2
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
      const heldAngles = (doubleHipRollAdd !== 0 || doubleHipPitchAdd !== 0)
        ? [
            [heldAngles0[0]![0]! + doubleHipRollAdd, heldAngles0[0]![1]!, heldAngles0[0]![2]! + doubleHipPitchAdd] as V3,
            heldAngles0[1]!, heldAngles0[2]!,
          ] as [V3, V3, V3]
        : heldAngles0;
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
    // 只修正接重中的支撑脚，沿用同一条踝力矩输出。
    if (gait && !this.stopRequested && (this.mode === 'prep' || this.mode === 'double')) {
      const moment = soleMoment(sf, weight, gait.sole);
      if (moment) addWorldMoment(w, this.ff, stanceLegJoints[2], [moment.x, 0, moment.z]);
    }

    // Torso/chest balance, matching the legacy walker's upper-body candidate path.
    const cw = chestWorldOmega;
    const pitchTarget = -2.5 * DEG;
    if (!this.upperRef) this.upperRef = new SingleLegUpperBody(w);
    const upperBody = this.upperRef.balance(w, envNum('SQC_FAST_UPPER_FORWARD', 0.5), 1, pelvisAngles[1], this.turnMode || !!st.whole);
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
      const stopGate = this.stopRequested || this.slipStop;
      // 转向交接用公共 AZR/XCoM 判据（Stage0 CWC 内缩 + 双支撑凸包），不再用固定脚倾角/固定 COM 误差：
      // COM 与 XCoM 都落在双脚 AZR 内，说明重心已贴合当前支撑且速度可被支撑吸收。
      const holdAzrPoly = buildAllowableZmpRegion(st.feet, 0);
      const xcomH = xcomPoint({ x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, st.comY);
      const xcomHX = xcomH.x, xcomHZ = xcomH.z;
      const azrComM = holdAzrPoly.length >= 3 ? azrMargin({ x: st.comX, z: st.comZ }, holdAzrPoly) : centerErr <= 0.03 ? 0 : -1;
      const azrXcomM = holdAzrPoly.length >= 3 ? azrMargin({ x: xcomHX, z: xcomHZ }, holdAzrPoly) : 0;
      const turnHold = this.turnMode && !carryStop;
      const centerLimit = this.slipStop ? 0.08
        : turnHold ? envNum('SQC_FAST_TURN_READY_CENTER', 0.03)
          : this.stopRequested ? envNum('SQC_FAST_STOP_READY_CENTER', 0.035) : envNum('SQC_FAST_STAND_READY_CENTER', 0.015);
      const speedLimit = this.slipStop ? 0.45
        : turnHold ? envNum('SQC_FAST_TURN_READY_SPEED', 0.05)
          : this.stopRequested ? envNum('SQC_FAST_STOP_READY_SPEED', 0.04) : envNum('SQC_FAST_STAND_READY_SPEED', 0.06);
      // 转向 hold 交回 Stand 前先把 COM 收到双脚中点附近（不能只判“在 AZR 内”：
      // 重心停在后脚边缘时 Stand 从偏载站姿起步会侧/后漂倒）。
      const centerOk = st.whole
        ? centerErr <= Math.max(0.045, centerLimit) && azrComM >= 0
        : turnHold
          ? centerErr <= centerLimit && azrComM >= 0
          : centerErr <= centerLimit;
      const turnReadyOk = !turnHold
        || (azrXcomM >= 0
          && Math.abs(omega.y) <= envNum('SQC_FAST_TURN_READY_YAW_RATE', 0.15)
          && sf.gripState !== 'lost' && wf.gripState !== 'lost');
      const standUpOk = sf.contact && wf.contact
        && Math.abs(st.comY - this.comY0) <= (stopGate ? 0.30 : envNum('SQC_FAST_STAND_READY_COM_TOL', 0.03))
        && Math.hypot(st.comVX, st.comVZ) <= speedLimit
        && Math.abs(st.comVY) <= (stopGate ? 0.45 : 0.12)
        && Math.abs(pelvisLocalAngles[0]) < (stopGate ? 0.30 : 0.20) && Math.abs(pelvisLocalAngles[2]) < (stopGate ? 0.30 : 0.20)
        && centerOk && turnReadyOk;
      this.holdRiseStableT = standUpOk ? this.holdRiseStableT + dt : 0;
      if (this.turnMode) {
        (globalThis as { __SQC_FAST_TURN_HOLD?: unknown }).__SQC_FAST_TURN_HOLD = {
          t: +this.t.toFixed(3), centerErr: +centerErr.toFixed(3), azrComM: +azrComM.toFixed(3), azrXcomM: +azrXcomM.toFixed(3),
          omegaY: +omega.y.toFixed(3), roll: +pelvisLocalAngles[0]!.toFixed(3), pitch: +pelvisLocalAngles[2]!.toFixed(3),
          comYd: +(st.comY - this.comY0).toFixed(3), speed: +Math.hypot(st.comVX, st.comVZ).toFixed(3),
          contacts: `${sf.contact ? 1 : 0}${wf.contact ? 1 : 0}`, gripL: sf.gripState, gripR: wf.gripState,
          centerOk, turnReadyOk, standUpOk, holdT: +this.holdRiseStableT.toFixed(3),
        };
      }
      const readyT = turnHold ? envNum('SQC_FAST_TURN_READY_T', 0.35) : envNum('SQC_FAST_STAND_READY_T', 0.15);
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
      (globalThis as { __SQC_STAND_HANDOFF_SNAPSHOT?: unknown }).__SQC_STAND_HANDOFF_SNAPSHOT = {
        t: +this.t.toFixed(4), copX: totalCop.x, copZ: totalCop.z,
        comX: st.comX, comZ: st.comZ, comY: st.comY, comVX: st.comVX, comVZ: st.comVZ,
        fzL: st.feet[0].fz / weight, fzR: st.feet[1].fz / weight,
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
      const softTurnTransfer = this.turnMode && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc');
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
        : wf.contact && wf.footTilt < 12 * DEG && shareNew >= confirmShare && (!st.whole || sf.contact);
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
    if (beginTransfer && this.turnMode && !confirmTransfer && (gait || envNum('SQC_FAST_TURN_CONFIRM_NOW', 1) !== 0)) {
      // 转向步落地即确认（换重由随后的双支撑阶段闭环完成，不沿用直行 transfer 载荷门槛）。
      // 查表步已经按表内窗口确认触地。其余转向可用 SQC_FAST_TURN_CONFIRM_NOW=0 实验软门控。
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
      if (this.turnMode && this.turnGeom?.opt.mode === 'in-place') {
        const closure = closeTurnCycle({
          feet: st.feet,
          com: { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ },
          comY: st.comY,
          bodyYaw: pelvisAngles[1],
          stance: old,
          swing: candidate,
        });
        this.turnBoundary = closure.boundary;
        (globalThis as { __SQC_TURN_BOUNDARY?: unknown }).__SQC_TURN_BOUNDARY = {
          t: +this.t.toFixed(3), step: this.completedSteps, closed: closure.closed,
          reasons: closure.handoff.reasons,
          nextStance: closure.boundary?.stance ?? null,
          nextSwing: closure.boundary?.swing ?? null,
          center: closure.boundary?.center ?? null,
          width: closure.boundary?.width ?? null,
        };
      }
      const footRot = b.bodies[b.indexByKey.get('foot_' + candidate)!]!.rotation();
      this.anchors[candidate] = this.footAnchor(candidate, wf, footRot, this.t);
      if (this.turnMode) this.anchors[candidate]!.foot.y = this.groundY;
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
      // 落地后立即从实测双脚和重心重新生成接重相位。
      if (this.turnMode && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc')) this.beginTurnLoadCycle(st, pelvisAngles[1]);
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
      const xcH = xcomPoint({ x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, st.comY);
      const xcXH = xcH.x, xcZH = xcH.z;
      const hx0 = Math.min(fL.supportMinX, fR.supportMinX), hx1 = Math.max(fL.supportMaxX, fR.supportMaxX);
      const hz0 = Math.min(fL.supportMinZ, fR.supportMinZ), hz1 = Math.max(fL.supportMaxZ, fR.supportMaxZ);
      const capturedH = xcXH >= hx0 + 0.004 && xcXH <= hx1 - 0.004 && xcZH >= hz0 + 0.004 && xcZH <= hz1 - 0.004;
      // 原地转向最后一步：先让 load 周期把重心完整交到新支撑脚，再进 hold（否则中途改 hold 目标会破坏周期闭合）。
      const turnLoadDone = !(this.turnMode && (this.turnGeom?.opt.mode === 'in-place' || this.turnGeom?.opt.mode === 'arc'))
        || !this.turnLoadCycle
        || this.modeT >= this.turnLoadCycle.loadTime - Math.max(0.02, envNum('SQC_FAST_TURN_LOAD_SETTLE_T', 0.04));
      if (this.stopRequested && this.mode === 'double' && fL.contact && fR.contact && turnLoadDone
          && Math.abs(st.comVY) <= 0.12 && Math.abs(pelvisAngles[0]) < 0.22 && Math.abs(pelvisAngles[2]) < 0.22) {
        if (this.cycle?.row) {
          if (this.cycle.stop(this.cycleBoundary(st, pelvisAngles[1]), this.pelvisYaw0, this.t)) this.enterHold();
        } else if (Math.hypot(st.comVX, st.comVZ) <= envNum('SQC_FAST_STOP_SPEED', 0.28)
            && (this.cycle ? azrMargin(xcH, buildAllowableZmpRegion(st.feet)) >= 0.004 : capturedH)) {
          this.enterHold();
        }
      }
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
    const weight = extra?.weight ?? wholeWeight(this.w, st);
    const state = {
      phase: this.standHandoffReady ? 'done' : this.phase, active: !this.standHandoffReady, stanceSide: frameStance, swingSide: frameSwing,
      phaseT: this.phaseT, shiftU: 0, liftU: this.mode === 'swing' ? extra?.swingU ?? 0 : 0,
      support: out?.support ?? 'both', legal: true, issues: [],
      result: this.standHandoffReady ? (this.cycleError ?? 'standing') : this.mode === 'hold' ? 'held-step' : null,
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
      stepMode: this.cycle?.closedCount === 0 ? 'first' : 'repeat', completedSteps: this.completedSteps,
      closedCycles: this.cycle?.closedCount, lastCycle: this.cycle?.last ?? undefined, pendingSupport: null,
      slipStop: this.slipStop, slipStopReason: this.slipStopReason || undefined,
      frontFootSide: this.frontFootSide, stepWidth: this.cycle?.row?.width ?? this.lanes.l - this.lanes.r,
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
      const predM = predictCom({ com: { x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, comY: st.comY });
      const omegaM = predM.omega;
      const xcomX = predM.xcom.x;
      const xcomZ = predM.xcom.z;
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
