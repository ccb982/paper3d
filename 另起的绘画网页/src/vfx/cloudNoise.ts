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
  size: 256,
  scale: 3.2,
  octaves: 4,
  persistence: 0.5,
  warp: 1.1,
  coverage: 0.32,
  contrast: 1.6,
  density: 0.7,
  wind: 0.5,
  seed: 1337,
};

const STORAGE_KEY = 'vfx-cloud-noise-v1';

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

// ---------------- 噪声 ----------------

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return (a + (b - a) * ux) + ((c + (d - c) * ux) - (a + (b - a) * ux)) * uy;
}

function fbm(x: number, y: number, octaves: number, persistence: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x, fy = y;
  for (let i = 0; i < octaves; i++) {
    sum += amp * vnoise(fx, fy, seed + i * 131);
    norm += amp;
    amp *= persistence;
    fx *= 2.03;
    fy *= 2.03;
  }
  return norm > 0 ? sum / norm : 0;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0 || 1e-6)));
  return t * t * (3 - 2 * t);
};

/** 按参数生成密度图（rgb = a = 密度） */
export function buildCloudNoiseData(p: CloudNoiseParams): Uint8Array {
  const n = Math.max(32, Math.min(512, Math.round(p.size)));
  const data = new Uint8Array(n * n * 4);
  const inv = p.scale / n;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x * inv;
      const v = y * inv;
      // 域扭曲：先用低频 fbm 偏移采样坐标，得到翻卷的云团而不是均匀噪声
      const qx = fbm(u, v, 3, 0.5, p.seed) - 0.5;
      const qy = fbm(u + 5.2, v + 1.3, 3, 0.5, p.seed + 7) - 0.5;
      const n0 = fbm(
        u + qx * p.warp * 2.0,
        v + qy * p.warp * 2.0,
        Math.round(p.octaves), p.persistence, p.seed,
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

  const size = Math.max(32, Math.min(512, Math.round(p.size)));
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
