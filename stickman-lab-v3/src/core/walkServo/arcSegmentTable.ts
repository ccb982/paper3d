import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { WalkTurnOptions } from './turnPlanner';
import type { TouchGateSpec } from './stepGate';

// 只标定单步。左右镜像行由同一个基准生成，查不到的转角不能擅自替换。
export interface ArcSegmentTuning {
  /** 单步弧段转角（rad，正=右转/顺时针，负=左转/逆时针），查表用绝对值。 */
  absDelta: number;
  /** 进出双支撑、摆动时长，单位为仿真秒。 */
  prepTime: number;
  prepMin: number;
  swingTime: number;
  ds: number;
  /** 换重轨迹最短时间，实际交接仍需通过承重门。 */
  loadTime: number;
  /** 换重参考的上限。只限制参考，不超时放行。 */
  maxLoadTime: number;
  /** 连续步接重时，从新脚心朝两脚中点内收的比例，分身体前向和侧向。 */
  loadInset: Readonly<{ forward: number; lateral: number; wideFirst: number; wideWidth: number }>;
  /** 换重末段用实测支撑余量控制送重。压力中心修正量以米为单位。 */
  transfer: Readonly<{ ramp: number; reserve: number; maxCop: number; extraTime: number }>;
  /** 两脚接触时，给新落地脚预留的最小目标载荷份额。 */
  landingShare: number;
  /** 错步重启的内收上限（m）。手中负载额外预留制动行程，只作用于首步准备。 */
  startStop: Readonly<{
    loadScale: number; minStopTime: number; maxLoadTime: number; holdKp: number;
    /** 闭步后双脚主动回中的水平力增益和渐入时间（秒）。 */
    holdGain: number; holdRamp: number;
    restartMax: number; carryRestartMax: number; carryRestartInset: number;
    /** 持物错步重启时，按外推重心对本拍参考的偏差调整压力中心。 */
    carryRestartGain: number;
  }>;
  /** 错步重启的准备和第一步接重，从承重脚向双脚中点内收的比例。 */
  restartInset: number;
  /** 短时摆腿的髋、膝角度跟踪和阻尼倍率。 */
  swingGains: Readonly<{ kp: number; kd: number }>;
  /** 抬脚提前、水平前伸延后、支撑起落各占摆动的比例，迟触地时的下压时间（s）。 */
  swingProfile: Readonly<{ liftLead: number; reachLag: number; driveRamp: number; pressTime: number }>;
  /** 接重时新支撑腿保留的屈膝行程（m）和新脚追加的最小承重份额，共用一段时间（s）。 */
  loadResponse: Readonly<{ reserve: number; preload: number; time: number }>;
  /** 空手摆臂的交接余量、幅度倍率与肩目标响应时间（s）。 */
  arms: Readonly<{ carry: number; gain: number; response: number }>;
  /** Stage1 水平支撑增益。1 表示沿总压力中心到重心的连线施力。 */
  supportGain: number;
  /** 带速交接的重心水平速度上限。 */
  handoffSpeed: number;
  targetSpeed: number;
  forwardSpeed: number;
  radius: number;
  /** 预览用的实测净步距。 */
  stepLength: number;
  /** 单次手动输入的弧段上限。 */
  maxSegments: number;
  width: number;
  /** 转弯内侧允许的最大收窄量，避免两脚逐步靠拢。 */
  maxNarrowing: number;
  toeOut: number;
  leadScale: number;
  leadGain: number;
  minLead: number;
  maxLead: number;
  swingShift: number;
  clearance: number;
  yawCorrection: number;
  yawGains: Readonly<{ kp: number; kd: number }>;
  prepMargin: number;
  prepShare: number;
  prepSpeed: number;
  prepHold: number;
  prepTimeout: number;
  singleHipGain: number;
  loadHipGain: number;
  loadHipDamping: number;
  hipLimit: number;
  captureMargin: number;
  loadScale: number;
  handoffMargin: number;
  handoffShare: number;
  handoffTime: number;
  /** 接重与停步边界。时间 s，角度 rad，速度 m/s，余量 m。 */
  minDoubleTime: number;
  maxBodyTilt: number;
  maxFootTilt: number;
  stopMargin: number;
  stopSpeed: number;
  /** 本步落脚的容差与持续确认时间。必须实触地。 */
  touch: Readonly<TouchGateSpec & { hold: number }>;
  /** 换重时，承重脚踝的平贴反馈。角度 rad，力矩 N·m。 */
  sole: Readonly<{
    load: number; loadRamp: number; tilt: number; ramp: number; kp: number; kd: number; limit: number;
  }>;
  /** 探针验收通过才置 true。 */
  stable: boolean;
}

export const ARC_SEGMENT_TABLE: readonly ArcSegmentTuning[] = Object.freeze([
  Object.freeze({
    absDelta: 0.25,
    prepTime: 1.4,
    prepMin: 1.4,
    swingTime: 0.32,
    ds: 0.15,
    loadTime: 0.20,
    maxLoadTime: 0.32,
    loadInset: Object.freeze({ forward: 0, lateral: 0.41, wideFirst: 0.25, wideWidth: 0.24 }),
    transfer: Object.freeze({ ramp: 0.46, reserve: 0.02, maxCop: 0.048, extraTime: 0.16 }),
    landingShare: 0.16,
    startStop: Object.freeze({
      loadScale: 1.25, minStopTime: 0.5, maxLoadTime: 1.85, holdKp: 28, holdGain: 1, holdRamp: 0.23,
      restartMax: 0.025, carryRestartMax: 0.033, carryRestartInset: 0.34, carryRestartGain: 3.2,
    }),
    restartInset: 0.25,
    swingGains: Object.freeze({ kp: 2, kd: 2.25 }),
    swingProfile: Object.freeze({ liftLead: 0.4, reachLag: 0.15, driveRamp: 0.08, pressTime: 0.04 }),
    loadResponse: Object.freeze({ reserve: 0.008, preload: 0.18, time: 0.28 }),
    arms: Object.freeze({ carry: 0.35, gain: 1.55, response: 0.06 }),
    supportGain: 1,
    handoffSpeed: 0.66,
    targetSpeed: 0.2,
    forwardSpeed: 0.24,
    radius: 0.85,
    stepLength: 0.102,
    maxSegments: 6,
    width: 0.21,
    maxNarrowing: 0.014,
    toeOut: 0.21,
    leadScale: 0.52,
    leadGain: 0.32,
    minLead: 0.03,
    maxLead: 0.122,
    swingShift: 0.60,
    clearance: 0.045,
    yawCorrection: 0.16,
    yawGains: Object.freeze({ kp: 120, kd: 14 }),
    prepMargin: 0.008,
    prepShare: 0.5,
    prepSpeed: 0.09,
    prepHold: 0.05,
    prepTimeout: 4,
    singleHipGain: 0.7,
    loadHipGain: 2,
    loadHipDamping: 0.25,
    hipLimit: 0.09,
    captureMargin: 0.016,
    loadScale: 0.55,
    handoffMargin: 0,
    handoffShare: 0.52,
    handoffTime: 0.012,
    minDoubleTime: 0.06,
    maxBodyTilt: 0.35,
    maxFootTilt: 0.35,
    stopMargin: 0.004,
    stopSpeed: 0.28,
    touch: Object.freeze({
      xErrMax: 0.08, zErrMax: 0.08, radialErrMax: 0.08, heightMax: 0.012, minU: 0.80, tiltDeg: 18,
      slipMax: 0.17, yawMax: 0.22, requireYaw: true, allowNoContact: false, hold: 0.018,
    }),
    sole: Object.freeze({
      load: 0.25, loadRamp: 0.55, tilt: 0.07, ramp: 0.06, kp: 380, kd: 2, limit: 55,
    }),
    stable: true,
  }),
]);

export function lookupArcSegment(delta: number): ArcSegmentTuning | null {
  if (!Number.isFinite(delta)) return null;
  const a = Math.abs(delta);
  let best: ArcSegmentTuning | null = null;
  for (const row of ARC_SEGMENT_TABLE) {
    if (!row.stable) continue;
    if (Math.abs(row.absDelta - a) > 1e-6) continue;
    if (!best || row.absDelta < best.absDelta) best = row;
  }
  return best;
}

export interface WalkCycleInput {
  /** null 表示持续输入，直到收到停步。有限步数只用于终止命令。 */
  readonly count: number | null;
  readonly readYaw: (index: number) => number;
  /** 接有余势的动作时，按实测双支撑状态规划首步换重，并从准备期启用水平支撑。 */
  readonly preload?: boolean;
  /** 真实换重闭合后才调用。返回 false 时收稳双脚，不再读下一步。 */
  readonly onHandoff?: (closedCount: number) => boolean;
}

export function cycleWalk(input: WalkCycleInput, row: ArcSegmentTuning): WalkTurnOptions {
  if (!row.stable || (input.count !== null && (!Number.isSafeInteger(input.count) || input.count < 1))) {
    throw new RangeError('无效的步态输入');
  }
  return {
    mode: 'arc', headingDelta: 0, cycles: input, maxStepYaw: row.absDelta,
    radius: row.radius, forwardSpeed: row.forwardSpeed,
  };
}

export interface WalkCycleRow extends Readonly<ArcSegmentTuning> {
  readonly stance: SingleLegSide;
  readonly stepYaw: number;
  /** 相对实测支撑脚，以本周期末身体朝向为坐标轴，左为正。 */
  readonly foot: Readonly<{ forward: number; left: number; yaw: number }>;
}

function expandRow(row: ArcSegmentTuning, stance: SingleLegSide, stepYaw: number): WalkCycleRow {
  const side = stance === 'r' ? 1 : -1;
  const half = side * row.width / 2;
  const r = Math.sign(stepYaw) * row.radius;
  const forward = stepYaw === 0 ? row.radius * row.absDelta : (r - half) * Math.sin(stepYaw);
  const arcLeft = half * (1 + Math.cos(stepYaw)) + r * (1 - Math.cos(stepYaw));
  const left = side * Math.max(row.width - row.maxNarrowing, side * arcLeft);
  const foot = Object.freeze({ forward: forward * row.leadScale, left, yaw: -side * row.toeOut });
  return Object.freeze({ ...row, stance, stepYaw, foot });
}

export const WALK_CYCLE_TABLE: readonly WalkCycleRow[] = Object.freeze(ARC_SEGMENT_TABLE.flatMap(row =>
  (['l', 'r'] as const).flatMap(side => [-row.absDelta, 0, row.absDelta].map(d => expandRow(row, side, d)))));

export function lookupWalkCycle(stance: SingleLegSide, stepYaw: number, speed: number, radius: number): WalkCycleRow | null {
  return WALK_CYCLE_TABLE.find(row => row.stable && row.stance === stance
    && Math.abs(row.stepYaw - stepYaw) < 1e-6 && Math.abs(row.forwardSpeed - speed) < 1e-6
    && Math.abs(row.radius - radius) < 1e-6) ?? null;
}
