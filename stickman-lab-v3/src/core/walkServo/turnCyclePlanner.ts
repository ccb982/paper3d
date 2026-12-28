/**
 * 行走命令层 · 单步转向周期规划（原地/行走转圈共用，左右转仅方向符号）
 *
 * 原则：一个转向周期只依赖当前 Stage0 实测支撑脚/摆动脚/COM，不依赖初始锚点、累计步号或左右特判；
 * 周期完成后重新读取实测状态，因此同一周期可重复扩展为任意角度（45°→90°→完整一圈）。
 */
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { predictCom } from './predictCom';

export interface SupportBounds2D { minX: number; maxX: number; minZ: number; maxZ: number }

export interface TurnCycleInput {
  mode: 'in-place' | 'arc';
  /** +1 = 顺时针/右转（world yaw 正），-1 = 逆时针/左转。 */
  direction: 1 | -1;
  /** 本周期计划完成的 yaw 增量（rad，正数；方向由 direction 给）。 */
  stepYaw: number;
  /** 当前身体/路径 heading（world yaw，rad）。 */
  bodyYaw: number;
  swingSide: SingleLegSide;
  /** 实测支撑脚位置与摆动脚位置（世界 x,z）。 */
  stanceFoot: { x: number; z: number };
  swingFoot: { x: number; z: number };
  com: { x: number; z: number; vx?: number; vz?: number };
  /** 新支撑脚（当前支撑脚）Stage0 公共 CWC/支撑范围；缺省退回点目标。 */
  stanceSupport?: SupportBounds2D;
  /** 目标摆动脚朝向（通常 footYawRef[swingSide] + 累计 psi）。 */
  swingTargetYaw: number;
  /** 周期开始时锁定的实测脚间距（m）；缺省从当前双脚距离取。 */
  width?: number;
  forwardSpeed?: number;
  captureMargin?: number;
  maxLead?: number;
}

export interface TurnCyclePlan {
  /** 本周期的目标脚落点（相对当前实测支撑脚，不使用初始槽位/锚点）。 */
  swingTarget: { x: number; z: number; yaw: number };
  /** 实测当前脚间距（周期重复的宽度来源）。 */
  width: number;
  /** 本周期结束后的 heading。 */
  nextBodyYaw: number;
  /** 新支撑脚公共支撑目标（CWC 中心/范围中心；COM 要贴合的实际支撑）。 */
  supportTarget: { x: number; z: number };
  /** XCoM（用于交接/捕获判据）。 */
  xcom: { x: number; z: number };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function planTurnCycle(inp: TurnCycleInput): TurnCyclePlan {
  const measuredWidth = Math.hypot(inp.stanceFoot.x - inp.swingFoot.x, inp.stanceFoot.z - inp.swingFoot.z);
  const width = clamp(inp.width && inp.width > 0.05 ? inp.width : measuredWidth, 0.12, 0.36);
  const nextBodyYaw = inp.bodyYaw + inp.direction * inp.stepYaw;
  const fx = Math.cos(nextBodyYaw), fz = -Math.sin(nextBodyYaw);
  // 目标落点由“实测支撑脚 + 目标步宽 × 新朝向的侧向轴”给出（不是旋转摆动脚旧位置）：
  //   left 脚 = 支撑脚 + width·leftAxis(newHeading)；right 脚 = 支撑脚 − width·leftAxis。
  // 这样几何只依赖实际支撑脚与计划朝向，上一周期摆动脚的落地误差不会进入下一周期
  //（否则误差随每步旋转累积，几周期后两脚会从并排歪成前后错位/宽度塌缩，load 变前倾）。
  const sideLateral = inp.swingSide === 'l' ? 1 : -1;
  const latX = Math.sin(nextBodyYaw), latZ = Math.cos(nextBodyYaw);
  let baseX = inp.stanceFoot.x + sideLateral * width * latX;
  let baseZ = inp.stanceFoot.z + sideLateral * width * latZ;
  const xcom = predictCom({ com: inp.com, comY: 0.93, headingYaw: nextBodyYaw }).xcom;
  if (inp.mode === 'arc' && (inp.forwardSpeed ?? 0) > 0) {
    // 行走转圈：脚落在当前 heading 切线的捕获点附近，并限制在可达前向 lead。
    const margin = Math.max(0, inp.captureMargin ?? 0.018);
    const capF = (xcom.x - baseX) * fx + (xcom.z - baseZ) * fz;
    const lead = clamp(capF + margin, 0, Math.max(0.05, inp.maxLead ?? 0.34));
    baseX += fx * lead;
    baseZ += fz * lead;
  }
  const s = inp.stanceSupport;
  const supportTarget = s && Number.isFinite(s.minX) && Number.isFinite(s.maxX) && Number.isFinite(s.minZ) && Number.isFinite(s.maxZ)
    ? { x: 0.5 * (s.minX + s.maxX), z: 0.5 * (s.minZ + s.maxZ) }
    : { x: inp.stanceFoot.x, z: inp.stanceFoot.z };
  return {
    swingTarget: { x: baseX, z: baseZ, yaw: inp.swingTargetYaw },
    width,
    nextBodyYaw,
    supportTarget,
    xcom,
  };
}
