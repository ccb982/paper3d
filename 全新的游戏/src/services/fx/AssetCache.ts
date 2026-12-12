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

import { Asset, type LoadOptions } from '../../vendor/player';
import { FtxAsset, type FtxLoadOptions } from '../../vendor/player/FtxAsset';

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

/** 按 URL + baseFormat 缓存加载 FTX 纹理包（同一 key 只解包一次） */
export function loadFtxCached(url: string, opts?: FtxLoadOptions): Promise<FtxAsset> {
  const key = ftxKey(url, opts);
  let p = ftxCache.get(key);
  if (!p) {
    p = FtxAsset.load(normalizeUrl(url), opts);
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
    p = Asset.load(normalizeUrl(url), opts);
    p.catch(() => bundleCache.delete(key));
    bundleCache.set(key, p);
  }
  return p;
}
