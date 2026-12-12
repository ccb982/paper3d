// ============================================================
// ChunkPhysicsTier —— chunk 的**物理档**管理（2026-12-12 内存取证）
//
// 为什么要它：
//   地形按 PHYS_GRID=3 拆 3×3=9 个 trimesh 分区，每个分区在 Rapier 里要拷一份顶点
//   + 建 QBVH（实测 ≈0.5MB/分区 ⇒ ≈5MB/chunk）。而分区是"玩家靠近才补建"的
//   （ChunkManager.LAZY_GROUND_RADIUS），**补建后从不回收** ⇒ 物理世界的 collider
//   只增不减（实测落地后 78 秒涨到 457 个，WASM 侧 262MB）。
//
// 本模块的职责（与视觉档解耦）：
//   · remember：留一份分区顶点数据（JS 侧 ≈0.3MB/chunk，比留在 Rapier 里便宜一个数量级）
//   · markOff / markOn：玩家脚下圈外 → 把分区从物理世界摘掉；进圈 → 逐分区重建
//   · 重建走调用方的 groundCellQueue ⇒ 帧预算摊开（GROUND_CELL_PER_FRAME=2/帧）
//
// ★ 安全性：角色 Y 由 clampCharacter 按 raster 高度场驱动，**不依赖地面刚体**
//   （同 LAZY_GROUND 的既有前提）⇒ 摘掉远处分区不会让人掉下去。
// ============================================================

import type { PatchGroundCell } from './PatchCompute';

/** 队列形状（与 ChunkManager.groundCellQueue 同构；此处只声明用到的部分） */
export interface GroundCellQueueLike {
  set(key: number, v: {
    bodyId: number; slot: number; vertices: Float32Array; indices: Uint32Array;
  }): void;
}

export class ChunkPhysicsTier {
  /** chunk key → slot → 分区几何 */
  private readonly cells = new Map<number, Map<number, PatchGroundCell>>();
  /** 分区已从物理世界摘除的 chunk（避免每帧重复摘；进圈时据此重建） */
  private readonly off = new Set<number>();

  /** 记下分区几何（初始建 / 增量换 都走这里） */
  remember(key: number, cells: PatchGroundCell[]): void {
    let m = this.cells.get(key);
    if (!m) { m = new Map(); this.cells.set(key, m); }
    for (const c of cells) m.set(c.slot, c);
  }

  /** chunk 销毁：释放留存的顶点数据与标记 */
  drop(key: number): void {
    this.cells.delete(key);
    this.off.delete(key);
  }

  /** 该 chunk 的分区是否已从物理世界摘除 */
  isOff(key: number): boolean {
    return this.off.has(key);
  }

  /** 标记：分区已摘除（调用方负责真的去物理世界摘） */
  markOff(key: number): void {
    this.off.add(key);
  }

  /** 标记恢复 + 把分区重新入队（帧预算摊开，由调用方排空） */
  markOn(key: number, bodyId: number, queue: GroundCellQueueLike): void {
    this.off.delete(key);
    const m = this.cells.get(key);
    if (!m || m.size === 0) return;
    for (const c of m.values()) {
      queue.set(bodyId * 1024 + c.slot, {
        bodyId, slot: c.slot, vertices: c.vertices, indices: c.indices,
      });
    }
  }

  /** 统计（诊断用）：留存的分区几何条数 / 已摘除的 chunk 数 */
  stats(): { chunks: number; slots: number; off: number } {
    let slots = 0;
    for (const m of this.cells.values()) slots += m.size;
    return { chunks: this.cells.size, slots, off: this.off.size };
  }
}
