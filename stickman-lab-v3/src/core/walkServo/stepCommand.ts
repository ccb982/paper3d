/**
 * 行走命令层 · 单步/双支撑决策（纯函数）
 *
 * 把转向迈步中的几何/目标决策从 FastWalkEngine 抽出：
 *   - 双支撑换重终点选择（高 yaw 用新脚脚心，普通/末步用朝旧脚的留边内缘点）
 *   - 单支撑摆动腿质量的 COM 前馈补偿
 *   - 是否使用高 yaw 中心目标的策略判断
 */
import { clamp, type P2, turnSupportInnerLocal } from './supportCommand';

export interface TurnDoubleEndInput {
  newFoot: { x: number; z: number; yaw?: number };
  oldFoot?: { x: number; z: number };
  center0: P2;
  /** 当前双支撑计划 yaw（rad，含 lead；用于高 yaw 判定与单步方向）。 */
  psi: number;
  /** 最后一步双支撑（交 hold/站立）不用脚心目标。 */
  isLastStep: boolean;
  /** 强制脚心（调试/测试）。 */
  forceCenter?: boolean;
  /** 累计 |yaw| 超过该阈值后双支撑目标改用新支撑脚脚心（0=不用）。 */
  centerAfterYaw: number;
  innerMargin: number;
  localL: number;
  localW: number;
}

export interface TurnDoubleEndResult {
  end: P2;
  useCenter: boolean;
}

export function resolveTurnDoubleEnd(inp: TurnDoubleEndInput): TurnDoubleEndResult {
  const centerAfter = Math.max(0, inp.centerAfterYaw || 0);
  const useCenter = !!inp.forceCenter
    || (centerAfter > 0 && Math.abs(inp.psi) >= centerAfter && !inp.isLastStep);
  if (useCenter) return { end: { x: inp.newFoot.x, z: inp.newFoot.z }, useCenter: true };
  const oldCenter = inp.oldFoot ? { x: inp.oldFoot.x, z: inp.oldFoot.z } : inp.center0;
  return {
    end: turnSupportInnerLocal(inp.newFoot, oldCenter, inp.innerMargin, inp.localL, inp.localW),
    useCenter: false,
  };
}

export interface TurnSingleSupportInput {
  stanceFoot: P2;
  swingFoot?: P2 | null;
  /** 摆动脚质量前馈增益（0=关闭）；典型 0.10~0.20（摆动腿质量占体重比例量级）。 */
  swingCompGain: number;
  swingCompClamp: number;
  /** |psi| 门槛：高 yaw 才启用前馈（低 yaw 已验证模型不需要）。 */
  minAbsPsi: number;
  psi: number;
  enabled: boolean;
}

export interface TurnSingleSupportResult {
  target: P2;
  comp: P2;
}

/**
 * 原地/转向单支撑 COM 参考：默认=支撑脚脚心；高 yaw 时按“支撑脚→摆动脚”向量
 * 反向预偏置，抵消摆动腿外伸造成的整机 COM 偏移（摆动脚越远，COM 越偏向摆动侧）。
 */
export function resolveTurnSingleSupportTarget(inp: TurnSingleSupportInput): TurnSingleSupportResult {
  const base: P2 = { x: inp.stanceFoot.x, z: inp.stanceFoot.z };
  if (!inp.enabled || !inp.swingFoot || inp.swingCompGain <= 0 || Math.abs(inp.psi) < inp.minAbsPsi) {
    return { target: base, comp: { x: 0, z: 0 } };
  }
  const c = clamp(inp.swingCompClamp, 0, 0.2);
  const x = clamp(inp.swingCompGain * (inp.stanceFoot.x - inp.swingFoot.x), -c, c);
  const z = clamp(inp.swingCompGain * (inp.stanceFoot.z - inp.swingFoot.z), -c, c);
  return { target: { x: base.x + x, z: base.z + z }, comp: { x, z } };
}
