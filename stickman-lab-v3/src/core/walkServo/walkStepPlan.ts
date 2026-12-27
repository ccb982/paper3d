import type { SingleLegSide } from '../singleLegServo/singleLegPosture';

export type StepKind = 'cruise' | 'brake' | 'align' | 'turn';

export interface StepPlan {
  side: SingleLegSide;
  kind: StepKind;
  forward: number;
  lateral: number;
  yaw: number;
  /** 世界系实际落点位置（优先于 forward/lateral 换算结果）。 */
  targetX?: number;
  targetZ?: number;
  /** 世界系目标脚朝向（rad）；优先于 anchorSwing.yaw + plan.yaw。 */
  targetYaw?: number;
  /** 落点地面高度（世界 y）；缺省沿用当前地面。 */
  targetY?: number;
  /** 该步抬脚净空高度。 */
  clearance?: number;
  duration?: number;
  maxFeedback?: number;
  /** 该步动态计算的 CoM/XCoM/前向 lead 结果（用于诊断与标定比较）。 */
  comPlan?: {
    mode: 'calibrated' | 'dynamic' | 'compare';
    comX: number; xcomX: number; omega: number;
    leadOldCalibrated: number; leadDynamic: number;
    leadCalibratedMin: number; leadCalibratedMax: number;
    leadUsed: number; deltaDynamicVsCalibrated: number;
    /** 落点规划来源与触地 COM 预测（新落点规划器输出）。 */
    source?: 'legacy' | 'foothold' | 'stop';
    predictedTouchdownX?: number; predictedVelocityX?: number;
    nominalTouchdownX?: number; nominalVelocityX?: number;
    brakingDistance?: number; nominalBrakingDistance?: number;
    deltaX?: number; correctionX?: number;
    capturePointX?: number; capturePointZ?: number;
    lateralCorrectionZ?: number;
    nextCatchMarginX?: number; lateralMarginZ?: number;
    capabilityGate?: number; strideScale?: number;
    feasible?: boolean; reasons?: string[];
  };
}

export interface WalkIntent {
  mode: 'cruise' | 'turn' | 'stop';
  targetSpeed?: number;
  turnTargetYaw?: number;
  alignOnStop?: boolean;
  /** turn 意图：原地 / 行走圆弧；headingDelta 为世界 yaw 增量（CCW<0, CW>0）。 */
  turnMode?: 'in-place' | 'arc';
  headingDelta?: number;
  turnRadius?: number;
  turnForwardSpeed?: number;
  maxStepYaw?: number;
}
