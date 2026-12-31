// 海猫追击 · 公共类型与默认配置（见 docs/海猫追击-架构设计.md §4）
export interface TargetSnapshot {
  x: number; z: number; groundY: number;
  vx: number; vz: number; speed: number;
  alive?: boolean;
}

export interface ChaseConfig {
  worldScale: number;
  stepHeight: number;
  /** 远距阈值：> 此值优先跳跃（世界米，默认 8m） */
  farJumpDist: number;
  dashMin: number;
  dashMax: number;
  attackHysteresis: number;
  faceTol: number;
  replanInterval: number;
  targetShift: number;
  jumpSquats: number;
  maxLead: number;
  stopDist: number;
  attackLead: number;
  attackDuration: number;
  turnRate: number;
  stuckTime: number;
  stuckDist: number;
  maxCommitTime: number;
  maxJumpArc: number;
  /** 远距跳落点与目标保留的距离（给后续冲刺/步行留出空间）。 */
  jumpStandOff: number;
  /** 预测拦截提前量用的模式速度（世界米/秒） */
  predictJumpSpeed: number;
  predictDashSpeed: number;
  predictWalkSpeed: number;
}

export const DEFAULT_CHASE_CONFIG: ChaseConfig = {
  worldScale: 1,
  stepHeight: 0.5,
  farJumpDist: 8.0,
  dashMin: 2.5,
  dashMax: 8.0,
  attackHysteresis: 0.35,
  faceTol: 0.65,
  replanInterval: 0.22,
  targetShift: 1.6,
  jumpSquats: 2,
  maxLead: 0.55,
  stopDist: 0.35,
  attackLead: 0.22,
  attackDuration: 0.45,
  turnRate: 2.4,
  stuckTime: 1.5,
  stuckDist: 0.15,
  maxCommitTime: 10,
  maxJumpArc: 12,
  jumpStandOff: 5.5,
  predictJumpSpeed: 12,
  predictDashSpeed: 9,
  predictWalkSpeed: 1.2,
};

export type ChaseActionKind = 'walk' | 'dash' | 'jump' | 'turn' | 'attack';
export type ChaseReason =
  | 'ATTACK' | 'ATTACK_ALIGN' | 'JUMP_HEIGHT_UP' | 'JUMP_HEIGHT_DOWN' | 'JUMP_FAR'
  | 'DASH_MID' | 'WALK_NEAR' | 'DETOUR' | 'HOLD' | 'RECOVER' | 'TURN_ALIGN' | 'JUMP_ALIGN' | 'WALK_ALIGN';

export interface ChasePoint { x: number; y: number; z: number; }

export interface ChaseAction {
  kind: ChaseActionKind;
  from: ChasePoint;
  to: ChasePoint;
  distance: number;
  reason: ChaseReason;
  /** 跳跃前置蹲起次数（固定 2，少一次都不允许起跳） */
  squats?: number;
  /** 走/冲刺：|Δh|≤0.5m 随地形自动抬升 */
  followTerrain?: boolean;
  /** 跳跃抛物线所需净空高度（预览/执行参考） */
  arcHeight?: number;
  /** 转向动作：需要的有符号 yaw 增量（rad） */
  turnDelta?: number;
}

export interface ChaseDecision {
  type: ChaseActionKind | 'hold' | 'recover';
  reason: ChaseReason;
  action?: ChaseAction;
  aim?: { x: number; z: number };
  predicted: { x: number; z: number; lead: number };
  targetDistance: number;
  deltaH: number;
  committed: boolean;
  actionId: number;
  actionIndex: number;
  actionCount: number;
  replanCount: number;
  stuckCount: number;
}

export interface ChaseRobotState {
  x: number; z: number; y: number;
  yaw: number;
  /** 非空=安全门拒绝原因：倒地/重组/召唤/下盘未稳等 */
  notReadyReason?: string | null;
  /** 目标（橙色玩家）是否处于可攻击状态 */
  canStartAttack?: boolean;
}

export interface ChaseCapabilities {
  canAttack: boolean;
  canJump: boolean;
  canDash: boolean;
  canTurn: boolean;
  weaponReach: number;
  attackDuration?: number;
}

export interface ChaseInput {
  dt: number;
  robot: ChaseRobotState;
  target: TargetSnapshot | null;
  caps: ChaseCapabilities;
}
