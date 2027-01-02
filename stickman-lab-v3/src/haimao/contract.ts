/** Worker 两端唯一的数据约定。三维坐标均为以出生点 XZ 为原点的海猫物理米，时间为秒。 */
import type { AttackKind } from '../core/combat/combatArena';

/** 主地图每 9 米等于骨架 1 米，整个人物与武器、碰撞和出手点保持相同比例。 */
export const METRES_PER_GAME_UNIT = 1 / 9;
export const PLAYER_RANGE_M = 50;
export const HAIMAO_RANGE_M = 100;
export type Point = { x: number; y: number; z: number };
export type Target = 'player' | 'ship';
export type Observation = Point & { vx: number; vz: number; available: boolean };
export type SceneSample = {
  player: Observation & { viewX: number; viewZ: number };
  ship: Observation;
};
export type HeightPatch = {
  x: number; z: number; size: number; spacing: number;
  /** 低层高度；第二层的顶面和底面仅在存在盖板时为有限值。 */
  values: Float32Array;
  roof?: Float32Array;
  ceiling?: Float32Array;
  referenceY?: number;
};
/** 局部作用点绑定骨骼，冲量仍沿场景轴。跨线程有一帧延迟时也不会打到另一侧。 */
export interface BodyImpulse {
  bone: number;
  kind?: 'bullet' | 'character' | 'fire';
  localPoint: Point;
  impulse: Point;
}
/** 首帧同步一次碰撞形状，主游戏按姿态更新运动学代理。 */
export interface HitPart {
  bone: number;
  key: string;
  offset: Point;
  shape: {type:'capsule'; halfHeight:number; radius:number} | {type:'cuboid'; hx:number; hy:number; hz:number};
}
export type Request = SceneSample & {
  impulses?: BodyImpulse[];
  dt: number;
  near?: HeightPatch;
  far?: HeightPatch;
};
export type CombatSignal =
  | { type: 'hit'; target: Target; kind: AttackKind; damage: number; at: Point }
  | { type: 'release'; kind: AttackKind; at: Point }
  | { type: 'explode'; kind: AttackKind; at: Point; radius: number }
  | { type: 'reassemble'; cause: 'stuck' | 'fall' | 'impact'; at: Point };

export interface Pose {
  /** 同骨架索引，每个刚体按 xyz + xyzw 记录位姿，不跨线程传递引擎对象。 */
  bones: Float32Array;
  center: Point;
  baseY: number;
  yaw: number;
  grip: number;
  prop: { kind: 'knife' | 'bomb'; hand: 'l' | 'r'; reveal: number } | null;
  scatter: number;
}
export interface Frame {
  rig?: HitPart[];
  time: number;
  steps: number;
  motion: string;
  attack: AttackKind | null;
  target: Target;
  /** 收招和等待重心稳定时也显示当前动作原因。 */
  stage: string;
  pose: Pose;
  /** 表现只读。蓄力进度和锁向由招式计算，半径沿用判定的物理米，跳跃只标落点。 */
  warning: { from: Point; to: Point; progress: number; locked: boolean } & (
    { kind:'jump' } | { kind:'dash' | 'swordWave' | 'bombThrow'; radius:number }
  ) | null;
  projectiles: (Point & {
    id:number; kind:'swordWave' | 'bomb'; vx:number; vy:number; vz:number; spin:number;
    to:Point; radius:number; progress:number; target:Target;
  })[];
  signals: CombatSignal[];
}
