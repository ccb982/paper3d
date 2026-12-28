/**
 * 转向周期 LoadSettle（纯规划）：落地后把载荷与 COM/XCoM 真正交给新支撑脚。
 * 不读 env、不写力矩；输入 Stage0 实测事实，输出下一拍命令目标 + 闭合判定。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { predictCom } from './predictCom';
import { closeTurnCycle, type TurnCycleClosureResult } from './turnCycleBoundary';

export interface TurnLoadSettleInput {
  feet: readonly [Stage0FootState, Stage0FootState];
  /** 引擎当前 stance=新落地脚，swing=旧支撑脚。 */
  stance: SingleLegSide;
  swing: SingleLegSide;
  com: { x: number; z: number; vx?: number; vz?: number };
  comY: number;
  bodyYaw: number;
  direction: 1 | -1;
  nextStepYaw: number;
  /** 计划新脚载荷份额（0~1，默认 0.65）；实际 share 会向该值收敛。 */
  targetNewShare?: number;
  captureMargin?: number;
}

export interface TurnLoadSettlePlan {
  /** 新支撑脚实测 CWC/支撑中心（COM/XCoM 目标）。 */
  supportTarget: { x: number; z: number };
  /** 当前实测新脚 share（fz 加权）。 */
  actualNewShare: number;
  desiredNewShare: number;
  /** 下一拍命令 CoP/COM 目标建议（世界系）：偏向新脚以完成换重。 */
  comTarget: { x: number; z: number };
  xcom: { x: number; z: number };
  closure: TurnCycleClosureResult;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function planTurnLoadSettle(inp: TurnLoadSettleInput): TurnLoadSettlePlan {
  const nf = inp.feet[inp.stance === 'l' ? 0 : 1];
  const of = inp.feet[inp.swing === 'l' ? 0 : 1];
  const c = nf.cwc;
  const supportTarget = c && fin(c.copMinX) && fin(c.copMaxX) && fin(c.copMinZ) && fin(c.copMaxZ)
    && c.copMaxX! > c.copMinX! && c.copMaxZ! > c.copMinZ!
    ? { x: 0.5 * (c.copMinX! + c.copMaxX!), z: 0.5 * (c.copMinZ! + c.copMaxZ!) }
    : { x: nf.footX, z: nf.footZ };
  const fzN = nf.contact ? Math.max(0, Number(nf.fz) || 0) : 0;
  const fzO = of.contact ? Math.max(0, Number(of.fz) || 0) : 0;
  const actualNewShare = fzN + fzO > 1e-6 ? fzN / (fzN + fzO) : 0;
  const desiredNewShare = clamp(inp.targetNewShare ?? 0.65, 0.5, 0.95);
  const xcom = predictCom({ com: inp.com, comY: inp.comY }).xcom;
  // 双层目标：COM 目标先向新脚 CWC 中心收；CoP 目标按当前 share 缺口继续往新脚推。
  const gap = desiredNewShare - actualNewShare;
  const push = clamp(gap * 0.18, -0.04, 0.04);
  const comTarget = { x: supportTarget.x + push, z: supportTarget.z + push * 0 };
  const closure = closeTurnCycle({
    feet: inp.feet,
    com: inp.com,
    comY: inp.comY,
    bodyYaw: inp.bodyYaw,
    stance: inp.swing,
    swing: inp.stance,
    direction: inp.direction,
    nextStepYaw: inp.nextStepYaw,
    finalStop: false,
    captureMargin: inp.captureMargin ?? 0.012,
  });
  return { supportTarget, actualNewShare, desiredNewShare, comTarget, xcom, closure };
}
