import type { World } from '../world';
import { solveShankIKToFoot, type ShankLegRef, type ShankIKSolution } from './shankIK';

export interface Stage2IKInput {
  w: World;
  ref: ShankLegRef;
  hipTarget: { x: number; y: number; z: number };
  actualFoot: { x: number; y: number; z: number } | null;
  targetFoot: { x: number; y: number; z: number } | null;
  footLock: number;
  worldGripOn: boolean;
}

export interface Stage2IKOutput {
  hipTarget: { x: number; y: number; z: number };
  controlFoot: { x: number; y: number; z: number } | null;
  ikForVis: ShankIKSolution | null;
  ikControl: ShankIKSolution | null;
  worldIk: ShankIKSolution | null;
}

/**
 * Stage2 姿势回正：由髋目标 + 实际脚/目标脚解姿势力矩目标。
 * 目前只解矢状 hip2/knee2；横向 IK 下一步再接。
 */
export function stage2PostureTarget(i: Stage2IKInput): Stage2IKOutput {
  const hipTarget = i.hipTarget;
  const controlFoot = i.actualFoot && i.targetFoot
    ? {
      x: i.actualFoot.x + i.footLock * (i.targetFoot.x - i.actualFoot.x),
      y: i.actualFoot.y + i.footLock * (i.targetFoot.y - i.actualFoot.y),
      z: i.actualFoot.z + i.footLock * (i.targetFoot.z - i.actualFoot.z),
    }
    : i.actualFoot;
  const ikForVis = i.worldGripOn && i.actualFoot
    ? solveShankIKToFoot(i.w, i.ref, hipTarget, i.actualFoot)
    : null;
  const ikControl = i.worldGripOn && controlFoot
    ? solveShankIKToFoot(i.w, i.ref, hipTarget, controlFoot)
    : null;
  return { hipTarget, controlFoot, ikForVis, ikControl, worldIk: ikControl };
}
