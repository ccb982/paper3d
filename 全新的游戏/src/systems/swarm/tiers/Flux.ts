// ============================================================
// swarm/tiers/Flux —— 档间交接编排（L1→L2 物化唯一转换口）
// ============================================================
// ★ 2026-12-08 死代码清理（判据：grep 全项目无消费者）：
//   删除 demoteToL2 / promoteToL3 / collapseToL1 / syncRoster —— 全部无调用方。
//   ⇒ L3↔L2 的换载体走 **SwarmTierPort.promote/demote**（SwarmSystem → WorldSpawner），
//     这里只保留**活的** L1→L2 展开（expandFromL1）。
//   语义：L1 成员 = 名册；L1→L2 时优先"对象仓取出复用"，否则按预留槽物化到代理池。
//   幂等：已在目标状态的成员不重复搬；任一步失败 → false（调用方保持原档，不半途丢人）。
// ============================================================

import { spawnFromMember } from './carry';
import { SWARM } from '../SwarmConfig';
import type { TierCarry, TierHandover, TierSpawnData } from './contracts';

/** 搬运原子口（接线层注入；只搬载体，不做决策） */
export interface TierFluxPorts {
  /** L3：是否有该 uid 实体（幂等检查） */
  hasEntity(uid: number): boolean;
  /** L2→L3：**显示**实体（复用既有对象，不重建） */
  showEntity(uid: number): boolean;
  /** 离开 L1：**取出复用**（对象仓优先）；false = 仓里没有（调用方物化） */
  unstashEntity(uid: number): boolean;
  /** 池：是否有该 uid（幂等检查；旧 L2 代理路径兼容用） */
  hasInPool(uid: number): boolean;
  /** 池：物化并**挂回既有队**（data.squadId/formSlot 决定归属） */
  putToPool(data: TierSpawnData): boolean;
}

export class Flux implements TierHandover {
  constructor(private readonly ports: TierFluxPorts) {}

  /** L1→L2：**取出复用**优先（对象仓 → 既有实体 → 池），无才按预留槽物化 */
  expandFromL1(c: TierCarry): boolean {
    let ok = true;
    for (const m of c.members) {
      if (m.uid > 0 && this.ports.hasEntity(m.uid)) {
        if (!this.ports.showEntity(m.uid)) { ok = false; break; }
        continue;
      }
      if (m.uid > 0 && this.ports.hasInPool(m.uid)) continue;   // 旧池路径：已在 L2
      if (m.uid > 0 && this.ports.unstashEntity(m.uid)) continue; // ★ 对象仓取出复用（不重建）
      if (!this.ports.putToPool(spawnFromMember(c, m))) { ok = false; break; }
    }
    return ok;
  }
}

let impl: TierHandover | null = null;

/** 接线层注入（main）；传 null = 关闭档间转换（安全默认：不动） */
export function setTierHandover(h: TierHandover | null): void {
  impl = h;
}

export function tierHandover(): TierHandover | null {
  return impl;
}

/** 创建分档：按到焦点（舰/玩家取近）距离自动选档——创建与转换同门。
 *  阈值单源 = `SWARM.L3_RADIUS`（近）/ `SWARM.L2_RADIUS`（远）；超出 = L1（队长单点+名册）。 */
export function tierForDistance(d: number): 'L1' | 'L2' | 'L3' {
  if (d <= SWARM.L3_RADIUS) return 'L3';
  if (d <= SWARM.L2_RADIUS) return 'L2';
  return 'L1';
}
