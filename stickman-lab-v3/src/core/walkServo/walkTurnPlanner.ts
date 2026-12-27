/**
 * 行走命令层 · 行走转圈（walking turn / arc）统一计划
 *
 * 单一 ArcPathState 同时产出：
 *   - 确定相位的 yaw/路径进度 psi(t)（swing 占 S/T、double 占 D/T，连续匀速）
 *   - COM/CoP 参考点（由 gaitReference 使用）
 *   - 落脚点（按圆弧内外脚半径 R±W/2，同一 psi(t)）
 * 转向不再混用 in-place 的 COM/门控，也不再用“相对支撑脚递推”的另一套弧线落脚。
 */
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { StepPlan } from './walkStepPlan';
import { turnPathPoint, turnYawAtStep, type TurnGeometry } from './turnPlanner';

export interface ArcYawSample {
  psi: number;
  psiD: number;
  psiDD: number;
  heading: number;
}

/** 弧线 yaw/路径相位：整步 T 连续匀速；swing 占 S/T，double/transfer 占 D/T。 */
export function arcPhaseAt(
  geom: TurnGeometry,
  mode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold',
  completedSteps: number,
  modeT: number,
  S: number,
  T?: number,
): ArcYawSample {
  if (!(T && T > S + 1e-6)) {
    // 缺 T 时退回步目标（测试/外部调用）；引擎总是传 T。
    const k = mode === 'swing' ? completedSteps + 1 : completedSteps;
    const psi = turnYawAtStep(geom, k);
    return { psi, psiD: 0, psiDD: 0, heading: geom.pelvisYaw0 + psi };
  }
  const D = Math.max(0.03, T - S);
  const k = mode === 'swing' ? completedSteps + 1 : completedSteps;
  const psiA = turnYawAtStep(geom, Math.max(0, k - 1));
  const psiB = turnYawAtStep(geom, k);
  const dPsi = psiB - psiA;
  const fS = S / T;
  const rate = dPsi / T;
  if (mode === 'swing') {
    const u = Math.max(0, Math.min(1, modeT / Math.max(0.15, S)));
    const psi = psiA + dPsi * fS * u;
    return { psi, psiD: rate, psiDD: 0, heading: geom.pelvisYaw0 + psi };
  }
  if (mode === 'double' || mode === 'transfer') {
    const u = Math.max(0, Math.min(1, modeT / D));
    const psi = psiA + dPsi * (fS + (1 - fS) * u);
    return { psi, psiD: u < 1 ? rate : 0, psiDD: 0, heading: geom.pelvisYaw0 + psi };
  }
  // prep/hold：保持当前步目标
  const psi = turnYawAtStep(geom, completedSteps);
  return { psi, psiD: 0, psiDD: 0, heading: geom.pelvisYaw0 + psi };
}

/** 圆弧路径上的 COM/路径中心参考点（psi 处）。 */
export function arcPathPoint(geom: TurnGeometry, psi: number): { x: number; z: number } {
  return turnPathPoint(geom, psi);
}

/**
 * 圆弧落脚：同一个 psiFoot 决定路径中心、heading 与脚 yaw；
 * 左右脚位于 COM 路径两侧 R±W/2 的内外脚半径上（与论文圆弧步态一致）。
 */
export function planArcPathFootstep(
  geom: TurnGeometry,
  side: SingleLegSide,
  k: number,
  psiFoot: number,
  width: number,
): StepPlan {
  const w = Math.max(0.14, Math.min(0.36, width));
  const path = arcPathPoint(geom, psiFoot);
  const heading = geom.pelvisYaw0 + psiFoot;
  const fx = Math.cos(heading), fz = -Math.sin(heading);
  const lx = -fz, lz = fx;
  const half = 0.5 * w;
  const lat = side === 'l' ? half : -half;
  const targetX = path.x + lx * lat;
  const targetZ = path.z + lz * lat;
  const targetYaw = geom.footYawRef[side] + psiFoot;
  // 相对支撑脚的局部 forward/lateral 仅作诊断；StepPlan 优先使用 targetX/Z。
  const dx = targetX - path.x, dz = targetZ - path.z;
  return {
    side,
    kind: 'turn',
    forward: dx * fx + dz * fz,
    lateral: dx * lx + dz * lz,
    yaw: Math.atan2(Math.sin(targetYaw - heading), Math.cos(targetYaw - heading)),
    targetX,
    targetZ,
    targetYaw,
    maxFeedback: 0,
  };
}
