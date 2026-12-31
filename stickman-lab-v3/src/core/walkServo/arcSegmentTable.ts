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
  /** 弧线换重允许的 COM 残余速度。 */
  handoffSpeed: number;
  targetSpeed: number;
  forwardSpeed: number;
  radius: number;
  /** 预览用的实测净步距。 */
  stepLength: number;
  /** 单次手动输入的弧段上限。 */
  maxSegments: number;
  width: number;
  toeOut: number;
  leadScale: number;
  leadGain: number;
  minLead: number;
  maxLead: number;
  swingShift: number;
  clearance: number;
  yawCorrection: number;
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
    /** 打滑累计到 slipTime 后按余量纠偏。达到 persistentSlip 后再用 slipTime 逐渐提前介入。 */
    slipTime: number; persistentSlip: number;
    /** 支撑余量渐变区间（m）和贴地增益上限。 */
    marginRamp: number; maxGain: number;
  }>;
  /** 探针验收通过才置 true。 */
  stable: boolean;
}

export const ARC_SEGMENT_TABLE: readonly ArcSegmentTuning[] = Object.freeze([
  Object.freeze({
    absDelta: 0.25,
    prepTime: 1.4,
    prepMin: 1.4,
    swingTime: 0.66,
    ds: 0.15,
    loadTime: 0.5,
    maxLoadTime: 1.85,
    handoffSpeed: 0.18,
    targetSpeed: 0.2,
    forwardSpeed: 0.24,
    radius: 0.85,
    stepLength: 0.117,
    maxSegments: 6,
    width: 0.235,
    toeOut: 25 * Math.PI / 180,
    leadScale: 0.61,
    leadGain: 1,
    minLead: 0.03,
    maxLead: 0.16,
    swingShift: 0.07,
    clearance: 0.055,
    yawCorrection: 0.15,
    prepMargin: 0.008,
    prepShare: 0.5,
    prepSpeed: 0.09,
    prepHold: 0.05,
    prepTimeout: 4,
    singleHipGain: 1.5,
    loadHipGain: 2,
    loadHipDamping: 0.25,
    hipLimit: 0.09,
    captureMargin: 0.022,
    loadScale: 1.25,
    handoffMargin: 0,
    handoffShare: 0.52,
    handoffTime: 0.025,
    minDoubleTime: 0.06,
    maxBodyTilt: 0.35,
    maxFootTilt: 0.35,
    stopMargin: 0.004,
    stopSpeed: 0.28,
    touch: Object.freeze({
      xErrMax: 0.06, zErrMax: 0.08, heightMax: 0.012, minU: 0.80, tiltDeg: 18,
      slipMax: 0.08, yawMax: 0.22, requireYaw: true, allowNoContact: false, hold: 0.08,
    }),
    sole: Object.freeze({
      load: 0.25, loadRamp: 0.55, tilt: 0.07, ramp: 0.06, kp: 380, kd: 2, limit: 55,
      slipTime: 0.04, persistentSlip: 0.12, marginRamp: 0.012, maxGain: 2.5,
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
  const left = half * (1 + Math.cos(stepYaw)) + r * (1 - Math.cos(stepYaw));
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
