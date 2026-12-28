// ============================================================
// coarsePatch.worker —— 粗块几何 Worker（地图构建两级的第一级）
// ============================================================
// 收 3×3 邻域数据拷贝 → 纯表驱动几何（computeTableGeometry coarse=true：
// 硬边、纯色顶点色、无 fine/弧边/物理；含液块平 quad 静水）→ 零拷贝回传。
// 与 terrainPatch.worker（细化）分池，互不抢队列。

import { computeTableGeometry, dropPatchSourceCache, type PatchGeomResult } from "./PatchCompute";
import type { GroupPalette } from "./TileGroups";

interface CoarseChunkMsg {
  type: "coarseBuild";
  id: number;
  seed: number;
  cx: number;
  cz: number;
  chunks: {
    ccx: number;
    ccz: number;
    heights: Float32Array;
    blockTypes: Uint8Array;
    landform?: boolean;
  }[];
  /** 组调色板（粗块底色与细化 uMatBase 同源） */
  palette?: GroupPalette;
  /** ★ 粗块 cell 边长（m）：航行档更细（缺省 4m 最粗档） */
  coarseCell?: number;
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
  // ★ 2026-10-27：粗块路径**不再产水面**（旧实现 buildCoarseWater 已删）——
  //   远景水面改由 WaterStore 按**水体**出（每 chunk 一张 60×60 quad，按 body 合并）。
  //   ⇒ r.water 恒为 null，这里不再传输水数据。
  return out;
}

// ★ 内存审计：粗块 Worker 无基座缓存，只回传堆用量
import { startWorkerMemReporter } from "./WorkerMem";

startWorkerMemReporter(ctx);

ctx.onmessage = (ev: MessageEvent) => {
  if ((ev.data as { type?: string }).type === "clearCache") {
    dropPatchSourceCache();
    return;
  }
  const msg = ev.data as CoarseChunkMsg;
  if (msg.type !== "coarseBuild") return;
  const chunks = new Map<string, { heights: Float32Array; blockTypes: Uint8Array }>();
  for (const c of msg.chunks) chunks.set(`${c.ccx},${c.ccz}`, c);
  const out = computeTableGeometry(
    (ccx, ccz) => chunks.get(`${ccx},${ccz}`),
    msg.seed,
    msg.cx,
    msg.cz,
    undefined,
    null,
    null,
    undefined,
    true,
    msg.palette,
    undefined,
    'full',
    msg.coarseCell,
  );
  ctx.postMessage({ type: "result", id: msg.id, ...out }, transferOf(out));
};
