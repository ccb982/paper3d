import type { FootSensorReading } from './footContact';
import type { SupportCapabilitySnapshot } from './supportCapability';
import type { Stage0MomentumSnapshot } from './momentumSnapshot';
import type { WholeBodyState } from './wholeBody';

export type Stage0GripLevel = 'ok' | 'degraded' | 'lost';
export type Stage0RightingMode = 'hold' | 'foot' | 'shank' | 'recover';
export type Stage0GripState = 'stable' | 'partial' | 'rocking' | 'slipping' | 'lost';
export type Stage0ContactMode = 'flat' | 'heel' | 'lateral' | 'medial' | 'toe' | 'edge' | 'hold';

/**
 * Stage0 feed-forward grip pose. This is a geometric contact reference,
 * not a load target: Stage1 decides how much load each foot carries.
 */
export interface Stage0GripPose {
  side: 'l' | 'r';
  roll: number;
  pitch: number;
  arch: number;
  mfoot: number;
  contactMode: Stage0ContactMode;
  weight: number;
  source: 'feedforward' | 'terrain' | 'hold';
}

export interface ContactWrenchCone {
  mu: number;
  copMinX: number;
  copMaxX: number;
  copMinZ: number;
  copMaxZ: number;
  fzMin: number;
  fzMax: number;
  feasible: boolean;
  reason: string;
}

export interface Stage0FootState {
  side: 'l' | 'r';
  active: boolean;
  contact: boolean;
  state: 'airborne' | 'touchdown' | 'loaded' | 'slipping';
  sensor: FootSensorReading;
  footX: number;
  footY: number;
  footZ: number;
  copX: number;
  copZ: number;
  copValid: boolean;
  halfX: number;
  halfZ: number;
  fz: number;
  load: number;
  anchorActive: boolean;
  anchorError: number;
  copPermit: boolean;
  copPermitReason: string;
  gripLevel: Stage0GripLevel;
  gripOk: boolean;
  gripReason: string;
  flat: boolean;
  footTilt: number;
  contactArea: number;
  soleNormalWorld: [number, number, number];
  footWorldRoll: number;
  footWorldPitch: number;
  groundNormalWorld: [number, number, number];
  groundRoll: number;
  groundPitch: number;
  footRollTarget: number;
  footPitchTarget: number;
  footRollTargetError: number;
  footPitchTargetError: number;
  footPoseError: [number, number, number];
  footAngularVelocity: [number, number, number];
  footOrientationWeight: number;
  footRelRoll: number;
  footRelPitch: number;
  ankleRefReady: boolean;
  ankleRef0: number;
  ankleRef2: number;
  gripPose: Stage0GripPose;
  footRollError: number;
  footPitchError: number;
  footRefReady: boolean;
  footTarget: [number, number, number];
  footOrientationTarget: [number, number];
  footTargetWeight: number;
  supportPolygon: Array<{ x: number; z: number }>;
  contactPatch: FootSensorReading['contactPoints'];
  contactWrench: FootSensorReading['contactWrench'];
  supportPolygonArea: number;
  supportAreaRatio: number;
  supportAreaTrend: number;
  supportCenterX: number;
  supportCenterZ: number;
  contactAreaRatio: number;
  contactConfidence: number;
  frictionMargin: number;
  /** 足底转动（yaw 轴）摩擦能力/余量（公共抓地，供命令层/Stage1 共用）。 */
  yawMoment?: number;
  yawFrictionCap?: number;
  yawFrictionUse?: number;
  yawFrictionMargin?: number;
  yawSlip?: boolean;
  contactFxEst: number;
  slipSpeed: number;
  footRotationRate: number;
  gripState: Stage0GripState;
  gripStateReason: string;
  footOrientationAllowed: boolean;
  gripFootWeight: number;
  cwcMargin: number;
  cwcMarginReason: string;
  rightingMode: Stage0RightingMode;
  rightingReason: string;
  edgeLoad: { medial: number; lateral: number; toe: number; heel: number };
  cwc: ContactWrenchCone;
  supportMinX: number;
  supportMaxX: number;
  supportMinZ: number;
  supportMaxZ: number;
  frictionUse: number;
  slip: boolean;
  footAngVel: number;
  cwcOk: boolean;
  cwcReason: string;
  supportOk: boolean;
  allowedCoPX: number;
  allowedCoPZ: number;
  copMarginNorm: number;
  ankleReserve: number;
}

export interface Stage0State {
  q: Float64Array;
  qd: Float64Array;
  comX: number;
  comY: number;
  comZ: number;
  comVX: number;
  comVY: number;
  comVZ: number;
  contactFx: number;
  feet: [Stage0FootState, Stage0FootState];
  supportNormal: [number, number, number];
  supportRoll: number;
  supportPitch: number;
  pelvisRoll: number;
  pelvisPitch: number;
  frameRollError: number;
  framePitchError: number;
  rightingMode: Stage0RightingMode;
  /** 只读支撑能力快照（CoP/摩擦/力矩余量、capture/XCoM margin、支撑凸包） */
  capability?: SupportCapabilitySnapshot;
  /** 只读全身动量快照（CoM、角动量 L/Ldot、CMP、上身 COM/L） */
  momentum?: Stage0MomentumSnapshot;
  /** 持物时的人+物合系统快照（无持物时不设置） */
  whole?: WholeBodyState;
}

export interface PoseRef {
  qRef: Float64Array;
  source: 'ik' | 'anchor' | 'motion';
}

export interface SupportTarget {
  fzL: number;
  fzR: number;
  copL: number;
  copR: number;
  copZL: number;
  copZR: number;
  wrenches: number[][];
  feasible: boolean;
}

export interface FrameRefs {
  pose: PoseRef;
  support: SupportTarget;
}

export interface ContactWrench {
  fx: number;
  fy: number;
  fz: number;
  mx: number;
  my: number;
  mz: number;
}

export interface Stage1Out {
  W_L: ContactWrench;
  W_R: ContactWrench;
  fzL: number;
  fzR: number;
  copL: number;
  copR: number;
  copZL: number;
  copZR: number;
  supportScale: number;
  copResidual: number;
  ankleReserveUsed: number;
  gripBudget: number;
  footPoseBudget: number;
  hipTauReserveL: number;
  hipTauReserveR: number;
  kneeTauReserveL: number;
  kneeTauReserveR: number;
  hipScaleL: number;
  hipScaleR: number;
  kneeScaleL: number;
  kneeScaleR: number;
  feasible: boolean;
}
