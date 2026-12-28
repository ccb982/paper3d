/**
 * 行走命令层 · 转向周期闭合边界（Cycle Closure）
 *
 * 一个周期必须从实测双支撑边界开始、并回到可重新开始的实测双支撑边界：
 *   boundary(C0) --plan/execute--> boundary(C1) --plan/execute--> boundary(C2) ...
 *
 * 闭合条件不是“累计步数/初始槽位/锚点”，而是 Stage0 公共事实：
 *   双脚 contact + loaded、无 grip lost；COM 与 XCoM 在双脚公共 AZR；
 *   COM/XCoM 在下一周期支撑脚（当前摆动脚）的 CWC/支撑范围内；
 *   下一周期的 stance/swing/中心/宽度/朝向全部从实测双脚重建，周期内状态清零。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { evaluateTurnCycleHandoff, type TurnCycleHandoffResult } from './turnCycleHandoff';
import { predictCom } from './predictCom';

export interface TurnCycleBoundary {
  /** 下一周期开始时的支撑脚/摆动脚（角色已互换）。 */
  stance: SingleLegSide;
  swing: SingleLegSide;
  /** 实测双脚重建的中心/宽度（不继承旧 center0/槽位）。 */
  center: { x: number; z: number };
  width: number;
  /** 下一周期开始时身体/路径朝向（world yaw，rad）。 */
  bodyYaw: number;
  com: { x: number; z: number; vx: number; vz: number };
  comY: number;
  /** 当前 XCoM（capture point）。 */
  xcom: { x: number; z: number };
  /** 实测双脚快照（只读；下一周期 planner 直接消费）。 */
  feet: readonly [Stage0FootState, Stage0FootState];
}

export interface TurnCycleClosureInput {
  feet: readonly [Stage0FootState, Stage0FootState];
  com: { x: number; z: number; vx?: number; vz?: number };
  comY: number;
  bodyYaw: number;
  /** 当前周期结束前的角色（handoff 会互换）。 */
  stance: SingleLegSide;
  swing: SingleLegSide;
  direction: 1 | -1;
  nextStepYaw: number;
  /** 最终停止周期：闭合在双脚 AZR，不要求 COM 进入下一支撑脚 CWC。 */
  finalStop?: boolean;
  /** 中间周期闭合时 COM 速度上限（m/s，缺省 0.18）。 */
  speedTol?: number;
  /** 中间周期闭合时 yaw 角速度上限（rad/s，缺省 0.35）。 */
  yawRateTol?: number;
  yawRate?: number;
  /** 新支撑脚 CWC/支撑范围安全内缩（m，缺省 0.015）。 */
  captureMargin?: number;
}

export interface TurnCycleClosureResult {
  closed: boolean;
  handoff: TurnCycleHandoffResult;
  /** 闭合时可直接用于下一周期的完整边界；未闭合时为 null。 */
  boundary: TurnCycleBoundary | null;
}
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 只从当前 Stage0 实测事实构造周期起点边界（不含任何旧周期状态）。 */
export function makeTurnCycleBoundary(inp: {
  feet: readonly [Stage0FootState, Stage0FootState];
  com: { x: number; z: number; vx?: number; vz?: number };
  comY: number;
  bodyYaw: number;
  stance: SingleLegSide;
  swing: SingleLegSide;
}): TurnCycleBoundary {
  const [fl, fr] = inp.feet;
  const center = { x: 0.5 * (fl.footX + fr.footX), z: 0.5 * (fl.footZ + fr.footZ) };
  const width = Math.hypot(fl.footX - fr.footX, fl.footZ - fr.footZ);
  const com = { x: inp.com.x, z: inp.com.z, vx: inp.com.vx ?? 0, vz: inp.com.vz ?? 0 };
  return {
    stance: inp.stance,
    swing: inp.swing,
    center,
    width,
    bodyYaw: inp.bodyYaw,
    com,
    comY: inp.comY,
    xcom: predictCom({ com, comY: inp.comY }).xcom,
    feet: inp.feet,
  };
}

/** 判断本周期是否闭合；闭合时输出只含实测事实的下一周期边界。 */
export function closeTurnCycle(inp: TurnCycleClosureInput): TurnCycleClosureResult {
  const handoff = evaluateTurnCycleHandoff({
    feet: inp.feet,
    com: inp.com,
    comY: inp.comY,
    stance: inp.stance,
    swing: inp.swing,
    direction: inp.direction,
    nextStepYaw: inp.nextStepYaw,
    margin: Math.max(0, inp.captureMargin ?? 0.012),
  });
  const speed = Math.hypot(inp.com.vx ?? 0, inp.com.vz ?? 0);
  const speedTol = Math.max(0, inp.speedTol ?? 0.18);
  const yawRateTol = Math.max(0, inp.yawRateTol ?? 0.35);
  if (inp.finalStop) {
    // 最终停止周期：闭合在“双支撑静态可保持”边界（公共 AZR），不要求进入单脚 CWC。
    const baseReasons = handoff.reasons.filter((r) => !r.includes('next-stance'));
    const bothLoaded = inp.feet[0].contact && inp.feet[1].contact
      && inp.feet[0].state === 'loaded' && inp.feet[1].state === 'loaded'
      && inp.feet[0].gripLevel !== 'lost' && inp.feet[1].gripLevel !== 'lost';
    const closedFinal = bothLoaded && baseReasons.length === 0 && handoff.azrMargin >= 0 && handoff.xcomAzrMargin >= 0
      && speed <= Math.max(speedTol, 0.28) && Math.abs(inp.yawRate ?? 0) <= Math.max(yawRateTol, 0.6);
    if (!closedFinal) return { closed: false, handoff, boundary: null };
  } else {
    if (!handoff.ready) return { closed: false, handoff, boundary: null };
    if (speed > speedTol) return { closed: false, handoff, boundary: null };
    if (Math.abs(inp.yawRate ?? 0) > yawRateTol) return { closed: false, handoff, boundary: null };
  }
  if (!fin(handoff.nextCenter.x) || !fin(handoff.nextCenter.z) || !fin(handoff.nextWidth) || handoff.nextWidth <= 0) {
    return { closed: false, handoff, boundary: null };
  }
  const boundary = makeTurnCycleBoundary({
    feet: inp.feet,
    com: inp.com,
    comY: inp.comY,
    bodyYaw: inp.bodyYaw,
    stance: handoff.nextStance,
    swing: handoff.nextSwing,
  });
  return { closed: true, handoff, boundary };
}
