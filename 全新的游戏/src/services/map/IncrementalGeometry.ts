// ============================================================
// IncrementalGeometry —— 地块级增量几何（按表只重算受影响地块，其余字节级复用）
// ============================================================
// 语义（§14.11 + 用户定调"以地块为单位进行重建，其余不变"）：
//   每个 chunk 缓存一份「无补丁基座」几何（不随 levels 变化的顶面/侧壁字节——
//   topYView 只取决于 src/table，补丁只叠 depthOf 下挖）。每次破坏：
//   · partition（本文件 §"受影响掩码"，比 partitionPatch 更精）：
//         topCell：补丁 cell ∪ 外扩 1 圈（预防性扩张——覆盖深度场/粗↔细
//                   布局变化及坑口交界；安全超集，多发的 fine cell 字节不变）
//         wallSide：该 4m 边两侧 8 个 coarse cell 任一带受影响标记
//                   —— 同时覆盖 ①补丁色/剔除差 ②本侧 cell 转 fine 的节点密度差
//                   （partitionPatch.blockSides 只查"带补丁"，漏密度差，此处补全）
//     · 受影响 cell/side → 用与 full 构建同一函数（emitTopCellFine/emitWallSide）
//       重发（补丁上下文）；其余 → 直接拷贝基座字节（byte-exact：无补丁区
//       depthOf=0，输出与 full 构建逐位一致——由构造保证）。
//   ★ 顶面受影响 cell 恒为 fine（补丁区∪1圈全 fine），故顶面只需 emitTopCellFine；
//     coarse 分支在增量路径永不触发（布局差 = 粗↔细转换的正是受影响集）。
//   ★ 索引每次全量重发（纯整数，无采样代价）：受影响 = writeTopIndices(当前 vi)；
//     未受影响 = 拷贝基座 idx 段并偏移 Δvi。
//   ★ 缓存按 (seed,cx,cz) 键控；切风格/dispose 时由调用方 dropCache() 清空
//     （chunk 数据重建 → src/table 变化 → 基座作废）。LRU 封顶防内存无界。
// ============================================================

import { CHUNK_SIZE, BLOCKS_PER_SIDE } from "./ChunkGenerator";
import type { FaceTable } from "./FaceTable";
import {
  emitTopCellFine,
  emitWallSide,
  writeTopIndices,
  topFineCells,
  topFineCellsFor,
  buildTopGeometry,
  buildWallGeometry,
  buildLevelOverlay,
  setFineS,
  writeU8,
  writeU16,
  packIndices,
  quantizePositions,
  dequantizePositions,
  TOP_COARSE_TRI,
  type FaceGeometry,
  type PatchOverlay,
  type TopAccum,
  type WallAccum,
} from "./FaceBuild";
import type { BlockSource } from "./Refinements";

const N = CHUNK_SIZE;      // 60
const BPS = BLOCKS_PER_SIDE; // 15
const NC = N * N;          // 顶面 coarse cell 数
const NBS = BPS * BPS * 4; // 侧壁 4m 边数
/** fine cell 顶点数（按档位） */
function fineV(FS: number): number { return (FS + 1) * (FS + 1); }

/** 基座几何缓存（每 chunk 一份；LRU 封顶） */
/**
 * ★ 基座几何的常驻形态（2026-12-12）：位置改存 Uint16 量化（6B/顶点，原 Float32
 *   12B/顶点）。基座是长期驻留 + 每台 Worker 各一份的大头，量化后常驻字节近乎减半。
 *   · 反量化在拷进增量输出缓冲时做（dequantizePositions）→ 输出仍是 Float32，
 *     `PatchCompute` 的对外契约（yBounds / 物理分区 / 自行量化上 GPU）不变；
 *   · `quantize(dequantize(q)) === q` ⇒ GPU 侧字节与改前逐位一致，位置仅 ≤1.8mm 偏移。
 */
type BaseGeo = Omit<FaceGeometry, "vertices"> & { verts16: Uint16Array };

interface ChunkBase {
  seed: number;
  cx: number;
  cz: number;
  /** ★ 构建档位（8=0.125m 近环 / 4=0.25m 远环）：布局/增量输出必须同档 */
  fineS: number;
  baseFine: Uint8Array;       // 无补丁 fine 掩码（= topFineCells）
  top: BaseGeo;               // 无补丁顶面全量字节（位置已量化）
  wall: BaseGeo;              // 无补丁侧壁全量字节（位置已量化）
  /** 顶面逐 cell 顶点数（4 | 81；cell 序 = buildTopGeometry 遍历序） */
  topV: Int32Array;
  /** 顶面逐 cell 顶点前缀偏移（长度 NC+1） */
  topVPre: Int32Array;
  /** 顶面逐 cell 索引前缀偏移（长度 NC+1） */
  topIPre: Int32Array;
  /** 侧壁逐边顶点数（边序 = lbz*BPS*4 + lbx*4 + dir） */
  wallV: Int32Array;
  /** 侧壁逐边顶点/索引前缀偏移（长度 NBS+1） */
  wallVPre: Int32Array;
  /** 侧壁逐边索引前缀偏移（长度 NBS+1） */
  wallIPre: Int32Array;
  /** ★ 上一次输出布局（供下一枪对齐主线程缓冲做局部区间；cache miss 后 undefined
   *  → 本枪整块上传兜底，之后即可局部） */
  outTop?: { vPre: Int32Array; iPre: Int32Array };
  outWall?: { vPre: Int32Array; iPre: Int32Array };
  /** ★ 本条常驻字节（几何 + 布局表；字节预算用，见 CACHE_MAX_BYTES） */
  bytes: number;
}

const baseCache = new Map<string, ChunkBase>();
/** 当前常驻字节合计（随入缓存/逐出增减） */
let cacheBytes = 0;
/**
 * ★ LRU 条数上限（**每份缓存实例**口径，不是全局总量）：
 *   每台 Worker / 主线程回退各持一份模块级 baseCache。粘性路由（TerrainPatch
 *   .workerForChunk）后同一 chunk 恒落同一台 Worker ⇒ 每台只服务约 1/3 的缓存
 *   窗口（半径 3 ⇒ 7×7 = 49 块 ⇒ 每台 ≈ 16 块）。同一块在 f8/f4 两档各一份
 *   ⇒ ≈ 32 份；双缓冲（见 setGeometryCacheWindow）再保留上一窗口多出的一列
 *   （7 块 × 2 档 ≈ 14 份）⇒ 峰值 ≈ 46。48 条留余量。
 *   ★ 上一版 16 条只按块数估算、漏了 fineS 两档 ⇒ 窗口装不下，每跨一块就整批
 *   淘汰重算（体感 = 跨 chunk 卡、地形出得慢）。2026-11-14 按窗口重算。
 */
const CACHE_CAP = 48;
/**
 * ★ LRU 字节上限（每份缓存实例）：条数管不住精细块——单块全量几何（顶面细
 *   分 + 侧壁 + 索引）可达数 MB，48 条也能吃掉上百 MB。超预算从队头逐出。
 */
const CACHE_MAX_BYTES = 80 * 1024 * 1024;

// ------------------------------------------------------------
// ★ 缓存窗口（2026-11-14 用户定调「只存舰船周围的 chunk」）：
//   · 窗口内 = 缓存；窗口外的新块**不写入**（不占内存）；
//   · 双缓冲 = 当前窗口 + 上一窗口：窗口随玩家平移时，刚滚出的那一圈再留一代
//     （跨 chunk 回头 / 边缘重建多能命中），更早的整体裁掉；
//   · 每天由 TerrainPatch.clearCaches() 全清（用户定调「每天清前一天的」）。
//   窗口由 TerrainPatch.setCacheWindow 广播：主线程回退缓存与本文件同源裁剪，
//   每台 Worker 各持一份（各收到同一条广播）。
// ------------------------------------------------------------
let winCx = 0, winCz = 0, winR = -1;
let prevCx = 0, prevCz = 0, prevR = -1;
/** 窗口变化订阅（PatchCompute.patchSourceCache 也要跟裁；回调注入避免循环依赖） */
const windowListeners: ((cx: number, cz: number, radius: number) => void)[] = [];

function inWin(cx: number, cz: number, wx: number, wz: number, r: number): boolean {
  return Math.abs(cx - wx) <= r && Math.abs(cz - wz) <= r;
}

/** (cx,cz) 是否应留在缓存里（窗口未启用 = 全保留，兼容尚未接线的调用方） */
export function inGeometryCacheWindow(cx: number, cz: number): boolean {
  if (winR < 0) return true;
  if (inWin(cx, cz, winCx, winCz, winR)) return true;
  return prevR >= 0 && inWin(cx, cz, prevCx, prevCz, prevR);
}

/** 订阅窗口变化（PatchCompute 注册用） */
export function onGeometryCacheWindow(
  fn: (cx: number, cz: number, radius: number) => void,
): void {
  windowListeners.push(fn);
}

/** ★ 设置缓存窗口（玩家所在 chunk + 半径）：平移时裁掉「当前 ∪ 上一」之外的条目 */
export function setGeometryCacheWindow(cx: number, cz: number, radius: number): void {
  if (winR >= 0 && winCx === cx && winCz === cz && winR === radius) return;
  prevCx = winCx; prevCz = winCz; prevR = winR;
  winCx = cx; winCz = cz; winR = radius;
  for (const [key, b] of baseCache) {
    if (inGeometryCacheWindow(b.cx, b.cz)) continue;
    baseCache.delete(key);
    cacheBytes -= b.bytes;
  }
  for (const fn of windowListeners) fn(cx, cz, radius);
}

function cacheKey(seed: number, cx: number, cz: number, fineS: number): string {
  return `${seed}/${cx},${cz}/f${fineS}`;
}

/** 顶面逐 cell 布局（顶点数/前缀），从无补丁 fine 掩码推导（4 | 81） */
function topLayout(fine: Uint8Array, FS: number): { v: Int32Array; vPre: Int32Array; iPre: Int32Array } {
  const v = new Int32Array(NC);
  const vPre = new Int32Array(NC + 1);
  const iPre = new Int32Array(NC + 1);
  const fineTri = FS * FS * 2 * 3, coarseTri = TOP_COARSE_TRI * 3;
  const fv = fineV(FS);
  for (let i = 0; i < NC; i++) {
    v[i] = fine[i] ? fv : 4;
    vPre[i + 1] = vPre[i] + v[i];
    iPre[i + 1] = iPre[i] + (fine[i] ? fineTri : coarseTri);
  }
  return { v, vPre, iPre };
}

/** 侧壁逐边布局：节点数 = Σ(span fine ? 8 : 1) + 1；无补丁必全发 → 顶点数=(节点−1)*4 */
function wallLayout(fine: Uint8Array, FS: number): { v: Int32Array; vPre: Int32Array; iPre: Int32Array } {
  const v = new Int32Array(NBS);
  const vPre = new Int32Array(NBS + 1);
  const iPre = new Int32Array(NBS + 1);
  for (let s = 0; s < NBS; s++) {
    const lbz = Math.floor(s / (BPS * 4));
    const lbx = Math.floor((s % (BPS * 4)) / 4);
    const dir = s % 4;
    const nodes = wallNodes(fine, lbx, lbz, dir, FS);
    const verts = (nodes - 1) * 4;
    v[s] = verts;
    vPre[s + 1] = vPre[s] + verts;
    iPre[s + 1] = iPre[s] + (nodes - 1) * 6;
  }
  return { v, vPre, iPre };
}

/** 与 emitWallSide 同一节点列生成（无补丁计数用） */
function wallNodes(fine: Uint8Array, lbx: number, lbz: number, dir: number, FS: number): number {
  let n = 0;
  for (let span = 0; span < 4; span++) {
    let cell: number;
    if (dir === 0) cell = fine[(lbz * 4 + span) * N + lbx * 4 + 3];
    else if (dir === 1) cell = fine[(lbz * 4 + span) * N + lbx * 4];
    else if (dir === 2) cell = fine[(lbz * 4 + 3) * N + lbx * 4 + span];
    else cell = fine[(lbz * 4) * N + lbx * 4 + span];
    n += cell ? FS : 1;
  }
  return n + 1;
}

/** 基座常驻字节（几何 + 布局表；字节预算口径，非 GPU 侧精确计量） */
function baseBytes(b: ChunkBase): number {
  // ★ 位置按量化后的 verts16 计（基座已不持有 Float32 vertices）
  const g = (f: BaseGeo): number =>
    f.verts16.byteLength + (f.uvs?.byteLength ?? 0) +
    (f.colors?.byteLength ?? 0) + f.indices.byteLength;
  return (
    g(b.top) + g(b.wall) + b.baseFine.byteLength +
    b.topV.byteLength + b.topVPre.byteLength + b.topIPre.byteLength +
    b.wallV.byteLength + b.wallVPre.byteLength + b.wallIPre.byteLength
  );
}

/** 全量 Float32 几何 → 基座常驻形态（位置量化 + 丢掉 Float32 vertices） */
function toBaseGeo(g: FaceGeometry): BaseGeo {
  const { vertices, ...rest } = g;
  return { ...rest, verts16: quantizePositions(g) };
}

/** 基座是否已在缓存（预热去重用：命中即跳过，不重算） */
export function hasBaseGeometry(seed: number, cx: number, cz: number, fineS: number): boolean {
  return baseCache.has(cacheKey(seed, cx, cz, fineS));
}

/** 构建并缓存基座（无补丁 full 构建）；已缓存直接返回 */
export function seedBaseGeometry(
  seed: number, cx: number, cz: number, fineS: number,
  _table: FaceTable, _src: BlockSource,
  baseFine: Uint8Array, top: FaceGeometry, wall: FaceGeometry,
): ChunkBase {
  const key = cacheKey(seed, cx, cz, fineS);
  const hit = baseCache.get(key);
  if (hit) {
    // ★ 真 LRU：命中移到队尾（旧实现只 get 不移 → 退化成 FIFO，热点块反被先逐）
    baseCache.delete(key);
    baseCache.set(key, hit);
    return hit;
  }
  const tv = topLayout(baseFine, fineS);
  const wl = wallLayout(baseFine, fineS);
  const base: ChunkBase = {
    seed, cx, cz, fineS, baseFine,
    // ★ 入参仍是 Float32 全量几何（对外签名不变），此处量化后丢弃浮点 positions
    top: toBaseGeo(top), wall: toBaseGeo(wall),
    topV: tv.v, topVPre: tv.vPre, topIPre: tv.iPre,
    wallV: wl.v, wallVPre: wl.vPre, wallIPre: wl.iPre,
    bytes: 0,
  };
  base.bytes = baseBytes(base);
  // ★ 窗口外的新块不写入（「只存舰船周围」）：远离玩家的重建偶尔 miss，
  //   但不会把内存花在永远回不来的块上。
  if (inGeometryCacheWindow(cx, cz)) {
    baseCache.set(key, base);
    cacheBytes += base.bytes;
    // ★ 双上限淘汰（队头 = 最久未用）：条数管常规，字节管精细块
    while (baseCache.size > CACHE_CAP || cacheBytes > CACHE_MAX_BYTES) {
      const oldest = baseCache.keys().next();
      if (oldest.done) break;
      const victim = baseCache.get(oldest.value);
      baseCache.delete(oldest.value);
      if (victim) cacheBytes -= victim.bytes;
    }
  }
  return base;
}

/** 切风格/dispose 等 chunk 数据换代时清空全部基座缓存 */
export function incrementalDropCache(): void {
  baseCache.clear();
  cacheBytes = 0;
}

/**
 * ★ 按块释放基座缓存（2026-12-12 内存取证）：chunk 被销毁时调用。
 *   背景：基座几何**每台 Worker 各持一份**（上限 80MB/台），实测 **5.2MB/chunk**；
 *   只靠 LRU 淘汰 ⇒ 走远的 chunk 仍占着 worker 侧内存（W缓存实测封顶 235MB/143 块）。
 *   释放后回程重建走正常 compute（miss ⇒ 重算），不影响正确性。
 * @returns 释放的条目数
 */
export function dropBaseChunk(seed: number, cx: number, cz: number): number {
  let removed = 0;
  let freed = 0;
  for (const [key, b] of [...baseCache]) {
    if (b.seed !== seed || b.cx !== cx || b.cz !== cz) continue;
    freed += b.bytes;
    removed++;
    baseCache.delete(key);
  }
  cacheBytes -= freed;
  return removed;
}

/**
 * ★ 内存审计：基座几何缓存现状（**本上下文**口径）。
 *   每台 Worker / 主线程回退各持一份模块级缓存，上限 CACHE_MAX_BYTES=80MB；
 *   这里只报调用方所在上下文的那一份（主线程 HUD 只能看到自己这份）。
 */
export function incrementalCacheStats(): { bytes: number; count: number } {
  return { bytes: cacheBytes, count: baseCache.size };
}

export interface IncrementalResult {
  top: FaceGeometry;
  wall: FaceGeometry;
}

// ------------------------------------------------------------
// ★ 受影响掩码：补丁 cell ∪ 外扩 N 圈
// ------------------------------------------------------------

/**
 * ★★ 外扩圈数（单位 = 1m cell）。**必须与 `topFineCellsFor` 的扩张半径一致，不能自行放大。**
 *
 *  增量路径有一条硬绑定（见本文件顶部）：
 *    掩码范围 == fine 范围 == 补丁 cell ∪ 外扩 1 圈
 *  因为 `buildTopIncremental` 对**受影响 cell 恒走 `emitTopCellFine`**（细分几何），
 *  而未受影响 cell 拷基座（按 `baseFine`，可能是 coarse）。
 *  一旦把掩码扩得比 `fineE` 更远，中间那些 cell 就会被强制按 fine 重发，
 *  但 `fineE` 里它们仍是 coarse ⇒ 顶点布局/数量与邻面不匹配 ⇒ 错位/裂缝 ⇒ **闪**,
 *  且**扩得越多、闪的范围越大**（2026-11-15 实测：从 1 改到 4 后闪的范围明显变大）。
 *
 *  ★ 所以这里保持 1（与 `topFineCellsFor` 的 ±1 联动）。
 *    若将来要让坑的影响传得更远，必须**同时**把 `topFineCellsFor` 的扩张半径改大
 *    （代价：更多 cell 变 fine，三角形数上涨），不能只改这一处。
 */
const AFFECT_R = 1;

/** 顶面受影响 cell：补丁 cell ∪ 外扩 AFFECT_R 圈（Chebyshev 邻域，安全超集） */
function affectedTopMask(patch: PatchOverlay): Uint8Array {
  const mask = new Uint8Array(NC);
  for (let lz = 0; lz < N; lz++) {
    for (let lx = 0; lx < N; lx++) {
      if (!patch.isPatched(lx, lz)) continue;
      for (let dz = -AFFECT_R; dz <= AFFECT_R; dz++) {
        for (let dx = -AFFECT_R; dx <= AFFECT_R; dx++) {
          const nx = lx + dx, nz = lz + dz;
          if (nx >= 0 && nz >= 0 && nx < N && nz < N) mask[nz * N + nx] = 1;
        }
      }
    }
  }
  return mask;
}

/** 侧壁受影响 4m 边：该边两侧 8 个 1m cell 任一带受影响标记 */
function affectedSideMask(mask: Uint8Array): Uint8Array {
  const sideMask = new Uint8Array(NBS);
  let s = 0;
  for (let lbz = 0; lbz < BPS; lbz++) {
    for (let lbx = 0; lbx < BPS; lbx++) {
      for (let dir = 0; dir < 4; dir++) {
        for (let j = 0; j < 4; j++) {
          let ox: number, oz: number, nxb: number, nzb: number;
          if (dir === 0) { ox = lbx * 4 + 3; oz = lbz * 4 + j; nxb = ox + 1; nzb = oz; }
          else if (dir === 1) { ox = lbx * 4; oz = lbz * 4 + j; nxb = ox - 1; nzb = oz; }
          else if (dir === 2) { ox = lbx * 4 + j; oz = lbz * 4 + 3; nxb = ox; nzb = oz + 1; }
          else { ox = lbx * 4 + j; oz = lbz * 4; nxb = ox; nzb = oz - 1; }
          if (mask[oz * N + ox]) { sideMask[s] = 1; break; }
          if (nxb >= 0 && nzb >= 0 && nxb < N && nzb < N && mask[nzb * N + nxb]) { sideMask[s] = 1; break; }
        }
        s++;
      }
    }
  }
  return sideMask;
}

/**
 * ★ 主线程（CPU 侧）预计算受影响掩码：纯 (levels, cx, cz) 函数，不依赖 src/table。
 * 主线程一次算好 top+side 掩码 → 随消息传给 Worker，Worker 不再重复扫掩码
 * （几何装配直接用）。Worker 与主线程回退都可复用同一函数 → 字节一致。
 */
export function computeIncrementalMasks(
  levels: Uint8Array, cx: number, cz: number,
): { top: Uint8Array; side: Uint8Array } {
  const patch = buildLevelOverlay(levels, cx, cz);
  const top = affectedTopMask(patch);
  return { top, side: affectedSideMask(top) };
}

// ------------------------------------------------------------
// ★ 增量装配：受影响重发 + 未受影响拷贝基座（两路输出 = full 构建逐位一致）
// ------------------------------------------------------------

function buildTopIncremental(
  base: ChunkBase, table: FaceTable, src: BlockSource,
  patch: PatchOverlay, _fineE: Uint8Array, mask: Uint8Array,
  prev?: { vPre: Int32Array; iPre: Int32Array },
): { geom: FaceGeometry; vPre: Int32Array; iPre: Int32Array } {
  const FS = base.fineS;
  const FINE_V = fineV(FS);
  const TOP_FINE_TRI = FS * FS * 2; // 本档位 fine cell 三角数
  // ① 受影响 cell → 预发到 scratch（emitTopCellFine base=0）
  const aff = new Map<number, TopAccum>();
  for (let lz = 0; lz < N; lz++) {
    for (let lx = 0; lx < N; lx++) {
      const c = lz * N + lx;
      if (!mask[c]) continue;
      const a: TopAccum = { pos: [], uv: [], col: [] };
      const vbx = table.cx * BPS + Math.floor(lx / 4);
      const vbz = table.cz * BPS + Math.floor(lz / 4);
      emitTopCellFine(a, table, src, patch, lx, lz, vbx, vbz, table.cx * N, table.cz * N, 0);
      aff.set(c, a);
    }
  }
  // ② 总量（受影响 = 81 顶点/384 索引；其余 = 基座布局；受影响恒 fine）
  let totalV = base.topVPre[NC], totalI = base.topIPre[NC];
  for (const c of aff.keys()) {
    totalV += FINE_V - base.topV[c];
    totalI += TOP_FINE_TRI * 3 - (base.baseFine[c] ? TOP_FINE_TRI * 3 : TOP_COARSE_TRI * 3);
  }
  // ③ 最终缓冲（顶点数 ≤ 65536 → 索引降 Uint16）
  const vertices = new Float32Array(totalV * 3);
  const uvs = new Uint16Array(totalV * 2);
  const colors = new Uint8Array(totalV * 4);
  const indices: Uint16Array | Uint32Array = totalV <= 65536
    ? new Uint16Array(totalI)
    : new Uint32Array(totalI);
  // ④ 填充：cell 序遍历，受影响写 scratch、未受影响拷基座段
  //   ★ 同步收集受影响区间 + 布局漂移判定（stable=false → 主线程整块上传兜底）
  const bt = base.top;
  let vi = 0, ii = 0;
  let stable = true;
  const outVPre = new Int32Array(NC + 1);
  const outIPre = new Int32Array(NC + 1);
  const vertexRanges: { start: number; count: number }[] = [];
  const indexRanges: { start: number; count: number }[] = [];
  for (let lz = 0; lz < N; lz++) {
    for (let lx = 0; lx < N; lx++) {
      const c = lz * N + lx;
      const bVPre = base.topVPre[c], bIPre = base.topIPre[c];
      // ★ 与"上一次输出布局"比对（不是无补丁基座）——补丁会升 fine，基座必漂移
      if (!prev || vi !== prev.vPre[c] || ii !== prev.iPre[c]) stable = false;
      if (mask[c]) {
        const a = aff.get(c)!;
        vertices.set(a.pos, vi * 3);
        writeU16(uvs, vi * 2, a.uv);
        writeU8(colors, vi * 4, a.col);
        writeTopIndices(indices, ii, vi, true);
        vertexRanges.push({ start: vi, count: FINE_V });
        indexRanges.push({ start: ii, count: TOP_FINE_TRI * 3 });
        vi += FINE_V;
        ii += TOP_FINE_TRI * 3;
        outVPre[c + 1] = outVPre[c] + FINE_V;
        outIPre[c + 1] = outIPre[c] + TOP_FINE_TRI * 3;
      } else {
        const vc = base.topV[c];
        // ★ 基座位置为 Uint16 量化 → 反量化写进 Float32 输出（保持像素级等价，见 BaseGeo）
        dequantizePositions(bt.verts16.subarray(bVPre * 3), vertices, vi, vc);
        uvs.set(bt.uvs!.subarray(bVPre * 2, bVPre * 2 + vc * 2), vi * 2);
        colors.set(bt.colors!.subarray(bVPre * 4, bVPre * 4 + vc * 4), vi * 4);
        const ic = base.baseFine[c] ? TOP_FINE_TRI * 3 : TOP_COARSE_TRI * 3;
        const delta = vi - bVPre;
        const is = bt.indices.subarray(bIPre, bIPre + ic);
        for (let k = 0; k < ic; k++) indices[ii + k] = is[k] + delta;
        vi += vc;
        ii += ic;
        outVPre[c + 1] = outVPre[c] + vc;
        outIPre[c + 1] = outIPre[c] + ic;
      }
    }
  }
  return {
    geom: {
      vertices, uvs, colors, indices,
      topTriCount: indices.length / 3,
      updateRanges: stable ? { vertex: vertexRanges, index: indexRanges } : undefined,
    },
    vPre: outVPre,
    iPre: outIPre,
  };
}

function buildWallIncremental(
  base: ChunkBase, table: FaceTable, src: BlockSource,
  patch: PatchOverlay, fineE: Uint8Array, sideMask: Uint8Array,
  prev?: { vPre: Int32Array; iPre: Int32Array },
): { geom: FaceGeometry; vPre: Int32Array; iPre: Int32Array } {
  // ① 受影响边 → 预发到 scratch（emitWallSide：idx 相对自身，写时加 vi）
  const aff = new Map<number, { s: number; a: WallAccum; idx: number[]; nv: number }>();
  let s = 0;
  for (let lbz = 0; lbz < BPS; lbz++) {
    for (let lbx = 0; lbx < BPS; lbx++) {
      for (let dir = 0; dir < 4; dir++, s++) {
        if (!sideMask[s]) continue;
        const a: WallAccum = { pos: [], uv: [], col: [] };
        const idx: number[] = [];
        const nv = emitWallSide(a, table, src, patch, fineE, lbx, lbz, dir, 0, idx);
        aff.set(s, { s, a, idx, nv });
      }
    }
  }
  // ② 总量
  let totalV = base.wallVPre[NBS], totalI = base.wallIPre[NBS];
  for (const e of aff.values()) {
    totalV += e.nv - base.wallV[e.s];
    totalI += e.nv / 4 * 6 - (base.wallV[e.s] / 4 * 6);
  }
  const vertices = new Float32Array(totalV * 3);
  const uvs = new Uint16Array(totalV * 2);
  const colors = new Uint8Array(totalV * 4);
  const indices: Uint16Array | Uint32Array = totalV <= 65536
    ? new Uint16Array(totalI)
    : new Uint32Array(totalI);
  // ④ 填充：边序遍历，受影响写 scratch、未受影响拷基座段
  //   ★ 同步收集受影响区间 + 布局漂移判定（stable=false → 主线程整块上传兜底）
  const bw = base.wall;
  let vi = 0, ii = 0;
  let stable = true;
  const outVPre = new Int32Array(NBS + 1);
  const outIPre = new Int32Array(NBS + 1);
  const vertexRanges: { start: number; count: number }[] = [];
  const indexRanges: { start: number; count: number }[] = [];
  s = 0;
  for (let lbz = 0; lbz < BPS; lbz++) {
    for (let lbx = 0; lbx < BPS; lbx++) {
      for (let dir = 0; dir < 4; dir++, s++) {
        const bVPre = base.wallVPre[s], bIPre = base.wallIPre[s];
        // ★ 与"上一次输出布局"比对（同顶面；cache miss 后 prev=undefined → 整块兜底）
        if (!prev || vi !== prev.vPre[s] || ii !== prev.iPre[s]) stable = false;
        if (sideMask[s]) {
          const e = aff.get(s)!;
          vertices.set(e.a.pos, vi * 3);
          writeU16(uvs, vi * 2, e.a.uv);
          writeU8(colors, vi * 4, e.a.col);
          for (let k = 0; k < e.idx.length; k++) indices[ii + k] = e.idx[k] + vi;
          vertexRanges.push({ start: vi, count: e.nv });
          indexRanges.push({ start: ii, count: e.idx.length });
          vi += e.nv;
          ii += e.idx.length;
          outVPre[s + 1] = outVPre[s] + e.nv;
          outIPre[s + 1] = outIPre[s] + e.idx.length;
        } else {
          const vc = base.wallV[s];
          // ★ 同顶面：基座量化位置反量化写进 Float32 输出
          dequantizePositions(bw.verts16.subarray(bVPre * 3), vertices, vi, vc);
          uvs.set(bw.uvs!.subarray(bVPre * 2, bVPre * 2 + vc * 2), vi * 2);
          colors.set(bw.colors!.subarray(bVPre * 4, bVPre * 4 + vc * 4), vi * 4);
          const ic = vc / 4 * 6;
          const delta = vi - bVPre;
          const is = bw.indices.subarray(bIPre, bIPre + ic);
          for (let k = 0; k < ic; k++) indices[ii + k] = is[k] + delta;
          vi += vc;
          ii += ic;
          outVPre[s + 1] = outVPre[s] + vc;
          outIPre[s + 1] = outIPre[s] + ic;
        }
      }
    }
  }
  return {
    geom: {
      vertices, uvs, colors, indices,
      topTriCount: 0,
      updateRanges: stable ? { vertex: vertexRanges, index: indexRanges } : undefined,
    },
    vPre: outVPre,
    iPre: outIPre,
  };
}

/**
 * ★ 增量几何入口：基座缓存缺失 → 构建基座（无补丁 full）后装配；命中 →
 * 只对受影响 cell/side 重发，其余拷基座。输出与 computeTableGeometry 的
 * full 构建逐位一致（受影响走同一 emit 函数；未受影响区 depthOf=0）。
 */
export function incrementalGeometry(
  seed: number, cx: number, cz: number, fineS: number,
  table: FaceTable, src: BlockSource, patch: PatchOverlay,
  masks?: { top: Uint8Array; side: Uint8Array },
): IncrementalResult {
  setFineS(fineS); // ★ 档位：后续 FaceBuild 构建/发射按此档
  let base = baseCache.get(cacheKey(seed, cx, cz, fineS));
  if (!base) {
    const baseFine = topFineCells(table, src);
    const top = buildNoPatchTop(table, src);
    const wall = buildNoPatchWall(table, src);
    base = seedBaseGeometry(seed, cx, cz, fineS, table, src, baseFine, top, wall);
  }
  const fineE = topFineCellsFor(table, src, patch);
  // 掩码可主线程预算后传入（跳过 Worker 侧重复扫描）；缺省就地算
  const mask = masks ? masks.top.slice() : affectedTopMask(patch);
  // Edge conformity can promote additional cells inside the same 4m tile.
  // Their geometry must be regenerated rather than copied from the coarse
  // base, otherwise the top offsets (and physics partition) diverge.
  let expanded = false;
  for (let c = 0; c < NC; c++) {
    if (fineE[c] && !base.baseFine[c] && !mask[c]) {
      mask[c] = 1;
      expanded = true;
    }
  }
  const sideMask = masks && !expanded ? masks.side : affectedSideMask(mask);
  // ★ 与上一次输出布局对齐（cache miss 首枪 prev=undefined → 整块上传；随后局部）
  const t = buildTopIncremental(base, table, src, patch, fineE, mask, base.outTop);
  const w = buildWallIncremental(base, table, src, patch, fineE, sideMask, base.outWall);
  base.outTop = { vPre: t.vPre, iPre: t.iPre };
  base.outWall = { vPre: w.vPre, iPre: w.iPre };
  return { top: t.geom, wall: w.geom };
}

// 基座（无补丁）构建用同一 full 函数（与主线程/Worker 同源）
function buildNoPatchTop(table: FaceTable, src: BlockSource): FaceGeometry {
  return buildTopGeometry(table, src);
}
function buildNoPatchWall(table: FaceTable, src: BlockSource): FaceGeometry {
  return buildWallGeometry(table, src);
}

// ============================================================
// ★ 分区地面切分（2026-09-09）：物理按 grid×grid 空间分区（默认 3×3=9 块），
// 挖坑只重建受影响分区（提前返回，其余不动）。教训（§17.8）：225 个 4m 小块 +
// 预算队列 = 每帧 1 块 → 失败；此处 grid×grid（9 块）全同步创建，规避该坑。
// ============================================================

/** 分区网格数（每轴）；grid×grid 个物理分区 collider */
export const PHYS_GRID = 3;

/**
 * ★ 把整 chunk 顶面+侧壁切成 grid×grid 个分区 trimesh（slot = pcz*grid+pcx）。
 * 布局按输出 fine 掩码推导（受影响 cell 恒 fine、基座可能 coarse → 增量输出
 * 偏移后移，不能拿基座布局切）。每分区 = 若干 4m 块（各自 16 cell + 4 壁边）
 * 的字节拼接、索引重定基分区局部。cells 缺省 = 全部分区；增量只发受影响分区。
 */
export function partitionGroundCells(
  top: FaceGeometry, wall: FaceGeometry, fineE: Uint8Array, fineS: number,
  grid: number, cells?: number[] | null,
): { slot: number; vertices: Float32Array; indices: Uint32Array }[] {
  const tl = topLayout(fineE, fineS);
  const wl = wallLayout(fineE, fineS);
  const TOP_FINE_TRI = fineS * fineS * 2;
  const list = cells ?? Array.from({ length: grid * grid }, (_, i) => i);
  const out: { slot: number; vertices: Float32Array; indices: Uint32Array }[] = [];
  for (const slot of list) {
    const pcx = slot % grid, pcz = Math.floor(slot / grid);
    const bx0 = Math.floor((pcx * BPS) / grid), bx1 = Math.floor(((pcx + 1) * BPS) / grid);
    const bz0 = Math.floor((pcz * BPS) / grid), bz1 = Math.floor(((pcz + 1) * BPS) / grid);
    // ---- 总量：本分区所有 4m 块的 16 cell + 4 壁边 ----
    let vCount = 0, iCount = 0;
    for (let bz = bz0; bz < bz1; bz++) {
      for (let bx = bx0; bx < bx1; bx++) {
        for (let lz = bz * 4; lz < bz * 4 + 4; lz++) {
          for (let lx = bx * 4; lx < bx * 4 + 4; lx++) {
            const c = lz * N + lx;
            vCount += tl.v[c];
            iCount += fineE[c] ? TOP_FINE_TRI * 3 : TOP_COARSE_TRI * 3;
          }
        }
        for (let dir = 0; dir < 4; dir++) {
          const s = (bz * BPS + bx) * 4 + dir;
          vCount += wl.v[s];
          iCount += (wl.v[s] / 4) * 6;
        }
      }
    }
    if (vCount === 0) continue;
    const vertices = new Float32Array(vCount * 3);
    const indices = new Uint32Array(iCount);
    let vi = 0, ii = 0;
    const emitCell = (lx: number, lz: number): void => {
      const c = lz * N + lx;
      const vs = tl.vPre[c] * 3, vc = tl.v[c] * 3;
      vertices.set(top.vertices.subarray(vs, vs + vc), vi * 3);
      const is = tl.iPre[c], ic = fineE[c] ? TOP_FINE_TRI * 3 : TOP_COARSE_TRI * 3;
      for (let k = 0; k < ic; k++) indices[ii + k] = top.indices[is + k] - tl.vPre[c] + vi;
      vi += tl.v[c];
      ii += ic;
    };
    const emitSide = (bx: number, bz: number, dir: number): void => {
      const s = (bz * BPS + bx) * 4 + dir;
      const vs = wl.vPre[s] * 3, vc = wl.v[s] * 3;
      vertices.set(wall.vertices.subarray(vs, vs + vc), vi * 3);
      const is = wl.iPre[s], ic = (wl.v[s] / 4) * 6;
      for (let k = 0; k < ic; k++) indices[ii + k] = wall.indices[is + k] - wl.vPre[s] + vi;
      vi += wl.v[s];
      ii += ic;
    };
    for (let bz = bz0; bz < bz1; bz++) {
      for (let bx = bx0; bx < bx1; bx++) {
        for (let lz = bz * 4; lz < bz * 4 + 4; lz++) {
          for (let lx = bx * 4; lx < bx * 4 + 4; lx++) emitCell(lx, lz);
        }
        for (let dir = 0; dir < 4; dir++) emitSide(bx, bz, dir);
      }
    }
    out.push({ slot, vertices, indices });
  }
  return out;
}
