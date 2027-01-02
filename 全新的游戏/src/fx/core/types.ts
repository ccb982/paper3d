// ============================================================
// src/fx/core/types.ts —— 特效运行时的纯数据契约
// ============================================================
// 禁止 import 'three'：这一层要能在 Node / Worker / 测试里跑。
// 游戏内唯一的特效播放器是 src/fx；本文件只描述"要播什么"，
// 不涉及任何 GPU / Three 类型。
// ============================================================

/** 当前已接入统一运行时（src/fx）的效果种类 */
export type FxEffectKind = 'explosion' | 'moon' | 'pickupGlow' | 'beam' | 'hit' | 'studio';

/** 世界坐标点（纯数据，不依赖 Three.Vector3） */
export interface FxPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 编辑器爆炸组，radius 为游戏判定半径，坐标为实际爆心。 */
export interface FxExplosionSpec {
  readonly kind: 'explosion';
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
}

/** 拾取金色粒子（8 粒子向外飞散 + 上浮 + 淡出，约 0.6s） */
export interface FxPickupGlowSpec {
  readonly kind: 'pickupGlow';
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 无人机激光束（外红内白 + 两端光斑，默认 0.55s） */
export interface FxBeamSpec {
  readonly kind: 'beam';
  /** Optional released visual preset; omitted keeps the existing drone presentation. */
  readonly groupId?: 'drone-beam'|'sentinel-beam'|'morton-magic-beam'|'haimao-sight'|'haimao-edge';
  readonly start: FxPoint;
  readonly end: FxPoint;
  /** 生命时长（秒，默认 0.55） */
  readonly lifetime?: number;
  /** 束宽（世界单位，默认 5） */
  readonly width?: number;
  /** 射出点光斑尺寸（默认 0.5） */
  readonly originSize?: number;
  /** 击中点光斑尺寸（默认 0.75） */
  readonly hitSize?: number;
}

/** 击中特效（形状/烘焙图像由 configureHitEffects 预置，spec 只描述位置与尺寸） */
export interface FxHitSpec {
  readonly kind: 'hit';
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 世界尺寸（quad 边长，默认 1.5） */
  readonly worldSize?: number;
}

// Assets are addressed by stable group ID, never an editor filename or UI object.
export interface FxStudioSpec {
  readonly kind:'studio';
  readonly groupId:string;
  readonly x:number; readonly y:number; readonly z:number;
  readonly scale?:number; readonly angle?:number;
  readonly space?:'billboard'|'ground'|'upright';
  readonly quality?:'mobile'|'full';
  readonly seed?:number;
  /** Start in the authored timeline after a skipped world tick. */
  readonly elapsed?:number;
  /** 由游戏每帧推进的弹道，拖尾从当前速度和向下的重力加速度回溯。 */
  readonly trajectory?: Readonly<{age:number;vx:number;vy:number;vz:number;gravity:number}>;
  /** World-only height binding; only for a single authored ground field ring.
   * The editor's material and shape remain unchanged. */
  readonly groundSurface?:(x:number,z:number)=>number;
  /** Game-owned persistent effect: continuous playback until dispose. */
  readonly sustain?:boolean;
  /** Nonessential landscape ambience may be reclaimed for a gameplay cue. */
  readonly ambient?:boolean;
}
export interface FxStudioHandle extends FxHandle {
  readonly kind:'studio'; readonly active:boolean; readonly visible?:boolean;
  setPosition(x:number,y:number,z:number):void;
  /** Instance-only intensity (0..1); no shader recompilation. */
  setStrength(strength:number):void;
  /** Rescale a generic Studio lease in place without restarting its animation. */
  setScale?(scale:number,verticalRatio?:number,worldExtent?:number):void;
  /** Optional orientation for shared procedural billboards (degrees). */
  setAngle?(angle:number):void;
}
export type FxSpawnSpec = FxExplosionSpec | FxPickupGlowSpec | FxBeamSpec | FxHitSpec | FxStudioSpec;

/** spawn 返回的句柄：只负责撤销这一次实例，不动运行时本身 */
export interface FxHandle {
  readonly kind: FxEffectKind;
  dispose(): void;
}

/** 光束句柄：光束是"持续效果"，端点每帧可能变（目标移动） */
export interface FxBeamHandle extends FxHandle {
  /** 是否还在播（播完自动归还池，之后 active=false） */
  readonly active: boolean;
  /** 刷新两端（起点 = 施法者，终点 = 受击点/目标当前位置） */
  setEndpoints(start: FxPoint, end: FxPoint): void;
  /** 用外部动作进度接管时间轴，调用者需在动作结束时 dispose。 */
  setProgress?(progress:number):void;
}
