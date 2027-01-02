// ============================================================
// SpaceTypes.ts —— 战场子空间契约（框架只依赖此接口）
// ============================================================
// 子空间 = 一座可独立进入/退出的战斗空间：自己拥有场景、相机、玩家、NPC/敌人、
// HUD 与结算，但由宿主（WorldMode / 对话 / 支线）统一挂载、暂停世界、回收资源。
// 后续支线空间只需注册一个新的 SpaceDefinition，不改 WorldMode。

import type * as THREE from 'three';
import type { GameSession } from '../../core/Session';
import type { FrameAssetSource } from '../../services/fx/AssetSource';
import type { TrialStats } from '../rabbit/TrialScore';
import type {InputBinding} from '../../platform/input/InputBinding';
import type {FxRuntime} from '../../fx';
import type {BulletInstanceSource} from '../../services/render/BulletRenderer';

export type SpaceOutcome = 'win' | 'lose' | 'exit' | 'steal' | 'defect';

export interface SpaceReward {
  itemId: string;
  count: number;
}

export interface SpaceResult {
  score: number;
  detail?: string;
  outcome: SpaceOutcome;
  /** 仅 outcome==='win' 且空间定义配置了 reward 时带出。 */
  reward?: SpaceReward;
  /** 单次领取的额外达标奖励（成功入背包后才记账）。 */
  bonusReward?: SpaceReward;
}

/** 宿主句柄：由会话层注入给空间实例。finish/cancel 幂等。 */
export interface SpaceHost {
  /** 正常结算并离开空间。 */
  finish(score: number, detail?: string, outcome?: Exclude<SpaceOutcome, 'exit'>): void;
  /** 主动退出（不结算）。 */
  cancel(): void;
}

/** 如何进入空间（由调用方/支线给出） */
export interface SpaceQuickSlotView {
  id: string; name: string; count: number; selected: boolean; key: string;
}

/** 宿主玩家系统桥：子空间复用大世界的背包、快捷栏道具与背包面板等。 */
export interface SpacePlayerSystems {
  toggleInventory(): boolean;
  isInventoryOpen(): boolean;
  isModalOpen?():boolean;
  presentHud?(hp:number,maxHp:number,dt:number):void;
  floatingText?(x:number,y:number,text:string,kind:string):void;
  moveSpeed?():number;
  getQuickSlots(): SpaceQuickSlotView[];
  selectQuickSlot(index: number): void;
  cycleQuickItem(dir: number): void;
  useSelectedItem(): boolean;
  isSelectedConsumable?():boolean;
  cancelQuickSlot?():void;
  getSelectedItemId(): string | null;
  getItemCount(itemId: string): number;
  grantItem(itemId: string, count: number): boolean;
  removeItem(itemId: string, count: number): boolean;
}

export interface SpaceEnemyDef {
  id: string;
  name: string;
  asset: FrameAssetSource | null;
  hp: number;
  attackPower: number;
  attackType: 'melee' | 'ranged';
  scale: number;
}

export interface SpaceProjectilePresentation {
  readonly texture?:THREE.Texture|null;
  sync(dt:number,sources:ArrayLike<BulletInstanceSource>,camera:THREE.Camera):void;
  dispose():void;
}
export interface SpaceFxSource {
  runtime(scene:THREE.Scene):FxRuntime;
  projectiles(scene:THREE.Scene,capacity:number):SpaceProjectilePresentation;
}
export interface SpaceOpenOptions {
  renderer: THREE.WebGLRenderer;
  /** The single live world input binding; standalone previews own an equivalent binding. */
  binding?:InputBinding|null;
  /** The existing authored world effects and bullet art, scoped to this scene. */
  fxSource?:SpaceFxSource;
  stats: () => TrialStats;
  session?: GameSession | null;
  /** 兔头等 NPC 的头贴素材（缺省时用程序化外观）。 */
  asset?: FrameAssetSource | null;
  /** 主角贴图素材（方块空间等需要显示原主角时传入）。 */
  protagonistAsset?: FrameAssetSource | null;
  /** 旧敌军名册素材/数值（供方块空间复用旧敌人表现与逻辑）。 */
  enemies?: SpaceEnemyDef[];
  /** 宿主正常玩法的按键/背包/快捷栏系统（存在时子空间沿用主游戏操作）。 */
  systems?: SpacePlayerSystems;
  /** 空间结束（正常结算或退出）后回调，宿主据此恢复世界。 */
  onClose?: (result: SpaceResult) => void;
}

/** 可运行的空间实例（由 WorldMode 逐帧 update/render） */
export interface BattlefieldSpace {
  readonly id: string;
  readonly title: string;
  readonly hint?: string;
  mount(root: HTMLElement, host: SpaceHost, opts: SpaceOpenOptions): void;
  update(dt: number): void;
  render(): void;
  dispose(): void;
}

export type BattlefieldSpaceFactory = (opts: SpaceOpenOptions) => BattlefieldSpace;

export interface SpaceDefinition {
  id: string;
  title: string;
  hint?: string;
  /** 通关奖励（任意调用方/支线都按此处统一发放）。 */
  reward?: SpaceReward;
  /** 单次领取的额外达标奖励（成功入背包后才记账）。 */
  bonusReward?: SpaceReward;
  /** Items scoped to this scene, removed on exit by the host, never by scene code. */
  temporaryItemIds?:readonly string[];
  factory: BattlefieldSpaceFactory;
}
