// ============================================================
// tactics/SectorBuilder —— 全新的扇区构建系统（《RTS架构.md》§2.12 ④；用户定 2026-09-26）
// ============================================================
// 基准：以角色（舰船）所在位置/层为圆心，全环 8 个扇区（角度均分）。
// 可部署面：**作战/施工带内 ∧ 非坑/水/硬墙**；
//   **排除“与角色相连的整片高原”**（用户定 2026-09-27 修正②）：从角色格出发**连通泛洪**
//   （层高 ≥ 舰Y-0.5 的格 + 被高原包住的坑洞/凹陷）→ 整片相连高原都不算防区；
//   **断开的高地照常占领**并标 `high`（优先占位）；**没有主角 → 不排除**（只排除坑/水/硬墙）。
//   · 每个点带 `high` 标记（该扇区**中位高 +1m 以上**）——防区内高地**优先占领**（远程上高地狙击，用户定）。
// 产物（每扇区）：可部署点集（带地表高/到舰距）· 容量 · 距离带。
// 用法：摊销构建（每拍刷 1 区，~4s 一轮）；部署器用 selectMain(k) 选主攻扇区（占位策略：
//   容量优先；待用户 chunk 战术策略 ① 覆盖）。
// 纪律：只读地形/表，不写任何裁决；不直接发令。
// ============================================================

/** 扇区数（全环；单源 = Sectors） */
import { SECTOR_COUNT } from '../Sectors';
export { SECTOR_COUNT };
/** 部署点采样格（米，与可行性表同格） */
export const SECTOR_CELL = 4;
/** 采样上限（每扇区保留点数；防内存/摊销成本失控） */
export const SECTOR_POINT_CAP = 600;
/** 低于舰船层多少米才算"山脚"（排除舰船所在高地；用户定 2026-09-26） */
/** 高地标记阈值（相对该扇区点集中位高；米） */
export const HIGHLAND_MARK = 1.0;

export interface DeployPoint {
  x: number;
  z: number;
  /** 地表高（米） */
  h: number;
  /** 到舰距（米） */
  d: number;
  /** ★ 高地（该扇区中位高 +1m 以上）→ 优先占领（远程狙击位；用户定 2026-09-27） */
  high?: boolean;
}

export interface SectorInfo {
  idx: number;
  /** 可部署点（未扫描 = 空） */
  points: DeployPoint[];
  /** 距离带（点集 rLo/rHi 实测；无点 = -1） */
  dMin: number;
  dMax: number;
  scanned: boolean;
}

/** ★★ “与主角相连的高原”判定（用户定 2026-09-27 修正②）：
 *  从主角格出发对 "层高 ≥ shipY-0.5" 的格做**连通泛洪**（4m 格），再收编**被高原包住的坑洞**
 *  （≥6/8 邻域在高原内）→ 整片相连高原（含坑）都算“主角所在高原”，不算防区。
 *  断开的高地不在连通域内 → 照常占领（并标 `high` 优先占位）。
 *  缓存按 (舰格 x, 舰格 z, shipY) —— 主角不动不重算。共享：防区构建 + 工兵建造点查询。 */
export class ShipHighland {
  private readonly radius = Math.ceil(260 / SECTOR_CELL);
  private readonly side = 2 * this.radius + 1;
  private readonly cells = new Uint8Array(this.side * this.side);
  private readonly queue = new Uint32Array(this.side * this.side);
  private originX = NaN;
  private originZ = NaN;
  private shipY = NaN;

  clear(): void { this.originX = this.originZ = this.shipY = NaN; }

  /** 触地期在独立缓存上分片生成，换防时只拷贝已完成的位图。 */
  adopt(src: ShipHighland): void {
    this.cells.set(src.cells);
    this.originX = src.originX; this.originZ = src.originZ; this.shipY = src.shipY;
  }

  *buildSteps(shipX: number, shipZ: number, shipY: number, surfaceAt: (x: number, z: number) => number): Generator<void> {
    const cs = SECTOR_CELL, r = this.radius, n = this.side;
    const ox = Math.floor(shipX / cs) - r, oz = Math.floor(shipZ / cs) - r;
    // 局部下标也适用于负坐标。每格只采一次，0 未访、1 相连、2 低洼、3 无效。
    const a = this.cells, q = this.queue;
    a.fill(0);
    let head = 0, end = 0;
    q[end++] = r * n + r;
    a[q[0]] = 1;
    const visit = (i: number): void => {
      if (a[i]) return;
      const h = surfaceAt((ox + i % n + 0.5) * cs, (oz + Math.floor(i / n) + 0.5) * cs);
      if (!Number.isFinite(h)) a[i] = 3;
      else if (h < shipY - 0.5) a[i] = 2;
      else { a[i] = 1; q[end++] = i; }
    };
    while (head < end) {
      const i = q[head++], x = i % n;
      if (x > 0) visit(i - 1);
      if (x < n - 1) visit(i + 1);
      if (i >= n) visit(i - n);
      if (i < a.length - n) visit(i + n);
      if ((head & 127) === 0) yield;
    }
    // 两次同步收编。只补被 6/8 个邻格环绕的低洼，不把孤立的山并入舰船高原。
    const offsets = [-n-1, -n, -n+1, -1, 1, n-1, n, n+1];
    for (let pass = 0; pass < 2; pass++) {
      let count = 0;
      for (let i = n + 1; i < a.length - n - 1; i++) {
        if (a[i] !== 2 || i % n === 0 || i % n === n - 1) continue;
        let around = 0;
        for (let j = 0; j < offsets.length; j++) if (a[i + offsets[j]] === 1) around++;
        if (around >= 6) q[count++] = i;
      }
      if (!count) break;
      for (let i = 0; i < count; i++) a[q[i]] = 1;
    }
    this.originX = ox; this.originZ = oz; this.shipY = shipY;
  }

  /** 该点是否属于“与主角相连的高原”（含被包住的坑洞） */
  contains(shipX: number, shipZ: number, shipY: number, x: number, z: number,
    surfaceAt: (x: number, z: number) => number): boolean {
    if (Math.floor(shipX / SECTOR_CELL) - this.radius !== this.originX ||
        Math.floor(shipZ / SECTOR_CELL) - this.radius !== this.originZ || this.shipY !== shipY) {
      for (const _ of this.buildSteps(shipX, shipZ, shipY, surfaceAt)) { /* 同步初始化或舰船换格 */ }
    }
    const ix = Math.floor(x / SECTOR_CELL) - this.originX, iz = Math.floor(z / SECTOR_CELL) - this.originZ;
    return ix >= 0 && iz >= 0 && ix < this.side && iz < this.side && this.cells[iz * this.side + ix] === 1;
  }
}

export class SectorBuilder {
  readonly sectors: SectorInfo[] = Array.from({ length: SECTOR_COUNT }, (_, i) => ({
    idx: i, points: [], dMin: -1, dMax: -1, scanned: false,
  }));
  private cursor = 0;
  readonly dbg = { builds: 0, points: 0, scanned: 0, last: '' };
  /** ★ 与主角相连高原缓存（连通泛洪；用户定 2026-09-27） */
  constructor(readonly shipHighland = new ShipHighland()) {}

  /** 摊销构建：每次刷新一个扇区（cursor 轮转）。
   *  @param surfaceAt 地表高（单源：raster/表）
   *  @param blockedAt 硬通行裁决（坑/水/硬墙 = true 排除；可选） */
  buildOne(
    cx: number, cz: number, shipY: number | null, rLo: number, rHi: number,
    surfaceAt: (x: number, z: number) => number,
    blockedAt?: (x: number, z: number) => boolean,
  ): void {
    const si = this.cursor;
    this.cursor = (this.cursor + 1) % SECTOR_COUNT;
    this.buildSector(si, cx, cz, shipY, rLo, rHi, surfaceAt, blockedAt);
  }

  /** 全量构建（初始化/舰迁移；8 区一次） */
  buildAll(
    cx: number, cz: number, shipY: number | null, rLo: number, rHi: number,
    surfaceAt: (x: number, z: number) => number,
    blockedAt?: (x: number, z: number) => boolean,
  ): void {
    for (let i = 0; i < SECTOR_COUNT; i++) {
      this.buildSector(i, cx, cz, shipY, rLo, rHi, surfaceAt, blockedAt);
    }
  }

  private buildSector(
    si: number, cx: number, cz: number, shipY: number | null, rLo: number, rHi: number,
    surfaceAt: (x: number, z: number) => number,
    blockedAt?: (x: number, z: number) => boolean,
  ): void {
    const info = this.sectors[si] as SectorInfo;
    info.points.length = 0;
    info.scanned = true;
    const TAU = Math.PI * 2;
    const a0 = (si / SECTOR_COUNT) * TAU;
    const a1 = ((si + 1) / SECTOR_COUNT) * TAU;
    const rLoC = Math.max(0, rLo);
    let dMin = Infinity, dMax = -Infinity;
    for (let dz = -rHi; dz <= rHi; dz += SECTOR_CELL) {
      for (let dx = -rHi; dx <= rHi; dx += SECTOR_CELL) {
        const d = Math.hypot(dx, dz);
        if (d > rHi || d < rLoC) continue;
        let ang = Math.atan2(dz, dx);
        if (ang < 0) ang += TAU;
        if (ang < a0 || ang >= a1) continue;
        const x = cx + dx, z = cz + dz;
        const h = surfaceAt(x, z);
        if (!Number.isFinite(h)) continue;
        if (blockedAt && blockedAt(x, z)) continue;
        // ★ 地形高度硬规则（用户定 2026-09-26 修正）：排除“主角关联的一片高地”
        //   （高地本体 ∥ 高地里的坑洞/凹陷）；**无舰船（shipY=null）→ 正常占领**。
        if (shipY !== null && this.shipHighland.contains(cx, cz, shipY, x, z, surfaceAt)) continue;   // ★ 连通高原整片排除（用户定 2026-09-27②）
        info.points.push({ x, z, h, d });
        if (info.points.length >= SECTOR_POINT_CAP) break;
      }
      if (info.points.length >= SECTOR_POINT_CAP) break;
    }
    for (const p of info.points) {
      if (p.d < dMin) dMin = p.d;
      if (p.d > dMax) dMax = p.d;
    }
    // ★ 高地标记（该扇区点集中位高 +1m 以上）→ 优先占领（远程狙击位；用户定 2026-09-27）
    if (info.points.length > 1) {
      const hs = info.points.map((p) => p.h).sort((a, b) => a - b);
      const med = hs[Math.floor(hs.length / 2)] as number;
      for (const p of info.points) p.high = p.h >= med + HIGHLAND_MARK;
    }
    info.dMin = info.points.length ? dMin : -1;
    info.dMax = info.points.length ? dMax : -1;
    this.dbg.builds++;
    this.dbg.points = this.sectors.reduce((n, s) => n + s.points.length, 0);
    this.dbg.scanned = this.sectors.reduce((n, s) => n + (s.scanned ? 1 : 0), 0);
    this.dbg.last = `sec${si} pts=${info.points.length}`;
  }


  /** 主攻扇区选择（占位策略：可部署容量优先；待用户 chunk 战术覆盖）。
   *  k ≤ 0 或 > 8 → 夹到 [1, SECTOR_COUNT]。 */
  /** ★ 主攻选择（用户定 2026-09-30）：**随机 1~3 个方向**（不再按容量占位）——
   *  在"已扫描 ∧ 有点"的扇区里洗牌取前 kk；seed 固定 → 可复现。 */
  selectMain(k: number, seed = 0): number[] {
    const kk = Math.max(1, Math.min(SECTOR_COUNT, Math.floor(k)));
    const cand = this.sectors.filter((s) => s.scanned && s.points.length > 0).map((s) => s.idx);
    if (cand.length === 0) return [];
    let s = (seed >>> 0) || 0x9e3779b9;
    const rnd = (): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = cand.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = cand[i]; cand[i] = cand[j]; cand[j] = t;
    }
    return cand.slice(0, kk).sort((a, b) => a - b);
  }

  clear(): void {
    for (const s of this.sectors) { s.points.length = 0; s.dMin = -1; s.dMax = -1; s.scanned = false; }
    this.cursor = 0;
    this.dbg.builds = 0; this.dbg.points = 0; this.dbg.scanned = 0; this.dbg.last = '';
  }
}
