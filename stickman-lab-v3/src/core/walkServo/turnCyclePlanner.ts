/**
 * 行走命令层 · 单步转向周期规划（原地/行走转圈共用，左右转仅方向符号）
 *
 * 原则：一个转向周期只依赖当前 Stage0 实测支撑脚/摆动脚/COM，不依赖初始锚点、累计步号或左右特判；
 * 周期完成后重新读取实测状态，因此同一周期可重复扩展为任意角度（45°→90°→完整一圈）。
 */
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';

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
  // 绕“实测双脚中点”旋转摆动脚半向量：target = mid + R(±stepYaw)·(swing-mid)。
  // 这样支撑脚固定不动时与原地槽位几何一致，并且下一周期可用实测双脚重新初始化。
  const vx = inp.swingFoot.x - inp.stanceFoot.x, vz = inp.swingFoot.z - inp.stanceFoot.z;
  const angle = inp.direction * inp.stepYaw;
  const c = Math.cos(angle), sn = Math.sin(angle);
  const hx = 0.5 * vx, hz = 0.5 * vz;
  const rx = c * hx + sn * hz, rz = -sn * hx + c * hz;
  const midX = inp.stanceFoot.x + hx, midZ = inp.stanceFoot.z + hz;
  let baseX = midX + rx;
  let baseZ = midZ + rz;
  const omega = Math.sqrt(9.81 / Math.max(0.3, 0.93));
  const xcom = { x: inp.com.x + (inp.com.vx ?? 0) / omega, z: inp.com.z + (inp.com.vz ?? 0) / omega };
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
