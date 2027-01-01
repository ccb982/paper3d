// ============================================================
// AssetCache.ts —— 统一资产加载入口 + 按 key 缓存
// ============================================================
// 背景：`Asset.load` / `FtxAsset.load` 本身**不做缓存**（fetch → 解包 → 建
// DataTexture 每次全做一遍），同一份素材被多个模式/面板反复加载会把 JS 堆
// 顶到几百 MB。这里按「URL + 影响解码的参数」缓存**同一个 Promise**：
//   · 并发去重：同一 key 只加载一次，所有调用方共享同一个资产对象
//   · 失败自动删 key：下次调用可重试
//   · ★ 返回值是**共享对象**：调用方不得 dispose / releaseGpuMemory 后
//     再来读纹理以外的状态（见各调用方注释）
// ★ base 纹理格式（u8 / f32）决定解码结果，必须进 key，否则两种格式互相污染。
// ============================================================

import { SRGBColorSpace, TextureLoader, type Texture } from 'three';
import { Asset, type LoadOptions } from '../../vendor/player';
import { FtxAsset, type FtxLoadOptions } from '../../vendor/player/FtxAsset';

/** 普通彩色贴图共享同一份 GPU 资源。只在 image 就绪后返回，裁图由网格 UV 完成。 */
const colorTextures = new Map<string,Promise<Texture>>();
export function loadColorTextureCached(url: string): Promise<Texture> {
  const key = normalizeUrl(url);
  let ready = colorTextures.get(key);
  if (!ready) {
    ready = new TextureLoader().loadAsync(key).then(texture => {
      texture.colorSpace = SRGBColorSpace;
      return texture;
    });
    colorTextures.set(key,ready);
    ready.catch(() => colorTextures.delete(key));
  }
  return ready;
}

/** FTX 纹理包缓存（key = URL + baseFormat） */
const ftxCache = new Map<string, Promise<FtxAsset>>();
/** .scene.zip 特效包缓存（key = URL + 所有影响解码的选项） */
const bundleCache = new Map<string, Promise<Asset>>();

/** URL 归一化：已带百分号转义的原样使用（避免二次编码把 %e5 变成 %25e5） */
function normalizeUrl(url: string): string {
  return url.includes('%') ? url : encodeURI(url);
}

/** FTX 资产 key：baseFormat 决定 base 纹理数据（f32 / u8），必须进 key */
function ftxKey(url: string, opts?: FtxLoadOptions): string {
  return `${normalizeUrl(url)}#baseFormat=${opts?.baseFormat ?? 'f32'}`;
}

/** 特效包 key：baseFormat / resolution / verifyHashes 都影响解码结果 */
function bundleKey(url: string, opts?: LoadOptions): string {
  return `${normalizeUrl(url)}#baseFormat=${opts?.baseFormat ?? 'f32'}`
    + `&resolution=${opts?.resolution ?? 512}`
    + `&verifyHashes=${opts?.verifyHashes ? 1 : 0}`;
}

/** 取文件名（日志用） */
function shortName(url: string): string {
  const s = url.split('/').pop() ?? url;
  return decodeURIComponent(s);
}

/**
 * ★ 解码采样结果（HUD「解码」行直接读它）：
 *   用户通常只贴 HUD、不开控制台，所以这份数据必须能出现在 HUD 上。
 *   每项 = 某次解包的「期间峰值 / 结束后保留」（字节）。
 */
export const decodeStats: { name: string; peak: number; keep: number }[] = [];

/**
 * ★★ 解码期堆峰值采样（2026-12-12）：查"基地模式 32 个三角形、可达 25MB，
 *  JS 堆却是 1.7GB"。
 *
 * 为什么必须单独量峰值：HUD 读的是 `usedJSHeapSize` 的**当前值**，而解包一个
 * FTX/scene 包时会在中间生成**整帧原尺寸的像素拷贝**（getImageData / ImageBitmap /
 * 合成画布），解包结束就全变成孤儿。桌面 V8 堆上限 4GB、离顶很远 ⇒ 它**不回收**，
 * 这些孤儿就一直躺在堆里，表现为"什么都没加载，堆已经 1.7GB"。
 *
 * 做法：加载期间每 50ms 取一次堆读数（只在启动期跑十几次，开销可忽略），
 * 结束后打一行：
 *   [MEM] 维维美.ftx3.gz 峰值 1740MB 保留 58MB
 * 峰值 ≫ 保留 ⇒ 那一步就是垃圾的来源；两者接近 ⇒ 这块资产是真占内存。
 */
function trackHeap<T>(label: string, p: Promise<T>): Promise<T> {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  if (!m) return p;
  let peak = m.usedJSHeapSize;
  const id = setInterval(() => {
    if (m.usedJSHeapSize > peak) peak = m.usedJSHeapSize;
  }, 50);
  const done = (): void => {
    clearInterval(id);
    const keep = m.usedJSHeapSize;
    const i = decodeStats.findIndex((s) => s.name === label);
    const rec = { name: label, peak, keep };
    if (i >= 0) decodeStats[i] = rec;
    else decodeStats.push(rec);
    console.log(
      `[MEM] ${label} 峰值 ${(peak / 1048576).toFixed(0)}MB`
      + ` 保留 ${(keep / 1048576).toFixed(0)}MB`,
    );
  };
  return p.then(
    (v) => { done(); return v; },
    (e) => { done(); throw e; },
  );
}

/** 按 URL + baseFormat 缓存加载 FTX 纹理包（同一 key 只解包一次） */
export function loadFtxCached(url: string, opts?: FtxLoadOptions): Promise<FtxAsset> {
  const key = ftxKey(url, opts);
  let p = ftxCache.get(key);
  if (!p) {
    p = trackHeap(shortName(url), FtxAsset.load(normalizeUrl(url), opts));
    p.catch(() => ftxCache.delete(key));
    ftxCache.set(key, p);
  }
  return p;
}

/** 按 URL + 解码选项缓存加载 .scene.zip 特效包（同一 key 只解包一次） */
export function loadAssetCached(url: string, opts?: LoadOptions): Promise<Asset> {
  const key = bundleKey(url, opts);
  let p = bundleCache.get(key);
  if (!p) {
    p = trackHeap(shortName(url), Asset.load(normalizeUrl(url), opts));
    p.catch(() => bundleCache.delete(key));
    bundleCache.set(key, p);
  }
  return p;
}
