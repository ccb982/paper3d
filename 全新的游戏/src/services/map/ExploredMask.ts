// ============================================================
// ExploredMask —— 探索记忆（稠密区块位图 + 越界稀疏回退）
// ============================================================
// 动机（2026-09-15 性能）：小地图 / 大地图的"已探明"查询是**逐像素热路径**
//   （小地图跨格重绘 160×160 = 25,600 次；大地图整屏 1,000×620/scale 可达 6.9 万次），
//   原先用 `Map<cellKey, boolean>` 表达无限空间：
//     · 单次 has ≈ 30ns（Map 查找），且开雾全扫 32,761 格时 2.5 万次 set 触发 rehash
//       → 首次 reveal 实测 27.7ms，是"停靠/打坑"冷帧最大单项。
//     · 预加载无从下手：把 Map 复制给下一个小地图实例 = 2.5 万次插入（≈3ms，仍在关键帧上）。
// 结构：
//   · 稠密区 rect [x0, x0+w) × [z0, z0+h)：`Uint8Array` 位图。
//       has  = 2 次区间比较 + 1 次数组成员读（≈3ns）
//       mark = 1 次字节写（含计数）
//       尺寸取"可视半径圆盘(90m)的外接方" = 181×181 = 32,761 字节（32KB）。
//   · 越界：回退稀疏 `Map`（无限空间语义完全不变）。
//   · 稠密区可被预加载（见 MinimapWarmup）一次性填满 → 开局点亮零成本；
//     交接给新实例 = 一次 `new Uint8Array(bits)`（32KB 拷贝 ≈ 0.01ms）。
//
// 语义契约：坐标一律是**整数格**坐标（调用方自行 floor）。mark 幂等；
//   size = 已标记格数（与旧实现 visited.size 同义）。
// ============================================================

import { cellKeyToXZ, chunkKeyOf } from './RasterMap';
import { CHUNK_SIZE } from './ChunkGenerator';

/** ★ 持久化状态（2026-09-19）：稠密位图 + 稀疏格键；WorldStateCache 存 */
export interface ExploredMaskState {
  x0: number; z0: number; w: number; h: number;
  bits: Uint8Array;
  count: number;
  /** ★ 旧格式：越界稀疏格键列表（新格式不再写，见 chunks） */
  sparse: number[];
  /** ★ 新格式：越界稀疏区按 chunk 聚合的位图（chunkKey "cx,cz" → 60×60 字节，每格 1 字节）。
   *   ★ 2026-07-13：稀疏区从 Map<cellKey,boolean> 换成这个 —— 走远后 Map 涨到 266 万项，
   *   导出+编码要重扫 266 万次（实测每次存盘 ~500ms ⇒ "每到一个新 chunk 卡 0.5s"），
   *   且 Map 本身占 50MB+；换成位图后 mark/has 更快、内存降一个量级、导出零重扫。 */
  chunks?: [number, Uint8Array][];
}

/** ★ 合并持久化探索状态到目标掩码（幂等；预热旧快照补新进度用） */
export function mergeExploredMask(target: ExploredMask, st: ExploredMaskState): void {
  const { x0, z0, w, h, bits, sparse } = st;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (bits[j * w + i]) target.mark(x0 + i, z0 + j);
    }
  }
  // ★ 新格式：越界稀疏区直接按 chunk 位图并入（不再逐格 266 万次）
  if (st.chunks && st.chunks.length > 0) {
    for (const [key, chunkBits] of st.chunks) {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      for (let lz = 0; lz < CHUNK_SIZE; lz++) {
        for (let lx = 0; lx < CHUNK_SIZE; lx++) {
          if (chunkBits[lz * CHUNK_SIZE + lx]) target.mark(cx * CHUNK_SIZE + lx, cz * CHUNK_SIZE + lz);
        }
      }
    }
    return;
  }
  // ★ 旧档：逐格稀疏列表（慢路径；只在新格式缺失时走）
  for (const k of sparse) {
    const c = cellKeyToXZ(k);
    target.mark(c.x, c.z);
  }
}

export class ExploredMask {
  private bits: Uint8Array;
  /**
   * ★ 越界稀疏区：按 chunk 聚合的位图（chunkKey "cx,cz" → 60×60 字节，每格 1 字节）。
   *   ★ 2026-07-13 换掉原 Map<cellKey, boolean>：走远后 Map 涨到 266 万项 ⇒
   *   ① 每次存盘要重扫 266 万格（实测 ~500ms ⇒ "每到一个新 chunk 卡 0.5s"）；
   *   ② Map 本身占 50MB+ 内存。位图版：mark/has 更快、内存降一个量级、导出零重扫。
   *   ★ 口径与 WorldStateCache.encodeSparseChunks 一致（每格 1 字节）。
   */
  private chunkBits: Map<number, Uint8Array>;
  private n: number;

  /**
   * @param x0/z0 稠密区原点（格，含）
   * @param w/h   稠密区宽高（格）；传 0 表示"无稠密区"（全部走稀疏，等价旧行为）
   * @param bits  稠密位图（预加载交接用；长度须 = w*h）
   * @param count 已标记数（提供 bits 时须一并给出）
   */
  constructor(
    readonly x0: number,
    readonly z0: number,
    readonly w: number,
    readonly h: number,
    bits?: Uint8Array,
    count = 0,
    chunkBits?: Map<number, Uint8Array>,
  ) {
    this.bits = bits ?? new Uint8Array(w * h);
    this.n = count;
    this.chunkBits = chunkBits ?? new Map<number, Uint8Array>();
  }

  /** 越界稀疏区：取（必要时新建）某 chunk 的位图 */
  private chunkBitsOf(x: number, z: number): Uint8Array {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const key = chunkKeyOf(cx, cz);
    let bits = this.chunkBits.get(key);
    if (!bits) {
      bits = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
      this.chunkBits.set(key, bits);
    }
    return bits;
  }

  /** 是否已探明（幂等、无副作用） */
  has(x: number, z: number): boolean {
    const ix = x - this.x0;
    const iz = z - this.z0;
    if (ix >= 0 && iz >= 0 && ix < this.w && iz < this.h) {
      return this.bits[iz * this.w + ix] !== 0;
    }
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const bits = this.chunkBits.get(chunkKeyOf(cx, cz));
    if (!bits) return false;
    return bits[(z - cz * CHUNK_SIZE) * CHUNK_SIZE + (x - cx * CHUNK_SIZE)] !== 0;
  }

  /** 标记已探明（幂等）；返回是否为本轮新标记（开雾方据此决定是否重绘底图） */
  mark(x: number, z: number): boolean {
    const ix = x - this.x0;
    const iz = z - this.z0;
    if (ix >= 0 && iz >= 0 && ix < this.w && iz < this.h) {
      const i = iz * this.w + ix;
      if (this.bits[i] === 0) {
        this.bits[i] = 1;
        this.n++;
        return true;
      }
      return false;
    }
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const bits = this.chunkBitsOf(x, z);
    const i = (z - cz * CHUNK_SIZE) * CHUNK_SIZE + (x - cx * CHUNK_SIZE);
    if (bits[i] === 0) {
      bits[i] = 1;
      this.n++;
      return true;
    }
    return false;
  }

  /** 已探明格数（面板信息行） */
  get size(): number {
    return this.n;
  }

  /** 稠密区位图（只读；预加载填充用，外部不得改内容） */
  get denseBits(): Uint8Array {
    return this.bits;
  }

  /** ★ 导出持久化状态（bits 直接引用；调用方自行拷贝/编码） */
  exportState(): ExploredMaskState {
    // ★ 越界稀疏区按 chunk 位图导出（零重扫；旧字段 sparse 留空以兼容旧读档端）
    const chunks: [number, Uint8Array][] = [];
    for (const [key, bits] of this.chunkBits) chunks.push([key, bits]);
    return {
      x0: this.x0, z0: this.z0, w: this.w, h: this.h,
      bits: this.bits, count: this.n,
      sparse: [],
      chunks,
    };
  }

  /** ★ 由持久化状态重建 */
  static fromState(st: ExploredMaskState): ExploredMask {
    const chunkBits = new Map<number, Uint8Array>();
    if (st.chunks && st.chunks.length > 0) {
      // ★ 新格式：直接接 chunk 位图（不再逐格 266 万次）
      for (const [key, bits] of st.chunks) chunkBits.set(key, new Uint8Array(bits));
    } else {
      // ★ 旧档：逐格稀疏列表 → 建 chunk 位图
      for (const k of st.sparse) {
        const c = cellKeyToXZ(k);
        const cx = Math.floor(c.x / CHUNK_SIZE);
        const cz = Math.floor(c.z / CHUNK_SIZE);
        const key = chunkKeyOf(cx, cz);
        let bits = chunkBits.get(key);
        if (!bits) {
          bits = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
          chunkBits.set(key, bits);
        }
        bits[(c.z - cz * CHUNK_SIZE) * CHUNK_SIZE + (c.x - cx * CHUNK_SIZE)] = 1;
      }
    }
    return new ExploredMask(
      st.x0, st.z0, st.w, st.h,
      new Uint8Array(st.bits), st.count, chunkBits,
    );
  }

  /** ★ 克隆：稠密区一次字节拷贝（32KB ≈ 0.01ms），稀疏区按 chunk 拷贝（几 MB ≈ 1ms） */
  clone(): ExploredMask {
    const chunkBits = new Map<number, Uint8Array>();
    for (const [key, bits] of this.chunkBits) chunkBits.set(key, new Uint8Array(bits));
    return new ExploredMask(
      this.x0, this.z0, this.w, this.h,
      new Uint8Array(this.bits), this.n, chunkBits,
    );
  }
}
