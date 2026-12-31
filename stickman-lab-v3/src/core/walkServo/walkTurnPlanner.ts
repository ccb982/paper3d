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

/**
 * 弧线落脚（以实测支撑脚为锚，逐周期重建圆心）：
 * 由实测支撑脚位置/朝向 + 计划弧半径 R、步宽 W、单步 yaw 增量，推出摆动脚下一落点。
 * 与 in-place 的「实测支撑脚 + 步宽 × 新朝向侧向轴」同一原则，避免固定圆心槽位在
 * 多周期后把落脚误差累计成径向漂移/步宽扩散。
 * 约定：脚 yaw = footYawRef[side] + 身体累计 yaw（psi）；l(psi)=(sin psi, cos psi) 为左侧轴。
 */
export function planArcFootstepFromStance(inp: {
  geom: TurnGeometry;
  side: SingleLegSide;
  completedSteps: number;
  stanceFoot: { x: number; z: number; yaw: number };
  width: number;
}): StepPlan {
  const geom = inp.geom;
  const opt = geom.opt;
  const k = inp.completedSteps + 1;
  const stepYaw = turnYawAtStep(geom, k) - turnYawAtStep(geom, k - 1);
  const dirSign = Math.sign(stepYaw);
  const w = Math.max(0.14, Math.min(0.36, inp.width));
  const half = 0.5 * w;
  const R = Math.max(0.2, opt.radius);
  const stanceSide: SingleLegSide = inp.side === 'l' ? 'r' : 'l';
  const sStance = stanceSide === 'l' ? 1 : -1;
  const sSwing = inp.side === 'l' ? 1 : -1;
  const psiPrev = inp.stanceFoot.yaw - geom.footYawRef[stanceSide];
  const psiNew = psiPrev + stepYaw;
  const lPrev = { x: Math.sin(geom.pelvisYaw0 + psiPrev), z: Math.cos(geom.pelvisYaw0 + psiPrev) };
  const lNew = { x: Math.sin(geom.pelvisYaw0 + psiNew), z: Math.cos(geom.pelvisYaw0 + psiNew) };
  // 实测支撑脚 → 其落地时的路径点 P_prev → 圆心 C（在转向内侧）→ 新路径点 P_new。
  const pPrev = {
    x: inp.stanceFoot.x - sStance * half * lPrev.x,
    z: inp.stanceFoot.z - sStance * half * lPrev.z,
  };
  const center = {
    x: pPrev.x - dirSign * R * lPrev.x,
    z: pPrev.z - dirSign * R * lPrev.z,
  };
  const straight = dirSign === 0 ? R * opt.maxStepYaw : 0;
  const pNew = {
    x: center.x + dirSign * R * lNew.x + straight * lNew.z,
    z: center.z + dirSign * R * lNew.z - straight * lNew.x,
  };
  const targetX = pNew.x + sSwing * half * lNew.x;
  const targetZ = pNew.z + sSwing * half * lNew.z;
  const targetYaw = geom.footYawRef[inp.side] + psiNew;
  const heading = geom.pelvisYaw0 + psiNew;
  const fx = Math.cos(heading), fz = -Math.sin(heading);
  const lx = -fz, lz = fx;
  const dx = targetX - pNew.x, dz = targetZ - pNew.z;
  return {
    side: inp.side,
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

/**
 * 弧线转向周期落点（与原地周期同一原则，从实测支撑脚重规划）：
 * 由实测/锚定支撑脚位置 + 计划身体朝向 psiStart/psiEnd、半径 R、步宽 W，
 * 重建圆心得新路径点 P_end，再把摆动脚放在新朝向的侧向 W/2 处。
 * 只依赖实测边界与标量几何，左右转仅由 headingDelta 符号决定（镜像不变量）。
 */
export function planArcCycleFootstep(input: {
  geom: TurnGeometry;
  side: SingleLegSide;
  completedSteps: number;
  stance: { x: number; z: number };
  width: number;
}): { x: number; z: number } {
  const geom = input.geom;
  const k = input.completedSteps + 1;
  const psiStart = geom.pelvisYaw0 + turnYawAtStep(geom, k - 1);
  const psiEnd = geom.pelvisYaw0 + turnYawAtStep(geom, k);
  const dirSign = Math.sign(psiEnd - psiStart);
  const w = Math.max(0.14, Math.min(0.36, input.width));
  const half = 0.5 * w;
  const R = Math.max(0.2, geom.opt.radius);
  const stanceSide: SingleLegSide = input.side === 'l' ? 'r' : 'l';
  const sStance = stanceSide === 'l' ? 1 : -1;
  const sSwing = input.side === 'l' ? 1 : -1;
  const lStart = { x: Math.sin(psiStart), z: Math.cos(psiStart) };
  const lEnd = { x: Math.sin(psiEnd), z: Math.cos(psiEnd) };
  // 支撑脚落在上一步朝向 psiStart 的路径点侧向 W/2；圆心得后取 psiEnd 处路径点。
  const pStart = {
    x: input.stance.x - sStance * half * lStart.x,
    z: input.stance.z - sStance * half * lStart.z,
  };
  const center = {
    x: pStart.x - dirSign * R * lStart.x,
    z: pStart.z - dirSign * R * lStart.z,
  };
  const straight = dirSign === 0 ? R * geom.opt.maxStepYaw : 0;
  const pEnd = {
    x: center.x + dirSign * R * lEnd.x + straight * lEnd.z,
    z: center.z + dirSign * R * lEnd.z - straight * lEnd.x,
  };
  return { x: pEnd.x + sSwing * half * lEnd.x, z: pEnd.z + sSwing * half * lEnd.z };
}
