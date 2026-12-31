/**
 * 行走命令层 · 原地转向周期协调器（状态机 + handoff + Stage1 residual 闭环）
 *
 * 只做命令层决策，不写力矩/不改 PD：
 * - 相位与闭合次数跟随引擎。实测交接结果只在双支撑接重时有效；
 * - `turnCycleHandoff` 按 Stage0 的实际支撑区、载荷和抓地判交接；
 * - Stage1 `residual/maxReachableCop` 转为下一拍的命令层修正（CoP 目标拉回可达域，
 *   并按残差给出 throttle），让“裁剪”成为闭环信号而不是 debug。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { evaluateTurnCycleHandoff, type TurnCycleHandoffResult } from './turnCycleHandoff';
import { type TurnCycleState, type TurnCycleStepResult, initTurnCycleState } from './turnCycleState';

export interface Stage1Residual {
  copX: number;
  copZ: number;
  fz: number;
}

export interface TurnCycleCoordinatorInput {
  dt: number;
  engineMode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold';
  /** 由执行器提交的累计闭合数，双支撑持续多拍也只记一次。 */
  closedSteps: number;
  feet: readonly [Stage0FootState, Stage0FootState];
  com: { x: number; z: number; vx?: number; vz?: number };
  comY: number;
  stance: SingleLegSide;
  swing: SingleLegSide;
  direction: 1 | -1;
  nextStepYaw: number;
  stopRequested: boolean;
  /** 复用本拍执行器实际采用的交接判据，包括表项中的速度和载荷阈值。 */
  measuredHandoff?: TurnCycleHandoffResult;
  /** 上一拍 Stage1 输出（缺省 0：尚无裁剪）。 */
  stage1Residual?: Stage1Residual;
}

export interface TurnCycleFeedback {
  /** 下一拍 CoP 命令修正：把 Stage1 裁剪残差从目标里扣掉，避免积分/目标继续顶边界。 */
  copBiasX: number;
  copBiasZ: number;
  fzBias: number;
  /** 残差越大越收油门（1=无残差，0.5=严重裁剪）。 */
  throttle: number;
  saturated: boolean;
  residualNorm: number;
}

export interface TurnCycleCoordinatorOutput {
  state: TurnCycleState;
  handoff: TurnCycleHandoffResult;
  feedback: TurnCycleFeedback;
  action: TurnCycleStepResult['action'];
  changed: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Stage1 residual → 命令层修正（纯函数）。 */
export function feedbackFromStage1Residual(r?: Stage1Residual): TurnCycleFeedback {
  if (!r) return { copBiasX: 0, copBiasZ: 0, fzBias: 0, throttle: 1, saturated: false, residualNorm: 0 };
  const cx = fin(r.copX) ? r.copX : 0;
  const cz = fin(r.copZ) ? r.copZ : 0;
  const fz = fin(r.fz) ? r.fz : 0;
  const norm = Math.hypot(cx, cz);
  const saturated = norm > 1e-4 || Math.abs(fz) > 1e-3;
  // 扣掉残差后的目标是 Stage1 实际可达的 Cop 目标；限幅防止一拍跳变。
  const copBiasX = clamp(-cx, -0.04, 0.04);
  const copBiasZ = clamp(-cz, -0.04, 0.04);
  const throttle = clamp(1 - norm / 0.08, 0.5, 1);
  return { copBiasX, copBiasZ, fzBias: -fz, throttle, saturated, residualNorm: norm };
}

export class TurnCycleCoordinator {
  state: TurnCycleState;
  handoff: TurnCycleHandoffResult;
  feedback: TurnCycleFeedback = feedbackFromStage1Residual();
  action: TurnCycleStepResult['action'] = 'wait';

  constructor(stance: SingleLegSide = 'l') {
    this.state = initTurnCycleState(stance);
    this.handoff = this.evaluateEmptyHandoff(stance);
  }

  reset(stance: SingleLegSide = 'l'): void {
    this.state = initTurnCycleState(stance);
    this.handoff = this.evaluateEmptyHandoff(stance);
    this.feedback = feedbackFromStage1Residual();
    this.action = 'wait';
  }

  private evaluateEmptyHandoff(stance: SingleLegSide): TurnCycleHandoffResult {
    return {
      ready: false, reasons: [], nextStance: stance === 'l' ? 'r' : 'l', nextSwing: stance,
      nextCenter: { x: 0, z: 0 }, nextWidth: 0, azrMargin: -1, xcomAzrMargin: -1, xcom: { x: 0, z: 0 },
    };
  }

  update(inp: TurnCycleCoordinatorInput): TurnCycleCoordinatorOutput {
    const handoff = inp.engineMode !== 'double' || inp.stopRequested
      ? this.evaluateEmptyHandoff(inp.stance)
      : inp.measuredHandoff ?? evaluateTurnCycleHandoff({
      feet: inp.feet,
      com: inp.com,
      comY: inp.comY,
      stance: inp.stance,
      swing: inp.swing,
      direction: inp.direction,
      nextStepYaw: inp.nextStepYaw,
    });
    // 引擎已管理接触事件，协调器只投影实际相位。不能把每拍 double 当作新触地。
    const phase: TurnCycleState['phase'] = inp.engineMode === 'hold' ? 'done'
      : inp.engineMode === 'double' ? (handoff.ready ? 'handoff' : 'load-settle')
      : inp.engineMode === 'transfer' ? 'touchdown' : inp.engineMode;
    const cyclesCompleted = inp.closedSteps;
    const changed = phase !== this.state.phase || cyclesCompleted !== this.state.cyclesCompleted;
    this.state = { phase, stance: inp.stance, swing: inp.swing, cyclesCompleted };
    this.handoff = handoff;
    this.feedback = feedbackFromStage1Residual(inp.stage1Residual);
    this.action = phase === 'done' ? 'done' : !changed ? 'wait'
      : phase === 'handoff' ? 'handoff' : phase === 'load-settle' ? 'begin-settle'
      : phase === 'touchdown' ? 'begin-touchdown' : phase === 'swing' ? 'begin-swing' : 'wait';
    return { state: this.state, handoff, feedback: this.feedback, action: this.action, changed };
  }
}
