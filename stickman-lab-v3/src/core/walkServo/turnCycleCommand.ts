/**
 * 行走命令层 · 原地转向周期协调器（状态机 + handoff + Stage1 residual 闭环）
 *
 * 只做命令层决策，不写力矩/不改 PD：
 * - `turnCycleState` 管 prep→transfer→swing→touchdown→load-settle→handoff；
 * - `turnCycleHandoff` 用 Stage0 公共支撑事实判周期交接（含新支撑脚 CWC）；
 * - Stage1 `residual/maxReachableCop` 转为下一拍的命令层修正（CoP 目标拉回可达域，
 *   并按残差给出 throttle），让“裁剪”成为闭环信号而不是 debug。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { evaluateTurnCycleHandoff, type TurnCycleHandoffResult } from './turnCycleHandoff';
import { stepTurnCycle, type TurnCycleState, type TurnCycleStepResult, initTurnCycleState } from './turnCycleState';

export interface Stage1Residual {
  copX: number;
  copZ: number;
  fz: number;
}

export interface TurnCycleCoordinatorInput {
  dt: number;
  engineMode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold';
  feet: readonly [Stage0FootState, Stage0FootState];
  com: { x: number; z: number; vx?: number; vz?: number };
  comY: number;
  stance: SingleLegSide;
  swing: SingleLegSide;
  direction: 1 | -1;
  nextStepYaw: number;
  stopRequested: boolean;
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
const other = (s: SingleLegSide): SingleLegSide => (s === 'l' ? 'r' : 'l');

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
    const swing = other(stance);
    const zeroFoot = (s: SingleLegSide) => ({
      side: s, contact: false, state: 'airborne', footX: 0, footZ: 0,
      supportMinX: 0, supportMaxX: 0, supportMinZ: 0, supportMaxZ: 0,
    }) as unknown as Stage0FootState;
    return evaluateTurnCycleHandoff({
      feet: [zeroFoot('l'), zeroFoot('r')],
      com: { x: 0, z: 0 }, comY: 0.93, stance, swing, direction: 1, nextStepYaw: 0,
    });
  }

  update(inp: TurnCycleCoordinatorInput): TurnCycleCoordinatorOutput {
    const handoff = evaluateTurnCycleHandoff({
      feet: inp.feet,
      com: inp.com,
      comY: inp.comY,
      stance: inp.stance,
      swing: inp.swing,
      direction: inp.direction,
      nextStepYaw: inp.nextStepYaw,
    });
    const bothLoaded = inp.feet[0].contact && inp.feet[1].contact
      && inp.feet[0].state === 'loaded' && inp.feet[1].state === 'loaded'
      && inp.feet[0].gripLevel !== 'lost' && inp.feet[1].gripLevel !== 'lost';
    const pastPrep = inp.engineMode !== 'prep';
    const pastSwing = inp.engineMode === 'transfer' || inp.engineMode === 'double' || inp.engineMode === 'hold';
    const step = stepTurnCycle(this.state, {
      prepReady: pastPrep,
      transferReady: inp.engineMode === 'swing' || pastSwing,
      swingArrived: pastSwing,
      touchdown: pastSwing,
      settled: bothLoaded || inp.engineMode === 'hold',
      handoffReady: handoff.ready,
      stopRequested: inp.stopRequested,
    });
    // state 的角色必须与实测 stance/swing 对齐；引擎换脚后以实测为准。
    this.state = step.state.stance === inp.stance ? step.state : { ...step.state, stance: inp.stance, swing: inp.swing };
    this.handoff = handoff;
    this.feedback = feedbackFromStage1Residual(inp.stage1Residual);
    this.action = step.action;
    return { state: this.state, handoff, feedback: this.feedback, action: this.action, changed: step.changed };
  }
}
