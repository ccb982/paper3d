// ============================================================
// vfx/cloudNoise —— 分形杂色密度源（对位游戏的云）
// ============================================================
// 游戏侧：`CloudSolver` 用 512² 的流体密度场当云（风场平流 + 周期性注入），
// 通过 `services/fx/cloudNoise.ts` 的 `getCloudNoiseTexture()` 暴露给特效，
// alpha = 密度。所以「采样天上的云」= 采样一张 alpha 密度图。
//
// 编辑器侧不需要搬整套流体：云的视觉本质是 **fbm + domain warp + 阈值侵蚀**，
// 也就是真实 VFX 里做烟/云的标准起点。这里按游戏同一组参数
// （CLOUD_W/H = 512、CLOUD_ALPHA = 0.7、风向量级）生成同构的密度图：
//   rgb = 密度（给需要颜色的地方）
//   a   = 密度（给遮罩/透明度）
// 消费者只需要一次采样，和 rgba 模式同价。
//
// 实时性：参数变化时重建（CPU 生成，256²/512² 一次几毫秒），
// 动画靠消费方按风向量滚动 UV，不重建纹理。

import * as THREE from 'three';

export interface CloudNoiseParams {
  /** 纹理尺寸（游戏 CLOUD_W/H = 512；预览默认 256 省 CPU） */
  size: number;
  /** 基础频率（云团大小） */
  scale: number;
  /** 分形层数 */
  octaves: number;
  /** 每层衰减（roughness） */
  persistence: number;
  /** 域扭曲强度（billow 感，0 = 纯 fbm） */
  warp: number;
  /** 覆盖率阈值：越大云缝越多 */
  coverage: number;
  /** 对比（侵蚀锐度） */
  contrast: number;
  /** 整体密度（游戏 CLOUD_ALPHA = 0.7） */
  density: number;
  /** 风速（UV / 秒，游戏 WIND_MAX_PX = 260 → 512px ≈ 0.5/s） */
  wind: number;
  seed: number;
}

export const DEFAULT_CLOUD_PARAMS: CloudNoiseParams = {
  size: 512,
  scale: 4,
  octaves: 6,
  persistence: 0.55,
  warp: 1.0,
  coverage: 0.32,
  contrast: 1.6,
  density: 0.7,
  wind: 0.5,
  seed: 1337,
};

const STORAGE_KEY = 'vfx-cloud-noise-v2';

export function loadCloudParams(): CloudNoiseParams {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_CLOUD_PARAMS, ...(JSON.parse(raw) as Partial<CloudNoiseParams>) };
  } catch {
    // 读失败用默认值
  }
  return { ...DEFAULT_CLOUD_PARAMS };
}

export function saveCloudParams(p: CloudNoiseParams): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    // 忽略
  }
}

// ---------------- 噪声（★ 周期化：保证纹理四边可无缝平铺） ----------------
// 之前的 hash 不取模 → 纹理右边缘和左边缘不是同一片噪声，RepeatWrapping 下
// 就会出现肉眼可见的「拼接缝」。这里所有格点都按周期取模，整张图在 [0,1) 上
// 严格周期，平铺/滚动都不再有接缝。

function hashP(x: number, y: number, per: number, seed: number): number {
  const ix = ((x % per) + per) % per;
  const iy = ((y % per) + per) % per;
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed + per * 7919, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 周期值噪声：x/y 为「格」坐标，per = 该层格数（整数） */
function vnoiseP(x: number, y: number, per: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  // 五次平滑（比 smoothstep 更细腻，能消掉 value noise 的方块感）
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hashP(ix, iy, per, seed);
  const b = hashP(ix + 1, iy, per, seed);
  const c = hashP(ix, iy + 1, per, seed);
  const d = hashP(ix + 1, iy + 1, per, seed);
  const top = a + (b - a) * ux;
  const bot = c + (d - c) * ux;
  return top + (bot - top) * uy;
}

/** 周期 fbm：u/v ∈ [0,1)，每层格数翻倍（2^i），所以整体仍以 1 为周期 */
function fbmP(u: number, v: number, basePer: number, octaves: number, persistence: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let per = basePer;
  for (let i = 0; i < octaves; i++) {
    sum += amp * vnoiseP(u * per, v * per, per, seed + i * 131);
    norm += amp;
    amp *= persistence;
    per *= 2;
  }
  return norm > 0 ? sum / norm : 0;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0 || 1e-6)));
  return t * t * (3 - 2 * t);
};

/** 按参数生成密度图（rgb = a = 密度） */
export function buildCloudNoiseData(p: CloudNoiseParams): Uint8Array {
  const n = Math.max(32, Math.min(1024, Math.round(p.size)));
  const data = new Uint8Array(n * n * 4);
  // scale 必须是整数：周期格数，否则四边接不上
  const per = Math.max(1, Math.round(p.scale));
  const warpPer = Math.max(1, Math.round(per / 2));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x / n;
      const v = y / n;
      // 域扭曲：低频 fbm 偏移采样坐标 → 翻卷的云团（同样周期化）
      const qx = fbmP(u, v, warpPer, 3, 0.5, p.seed) - 0.5;
      const qy = fbmP(u + 0.31, v + 0.17, warpPer, 3, 0.5, p.seed + 7) - 0.5;
      const n0 = fbmP(
        u + qx * p.warp * 0.12,
        v + qy * p.warp * 0.12,
        per, Math.round(p.octaves), p.persistence, p.seed,
      );
      // 阈值 + 对比：云缝（coverage）与边缘侵蚀（contrast）
      let d = smoothstep(p.coverage, p.coverage + 0.28 / Math.max(0.2, p.contrast), n0);
      d = Math.pow(d, 1.0 + (1.0 - p.density) * 0.6) * p.density;
      const b = Math.round(Math.min(1, d) * 255);
      const i = (y * n + x) * 4;
      data[i] = b;
      data[i + 1] = b;
      data[i + 2] = b;
      data[i + 3] = b;
    }
  }
  return data;
}

// ---------------- 纹理缓存（两个预览共用一份） ----------------

interface CacheEntry { sig: string; tex: THREE.DataTexture }
let cache: CacheEntry | null = null;

function signature(p: CloudNoiseParams): string {
  return [p.size, p.scale, p.octaves, p.persistence, p.warp, p.coverage, p.contrast, p.density, p.seed].join(',');
}

/** 取（或重建）云密度纹理；参数没变直接复用 */
export function getCloudTexture(p: CloudNoiseParams): THREE.DataTexture {
  const sig = signature(p);
  if (cache && cache.sig === sig) return cache.tex;
  if (cache) cache.tex.dispose();

  const size = Math.max(32, Math.min(1024, Math.round(p.size)));
  const tex = new THREE.DataTexture(buildCloudNoiseData(p), size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.flipY = false;
  // 云是连续场 ⇒ 线性过滤 + 重复平铺（滚动 UV 时接缝不可见）
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;

  cache = { sig, tex };
  return tex;
}

export function disposeCloudTexture(): void {
  cache?.tex.dispose();
  cache = null;
}
