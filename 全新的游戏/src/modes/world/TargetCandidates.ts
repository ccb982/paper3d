// ============================================================
// TargetCandidates —— 敌人索敌候选构建（从 WorldMode 拆出；2026-09-19）
// ============================================================
// ★ 优先级（2026-12-01 用户定调，从高到低）：
//   ① 城墙（玩家 cover；自身 TAUNT 半径内，吸仇恨）
//   ② 祖宗（玩家站桩友军；TAUNT 半径内，吸仇恨）
//   ③ 墙 / 玩家 / 舰船 —— 同优先级，三者按距离近→远排队
//   ④ 无人机（跟随友军，最低）
// ★ 候选槽位复用，选中后保留 actor 引用；带 radius 的槽位 = "吸仇恨目标"（retarget 依此强制切目标），
//   其余 radius 必须 undefined（普通目标）。
// ============================================================

import type { AllyBase } from '../../entity/ally/AllyBase';
import type { CoverEntity } from '../../entity/CoverEntity';
import type { EnemyBase } from '../../entity/EnemyBase';
import type { ShipEntity } from '../../entity/ShipEntity';
import type { Player } from '../../entity/player/Player';
import type { TargetCandidate } from '../../systems/ai/behaviors';
import type {EntityBase} from '../../entity/EntityBase';
import { COVER_TAUNT_RADIUS, SENTINEL_TAUNT_RADIUS } from '../../systems/spawn/WorldSpawner';

export interface TargetCandidateHost {
  /** 玩家所有建造物（城墙 / 墙）；只统计 hp > 0 的 */
  covers: CoverEntity[];
  drones: AllyBase[];
  ship: ShipEntity | null;
  player: Player | null;
  /** 仅探索阶段舰船参与（结算后不再嘲讽） */
  explore: boolean;
  preferShip?:boolean;
}

function writeCandidate(s:TargetCandidate,a:EntityBase):void{
  const p=a.position;s.x=p.x;s.y=p.y;s.z=p.z;s.aimY=a.hitAnchorY();s.actor=a;
}

export function buildEnemyTargetCandidates(
  out: TargetCandidate[],
  slots: TargetCandidate[],
  enemy: EnemyBase,
  host: TargetCandidateHost,
): TargetCandidate[] {
  const ep = enemy.position;
  out.length = 0;
  let sentinel: AllyBase | null = null, sentinelD2 = Infinity;
  let ally: AllyBase | null = null, allyD2 = Infinity;
  for (const d of host.drones) {
    if (d.hp <= 0) continue;
    const dx = d.position.x - ep.x, dy=d.position.y-ep.y,dz = d.position.z - ep.z;
    const d2 = dx * dx + dy*dy+ dz * dz;
    if (d.stationary) {
      if (d2 < sentinelD2) { sentinelD2 = d2; sentinel = d; }
    } else if (d2 < allyD2) {
      allyD2 = d2;
      ally = d;
    }
  }

  // ---- ① 城墙（最高优先；TAUNT 半径内）----
  let wallCover: CoverEntity | null = null, coverD2 = Infinity;
  let solidWall: CoverEntity | null = null, solidD2 = Infinity;
  for (const c of host.covers) {
    if (c.hp <= 0) continue;
    const dx = c.position.x - ep.x, dy=c.position.y-ep.y,dz = c.position.z - ep.z;
    const d2 = dx * dx + dy*dy+dz * dz;
    if (c.variant === 'cover') {
      if (d2 < coverD2) { coverD2 = d2; wallCover = c; }
    } else if (d2 < solidD2) {
      solidD2 = d2; solidWall = c;
    }
  }
  if (wallCover && coverD2 <= COVER_TAUNT_RADIUS * COVER_TAUNT_RADIUS) {
    const s = slots[0];
    writeCandidate(s,wallCover);
    out.push(s);
  }

  // ---- ② 祖宗（TAUNT 半径内）----
  if (sentinel && sentinelD2 <= SENTINEL_TAUNT_RADIUS * SENTINEL_TAUNT_RADIUS) {
    const s = slots[1];
    writeCandidate(s,sentinel);
    out.push(s);
  }

  // ---- ③ 墙 / 玩家 / 舰船：同优先级，按距离升序入队 ----
  const midStart = out.length;
  if (solidWall) {
    const s = slots[2];
    writeCandidate(s,solidWall);
    out.push(s);
  }
  if (host.player) {
    const s = slots[3];
    writeCandidate(s,host.player);
    out.push(s);
  }
  // 舰船仅探索阶段参与（hp<=0 由结算接管）
  if (host.explore && host.ship && host.ship.hp > 0) {
    const s = slots[4];
    writeCandidate(s,host.ship);
    out.push(s);
  }
  // 同优先级内部按距离排序（原位插入排序；n ≤ 3，零分配）
  for (let i = midStart + 1; i < out.length; i++) {
    const c = out[i];
    const cdx = c.x - ep.x, cdz = c.z - ep.z;
    const cd2 = cdx * cdx + cdz * cdz + ((c.y??ep.y)-ep.y)**2;
    let j = i - 1;
    for (; j >= midStart; j--) {
      const pdx = out[j].x - ep.x, pdz = out[j].z - ep.z;
      if (pdx * pdx + pdz * pdz + ((out[j].y??ep.y)-ep.y)**2 <= cd2) break;
      out[j + 1] = out[j];
    }
    out[j + 1] = c;
  }

  // 骚扰队优先舰船；城墙/祖宗嘲讽仍最高，普通队保持就近自主索敌。
  if(host.preferShip){
    const shipAt=out.indexOf(slots[4],midStart);
    const playerAt=out.indexOf(slots[3],midStart);
    if(shipAt>=0&&playerAt>=0&&playerAt<shipAt){
      const c=out[playerAt];
      for(let i=playerAt;i<shipAt;i++)out[i]=out[i+1];
      out[shipAt]=c;
    }
  }
  // ---- ④ 无人机（最低；最近的跟随友军）----
  if (ally) {
    const s = slots[5];
    writeCandidate(s,ally);
    out.push(s);
  }
  return out;
}
