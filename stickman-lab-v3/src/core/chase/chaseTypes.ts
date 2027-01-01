export interface TargetSnapshot {
  x: number; z: number; groundY: number;
  vx: number; vz: number; speed: number;
  alive?: boolean;
}

export interface ChasePoint { x: number; y: number; z: number }
export interface Intercept extends ChasePoint {
  /** 预测提前量、预计抵达时间（秒）和所选位置的相对威胁值。 */
  lead: number;
  eta: number;
  score: number;
  attackNow?: boolean;
}

export const DEFAULT_CHASE_CONFIG = {
  worldScale: 1,
  stepHeight: 0.5,
  farJumpDist: 8,
  dashMin: 1.05,
  dashWindup: 1.30,
  dashMax: 8,
  faceTol: 0.65,
  turnStep: 0.45,
  replanInterval: 1,
  maxLead: 4,
  stopDist: 0.12,
  attackLead: 0.16,
  attackDuration: 0.38,
  maxJumpArc: 4,
  jumpStandOff: 5.5,
  predictJumpSpeed: 12,
  predictDashSpeed: 9,
  predictWalkSpeed: 0.187,
};
export type ChaseConfig = typeof DEFAULT_CHASE_CONFIG;

export type ChaseActionKind = 'walk' | 'dash' | 'jump' | 'turn' | 'attack';
export type ChaseReason =
  | 'ATTACK' | 'ATTACK_ALIGN' | 'JUMP_HEIGHT_UP' | 'JUMP_HEIGHT_DOWN' | 'JUMP_FAR'
  | 'DASH_MID' | 'WALK_NEAR' | 'DETOUR' | 'HOLD' | 'RECOVER' | 'WALK_ALIGN';

export interface ChaseAction {
  kind: ChaseActionKind;
  from: ChasePoint;
  to: ChasePoint;
  distance: number;
  reason: ChaseReason;
  followTerrain?: boolean;
  arcHeight?: number;
  turnDelta?: number;
  /** 已由路线规划层量化。执行器与每个步态周期均不再查询玩家。 */
  stepYaw?: number;
  endYaw: number;
  /** 只用于后续拦截估计，绝不能据此释放动作。 */
  duration: number;
}

/** 同一次规划的动作共享同一个不可变的拦截点。队尾最先执行。 */
export interface ChaseOrder {
  readonly version: number;
  readonly goal: Intercept;
  readonly action: ChaseAction;
}

export interface ChaseDecision {
  type: ChaseActionKind | 'hold' | 'recover';
  reason: ChaseReason;
  action?: ChaseAction;
  aim?: { x: number; z: number };
  predicted: Intercept | null;
  targetDistance: number;
  deltaH: number;
  committed: boolean;
  actionId: number;
  replanCount: number;
}

export interface ChaseRobotState extends ChasePoint {
  yaw: number;
  /** y 为实际支撑高度，和局部物理重心高度无关。 */
  notReadyReason?: string | null;
  canStartAttack?: boolean;
}

export interface ChaseCapabilities {
  canAttack: boolean;
  canJump: boolean;
  canDash: boolean;
  canTurn: boolean;
  weaponReach: number;
  attackDuration?: number;
  attackLead?: number;
}

export interface ChaseInput {
  robot: ChaseRobotState;
  target: TargetSnapshot | null;
  caps: ChaseCapabilities;
}
