/**
 * 行走命令层 · 原地转向周期状态机（纯契约）
 *
 * Prep → Transfer → Swing → Touchdown → LoadSettle → Handoff →（下一周期 Prep / Done）
 *
 * 状态机只消费观测事实与 handoff 结论，不读 env、不写控制量：
 * - Transfer 结束前必须观测到换重完成；
 * - Touchdown 必须观测到新脚接触，LoadSettle 必须观测到新脚 loaded；
 * - 只有 Handoff 通过（Stage0 loaded/AZR + 新支撑脚 CWC）才能换角色或结束；
 * - 最后一周期 stopRequested 时，不允许跳过 Handoff 直接 Done。
 */
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';

export type TurnCyclePhase =
  | 'prep'
  | 'transfer'
  | 'swing'
  | 'touchdown'
  | 'load-settle'
  | 'handoff'
  | 'done';

export interface TurnCycleState {
  phase: TurnCyclePhase;
  /** 当前支撑脚（本周期摆动的是另一只脚）。 */
  stance: SingleLegSide;
  swing: SingleLegSide;
  cyclesCompleted: number;
}

export interface TurnCycleObservation {
  /** prep 完成：初始双支撑/重心已具备起步条件。 */
  prepReady: boolean;
  /** 双支撑换重完成：COM/XCoM 已进入当前支撑脚可维持区。 */
  transferReady: boolean;
  /** 摆动已到达目标/可触地。 */
  swingArrived: boolean;
  /** 新摆动脚已检测到真实接触（Stage0 contact）。 */
  touchdown: boolean;
  /** 新脚已 loaded/稳定（Stage0 loaded + 抓地不 lost）。 */
  settled: boolean;
  /** 周期交接判据（evaluateTurnCycleHandoff.ready）。 */
  handoffReady: boolean;
  /** 本次周期完成后是否结束（最后一周期或外部 stop）。 */
  stopRequested: boolean;
}

export interface TurnCycleStepResult {
  state: TurnCycleState;
  /** 本拍建议动作，供引擎/命令层映射到现有执行器。 */
  action: 'wait' | 'begin-transfer' | 'begin-swing' | 'begin-touchdown' | 'begin-settle' | 'handoff' | 'done';
  changed: boolean;
}

const other = (s: SingleLegSide): SingleLegSide => (s === 'l' ? 'r' : 'l');

export function initTurnCycleState(stance: SingleLegSide = 'l'): TurnCycleState {
  return { phase: 'prep', stance, swing: other(stance), cyclesCompleted: 0 };
}

/** 单拍推进（纯函数；无观测满足时保持原状态）。 */
export function stepTurnCycle(state: TurnCycleState, obs: TurnCycleObservation): TurnCycleStepResult {
  const stay = (action: TurnCycleStepResult['action'] = 'wait'): TurnCycleStepResult => ({ state, action, changed: false });
  switch (state.phase) {
    case 'prep':
      if (!obs.prepReady) return stay();
      return { state: { ...state, phase: 'transfer' }, action: 'begin-transfer', changed: true };
    case 'transfer':
      if (!obs.transferReady) return stay();
      return { state: { ...state, phase: 'swing' }, action: 'begin-swing', changed: true };
    case 'swing':
      if (!obs.swingArrived) return stay();
      return { state: { ...state, phase: 'touchdown' }, action: 'begin-touchdown', changed: true };
    case 'touchdown':
      if (!obs.touchdown) return stay();
      return { state: { ...state, phase: 'load-settle' }, action: 'begin-settle', changed: true };
    case 'load-settle':
      if (!obs.settled) return stay();
      if (!obs.handoffReady) return stay();
      return { state: { ...state, phase: 'handoff' }, action: 'handoff', changed: true };
    case 'handoff': {
      // 交接必须仍满足 handoffReady；不满足则留在 handoff 等待，不换角色。
      if (!obs.handoffReady) return stay();
      const completed = state.cyclesCompleted + 1;
      if (obs.stopRequested) {
        return { state: { ...state, phase: 'done', cyclesCompleted: completed }, action: 'done', changed: true };
      }
      const nextStance = state.swing;
      return {
        state: { phase: 'prep', stance: nextStance, swing: other(nextStance), cyclesCompleted: completed },
        action: 'begin-transfer',
        changed: true,
      };
    }
    case 'done':
      return stay('done');
  }
}
