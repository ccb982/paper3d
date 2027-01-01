import { WALKABLE_STEP_HEIGHT } from '../terrain/terrainMap';
import { HAIMAO_RANGE, type CombatWeapon, type RangedKind } from '../combat/combatArena';

export interface TargetSnapshot {
  x: number; z: number; groundY: number;
  vx: number; vz: number; speed: number;
  alive?: boolean;
  aimHeight?: number;
}

export interface ChasePoint { x: number; y: number; z: number }
export interface Intercept extends ChasePoint {
  /** 预测提前量、预计抵达时间（秒）和所选位置的相对威胁值。 */
  lead: number;
  eta: number;
  score: number;
  attackNow?: boolean;
  ranged?: RangedKind;
  reposition?: boolean;
}

export const DEFAULT_CHASE_CONFIG = {
  worldScale: 1,
  projectileScale: 1,
  /** 前摇中持续跟踪，调度时仅预瞄最后的锁定窗口。实验室默认起手即锁定。 */
  aimLockTime: Infinity,
  stepHeight: WALKABLE_STEP_HEIGHT,
  farJumpDist: 50,
  farDashDist: 20,
  attackRange: HAIMAO_RANGE,
  rangedMin: 1.05,
  /** 实验玩家的主动射击距离，接入真实玩家时由武器配置提供。 */
  playerRange: 50,
  /** 处于玩家射程内且剑气通畅时，先持剑连续压进，再考虑停下来换弹。 */
  swordWalkSteps: 32,
  /** 剑气收招后至少再完成两步，之后才主动换武器或发起大位移。 */
  swordFollowSteps: 2,
  /** 走得通时，投完弹或刚拿剑先向下一次射击位置推进，避免站在原地反复取物。 */
  advanceBeforeEquip: 4,
  /** 远处有掩体，空手连续接近这么多步后可停步投弹。即将小跳仍先过障。 */
  approachSteps: 12,
  hopApproach: 1.6,
  hopWhileSwinging: 0.75,
  dashMin: 2.5,
  hopMax: 5,
  dashMax: 8,
  faceTol: 0.65,
  replanInterval: 1,
  maxLead: 4,
  stopDist: 0.12,
  /** 游戏侧可要求有路时主动接近，再进入近战；实验室保留原来的攻击距离策略。 */
  meleeWalkDistance: Infinity,
  attackLead: 0.16,
  attackDuration: 0.38,
  maxJumpArc: 4,
  jumpStandOff: 24,
  jumpMax: 36,
  predictWalkSpeed: 0.187,
};
export type ChaseConfig = typeof DEFAULT_CHASE_CONFIG;

export type ChaseActionKind = ChaseAction['kind'];
export type ChaseReason =
  | 'EQUIP' | 'ATTACK' | 'ATTACK_ALIGN' | 'JUMP_HEIGHT_UP' | 'JUMP_HEIGHT_DOWN' | 'JUMP_FAR'
  | 'REPOSITION' | 'HOP_OBSTACLE' | 'DASH_MID' | 'DASH_FAR' | 'WALK_NEAR' | 'DETOUR' | 'HOLD' | 'RECOVER' | 'WALK_ALIGN';

interface OrderBase {
  from: ChasePoint;
  distance: number;
  reason: ChaseReason;
  /** 只用于后续拦截估计，绝不能据此释放动作。 */
  duration: number;
}

interface Directed extends OrderBase { to: ChasePoint; endYaw: number }

export type JumpAction = Directed & { kind: 'jump' | 'hop'; arcHeight: number };
export type EquipAction = Directed & { kind: 'equip'; weapon: 'knife' | 'bomb' };
export type AttackAction = Directed & { kind: 'attack'; ranged?: RangedKind; lead: number };
export type ChaseAction =
  | JumpAction | AttackAction | EquipAction
  | (Directed & { kind: 'walk'; stepYaw: number; wave?: AttackAction })
  // 冲刺只有派发条件，没有目标坐标、终点朝向或路线。
  | (OrderBase & { kind: 'dash' });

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
  canHop: boolean;
  canDash: boolean;
  canTurn: boolean;
  /** 近战触及距离。远程招式另按各自的射程、弹速和地形判断。 */
  weaponReach: number;
  ranged?: {
    preferred: RangedKind; ready: boolean; weapon: CombatWeapon;
    walking?: boolean; walkSteps?: number; followingWave?: boolean; advanceBeforeEquip?: boolean;
  };
  attackDuration?: number;
  attackLead?: number;
}

export interface ChaseInput {
  robot: ChaseRobotState;
  target: TargetSnapshot | null;
  caps: ChaseCapabilities;
}
