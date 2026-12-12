// ============================================================
// WorkerMem —— Worker 侧堆用量回传（HUD 内存审计用）
// ============================================================
// 浏览器没有跨上下文的堆查询 API：主线程读不到 Worker 的 JS 堆。而地形 Worker
// 各持一份基座几何缓存（上限 80MB/台）——显存表完全看不见这部分，恰恰是手机上
// 最先撑爆总进程内存的一块。
// 做法：每台 Worker 自己起 1s 定时器，把 performance.memory + 自计缓存字节 post
// 回主线程；主线程按槽位覆盖存最新值，超过 STALE_MS 没更新的自动剔除（Worker
// 崩溃/重建后不会把旧数字一直算进去）。

export interface WorkerMemSample {
  /** 堆已用字节（performance.memory.usedJSHeapSize；不可用 = 0） */
  heap: number;
  /** 堆上限字节 */
  limit: number;
  /** 基座几何缓存字节（自计） */
  cache: number;
  /** 缓存块数 */
  cacheCount: number;
  /** 采样时刻（主线程侧写入，用于过期剔除） */
  at: number;
}

type MemPerf = { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } };

const samples = new Map<string, WorkerMemSample>();
/** 采样有效期（ms）：Worker 卡死/终止后不再计入 */
const STALE_MS = 3500;

/** 主线程：收下一台 Worker 的采样（id 由接收方按 Worker 槽位命名） */
export function reportWorkerMem(id: string, s: Omit<WorkerMemSample, 'at'>): void {
  samples.set(id, { ...s, at: performance.now() });
}

/** 主线程：汇总全部在册 Worker（过期项就地剔除） */
export function workerMemTotals(): {
  heap: number; limit: number; cache: number; cacheCount: number; n: number;
} {
  let heap = 0, limit = 0, cache = 0, cacheCount = 0, n = 0;
  const now = performance.now();
  for (const [id, s] of samples) {
    if (now - s.at > STALE_MS) { samples.delete(id); continue; }
    heap += s.heap; limit += s.limit; cache += s.cache; cacheCount += s.cacheCount; n++;
  }
  return { heap, limit, cache, cacheCount, n };
}

/** Worker 侧：起定时上报（cacheStats 缺省 = 只报堆，不报缓存） */
export function startWorkerMemReporter(
  ctx: { postMessage(m: unknown): void },
  cacheStats?: () => { bytes: number; count: number },
): void {
  const mem = (performance as unknown as MemPerf).memory;
  setInterval(() => {
    const c = cacheStats ? cacheStats() : { bytes: 0, count: 0 };
    ctx.postMessage({
      type: 'mem',
      heap: mem?.usedJSHeapSize ?? 0,
      limit: mem?.jsHeapSizeLimit ?? 0,
      cache: c.bytes,
      cacheCount: c.count,
    });
  }, 1000);
}
