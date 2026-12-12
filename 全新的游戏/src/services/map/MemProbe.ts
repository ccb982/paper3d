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

// ---- 计数探针（探针量"字节"，计数探针量"个数"；HUD 单列一行）----
// 用途：判断某个容器是不是**无界堆积**（不少小对象的字节数看着小，个数却在爆）。
// ★ label 可以是函数：数值每拍变，标签也跟着变（例如把"当前最大子系统名"带出来）。
interface CounterEntry {
  key: string;
  fn: () => number;
  label?: string | (() => string);
}
const counterEntries: CounterEntry[] = [];

/** 注册计数探针（key 同名覆盖；label 缺省 = key，可传函数做动态标签） */
export function registerMemCounter(key: string, fn: () => number, label?: string | (() => string)): void {
  const i = counterEntries.findIndex((e) => e.key === key);
  if (i >= 0) counterEntries[i] = { key, fn, label };
  else counterEntries.push({ key, fn, label });
}

/** 汇总全部计数探针（注册顺序；异常探针跳过） */
export function memCounters(): { name: string; n: number }[] {
  const out: { name: string; n: number }[] = [];
  for (const e of counterEntries) {
    try {
      const name = typeof e.label === 'function' ? e.label() : (e.label ?? e.key);
      out.push({ name, n: e.fn() });
    } catch {
      /* 探针自身出错不影响 HUD */
    }
  }
  return out;
}

/**
 * 估算任意值图的驻留字节（TypedArray 精确、画布按像素）。
 * maxNodes / maxDepth 双封顶：宁可低估也不能卡帧。
 */
export function deepBytes(root: unknown, maxNodes = 150000, maxDepth = 6): number {
  return deepAudit(root, maxNodes, maxDepth).bytes;
}

/** 深遍历审计结果（带节点数与是否被上限截断——用于判断"低估了多少"） */
export interface DeepAudit {
  bytes: number;
  /** 实际访问的节点数 */
  nodes: number;
  /** true = 撞到 maxNodes/maxDepth 被截断（此时 bytes 只是下限） */
  truncated: boolean;
}

/** 与 deepBytes 同口径，但额外回报节点数与截断状态（诊断用） */
export function deepAudit(root: unknown, maxNodes = 150000, maxDepth = 6): DeepAudit {
  let total = 0;
  let nodes = 0;
  let truncated = false;
  const seen = new Set<object>();
  const walk = (v: unknown, d: number): void => {
    if (v == null || nodes > maxNodes) { if (nodes > maxNodes) truncated = true; return; }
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
    if (d >= maxDepth) { truncated = true; return; }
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
  return { bytes: total, nodes, truncated };
}

/** 按顶层字段拆分的审计结果 */
export interface RootAuditItem { name: string; bytes: number; nodes: number; }
export interface RootAudit {
  bytes: number;
  nodes: number;
  truncated: boolean;
  /** 各顶层字段的归属（按遍历顺序；共享对象归第一个到达它的字段） */
  items: RootAuditItem[];
}

/**
 * ★ 一次遍历、按顶层字段归属：把「模式图里有几百万个对象，到底属于哪个子系统」
 *   量出来。与"每个字段各跑一次 deepAudit"的区别：
 *     · 只走一遍（共享一个 seen 集合）⇒ 不会被共享引用重复计算，也不会 N 倍耗时；
 *     · 归属口径 = 第一个到达该对象的顶层字段（顺序即字段声明序）。
 *   仍只精确计 TypedArray/画布字节，普通对象按"节点数"回报 —— 节点数才是
 *   找海量小对象的钥匙。
 * ★ skip（桥接对象黑名单）：不少模块之间用「全是 getter 的依赖对象」互连
 *   （典型 SpawnDeps: `get entities() { return self.entities }`）。深遍历会顺着
 *   getter 走进整个世界，把别人的对象全算到第一个到达它的字段头上 ⇒ 归属全乱。
 *   把这类桥接对象放进 skip：**它自己算 1 个节点，但不展开它的属性**。
 */
export function deepAuditRoots(
  root: object,
  maxNodes = 1500000,
  maxDepth = 8,
  skip?: Set<object>,
): RootAudit {
  const seen = new Set<object>();
  const items: RootAuditItem[] = [];
  let trunc = false;
  let totalNodes = 0;
  let cur: RootAuditItem = { name: '', bytes: 0, nodes: 0 };
  const walk = (v: unknown, d: number): void => {
    if (totalNodes > maxNodes) { trunc = true; return; }
    if (v == null) return;
    if (typeof v !== 'object') { cur.nodes++; totalNodes++; return; }
    const o = v as object;
    if (seen.has(o)) return;
    seen.add(o);
    cur.nodes++;
    totalNodes++;
    if (ArrayBuffer.isView(o)) { cur.bytes += (o as ArrayBufferView).byteLength; return; }
    if (o instanceof ArrayBuffer) { cur.bytes += o.byteLength; return; }
    const pix = o as { width?: unknown; height?: unknown };
    if (typeof pix.width === 'number' && typeof pix.height === 'number'
      && !Array.isArray(o) && !(o instanceof Map) && !(o instanceof Set)) {
      cur.bytes += pix.width * pix.height * 4;
      return;
    }
    if (d >= maxDepth) { trunc = true; return; }
    // 桥接对象（依赖注入用的 getter 壳）：只算它自己，不顺着 getter 走进别人的世界
    if (skip?.has(o)) return;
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
  for (const k of Object.keys(root)) {
    const v = (root as Record<string, unknown>)[k];
    if (v == null || typeof v !== 'object') continue;
    cur = { name: k, bytes: 0, nodes: 0 };
    walk(v, 1);
    items.push(cur);
  }
  let bytes = 0;
  let nodes = 0;
  for (const it of items) { bytes += it.bytes; nodes += it.nodes; }
  return { bytes, nodes, truncated: trunc, items };
}
