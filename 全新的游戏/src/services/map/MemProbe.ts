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
 * ★★ 按「持有者类名.字段名」汇总一整批对象里的 typed array 字节（2026-12-12）。
 *
 * 为什么需要它：`deepAuditRoots` 能回答"某个子系统总共占多少"，但拆到**单个实例**
 * 时会失真——实例树里大量字段指向**共享资产**（动画帧像素、剪影纹理），
 * 「从这个实体出发可达的字节」会把同一份共享数据在每个实体上各算一遍，
 * 于是出现"每个实体 5.7MB"这种假读数。
 *
 * 本函数的归属口径是**真正持有者**：谁的对象上直接挂着这个 typed array，就记谁头上，
 * 并按 `类名.字段名` 聚合成「总字节 + 实例数」。看到
 *   `SentinelAlly._shdBase 2.1MB×17`
 * 就意味着"17 个实例各挂一块 2.1MB"，是**真**的每实例开销；
 * 而共享资产只会记在资产自己的对象上（通常 ×1）。
 */
export interface ArrayTally { path: string; bytes: number; count: number; }

export function tallyTypedArrays(
  roots: Iterable<object>,
  skip?: Set<object>,
  maxDepth = 5,
  maxNodes = 600000,
): ArrayTally[] {
  const tally = new Map<string, ArrayTally>();
  const seen = new Set<object>();
  let nodes = 0;
  const ctorName = (o: object): string =>
    (o as { constructor?: { name?: string } }).constructor?.name ?? 'Object';
  const push = (owner: object, key: string, bytes: number): void => {
    if (!(bytes > 0)) return;
    const k = `${ctorName(owner)}.${key}`;
    const e = tally.get(k);
    if (e) { e.bytes += bytes; e.count++; } else tally.set(k, { path: k, bytes, count: 1 });
  };
  const walk = (o: object, depth: number): void => {
    if (nodes > maxNodes || depth > maxDepth) return;
    let keys: string[];
    try { keys = Object.keys(o); } catch { return; }
    for (const k of keys) {
      nodes++;
      let v: unknown;
      try { v = (o as Record<string, unknown>)[k]; } catch { continue; } // getter 异常不影响整轮
      if (v == null || typeof v !== 'object') continue;
      const vo = v as object;
      if (ArrayBuffer.isView(vo)) { push(o, k, (vo as ArrayBufferView).byteLength); continue; }
      if (vo instanceof ArrayBuffer) { push(o, k, vo.byteLength); continue; }
      if (seen.has(vo) || skip?.has(vo)) continue;
      seen.add(vo);
      // 画布/纹理 image（{width,height,data}）：见 pixelBytes（Vector2/Vector4 不算）
      const pixB = pixelBytes(vo);
      if (pixB > 0) { push(o, k, pixB); continue; }
      if (vo instanceof Map) {
        for (const val of vo.values()) {
          if (val != null && typeof val === 'object' && !seen.has(val as object) && !skip?.has(val as object)) {
            seen.add(val as object);
            walk(val as object, depth + 1);
          }
        }
        continue;
      }
      if (vo instanceof Set) {
        for (const val of vo) {
          if (val != null && typeof val === 'object' && !seen.has(val as object) && !skip?.has(val as object)) {
            seen.add(val as object);
            walk(val as object, depth + 1);
          }
        }
        continue;
      }
      walk(vo, depth + 1);
    }
  };
  for (const r of roots) {
    if (r == null || typeof r !== 'object' || seen.has(r) || skip?.has(r)) continue;
    seen.add(r);
    walk(r, 0);
  }
  const out = [...tally.values()];
  out.sort((a, b) => b.bytes - a.bytes);
  return out;
}

/**
 * ★★ 图像类对象的像素字节（非图像返回 0）。
 *
 * 为什么需要这个判定（2026-12-12 实测踩坑）：旧实现只要对象上有数字
 * `width`/`height` 就按 `w*h*4` 算画布。但 **THREE.Vector2 / Vector4 在原型上
 * 就带 width/height 取值器**（`Vector2.width` = x，`Vector4.width` = z−x，
 * 同理 height），于是每张贴片的 `_frameSize`(Vector2) / `_bbox`(Vector4)
 * 都被当成 512×512 画布白记 1MB —— 120 个贴片就虚报 178MB，
 * 直接把「实体」这一栏从 ~20MB 抬到 199MB，并让"每个实体 5.7MB"的假象看起来成立。
 *
 * 现在的判据：
 *   · 必须自身带 width/height（构造时写入的 own property），**或**是真图像类型
 *     （带 data TypedArray / 有 getContext / ImageData / ImageBitmap）；
 *   · 原型取值器（Vector2/Vector4/任何 getter 形状）一律不算图像。
 * 另外：`{width,height,data}` 这种纹理 image 若 data 是 TypedArray，按
 *   `data.byteLength` 精算（Float32 像素是 16B/px，按 w*h*4 会低估 4 倍）。
 */
function pixelBytes(o: object): number {
  const rec = o as { width?: unknown; height?: unknown; data?: unknown; getContext?: unknown };
  const w = rec.width, h = rec.height;
  if (typeof w !== 'number' || typeof h !== 'number') return 0;
  const isPix = ArrayBuffer.isView(rec.data)
    || typeof rec.getContext === 'function'
    || (typeof ImageData !== 'undefined' && o instanceof ImageData)
    || (typeof ImageBitmap !== 'undefined' && o instanceof ImageBitmap);
  if (!isPix) {
    const own = Object.prototype.hasOwnProperty.call(o, 'width')
      && Object.prototype.hasOwnProperty.call(o, 'height');
    if (!own) return 0;
  }
  if (Array.isArray(o) || o instanceof Map || o instanceof Set) return 0;
  return ArrayBuffer.isView(rec.data)
    ? (rec.data as ArrayBufferView).byteLength
    : w * h * 4;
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
    // 画布/位图/图像数据：像素不在 typed array 里，按 w*h*4 估（见 pixelBytes：
    // ★ 不能只看"有 width/height"——THREE.Vector2/Vector4 原型上就有这两个 getter）
    const px = pixelBytes(o);
    if (px > 0) { total += px; return; }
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
 * ★ stop（跨子系统引用不认领）：另一个顶层子系统自己的根对象（如 WorldUIManager
 *   的构造参数 `raster: RasterMap`）出现在别人的子树里时，**直接跳过、不算不展开**，
 *   留给它的真正持有者（mode.raster 那个字段）。否则"谁先走到谁认领"，
 *   归属完全取决于字段声明顺序。
 */
export function deepAuditRoots(
  root: object,
  maxNodes = 1500000,
  maxDepth = 8,
  skip?: Set<object>,
  stop?: Set<object>,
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
    // 另一个顶层子系统自己的根：不算、不展开，留给它的真正持有者（d>1 才判，字段本身要算）
    if (d > 1 && stop?.has(o)) return;
    if (seen.has(o)) return;
    seen.add(o);
    cur.nodes++;
    totalNodes++;
    if (ArrayBuffer.isView(o)) { cur.bytes += (o as ArrayBufferView).byteLength; return; }
    if (o instanceof ArrayBuffer) { cur.bytes += o.byteLength; return; }
    // 画布/图像：见 pixelBytes（★ Vector2/Vector4 原型上的 width/height 不算画布）
    const pixB = pixelBytes(o);
    if (pixB > 0) { cur.bytes += pixB; return; }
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
    // ★ 单个字段出错（getter 抛异常等）不得打断整轮审计：吞掉、记 0
    try { walk(v, 1); } catch { /* 该字段审计失败，保留已累计部分 */ }
    items.push(cur);
  }
  let bytes = 0;
  let nodes = 0;
  for (const it of items) { bytes += it.bytes; nodes += it.nodes; }
  return { bytes, nodes, truncated: trunc, items };
}
