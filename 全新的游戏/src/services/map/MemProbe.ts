// ============================================================
// MemProbe —— CPU 侧内存探针（HUD 回读用）
// ============================================================
// 背景：Worker 里没有 performance.memory（Window 专属 API），主线程的
// usedJSHeapSize 又只给一个总数、不给成分。想回答「750MB 花在哪」只能自己量。
//
// 用法：各大缓存/容器在模块底部注册一个「现算字节」的函数，
//   registerMemProbe('烘焙缓存', () => deepBytes(bakeCache));
// HUD 每秒调一次 memProbes() 汇总（从大到小）。
//
// ★ deepBytes 是**近似**口径：TypedArray/ArrayBuffer 精确取 byteLength，
//   画布/位图按 w*h*4 估；对象自身开销（Map 节点/属性槽）忽略（远小于数据本身）。
//   节点数 + 深度双封顶，防止一次遍历卡住帧。

export interface MemProbeItem {
  name: string;
  bytes: number;
}

interface Entry {
  name: string;
  fn: () => number;
}

const entries: Entry[] = [];

/** 注册探针（同名覆盖，重复注册不会叠加） */
export function registerMemProbe(name: string, fn: () => number): void {
  const i = entries.findIndex((e) => e.name === name);
  if (i >= 0) entries[i].fn = fn;
  else entries.push({ name, fn });
}

/** 汇总全部探针（从大到小；异常探针跳过，不影响 HUD） */
export function memProbes(): MemProbeItem[] {
  const out: MemProbeItem[] = [];
  for (const e of entries) {
    try {
      out.push({ name: e.name, bytes: e.fn() });
    } catch {
      /* 探针自身出错不影响 HUD */
    }
  }
  out.sort((a, b) => b.bytes - a.bytes);
  return out;
}

/**
 * 估算任意值图的驻留字节（TypedArray 精确、画布按像素）。
 * maxNodes / maxDepth 双封顶：宁可低估也不能卡帧。
 */
export function deepBytes(root: unknown, maxNodes = 150000, maxDepth = 6): number {
  let total = 0;
  let nodes = 0;
  const seen = new Set<object>();
  const walk = (v: unknown, d: number): void => {
    if (v == null || nodes > maxNodes) return;
    if (typeof v !== 'object') { nodes++; return; }
    const o = v as object;
    if (seen.has(o)) return;
    seen.add(o);
    nodes++;
    if (ArrayBuffer.isView(o)) { total += (o as ArrayBufferView).byteLength; return; }
    if (o instanceof ArrayBuffer) { total += o.byteLength; return; }
    // 画布/位图/图像数据：像素不在 typed array 里，按 w*h*4 估
    const pix = o as { width?: unknown; height?: unknown };
    if (typeof pix.width === 'number' && typeof pix.height === 'number'
      && !Array.isArray(o) && !(o instanceof Map) && !(o instanceof Set)) {
      total += pix.width * pix.height * 4;
      return;
    }
    if (d >= maxDepth) return;
    if (o instanceof Map) {
      for (const [k, val] of o) { walk(k, d + 1); walk(val, d + 1); }
      return;
    }
    if (o instanceof Set) {
      for (const val of o) walk(val, d + 1);
      return;
    }
    if (Array.isArray(o)) {
      for (const val of o) walk(val, d + 1);
      return;
    }
    const rec = o as Record<string, unknown>;
    for (const k in rec) walk(rec[k], d + 1);
  };
  walk(root, 0);
  return total;
}
