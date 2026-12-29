/**
 * 独立右转镜像周期执行器（纯规划）：右转不写另一套逻辑，统一把输入镜像为左转基准，
 * 由 TurnCycleTimeline 规划后把输出镜像回右转世界；LoadSettle 也走镜像后的闭合边界。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { TurnCycleTimeline, TurnCycleTimelineInput } from './turnCycleTimeline';
import { planTurnCycleTimeline } from './turnCycleTimeline';
import { mirrorTimelineInput, resolveTurnCycleRole, unmirrorPoint, type TurnDirection } from './turnCycleMirror';
import { planTurnLoadSettle, type TurnLoadSettlePlan } from './turnLoadSettle';

export interface RightTurnCycleInput {
  direction: TurnDirection;
  bodyYaw: number;
  stepYaw: number;
  feet: readonly [Stage0FootState, Stage0FootState];
  stance?: 'l' | 'r';
  com: { x: number; z: number; vx?: number; vz?: number };
  comY: number;
  transferTime: number;
  swingTime: number;
  loadTime: number;
  captureMargin?: number;
  swingTargetYaw?: number;
  loadToMeasuredSwing?: boolean;
  loadFromMeasuredXcom?: boolean;
  loadInitialXcomVelGain?: number;
  targetWidth?: number;
  loadEnd?: { x: number; z: number };
  swingTarget?: { x: number; z: number };
}

export interface RightTurnCyclePlan {
  role: ReturnType<typeof resolveTurnCycleRole>;
  /** 右转世界下的周期时间线（采样已镜像回来）。 */
  timeline: TurnCycleTimeline;
  /** 当前 double 阶段（新脚刚落地）的 LoadSettle 计划。 */
  loadSettle: TurnLoadSettlePlan;
}

export function planMirroredTurnCycle(inp: RightTurnCycleInput): RightTurnCyclePlan {
  const role = resolveTurnCycleRole(inp.direction, inp.stance);
  const baseInput: TurnCycleTimelineInput = {
    direction: inp.direction,
    bodyYaw: inp.bodyYaw,
    stepYaw: inp.stepYaw,
    stance: role.stance,
    swing: role.swing,
    feet: inp.feet,
    com: inp.com,
    comY: inp.comY,
    transferTime: inp.transferTime,
    swingTime: inp.swingTime,
    loadTime: inp.loadTime,
    captureMargin: inp.captureMargin,
    swingTargetYaw: inp.swingTargetYaw,
    loadToMeasuredSwing: inp.loadToMeasuredSwing,
    loadFromMeasuredXcom: inp.loadFromMeasuredXcom,
    loadInitialXcomVelGain: inp.loadInitialXcomVelGain,
    targetWidth: inp.targetWidth,
    loadEnd: inp.loadEnd,
    swingTarget: inp.swingTarget,
  };
  if (inp.direction > 0) {
    // 右转 = 左转镜像执行：先镜像输入 -> 左转基准时间线 -> 输出镜像回右转世界。
    const left = planTurnCycleTimeline(mirrorTimelineInput(baseInput));
    const sample = left.sample;
    const timeline: TurnCycleTimeline = {
      ...left,
      swingTarget: unmirrorPoint(left.swingTarget) as { x: number; z: number; yaw: number },
      nextSupportBounds: {
        minX: left.nextSupportBounds.minX, maxX: left.nextSupportBounds.maxX,
        minZ: -left.nextSupportBounds.maxZ, maxZ: -left.nextSupportBounds.minZ,
      },
      touchdownXcom: { x: left.touchdownXcom.x, z: -left.touchdownXcom.z },
      captureShift: { x: left.captureShift.x, z: -left.captureShift.z },
      sample: (t: number) => {
        const s = sample(t as never) as ReturnType<TurnCycleTimeline['sample']>;
        return {
          ...s,
          xcomRef: { x: s.xcomRef.x, z: -s.xcomRef.z },
          copRef: { x: s.copRef.x, z: -s.copRef.z },
          xcomVelRef: { x: s.xcomVelRef.x, z: -s.xcomVelRef.z },
          yawRef: -s.yawRef,
          supportSide: s.supportSide === 'l' ? 'r' : 'l',
        };
      },
    };
    const loadSettle = planTurnLoadSettle({
      feet: inp.feet, stance: role.stance, swing: role.swing,
      com: inp.com, comY: inp.comY, bodyYaw: inp.bodyYaw,
      direction: inp.direction, nextStepYaw: Math.abs(inp.stepYaw),
      captureMargin: inp.captureMargin,
    });
    return { role, timeline, loadSettle };
  }
  const timeline = planTurnCycleTimeline(baseInput);
  const loadSettle = planTurnLoadSettle({
    feet: inp.feet, stance: role.stance, swing: role.swing,
    com: inp.com, comY: inp.comY, bodyYaw: inp.bodyYaw,
    direction: inp.direction, nextStepYaw: Math.abs(inp.stepYaw),
    captureMargin: inp.captureMargin,
  });
  return { role, timeline, loadSettle };
}
