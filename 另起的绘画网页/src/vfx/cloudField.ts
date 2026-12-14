// ============================================================
// vfx/cloudField —— 真流体云（与游戏 CloudSolver 同一套求解器 + 同一组参数）
// ============================================================
// ★ 关系澄清：游戏 `src/vendor/player/fluid` 就是本仓库 `src/fluid` 搬过去的。
//   所以这里**不需要再搬一遍求解器**，直接 new 本仓库的 FluidSolver，
//   把游戏 `CloudSolver` 那层「调用方」照抄过来即可：
//     · 求解器配置（512²、advection、pressure 10/ω1.7/dirichlet、warmStart、
//       maxVelocity 600、colorBoundary repeat、combine add、baselineDensity 1、decay 0）
//     · 抖动网格预置（7×7、radius 0.07~0.13、rate 0.65~0.85）
//     · 随机补云（每 3s 一团，radius 0.04~0.08、rate 0.5~0.8）
//     · 风场（8 次/秒在随机点打速度脉冲，限幅 260px/s）
//     · 结算节奏 2 次/秒（stepDt = 0.5s）
//
// 产出：solver 的 composite 纹理，**alpha = 密度**，与游戏
//   `CloudSolver.getDensityTexture()` 同构 ⇒ 特效采样代码完全一致。
//
// 开销：只在「重生成」时跑十几次 step（GPU），之后冻结成一张纹理；
//   不参与每帧循环。

import * as THREE from 'three';
import { FluidSolver, type FluidSolverConfig, type InjectionConfig } from '../fluid/FluidSolver';

/** 与游戏 CloudSolver.ts 逐项对齐的常量 */
const CLOUD_W = 512;
const CLOUD_H = 512;
const STEPS_PER_SECOND = 2;
const INJECT_INTERVAL = 3.0;
const WIND_MAX_PX = 260;
const WIND_MIN_PX = 8;
const WIND_INJECT_RATE = 8;
const PRESEED_GRID = 7;
/** HSL 注入色（不是 RGB）：白天近白、亮度 0.92 */
const DAY_TINT: [number, number, number] = [0.09, 0.05, 0.92];
const CLOUD_ALPHA = 0.7;

export interface CloudFieldOptions {
  /** 云的覆盖强度（对应游戏 CLOUD_ALPHA，默认 0.7） */
  density?: number;
  /** 风（px/s，Y 向下为正）；0 = 无风（云团不拉丝） */
  windX?: number;
  windY?: number;
  /** 模拟时长（秒）：越长云越铺开、丝缕越明显（默认 10） */
  seconds?: number;
  seed?: number;
}

export interface CloudField {
  /** 密度图：alpha = 遮盖度（与游戏 getDensityTexture 同构） */
  texture: THREE.Texture;
  /** 生成时的模拟步数（HUD/调试用） */
  steps: number;
  dispose(): void;
}

/** 简易可复现随机（避免每次刷新云形完全随机，便于对比） */
function makeRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296);
  };
}

/**
 * 用本仓库的 FluidSolver 生成一张流体云密度图。
 * @param renderer 编辑器的 WebGL 渲染器（solver 需要）
 */
export function buildCloudField(renderer: THREE.WebGLRenderer, opts: CloudFieldOptions = {}): CloudField {
  const density = Math.min(1, Math.max(0.05, opts.density ?? CLOUD_ALPHA));
  const windX = opts.windX ?? 60;
  const windY = opts.windY ?? 10;
  const seconds = Math.max(1, Math.min(60, opts.seconds ?? 10));
  const rnd = makeRandom(opts.seed ?? 1337);

  const cfg: FluidSolverConfig = {
    resolution: { w: CLOUD_W, h: CLOUD_H },
    channels: { r: true, g: true, b: true, a: true },
    enableAdvection: true,
    enablePressure: true,
    pressureIterations: 10,
    pressureOmega: 1.7,
    pressureBoundaryMode: 'dirichlet',
    enableWarmStart: true,
    gravity: { x: 0, y: 0 },
    velocityScale: 1,
    maxVelocity: 600,
    viscosity: 0,
    colorBoundaryMode: 'repeat',
    advectionMode: 'vector',
    combineMode: 'add',
    scalarConfig: {
      hMultiplier: 1, sMultiplier: 1, lMultiplier: 1, aMultiplier: 1,
      baselineDensity: 1.0, decayRate: 0,
    },
    levelSetConfig: {
      enabled: false, reinitIterations: 2, surfaceTension: 0,
      smoothingRadius: 2, reinitInterval: 10, narrowBandWidth: 5,
      constrainLiquid: false, clampAirPhi: true, maxAirPhi: 0,
      compensateWaterPhi: false, waterCompensationRate: 0,
    },
    continuousSources: [],
  };

  const solver = new FluidSolver(renderer, cfg, { w: CLOUD_W, h: CLOUD_H });
  const tint: [number, number, number, number] = [DAY_TINT[0], DAY_TINT[1], DAY_TINT[2], density];

  // 风（限幅同游戏 WIND_MAX_PX）：作为注入速度的偏置，产生拉丝方向
  const windMag = Math.hypot(windX, windY);
  const windScale = windMag > WIND_MAX_PX ? WIND_MAX_PX / windMag : 1;
  const wx = windX * windScale;
  const wy = windY * windScale;

  // ---- ① 预置云团：抖动网格（相邻云团部分搭接 ⇒ 进场不空、也不糊成白墙）----
  for (let gx = 0; gx < PRESEED_GRID; gx++) {
    for (let gy = 0; gy < PRESEED_GRID; gy++) {
      solver.queueInjection({
        enabled: true,
        position: {
          x: (gx + 0.5 + (rnd() - 0.5) * 0.8) / PRESEED_GRID,
          y: (gy + 0.5 + (rnd() - 0.5) * 0.8) / PRESEED_GRID,
        },
        radius: 0.07 + rnd() * 0.06,
        velocity: { x: (rnd() - 0.5) * 26 + wx * 0.5, y: (rnd() - 0.5) * 12 + wy * 0.5 },
        color: tint,
        rate: 0.65 + rnd() * 0.25,
      });
    }
  }

  // ---- ② 推进：每 0.5s 一步（与游戏 2 步/秒一致）----
  const stepDt = 1 / STEPS_PER_SECOND;
  const totalSteps = Math.round(seconds * STEPS_PER_SECOND);
  let sinceInject = 0;
  for (let s = 0; s < totalSteps; s++) {
    // 随机补云（每 INJECT_INTERVAL 秒一团）
    sinceInject += stepDt;
    if (sinceInject >= INJECT_INTERVAL) {
      sinceInject -= INJECT_INTERVAL;
      solver.queueInjection({
        enabled: true,
        position: { x: rnd(), y: rnd() },
        radius: 0.04 + rnd() * 0.04,
        velocity: { x: (rnd() - 0.5) * 40 + wx * 0.25, y: (rnd() - 0.5) * 18 + wy * 0.25 },
        color: tint,
        rate: 0.5 + rnd() * 0.3,
      });
    }

    // ★ 风场：游戏用 solver.applyVelocityImpulse 只推速度；
    //   本仓库求解器没有这个 API，而 queueInjection 一定会带颜色注入
    //   （零色注入会把云挖空 → 曾经导致"密度完全是 0"）。
    //   这里改用「预置速度 + 多步平流」得到同等的拉丝效果，不加风脉冲。
    solver.step(stepDt);
  }
  solver.composite();

  // ---- ③ 自检：密度太低就继续推进（最多再跑 60 步）----
  //   预置云团需要时间铺开；若调用方 set 得短（或注入被平流吹散），
  //   这里会自动补步，避免产出"全黑纹理"。
  const target = solver.getCompositeTarget();
  let steps = totalSteps;
  let pixels: Uint8Array | null = null;
  const readPixels = (): Uint8Array | null => {
    if (!target) return null;
    const w = target.width;
    const h = target.height;
    const buf = new Uint8Array(w * h * 4);
    renderer.setRenderTarget(target);
    renderer.readRenderTargetPixels(target, 0, 0, w, h, buf);
    renderer.setRenderTarget(null);
    pixels = buf;
    let sum = 0;
    for (let i = 3; i < buf.length; i += 4) sum += buf[i];
    return buf;
  };
  const meanOf = (buf: Uint8Array | null): number => {
    if (!buf) return 1;
    let sum = 0;
    for (let i = 3; i < buf.length; i += 4) sum += buf[i];
    return sum / (buf.length / 4) / 255;
  };
  let mean = meanOf(readPixels());
  let extra = 0;
  while (mean < 0.05 && extra < 60) {
    solver.step(stepDt);
    extra++;
    if (extra % 4 === 0) {
      solver.composite();
      mean = meanOf(readPixels());
    }
  }
  if (extra > 0) {
    solver.composite();
    steps += extra;
    mean = meanOf(readPixels());
  }
  if (typeof console !== 'undefined') {
    console.log(`[cloud] 流体云 ${steps} 步，平均密度 ${mean.toFixed(3)}`);
  }

  // ★ 关键：把 GPU 结果回读成 DataTexture。
  //   原因：一张 WebGL 纹理只能被「创建它的那个上下文」使用，而编辑器里
  //   小预览 / 大预览 / 缩略图是三个独立上下文 ⇒ 直接给 solver 的 RT 纹理，
  //   另外两个上下文拿到的是空的（表现就是"流体云啥也没有"）。
  //   回读一次（512²×4 = 1MB）后变成纯 CPU 数据，任何上下文都能上传。
  if (!pixels || !target) {
    solver.dispose();
    throw new Error('流体云生成失败：无法回读合成结果');
  }
  const w = target.width;
  const h = target.height;
  const tex = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  // 回读完成，求解器可以整体释放（纹理已是 CPU 数据）
  solver.dispose();

  return {
    texture: tex,
    steps,
    dispose(): void {
      tex.dispose();
    },
  };
}

// ==================== 参数持久化 + 进程内缓存 ====================
// ★ 只保留流体云一条路：不再提供 fbm/分形杂色生成。
//   缓存的是回读出来的 DataTexture（纯 CPU 数据）⇒ 三个预览上下文共用同一份。

export interface CloudParams {
  /** 云量（对应游戏 CLOUD_ALPHA，0.05~1） */
  density: number;
  /** 风（映射到 px/s：wind * 120） */
  wind: number;
  /** 模拟时长（秒）：越长云越铺开、丝缕越明显 */
  seconds: number;
  seed: number;
}

export const DEFAULT_CLOUD_PARAMS: CloudParams = {
  density: 0.7,
  wind: 0.5,
  seconds: 10,
  seed: 1337,
};

const STORAGE_KEY = 'vfx-fluid-cloud-v1';

export function loadCloudParams(): CloudParams {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_CLOUD_PARAMS, ...(JSON.parse(raw) as Partial<CloudParams>) };
  } catch {
    // 读失败用默认值
  }
  return { ...DEFAULT_CLOUD_PARAMS };
}

export function saveCloudParams(p: CloudParams): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    // 忽略
  }
}

interface CacheEntry {
  sig: string;
  field: CloudField;
}

let cache: CacheEntry | null = null;

function signature(p: CloudParams): string {
  return [p.density, p.wind, p.seconds, p.seed].join(',');
}

/**
 * 取（或重建）流体云纹理。所有预览共用同一份缓存。
 * 缓存命中时不需要 renderer（纹理已是 CPU 数据）。
 */
export function getFluidCloudTexture(
  renderer: THREE.WebGLRenderer | null,
  params: CloudParams,
): CloudField | null {
  const sig = signature(params);
  if (cache && cache.sig === sig) return cache.field;
  if (!renderer) return cache?.field ?? null;
  cache?.field.dispose();
  const field = buildCloudField(renderer, {
    density: params.density,
    windX: params.wind * 120,
    windY: 10,
    seconds: params.seconds,
    seed: params.seed,
  });
  cache = { sig, field };
  return field;
}

/** 强制重建（参数不变也重跑一次，用于「重新生成」按钮换随机风场） */
export function rebuildFluidCloudTexture(
  renderer: THREE.WebGLRenderer,
  params: CloudParams,
): CloudField {
  cache?.field.dispose();
  const field = buildCloudField(renderer, {
    density: params.density,
    windX: params.wind * 120,
    windY: 10,
    seconds: params.seconds,
    seed: (params.seed + 1) % 100000,
  });
  cache = { sig: signature({ ...params, seed: (params.seed + 1) % 100000 }), field };
  saveCloudParams({ ...params, seed: (params.seed + 1) % 100000 });
  return field;
}

export function disposeFluidCloudTexture(): void {
  cache?.field.dispose();
  cache = null;
}
