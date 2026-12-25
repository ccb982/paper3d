import type { SingleLegSide } from '../singleLegServo/singleLegPosture';

export type StepKind = 'cruise' | 'brake' | 'align' | 'turn';

export interface StepPlan {
  side: SingleLegSide;
  kind: StepKind;
  forward: number;
  lateral: number;
  yaw: number;
  /** 落点地面高度（世界 y）；缺省沿用当前地面。 */
  targetY?: number;
  /** 该步抬脚净空高度。 */
  clearance?: number;
  duration?: number;
  maxFeedback?: number;
}

export interface WalkIntent {
  mode: 'cruise' | 'turn' | 'stop';
  targetSpeed?: number;
  turnTargetYaw?: number;
  alignOnStop?: boolean;
}
