// ============================================================
// squad/State —— 执行层命令状态（重写 P4；队长层）
// ============================================================
// 真源：引擎 `engine/OrderWriter` 的 SquadOrder（命令轨）；
// 本文件 = 队长执行态（路径缓存/锚点滞回/生命周期）——由 squad/SquadCore 持有与推进。
// UI/探针只读口 = `engine/SquadView`（旧黑板已删）。
// ============================================================

import type { SquadOrderKind, TacticalOrder } from '../../../entity/SwarmUnit';
import type { SquadOrder } from '../engine/contracts';
import { GAME_MIN } from '../SwarmConfig';

/** 队长执行态（路径缓存 / 锚点滞回 / 时序） */
export interface SquadOrderState {
  squadId: number;
  order: TacticalOrder;
  issuedAt: number;
  /** 截止（秒；到期回落本地自主） */
  until: number;
  /** 命令来源（引擎命令优先；玩家令同链） */
  source: 'engine' | 'player';
  /** ★ 小队执行状态标签（用户定 2026-09-27；简单口径）：保护/驻守/巡逻/行军——
   *  状态只做一件事：**不停调用长/短寻路走向该状态目标**（其余不驱动运动）。 */
  execState?: 'march' | 'hold' | 'patrol' | 'protect' | 'assault';
  /** 生效时刻（秒；startAfter 延迟发动） */
  notBefore: number;
  /** 等信号 id（undefined = 无需） */
  signal?: number;
  /** 路径求解时的目标点（位移 > RETARGET_DIST → 重算） */
  pathGoalX: number;
  pathGoalZ: number;
  pathGoalY?:number;
  /** 最近一次求解时刻（秒；超时刷新） */
  pathAt: number;
  /** 最近一次求解失败时刻（秒；失败冷却） */
  pathFailedAt: number;
  /** 寻路轨走廊（覆盖式；命令对象只读） */
  corridor?: { x: number; z: number; y?:number;layer?:'floor'|'roof'; climb?: boolean; climbPt?: { x: number; z: number; ux: number; uz: number; rise?: number; lx?: number; lz?: number; w?: number } }[];
  /** ★ 爬坡凭证（用户定 2026-09-26）：**挂在寻路上**——发路线时发放；
   *  直到"到达目标点并且下一个寻路接上"才回收（新路线替换/清空时更新）。 */
  climbCred?: { x: number; z: number; ux: number; uz: number; rise?: number; lx?: number; lz?: number; w?: number };
  /** ★ 路线游标（锁存：沿走廊单调推进的当前路点下标；新走廊→0，清路→undefined） */
  followIdx?: number;
  /** ★ M3：发布目标的**单调游标**（与行走游标 followIdx 分离；防“最近点回跳”） */
  tgtIdx?: number;
  /** 只对明确许可的短路段开放攀爬尝试，实际跨越仍由 CharacterCore 判定。 */
  forcedLeg?: boolean;
  /** 仅驻守时使用。首位给队长，其余为同一掩体的可达侧位。 */
  coverWall?: import('../../../entity/CoverEntity').CoverSite;
  coverSlots?: readonly { x: number; z: number }[];
  routeLeader?: number;
  escape?: boolean;
  watch?: { x: number; z: number; at: number; attempts: number };
  /** 最近一次求解时的队长位（位移 >12m → 从当前位置重算） */
  pathFromX?: number;
  pathFromZ?: number;
  /** 求解时的代价代次（掩体增删 → 代次变 → 重算偏好） */
  costStamp?: number;
  /** ★ 净推进停滞检测（S3b）：最近一次"有进展"的时刻与当时距目标距离（3s 无进展 → 重算） */
  stallAt?: number;
  stallD?: number;
}


/** 个体指令 TTL（游戏分钟） */
export const DIRECTIVE_TTL = 6 * GAME_MIN;
/** 队内保命线：个体 hpRatio 低于此值 → `fallback` 撤出 */
export const MEMBER_FALLBACK_HP = 0.3;

/** 引擎复合/原子令 → 执行板 kind 语义（导航/镜像同一份映射） */
export function boardKindOf(kind: SquadOrder['kind']): SquadOrderKind {
  switch (kind) {
    case 'act': case 'march': return 'advance';
    case 'defend': case 'garrison': return 'garrison';
    case 'protect': return 'protect';
    case 'patrol': return 'flank';
    default: return 'advance';
  }
}

/** 引擎令 → 执行态 order（TacticalOrder；protect 的 target = 保护点 G） */
export function toBoardOrder(o: SquadOrder): TacticalOrder {
  const kind = boardKindOf(o.kind);
  const target = o.kind === 'protect' && o.anchor ? { ...o.anchor } : { ...o.target };
  const out: TacticalOrder = {
    kind,
    target,
    mission: o.mission,
    seq: o.seq,
    threatX: o.threat?.x,
    threatZ: o.threat?.z,
  } as TacticalOrder;
  // ★ G5 例外（arch-guard 注明）：本文件是"引擎令 → 执行态"适配器，只**转发**引擎令自带 anchor，不产生锚
  if (o.anchor) out.anchor = { ...o.anchor };
  return out;
}

/** 由引擎令构建执行态（保留同令的路径缓存） */
export function stateFromOrder(squadId: number, order: SquadOrder, prev: SquadOrderState | null, now: number, ttl: number): SquadOrderState {
  const o = toBoardOrder(order);
  const sameKind = prev?.order.kind === o.kind && prev?.execState === order.state
    && prev?.order.mission === o.mission && prev.source === order.source;
  const near = !!prev?.order.target && !!o.target
    && Math.hypot(prev.order.target!.x - o.target.x, prev.order.target!.z - o.target.z,(prev.order.target!.y??0)-(o.target.y??0)) <= 1;
  const st: SquadOrderState = {
    squadId,
    order: o,
    issuedAt: now,
    until: 0,   // ★ 命令无 TTL（字段保留兼容 UI；用户定 2026-09-26）
    source: order.source === 'player' ? 'player' : 'engine',
    notBefore: now,
    pathGoalX: 0, pathGoalZ: 0, pathAt: 0, pathFailedAt: 0,
  };
  if (prev && sameKind && near) {
    st.pathGoalX = prev.pathGoalX;
    st.pathGoalZ = prev.pathGoalZ;st.pathGoalY=prev.pathGoalY;
    st.pathAt = prev.pathAt;
    st.pathFailedAt = prev.pathFailedAt;
    st.corridor = prev.corridor;
    st.followIdx = prev.followIdx;
    st.tgtIdx = prev.tgtIdx;
    st.routeLeader = prev.routeLeader;
    st.forcedLeg = prev.forcedLeg;
    st.escape = prev.escape;
    st.watch = prev.watch;
    st.climbCred = prev.climbCred;
    st.pathFromX = prev.pathFromX;
    st.pathFromZ = prev.pathFromZ;
    st.stallAt = prev.stallAt;
    st.stallD = prev.stallD;
    st.costStamp = prev.costStamp;
  }
  return st;
}
