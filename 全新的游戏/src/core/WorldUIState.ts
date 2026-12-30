// ============================================================
// WorldUIState.ts —— 世界 UI 状态接口
// 类型化 WorldUIManager.update 参数，防止"上帝上下文"膨胀。
// 所有字段由 WorldMode 每帧构造，WorldUIManager 只读消费。
// ============================================================

import type { EntityBase } from '../entity/EntityBase';
import type { QuickSlotView } from '../services/ui/QuickSlotPanel';
import type {AllySupport} from '../systems/ally/AllyProgression';

export interface WorldUIState {
  relays?: readonly { x: number; z: number; online: boolean }[];
  /** Global successful repairs, not just the nearby loaded map nodes. */
  connectedRelays?:number;
  allySupport?:AllySupport;
  chests?: readonly import('../systems/world/WorldChests').WorldChest[];
  /** 玩家世界坐标（小地图用） */
  playerPosition: { x: number; z: number };
  /** 相机偏航角（小地图用） */
  cameraYaw: number;
  /** 所有实体列表（小地图标记用） */
  entities: EntityBase[];
  /** ★ 蜂群代理（远层敌人）位置源：**引用池本体、零分配只读遍历**。
   *  为什么需要：35m 外的敌人只是代理、不在 EntityManager 里 → 只喂 entities
   *  的话小地图/大地图实际只能看到 35m 内的敌人（用户 2026-09-15 反馈
   *  "地图显示敌人的距离很小"）。池引用稳定，起止以 count 为准。 */
  swarm?: {
    readonly x: Float32Array;
    readonly z: Float32Array;
    readonly count: number;
  } | null;
  /** 玩家血量状态 */
  playerStats: { hp: number; maxHp: number };
  playerEffects?: readonly import('../services/combat/EffectSystem').ActiveEffect[] | null;
  /** ★ 舰船世界坐标（场景方位提示 NavHints：方向 + 距离；null = 无舰船）。
   *  直接传 ShipEntity.position（稳定对象）→ 零每帧分配。 */
  shipPosition?: { x: number; z: number } | null;
  /** ★ 弹药槽（左下角 QuickSlotPanel：6 格，基础子弹不占栏） */
  quickSlots: QuickSlotView[];
  /** 友军列表（包含随行装备和玩家放置物；同一份快照供 HUD / 详情页消费）。 */
  allies: import('../services/ui/AllyHud').AllyHudEntry[];
  /** 附近可交互物品（可选） */
  nearbyItem?: { itemId: string; distance: number } | null;
}
