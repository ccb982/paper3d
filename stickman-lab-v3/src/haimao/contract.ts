/** Worker 两端唯一的数据约定。三维坐标均为以出生点 XZ 为原点的海猫物理米，时间为秒。 */
import type { AttackKind } from '../core/combat/combatArena';

export const METRES_PER_GAME_UNIT = 1 / 3;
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
  values: Float32Array;
};
export type Request = SceneSample & {
  dt: number;
  near?: HeightPatch;
  far?: HeightPatch;
};
export type CombatSignal =
  | { type: 'hit'; target: Target; kind: AttackKind; damage: number; at: Point }
  | { type: 'release' | 'explode'; kind: AttackKind; at: Point }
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
  time: number;
  steps: number;
  motion: string;
  attack: AttackKind | null;
  target: Target;
  pose: Pose;
  warning: { from: Point; to: Point; kind: 'dash' | 'jump' | 'swordWave' | 'bombThrow' } | null;
  projectiles: (Point & {id: number; kind: 'swordWave' | 'bomb'; vx: number; vz: number})[];
  signals: CombatSignal[];
}
