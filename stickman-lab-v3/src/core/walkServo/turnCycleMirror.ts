/**
 * 转向周期镜像契约：右转不是另一套逻辑，而是左转周期在 z 方向镜像 + 左右脚互换。
 * 输入/输出坐标约定：世界 x=前、z=左；镜像 M: (x,z,yaw) → (x,-z,-yaw)，l↔r。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { TurnCycleTimelineInput } from './turnCycleTimeline';

export type TurnDirection = 1 | -1; // +1=CW/右转，-1=CCW/左转

export interface TurnCycleRole {
  direction: TurnDirection;
  stance: SingleLegSide;
  swing: SingleLegSide;
  /** 右转使用镜像执行（左转是基准）。 */
  mirrored: boolean;
}

const other = (s: SingleLegSide): SingleLegSide => (s === 'l' ? 'r' : 'l');
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** 方向/角色唯一来源：左转默认右支撑左摆，右转默认左支撑右摆，且右转映射到镜像基准。 */
export function resolveTurnCycleRole(direction: TurnDirection, stance?: SingleLegSide): TurnCycleRole {
  const s = stance ?? (direction < 0 ? 'r' : 'l');
  return { direction, stance: s, swing: other(s), mirrored: direction > 0 };
}

export function mirrorSide(s: SingleLegSide): SingleLegSide { return other(s); }
export function mirrorPoint(p: { x: number; z: number }): { x: number; z: number } { return { x: p.x, z: -p.z }; }
export function mirrorYaw(yaw: number): number { return wrap(-yaw); }

/** 镜像 Stage0 脚快照（世界 z/yaw 反号，l/r 互换；feet 数组按 l,r 顺序重排）。 */
export function mirrorFeet(
  feet: readonly [Stage0FootState, Stage0FootState],
): [Stage0FootState, Stage0FootState] {
  const [l, r] = feet;
  const mirrorFoot = (f: Stage0FootState, side: SingleLegSide): Stage0FootState => ({
    ...f,
    side,
    footX: f.footX,
    footZ: -f.footZ,
    copZ: Number.isFinite(f.copZ) ? -f.copZ : f.copZ,
    supportMinZ: -f.supportMaxZ,
    supportMaxZ: -f.supportMinZ,
    supportCenterZ: -f.supportCenterZ,
    supportPolygon: Array.isArray(f.supportPolygon) ? f.supportPolygon.map((q) => ({ x: q.x, z: -q.z })) : f.supportPolygon,
    cwc: f.cwc ? {
      ...f.cwc,
      copMinZ: -f.cwc.copMaxZ,
      copMaxZ: -f.cwc.copMinZ,
    } : f.cwc,
  });
  // 镜像后原 r 变 l、原 l 变 r
  return [mirrorFoot(r, 'l'), mirrorFoot(l, 'r')];
}

/**
 * 把右转周期输入镜像成等价的左转基准输入：镜像世界 + 替换角色。
 * 注意：head 部分用 direction=+1/stance 已经是右转；镜像后 direction 变 -1 且 stance/swing 互换。
 */
export function mirrorTimelineInput(inp: TurnCycleTimelineInput): TurnCycleTimelineInput {
  return {
    ...inp,
    direction: (inp.direction * -1) as TurnDirection,
    bodyYaw: mirrorYaw(inp.bodyYaw),
    stepYaw: inp.stepYaw,
    swingTargetYaw: typeof inp.swingTargetYaw === 'number' && Number.isFinite(inp.swingTargetYaw)
      ? mirrorYaw(inp.swingTargetYaw)
      : undefined,
    stance: mirrorSide(inp.stance),
    swing: mirrorSide(inp.swing),
    feet: mirrorFeet(inp.feet),
    com: { x: inp.com.x, z: -inp.com.z, vx: inp.com.vx ?? 0, vz: -(inp.com.vz ?? 0) },
    loadEnd: inp.loadEnd ? { x: inp.loadEnd.x, z: -inp.loadEnd.z } : undefined,
    swingTarget: inp.swingTarget ? { x: inp.swingTarget.x, z: -inp.swingTarget.z } : undefined,
  };
}

/** 把镜像输出还原回右转世界（z/yaw 反号，脚目标也反号）。 */
export function unmirrorPoint(p: { x: number; z: number; yaw?: number }): { x: number; z: number; yaw?: number } {
  return { ...p, z: -p.z, ...(typeof p.yaw === 'number' ? { yaw: mirrorYaw(p.yaw) } : {}) };
}
