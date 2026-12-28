// ============================================================
// terrainPatch.worker —— 地块破坏（R+P）几何 Worker 入口
// ============================================================
// 收 chunk 邻域数组拷贝 + 补丁掩码 → 纯表驱动几何生成（computeTableGeometry）→
// 回传可转移 typed arrays（零拷贝 transfer）。主线程只做 BufferGeometry/材质/物理装配。
// 本文件不 import three。失败语义由 TerrainPatch 服务管理（onerror → 主线程回退）。
// 微信小游戏：与 terrainBake.worker 同适配点。
// ============================================================

import {
  computeTableGeometry, incrementalDropCache, dropPatchSourceCache, warmBaseCache,
  type PatchGeomResult,
} from "./PatchCompute";
import { setGeometryCacheWindow, dropBaseChunk } from "./IncrementalGeometry";
import { CHUNK_SIZE } from "./ChunkGenerator";

interface PatchChunkMsg {
  type: "patchBuild";
  id: number;
  seed: number;
  cx: number;
  cz: number;
  levels: Uint8Array;
  /** 本次 dig 直接挖到的世界 4m 块 key（水体重建增量）；null = 全量 */
  dirty: number[] | null;
  /** ★ 主线程（CPU 侧）预算的受影响掩码（top+side）；缺省 = Worker 就地算 */
  masks: { top: Uint8Array; side: Uint8Array } | null;
  /** ★ 构建档位（细分段数：8=0.125m 近环 / 4=0.25m 远环） */
  fineS: number;
  /** ★ 水面求解档：'none' = 跳过水体（坑洞优先，水面交给独立水 Worker 慢算） */
  waterMode?: 'full' | 'none';
  chunks: {
    ccx: number;
    ccz: number;
    heights: Float32Array;
    blockTypes: Uint8Array;
    landform?: boolean;
    /** ★ 补丁层数表（跨 chunk 包络场查询用） */
    levels?: Uint8Array;
  }[];
}

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
};

function transferOf(r: PatchGeomResult): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const push = (a: ArrayBuffer | ArrayBufferView | null | undefined) => {
    if (a && (a as ArrayBufferView).buffer !== undefined) {
      out.push((a as ArrayBufferView).buffer as ArrayBuffer);
    } else if (a) out.push(a as ArrayBuffer);
  };
  push(r.top.vertices); push(r.top.vertices16); push(r.top.uvs);
  push(r.top.colors); push(r.top.indices);
  push(r.wall.vertices); push(r.wall.vertices16); push(r.wall.uvs);
  push(r.wall.colors); push(r.wall.indices);
  for(const a of [r.top.sharedFine,r.wall.sharedFine])if(a){
    push(a.ids);push(a.params);
    push(a.regular.vertices);push(a.regular.vertices16);push(a.regular.uvs);
    push(a.regular.colors);push(a.regular.indices);
  }
  // ★ waterMode:'none' → water 为 null（本次不产水面），无水面缓冲可转移
  if (r.water) {
    push(r.water.vertices); push(r.water.normals); push(r.water.uvs);
    push(r.water.deep); push(r.water.spin); push(r.water.indices);
  }
  for (const c of r.cells) { push(c.vertices); push(c.indices); } // ★ 物理分区
  return out;
}

// ★ 内存审计：每 1s 把本上下文的堆用量 + 基座缓存字节回传主线程（HUD 第三行）
import { startWorkerMemReporter } from "./WorkerMem";
import { incrementalCacheStats } from "./IncrementalGeometry";

startWorkerMemReporter(ctx, incrementalCacheStats);

ctx.onmessage = (ev: MessageEvent) => {
  const type = (ev.data as { type?: string }).type;
  if (type === "clearCache") {
    incrementalDropCache();
    dropPatchSourceCache();
    return;
  }
  // ★ 按块释放基座缓存（2026-12-12 内存取证）：chunk 销毁时广播 ⇒ worker 侧
  //   不再替"已经走远的块"留着基座几何（实测 5.2MB/chunk，W缓存封顶 235MB）。
  if (type === "dropChunk") {
    const m = ev.data as { seed: number; cx: number; cz: number };
    dropBaseChunk(m.seed, m.cx, m.cz);
    return;
  }
  // ★ 缓存窗口（2026-11-14「只存舰船周围的 chunk」）：主线程每次跨 chunk 广播一次
  if (type === "cacheWindow") {
    const m = ev.data as { cx: number; cz: number; radius: number };
    setGeometryCacheWindow(m.cx, m.cz, m.radius);
    return;
  }
  // ★ 基座预热（2026-11-14「只缓存出生点附近，1 秒一块」）：只入缓存，不回传几何
  if (type === "warmBase") {
    const m = ev.data as {
      id: number; seed: number; cx: number; cz: number; fineS: number;
      chunks: PatchChunkMsg["chunks"];
    };
    const map = new Map<string, { heights: Float32Array; blockTypes: Uint8Array; levels?: Uint8Array }>();
    for (const c of m.chunks) map.set(`${c.ccx},${c.ccz}`, c);
    const ok = warmBaseCache(
      (ccx, ccz) => map.get(`${ccx},${ccz}`),
      m.seed, m.cx, m.cz, m.fineS,
    );
    ctx.postMessage({ type: "warmResult", id: m.id, ok });
    return;
  }
  const msg = ev.data as PatchChunkMsg;
  if (msg.type !== "patchBuild") return;
  const chunks = new Map<string, { heights: Float32Array; blockTypes: Uint8Array; levels?: Uint8Array }>();
  for (const c of msg.chunks) chunks.set(`${c.ccx},${c.ccz}`, c);
  // ★ 跨 chunk 层数查询（世界 1m cell 下标 → 层数；未加载 = 0）
  const levelAt = (wx: number, wz: number): number => {
    const ccx = Math.floor(wx / CHUNK_SIZE), ccz = Math.floor(wz / CHUNK_SIZE);
    const c = chunks.get(`${ccx},${ccz}`);
    if (!c?.levels) return 0;
    const lx = wx - ccx * CHUNK_SIZE, lz = wz - ccz * CHUNK_SIZE;
    return c.levels[lz * CHUNK_SIZE + lx] ?? 0;
  };
  const levels = msg.levels && msg.levels.length > 0 ? msg.levels : undefined;
  const out = computeTableGeometry(
    (ccx, ccz) => chunks.get(`${ccx},${ccz}`),
    msg.seed,
    msg.cx,
    msg.cz,
    levels,
    msg.dirty ?? null,
    msg.masks,
    levelAt,
    false,                    // coarse
    undefined,                // palette
    msg.fineS,                // ★ 构建档位
    msg.waterMode ?? 'full',  // ★ 水面求解档（none = 坑洞优先，水异步补）
  );
  ctx.postMessage(
    { type: "result", id: msg.id, ...out },
    transferOf(out),
  );
};
