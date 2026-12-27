// ============================================================
// engine/RangedManager —— 远程兵管理器（重写 2026-09-27；用户定）
// ============================================================
// 管理器负责按防区补充小队。下方选点函数只返回部署建议，由原有指令出口下达。
// 攻击仍由原有战斗系统自主决定，行军途中也可以攻击。

import { RoleManager, type RoleCtx } from './RoleManager';
import type { SquadManager } from './SquadManager';
import type { UnitTactics, TacticalCtx } from './UnitScoring';
import { KIND, L1_CELL } from '../TerrainSemantics';
import type { Pt } from '../CoverGeom';
import { secOfPoint } from '../Sectors';

/** 远程策略参数（集中可调） */
export const RANGED_POLICY = {
  /** ★ 每防区目标人数（按占比配置；补到满编） */
  UNITS_PER_SECTOR: 3,
  /** ★ 补兵节拍（秒；事态驱动 slow→fast） */
  REPLENISH: { slow: 18, fast: 4 },
} as const;

export class RangedManager extends RoleManager {
  constructor(mgr: SquadManager, creationOf?: () => import('./SquadCreation').CreationPort | null) {
    super('ranged', mgr, creationOf, 3);
    this.replenishSlowS = RANGED_POLICY.REPLENISH.slow;
    this.replenishFastS = RANGED_POLICY.REPLENISH.fast;
  }

  /** 只做编成/补充；**不给任何目标**（移动由引擎标签/唯一兜底驱动，开火独立）。 */
  assign(ctx: RoleCtx): number {
    this.ensureSquads(ctx.now);
    this.targets.clear();
    this.dbg.assigned = 0;
    this.dbg.last = 'assign=0（仅编成）';
    return 0;
  }
}

// ============================================================
// ★ 远程战术系数表（D3：决策源下移进兵种管理器）
//   配方：**喜高地**（h 项重）+ 掩体 + **藏点**（对舰遮挡加成）+ 射程带
// ============================================================
export const RANGED_TACTICS: UnitTactics = {
  mul: { h: 2.2, dist: 1.0, threat: 1.0, cover: 1.2, gap: 0.8, narrow: 0.8, hidden: 0.6, coverLOS: 1.0, high: 0, front: 0, back: 1.0, near: 1.0 },
  curves: {
    hidden: [[0.05, 0.05], [0.45, 0.15], [0.9, 0.25]],
    coverLOS: [[0.05, 0.4], [0.45, 0.6], [0.9, 0.8]],
    /** ★ 从背舰面上山（用户定 2026-09-30；寻路负责走背舰坡面） */
    back: [[0.05, 0.2], [0.45, 0.35], [1, 0.5]],
  },
  withdraw: { h: 0.5, dist: 0.25, threat: 0.6, cover: 1.2, gap: 0.2, narrow: 0.1, hidden: 0, coverLOS: 0, high: 0, front: 0, back: 0, near: 0 },
  band: 1,
};

// ============================================================
// 选位是纯查询。决策和发令仍由 EngineBridge 驱动，阵地内的换墙由队长执行。
export interface GarrisonSite extends Pt {
  why: 'sentry' | 'peak' | 'high' | 'cover' | 'trench' | 'line' | 'air';
}
export interface GarrisonQuery {
  ring?: { minD: number; maxD: number };
  range: number;
  standoff: number;
  airHeight?: number;
  preferCover?: boolean;
  secured: readonly Pt[];
  trenches?: readonly Pt[];
  occupied(x: number, z: number): number;
  reachable(x: number, z: number): boolean;
  previous?: Pt;
}

/** 只用于部署比较。复用地形表估计到威胁的视野，不接管索敌和射击。 */
function overlooks(ctx: TacticalCtx, x: number, z: number, ref: Pt, altitude: number): boolean {
  const dx = ref.x - x, dz = ref.z - z, n = Math.ceil(Math.hypot(dx,dz) / L1_CELL);
  const y = ctx.facts.rawHeightAt(x,z) + 1.6 + altitude;
  const end = ctx.facts.rawHeightAt(ref.x,ref.z) + 1.5;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (ctx.facts.rawHeightAt(x + t*dx, z + t*dz) > y + t*(end-y)) return false;
  }
  return true;
}

export function rangedGarrisonSpot(ctx: TacticalCtx, from: Pt, sector: number, opts: GarrisonQuery): GarrisonSite | null {
  const ship = ctx.ship, facts = ctx.facts;
  const air = (opts.airHeight ?? 0) > 0;
  const assault = ctx.posture === 'assault';
  const ring = opts.ring;
  const range = opts.range, preferred = Math.min(opts.standoff, range - 1);
  const outer = assault ? range - 1 : ring && ring.maxD >= 0 ? ring.maxD : 180;
  const inner = assault ? Math.max(8, preferred * 0.5) : Math.max(0, ring?.minD ?? 0);
  const playerClose = Math.hypot(ctx.player.x-ship.x,ctx.player.z-ship.z) <= range;
  // 防御期玩家可能已经出舰逼近防线。仍守本区，按实际威胁计算有效射距。
  const forward = !assault && !playerClose;
  const ref = playerClose || forward ? ctx.player : ship;
  const baseAngle = Math.atan2(from.z-ship.z,from.x-ship.x);
  let best: GarrisonSite | null = null, bestScore = -Infinity;
  const consider = (x: number, z: number, sheltered: boolean, trench = false) => {
    const dx = x - ship.x, dz = z - ship.z, d2 = dx*dx + dz*dz;
    if (d2 > outer*outer || d2 < inner*inner) return;
    if (!assault && sector >= 0 && secOfPoint(x,z,ship.x,ship.z) !== sector) return;
    const kind = facts.kindAt(x,z);
    const peak = !air && kind === KIND.Peak, high = !air && kind === KIND.Plateau;
    // 防守期找不到高地或实掩体，仍按原来的行军/巡逻节律移动。
    if (!assault && !peak && !high && !sheltered) return;
    if (!air && !facts.isPassableAt(x,z)) return;
    const d = Math.sqrt(d2), approach = Math.hypot(from.x-x,from.z-z);
    const exposure = Math.hypot(ref.x-x,ref.z-z);
    const same = opts.previous && Math.hypot(opts.previous.x-x,opts.previous.z-z) < 1;
    // 优先有射界的山顶，实掩体和同来向加分。临近友军已占的阵地优先让给原队。
    const angle = Math.cos(Math.atan2(dz,dx) - baseAngle);
    const rangeError = Math.abs((forward ? exposure : d) - preferred);
    let score = (peak ? 22 : high ? 10 : 0) + (trench ? 12 : sheltered && opts.preferCover !== false ? 14 : 0)
      - rangeError * (forward ? 0.65 : 0.44) - approach * 0.055 + angle * 5
      + (same ? 4 : 0) - opts.occupied(x,z);
    if (exposure > range - 1 && (playerClose || forward)) score -= 15;
    if (score <= bestScore || !opts.reachable(x,z)) return;
    if (exposure <= range && !overlooks(ctx,x,z,ref,opts.airHeight ?? 0)) score -= 30;
    if (score <= bestScore) return;
    bestScore = score;
    best = { x, z, why: air ? 'air' : trench ? 'trench' : sheltered ? peak || high ? 'sentry' : 'cover'
        : peak ? 'peak' : high ? 'high' : 'line' };
  };
  for (const c of opts.secured) consider(c.x,c.z,true);
  if (!air) for (const p of opts.trenches ?? []) consider(p.x,p.z,true,true);
  // 格心与通行表、地形事实表对齐，不能站在两个层高的交界上。
  const startX = Math.floor((ship.x - outer) / L1_CELL) * L1_CELL + L1_CELL / 2;
  const startZ = Math.floor((ship.z - outer) / L1_CELL) * L1_CELL + L1_CELL / 2;
  for (let z = startZ; z <= ship.z + outer; z += L1_CELL) {
    for (let x = startX; x <= ship.x + outer; x += L1_CELL) consider(x,z,false);
  }
  return best;
}
