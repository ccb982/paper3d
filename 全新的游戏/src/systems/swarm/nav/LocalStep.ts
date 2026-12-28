// ============================================================
// nav/LocalStep —— 短寻路（局部绕障；重写 S1；唯一段校验）
// ============================================================
// 用户口径（2026-09-25）：
//   · 两阶段：①先按**地形语义**找安全路线 → ②过**可行性校验**（同一套规则）
//   · **路径无需最短**（允许为安全绕远）；**目标点不许走偏**（终点必须精确，容差 ARRIVE）
//   · 无解 → **null**（上层停/换令/请求长寻路），不得原地打转、不得近似终点
//   · **上坡显式**：每段标 `climb`（来源 climbAt）；跨坡由寻路经上坡点（ClimbVia）+凭证执行
// 实现：有限窗口 Dijkstra（同一张表；8 向有向边；斜向禁上坡）；代价 = 步长 + 上坡 + 水 + 语义风险。
// 本文件同时提供 **唯一段校验 canSegment**（逐格检查真实跨边）。
// ============================================================

/** 短寻路参数（集中调参） */
export const LOCAL = {
  /** 窗口半径（米；以起点为中心，够绕安全路即可；有限保证必终止） */
  R: 24,
  /** 输出段最大长度（米；执行层 lookahead 口径） */
  SEG_MAX: 10,
  /** 终点精度（米；硬门——不许以"附近安全点"冒充终点） */
  ARRIVE: 1.5,
  /** 上坡加价（每米净升） */
  K_UP: 0.6,
  // 程序化攀爬需要对准坡脚、登上再重新起步。高差相近时优先走连续缓坡。
  K_CLIMB: 2,
  /** 水加价（每格） */
  K_WATER: 0.35,
  /** 评分偏好权重（"不要求很安全"：只做偏好）；评分归一尺度（±SCORE_N → ±1） */
  K_SCORE: 0.5,
  SCORE_N: 8,
  /** 网格边长（米；与 PassTable 同格） */
  CELL: 4,
} as const;

/** 只读网格端口（生产 = PassTable；自检 = 合成图） */
export interface LocalGrid {
  canStand?(x: number, z: number): boolean;
  /** 有向可走（dx,dz ∈ {-1,0,1}；斜向需两正交分量均可走） */
  canStep(x: number, z: number, dx: number, dz: number): boolean;
  /** 该向是否需**程序化爬坡** */
  climbAt(x: number, z: number, dx: number, dz: number): boolean;
  /** 该向净落差（米；正 = 升） */
  dropAt(x: number, z: number, dx: number, dz: number): number;
  /** 水域格（可走，加价） */
  waterAt(x: number, z: number): boolean;
  /** 高度（斜向禁上坡用；表外 NaN） */
  heightAt(x: number, z: number): number;
  /** ★ 统一评分（可选；正值 = 更有利、负值 = 更差；null/表外 = 中性）——
   *  由上层注入（地形语义 + 掩体表 + 事态×舰距加权；D3 后合成在兵种管理器 `*_TACTICS`） */
  scoreAt?(x: number, z: number): number | null;
  /** ★ 上坡点（可选；生产 = PassTable.climbRunAt）：可爬坡边 → 段中心上坡点（坡面前 1m） */
  climbRunAt?(x: number, z: number, dx: number, dz: number): { x: number; z: number; ux: number; uz: number; width: number; rise: number; lx: number; lz: number } | null;
}

export interface SegmentCheck {
  /** 经过的所有格边均可走 */
  ok: boolean;
  /** 该段是否需要程序化爬坡 */
  climb: boolean;
}

/** ★ 段校验（force 版；用户定 2026-09-30）：force=true 时穿硬边也算过、标 climb */
/** 按线段实际跨过的格边检查。格内靠墙移动不应被下一格的墙挡住。
 *  只有恰好过格角才算斜跨。沿同一序列找爬坡点，避免凭证来自相邻平行边。 */
export function canSegment(
  g: LocalGrid, ax: number, az: number, bx: number, bz: number,
  force = false, onClimb?: (x: number, z: number, dx: number, dz: number) => void,
): SegmentCheck {
  const cell = LOCAL.CELL;
  const dx = bx - ax, dz = bz - az;
  if (!Number.isFinite(dx + dz) || (g.canStand && (!g.canStand(ax, az) || !g.canStand(bx, bz))))
    return { ok: false, climb: false };
  const ux = Math.sign(dx), uz = Math.sign(dz);
  let ix = Math.floor(ax / cell), iz = Math.floor(az / cell);
  const ex = Math.floor(bx / cell), ez = Math.floor(bz / cell);
  let climb = false;
  while (ix !== ex || iz !== ez) {
    const tx = ix === ex ? Infinity : ((ix + (ux > 0 ? 1 : 0)) * cell - ax) / dx;
    const tz = iz === ez ? Infinity : ((iz + (uz > 0 ? 1 : 0)) * cell - az) / dz;
    const sx = tx <= tz + 1e-10 ? ux : 0, sz = tz <= tx + 1e-10 ? uz : 0;
    const x = (ix + 0.5) * cell, z = (iz + 0.5) * cell;
    const nx = x + sx * cell, nz = z + sz * cell;
    const can = g.canStep(x, z, sx, sz);
    if ((!can && (!force || (sx && sz))) || (sx && sz && g.heightAt(nx, nz) > g.heightAt(x, z)) ||
        (g.canStand && !g.canStand(nx, nz))) return { ok: false, climb: false };
    if (!can || g.climbAt(x, z, sx, sz)) {
      climb = true;
      onClimb?.(x, z, sx, sz);
    }
    ix += sx; iz += sz;
  }
  return { ok: true, climb };
}

export interface LocalStepOut {
  /** 下一拐点（路线首点；终点精确时即目标点） */
  next: { x: number; z: number };
  /** 进入 next 的段是否需要程序化爬坡 */
  climb: boolean;
}

// ---------- 模块级 scratch（免分配；单线程） ----------
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
];
const hKey: number[] = [];
const hCost: number[] = [];
let popCost = 0;

function hPush(k: number, c: number): void {
  hKey.push(k); hCost.push(c);
  let i = hKey.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (hCost[p] <= hCost[i]) break;
    const tk = hKey[p], tc = hCost[p];
    hKey[p] = hKey[i]; hCost[p] = hCost[i];
    hKey[i] = tk; hCost[i] = tc;
    i = p;
  }
}

function hPop(): number {
  const top = hKey[0];
  popCost = hCost[0];
  const lastK = hKey.pop() as number;
  const lastC = hCost.pop() as number;
  const n = hKey.length;
  if (n > 0) {
    hKey[0] = lastK; hCost[0] = lastC;
    let i = 0;
    for (;;) {
      const l = i * 2 + 1, r = l + 1;
      let m = i;
      if (l < n && hCost[l] < hCost[m]) m = l;
      if (r < n && hCost[r] < hCost[m]) m = r;
      if (m === i) break;
      const tk = hKey[m], tc = hCost[m];
      hKey[m] = hKey[i]; hCost[m] = hCost[i];
      hKey[i] = tk; hCost[i] = tc;
      i = m;
    }
  }
  return top;
}

const key = (cx: number, cz: number): number => cx * 100000 + cz;
const cxOf = (k: number): number => Math.round(k / 100000);
const czOf = (k: number): number => k - cxOf(k) * 100000;

/**
 * ★ 短寻路（唯一入口）：
 *  ① 直线段可走且 ≤SEG_MAX → 直接给精确目标（无需搜索）；
 *  ② 否则在有限窗口内 Dijkstra（安全偏好）→ 沿路线取"≤SEG_MAX 的最远可视点"为下一拐点；
 *  ③ 无解 → null。
 * 约束：终点必须是目标点本身（不许近似）；斜向禁上坡；climb 显式。
 */
export function localStep(
  g: LocalGrid, sx: number, sz: number, gx: number, gz: number,
  /** ★ 显式强制许可（用户定 2026-09-30）：允许穿越硬边（代价加重、标 climb）——
   *  只给"强制攀爬/进岗哨"这类显式场景；**位移仍然全部出自本函数** */
  force = false,
  route?: { x: number; z: number; climb?: boolean }[],
): LocalStepOut | null {
  if (route) route.length = 0;
  const d = Math.hypot(gx - sx, gz - sz);
  if (d <= LOCAL.ARRIVE) return null;   // 已到（无需段）
  // ★ 先找安全路线（用户定）：不做"直线可走就直走"的短路——直线只是 Dijkstra 的一个候选，
  //   语义风险会自然把路线推离危险格；只有明显风险才值得绕（"不要求很安全"）。
  // 窗口 Dijkstra（起点为中心；半径保证能绕）
  const cell = LOCAL.CELL;
  // 只处理队长附近的有限窗口。长距离掉队由全局走廊接回。
  if (d > 2 * LOCAL.R + 0.01) return null;
  const RW = Math.max(LOCAL.R, d + 8);
  if (g.canStand && (!g.canStand(sx, sz) || !g.canStand(gx, gz))) return null;
  const sxi = Math.floor(sx / cell), szi = Math.floor(sz / cell);
  const gxi = Math.floor(gx / cell), gzi = Math.floor(gz / cell);
  const sk = key(sxi, szi), gk = key(gxi, gzi);
  // 大范围的距离项会令绝对分全部饱和。局部只取相对偏好，每格算一次。
  const base = g.scoreAt?.(sx, sz) ?? 0;
  const offset = base > -1e8 ? base : 0;
  const scores = new Map<number, number>();
  const preference = (x: number, z: number): number => {
    if (!g.scoreAt) return 0;
    const k = key(Math.floor(x / cell), Math.floor(z / cell));
    const cached = scores.get(k);
    if (cached !== undefined) return cached;
    const sc = g.scoreAt(cxOf(k) * cell + cell / 2, czOf(k) * cell + cell / 2);
    const value = sc === null ? 0 : Math.max(-1, Math.min(1, (sc - offset) / LOCAL.SCORE_N));
    scores.set(k, value);
    return value;
  };
  const dist = new Map<number, number>();
  const parent = new Map<number, number>();
  hKey.length = 0; hCost.length = 0;
  // 每步最多优惠 K_SCORE。按同样的最小边价估计余额，避免先弹出次优终点。
  const minStep = g.scoreAt ? 1 - LOCAL.K_SCORE : 1;
  const diagExtra = Math.min(Math.SQRT2 - 1, minStep);
  const hOf = (k: number): number => {
    const dx = cxOf(k) - gxi, dz = czOf(k) - gzi;
    return minStep * Math.max(Math.abs(dx), Math.abs(dz)) + diagExtra * Math.min(Math.abs(dx), Math.abs(dz));
  };
  dist.set(sk, 0);
  parent.set(sk, sk);
  hPush(sk, hOf(sk));
  let found = false;
  while (hKey.length > 0) {
    const cur = hPop();
    const curD = dist.get(cur);
    if (curD === undefined || popCost - hOf(cur) > curD + 1e-9) continue;   // 惰性删除
    if (cur === gk) { found = true; break; }
    const cx = cxOf(cur), cz = czOf(cur);
    const wx = cx * cell + cell / 2, wz = cz * cell + cell / 2;
    for (const [dx, dz] of DIRS) {
      const nx = cx + dx, nz = cz + dz;
      const wx2 = nx * cell + cell / 2, wz2 = nz * cell + cell / 2;
      // 窗口（有限 → 必终止）
      if (Math.hypot(wx2 - sx, wz2 - sz) > RW) continue;
      const can = g.canStep(wx, wz, dx, dz);
      if (!can && (!force || (dx && dz) || (g.canStand && !g.canStand(wx2, wz2)))) continue;
      if (dx !== 0 && dz !== 0) {
        const h0 = g.heightAt(wx, wz), h1 = g.heightAt(wx2, wz2);
        if (Number.isFinite(h0) && Number.isFinite(h1) && h1 > h0) continue;   // 斜向禁上坡
      }
      let c = (dx !== 0 && dz !== 0) ? Math.SQRT2 : 1;
      if (!can) c += 50;   // ★ 强制穿硬边：重罚（有正常路就走正常路）
      const drop = g.dropAt(wx, wz, dx, dz);
      if (drop > 0) c += drop * LOCAL.K_UP;
      if (g.climbAt(wx,wz,dx,dz)) c += LOCAL.K_CLIMB;
      if (g.waterAt(wx2, wz2)) c += LOCAL.K_WATER;
      // ★ 贪心消费统一评分（用户定 2026-09-26）：分数越高越便宜（地形+掩体+事态×舰距）
      c -= preference(wx2, wz2) * LOCAL.K_SCORE;
      const nk = key(nx, nz);
      const nd = curD + c;
      const old = dist.get(nk);
      if (old === undefined || nd < old) {
        dist.set(nk, nd);
        parent.set(nk, cur);
        hPush(nk, nd + hOf(nk));
      }
    }
  }
  if (!found) return null;   // 无解 → null（上层停/换令/请求长寻路）
  // 回溯 → 世界点（格心）
  const cells: number[] = [];
  let c = gk;
  for (;;) { cells.push(c); if (c === sk) break; c = parent.get(c)!; }
  cells.reverse();
  const pts: { x: number; z: number }[] = cells.map((k) => ({
    x: cxOf(k) * cell + cell / 2, z: czOf(k) * cell + cell / 2,
  }));
  // 保留起终格心作为贴边转弯的备选，不能把第一段的偏移套在余下的格边上。
  pts.unshift({ x: sx, z: sz });
  pts.push({ x: gx, z: gz });

  const posRisk = (ax: number, az: number, bx: number, bz: number): number => {
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(len / 2));
    let sum = 0;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      // 与选路共用正负偏好。拉直不能把有掩护的一段悄悄换成暴露直线。
      sum += 1 - LOCAL.K_SCORE * preference(ax + (bx - ax) * t, az + (bz - az) * t);
    }
    return len * sum / n;
  };
  // 路线累计代价（逐段采样，与 pts 对齐：cum[i] = 起点→pts[i]）
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as { x: number; z: number };
    const b = pts[i] as { x: number; z: number };
    cum.push((cum[i - 1] as number) + posRisk(a.x, a.z, b.x, b.z));
  }
  // 一次搜索可交付完整的短走廊。每段独立校验，禁止把未走过的尾段直接拼到目标。
  let first: LocalStepOut | null = null;
  for (let i = 0; i < pts.length - 1;) {
    const a = pts[i];
    let next = i;
    let climb = false;
    for (let j = Math.min(pts.length - 1, i + 8); j > i; j--) {
      const b = pts[j];
      if (Math.hypot(b.x - a.x, b.z - a.z) > LOCAL.SEG_MAX) continue;
      const seg = canSegment(g, a.x, a.z, b.x, b.z, force);
      if (!seg.ok || (seg.climb && force && j > i + 1 && !canSegment(g, a.x, a.z, b.x, b.z).ok)) continue;
      if (j > i + 1 && posRisk(a.x, a.z, b.x, b.z) > cum[j] - cum[i] + 0.01) continue;
      next = j; climb = seg.climb; break;
    }
    if (next === i) { if (route) route.length = 0; return null; }
    const b = pts[next];
    if (a.x !== b.x || a.z !== b.z) {
      first ??= { next: b, climb };
      if (!route) return first;
      route.push({ ...b, climb });
    }
    i = next;
  }
  return first;
}

/** 长路只在已有走廊左右各看一格。按层比较三条线，不再跑第二次全图搜索。
 * 原线始终可选，跨坡、坡前和落点固定，只把两端可接回的有利路段交给执行层。 */
export function preferTerrain(g: LocalGrid, sx: number, sz: number,
  route: { x: number; z: number; climb?: boolean }[]): boolean {
  if (!g.scoreAt || route.length < 3) return false;
  type Node = { x: number; z: number; cost: number; prev: number; gain: number };
  const rows: Node[][] = [[{ x:sx, z:sz, cost:0, prev:-1, gain:0 }]];
  let length = 0;
  for (let i = 0; i < route.length; i++) {
    const p = route[i], a = i ? route[i-1] : rows[0][0], b = route[i+1];
    length += Math.hypot(p.x-a.x,p.z-a.z);
    const row: Node[] = [{ x:p.x, z:p.z, cost:Infinity, prev:-1, gain:0 }];
    if (b && !route[i-1]?.climb && !p.climb && !b.climb && !route[i+2]?.climb) {
      const lateralZ = Math.abs(b.x-a.x) >= Math.abs(b.z-a.z);
      const original = g.scoreAt(p.x,p.z) ?? 0;
      for (const side of [-LOCAL.CELL, LOCAL.CELL]) {
        const x = p.x + (lateralZ ? 0 : side), z = p.z + (lateralZ ? side : 0);
        if (g.canStand && !g.canStand(x,z)) continue;
        const score = g.scoreAt(x,z);
        if (score == null || score <= -1e8 || score <= original + 0.25) continue;
        const gain = Math.min(0.35,(score - original) * LOCAL.K_SCORE / LOCAL.SCORE_N);
        row.push({ x, z, cost:Infinity, prev:-1, gain });
      }
    }
    const prev = rows[i];
    for (let j=0; j<row.length; j++) {
      const v = row[j];
      for (let k=0; k<prev.length; k++) {
        const u = prev[k];
        if (!Number.isFinite(u.cost)) continue;
        const d = Math.hypot(u.x-v.x,u.z-v.z);
        if (j || k) {
          if (d > LOCAL.SEG_MAX || d < 0.6) continue;
          const check = canSegment(g,u.x,u.z,v.x,v.z);
          if (!check.ok || check.climb) continue;
        }
        const cost = u.cost + d * (1 - (u.gain + v.gain) / 2);
        if (cost < v.cost) { v.cost = cost; v.prev = k; }
      }
    }
    rows.push(row);
  }
  const last = rows[route.length][0];
  if (last.cost >= length - 0.1) return false;
  let actual = 0;
  for (let i=route.length, j=0; i>0; i--) {
    const v = rows[i][j], u = rows[i-1][v.prev];
    actual += Math.hypot(v.x-u.x,v.z-u.z);
    j = v.prev;
  }
  if (actual > 1.15 * length) return false;
  for (let i=route.length, j=0; i>0; i--) {
    const v = rows[i][j];
    if (j) route[i-1] = { x:v.x, z:v.z };
    j = v.prev;
  }
  return true;
}
