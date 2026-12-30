import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
// ============================================================
// CoarsePatch —— 粗块几何异步服务（地图构建两级：【粗加载】）
// ============================================================
// 与 TerrainPatch（细化）分池：粗块只出硬边几何 + 纯色顶点色 + 静态水面
// （液块平 quad；不抖动水纹，粗加载/航行期可见湖盆/孤岛），无烘焙/装饰/物理
// → 单块成本远低于细化；飞行期大半径铺粗块。
// 细化阶段在粗块基础上全量重建（首版），完成后粗块退场（ChunkManager 管）。

import { computeTableGeometry, dropPatchSourceCache, type PatchGeomResult } from "./PatchCompute";
import type { ChunkDataLite } from "./Refinements";
import type { GroupPalette } from "./TileGroups";
import {CHUNK_SIZE,BLOCK_SIZE,BLOCKS_PER_SIDE} from "./ChunkGenerator";
import {TILE_CAVE_PLATFORM} from "./Tiles";

const NEI = [-1, 0, 1];

// ★ 内存审计：Worker 回传的堆用量登记（HUD 第三行）
import { reportWorkerMem } from "./WorkerMem";

interface CoarseChunkData {
  ccx: number;
  ccz: number;
  heights: Float32Array;
  blockTypes: Uint8Array;
  landform?: boolean;
  rampDirs?: Uint8Array;
}

/** 航行远景只展示从天空可见的上层岩顶。绝不修改真实洞底数据。 */
export function coarseTerrainSnapshot(d:ChunkDataLite&{caveCap?:Float32Array;roofMaterial?:Uint8Array}):ChunkDataLite {
  const heights=new Float32Array(d.heights),blockTypes=new Uint8Array(d.blockTypes);
  if(d.caveCap)for(let i=0;i<d.caveCap.length;i++){
    const h=d.caveCap[i];if(!Number.isFinite(h))continue;
    blockTypes[i]=d.roofMaterial?.[i]||TILE_CAVE_PLATFORM.id;
    const x=(i%BLOCKS_PER_SIDE)*BLOCK_SIZE,z=Math.floor(i/BLOCKS_PER_SIDE)*BLOCK_SIZE;
    for(let j=0;j<BLOCK_SIZE;j++)heights.fill(h,(z+j)*CHUNK_SIZE+x,(z+j)*CHUNK_SIZE+x+BLOCK_SIZE);
  }
  return {heights,blockTypes,landform:d.landform,rampDirs:d.rampDirs};
}

class CoarsePatchService {
  /** 粗块 Worker 数（纯几何、无烘焙 → 可并行多枚；2026-11-14：2 → 3，
   *  铺块速度要赶得上 48m/s 的飞行速度） */
  private static readonly WORKER_COUNT = MOBILE_RUNTIME ? 1 : 3;

  private workers: (Worker | null)[] = [];
  private brokenStates: boolean[] = [];
  private nextIds: number[] = [];
  private pendings: Map<number, (r: PatchGeomResult | null) => void>[] = [];

  private ensure(i: number): Worker | null {
    if (this.workers[i]) return this.workers[i];
    if (this.brokenStates[i]) return null;
    try {
      const w = new Worker(new URL("./coarsePatch.worker.ts", import.meta.url), { type: "module" });
      const pending = this.pendings[i] ?? new Map<number, (r: PatchGeomResult | null) => void>();
      this.pendings[i] = pending;
      w.onmessage = (ev: MessageEvent) => {
        const msg = ev.data as { type: string; id: number } & PatchGeomResult;
        if (msg.type === "mem") {
          const m = ev.data as { heap: number; limit: number; cache: number; cacheCount: number };
          reportWorkerMem(`cp${i}`, m);
          return;
        }
        if (msg.type !== "result") return;
        const cb = pending.get(msg.id);
        pending.delete(msg.id);
        cb?.(msg);
      };
      w.onerror = () => {
        console.warn(`[CoarsePatch] Worker#${i} 异常终止，该归属 chunk 回退主线程同步`);
        this.brokenStates[i] = true;
        this.workers[i] = null;
        const cbs = [...pending.values()];
        pending.clear();
        for (const cb of cbs) cb(null);
      };
      this.workers[i] = w;
      return w;
    } catch {
      this.brokenStates[i] = true;
      return null;
    }
  }

  private ensureAll(): void {
    for (let i = 0; i < CoarsePatchService.WORKER_COUNT; i++) this.ensure(i);
  }

  /** ★ 清空粗池静态源缓存（切风格/dispose 元数据换代时调用；主线程回退与 worker 同清） */
  clearCaches(): void {
    dropPatchSourceCache();
    for (let i = 0; i < CoarsePatchService.WORKER_COUNT; i++) {
      this.workers[i]?.postMessage({ type: "clearCache" });
    }
  }

  private pickLeastBusy(): number {
    let best = -1, bestCost = Infinity;
    for (let i = 0; i < CoarsePatchService.WORKER_COUNT; i++) {
      if (!this.workers[i]) continue;
      const cost = this.pendings[i]?.size ?? 0;
      if (cost < bestCost) { bestCost = cost; best = i; }
    }
    return best;
  }

  /** ★ 请求粗块几何（3×3 邻域拷贝 → worker/主线程同函数 coarse=true）；
   *  palette = 本 chunk 的组调色板（粗块顶点色与细化 uMatBase 同源） */
  compute(
    req: { seed: number; cx: number; cz: number; palette?: GroupPalette; coarseCell?: number },
    readChunk: (ccx: number, ccz: number) => (ChunkDataLite&{caveCap?:Float32Array}) | undefined,
  ): Promise<PatchGeomResult | null> {
    const { seed, cx, cz, palette, coarseCell } = req;
    const chunks: CoarseChunkData[] = [];
    for (const dz of NEI) {
      for (const dx of NEI) {
        const d = readChunk(cx + dx, cz + dz);
        if (!d) continue;
        chunks.push({
          ccx: cx + dx, ccz: cz + dz,
          ...coarseTerrainSnapshot(d),
        });
      }
    }
    this.ensureAll();
    const i = this.pickLeastBusy();
    const w = i >= 0 ? this.workers[i] : null;
    if (!w) {
      // 主线程回退：同一纯函数（粗模式）
      return Promise.resolve(
        computeTableGeometry((x,z)=>chunks.find(c=>c.ccx===x&&c.ccz===z), seed, cx, cz, undefined, null, null, undefined, true, palette, undefined, 'full', coarseCell),
      );
    }
    const id = this.nextIds[i] = (this.nextIds[i] ?? 0) + 1;
    return new Promise((resolve) => {
      const pending = this.pendings[i] ?? new Map<number, (r: PatchGeomResult | null) => void>();
      this.pendings[i] = pending;
      pending.set(id, resolve);
      const transfer: ArrayBuffer[] = [];
      for (const c of chunks) transfer.push(c.heights.buffer, c.blockTypes.buffer);
      w.postMessage({ type: "coarseBuild", id, seed, cx, cz, chunks, palette, coarseCell }, transfer);
    });
  }
}

/** 全局唯一实例（与 terrainPatch 同款单例风格；独立 worker 池） */
export const coarsePatch = new CoarsePatchService();
