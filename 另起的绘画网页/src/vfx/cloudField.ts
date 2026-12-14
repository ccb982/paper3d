// ============================================================
// vfx/cloudField —— 编辑器里的「实时流体云」（与游戏完全同源）
// ============================================================
// ★ 做法：直接跑游戏的 `CloudSolver`（本目录 cloud/CloudSolver.ts 是逐行照搬），
//   每帧喂实时 dt（update），和其它任何游戏逻辑一样自动演进——没有"生成一次冻结"。
//
// 必须跨上下文共享的原因：编辑器里小预览 / 缩略图 / 大预览是三个独立 WebGL 上下文，
//   而求解器产物是它自己上下文里的 RenderTarget 纹理，别的上下文读到的是空的。
//   ⇒ 每次结算后把 composite 回读成 DataTexture（512²×4 = 1MB），三处共用同一份 CPU 数据。
//
// crossfade：游戏里 2 步/秒的跳变靠 CloudSolver 的 prev→cur 过渡抹平，
//   这里同样保留两份回读纹理 + blend 进度，shader 里 mix(prev, cur, blend)。
//
// 这里自建一个隐藏的 WebGLRenderer：云是"常驻天气"，不依赖任何面板挂载/卸载。

import * as THREE from 'three';
import { CloudSolver } from './cloud/CloudSolver';

const CLOUD_W = 512;
const CLOUD_H = 512;

/** 云色时刻（小时）：游戏由 RenderManager 每帧喂 hour，编辑器固定正午 */
const LIVE_HOUR = 12;
/** 巡航风（云图 px/s）：游戏由舰船速度喂 setWind；编辑器没有舰船，恒定给同量级的风 */
const LIVE_WIND_X = 120;
const LIVE_WIND_Y = 8;
/** 启动预热（模拟秒）：让云一进来就是"已经吹了一会儿"的状态，而不是空场 */
const WARMUP_SECONDS = 15;
/** 单帧最大 dt：切后台回来时不要一次补跑一堆结算 */
const MAX_DT = 0.1;

/** 共享给三处预览的流体云 */
export interface LiveCloud {
  /** 当前结算帧（alpha = 密度） */
  cur: THREE.DataTexture;
  /** 上一结算帧（crossfade 起点） */
  prev: THREE.DataTexture;
  /** 过渡进度 0..1（每帧更新） */
  blend: number;
  /** 已结算步数（HUD/调试） */
  steps: number;
}

let live: LiveCloud | null = null;
let solver: CloudSolver | null = null;
let ctx: THREE.WebGLRenderer | null = null;
let raf = 0;
let lastTime = 0;
let lastBlend = 1;
/** 两张回读纹理乒乓使用：curIdx 指向当前帧 */
const texPool: THREE.DataTexture[] = [];
let curIdx = 0;

function makeDataTex(data: Uint8Array): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, CLOUD_W, CLOUD_H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 回读 solver 的 composite（GPU → CPU） */
function readComposite(renderer: THREE.WebGLRenderer, s: CloudSolver, out: Uint8Array): boolean {
  const target = s.solver.getCompositeTarget();
  if (!target) return false;
  renderer.setRenderTarget(target);
  renderer.readRenderTargetPixels(target, 0, 0, CLOUD_W, CLOUD_H, out);
  renderer.setRenderTarget(null);
  return true;
}

/** 结算后：把新帧读进空闲那张纹理，然后换引用（prev = 旧 cur） */
function swapAndRead(): void {
  if (!solver || !ctx || !live) return;
  const nextIdx = 1 - curIdx;
  const next = texPool[nextIdx];
  const data = next.image.data as Uint8Array;
  if (!readComposite(ctx, solver, data)) return;
  next.needsUpdate = true;
  live.prev = texPool[curIdx];
  live.cur = next;
  curIdx = nextIdx;
  live.steps++;
}

function tick(now: number): void {
  raf = requestAnimationFrame(tick);
  if (!solver || !live) return;
  const dt = lastTime === 0 ? 0 : Math.min(MAX_DT, (now - lastTime) / 1000);
  lastTime = now;
  if (dt <= 0) return;

  solver.update(dt);
  const blend = solver.getBlend();
  // 进度回绕 = 刚结算了一帧 → 回读并换缓冲
  if (blend < lastBlend) swapAndRead();
  lastBlend = blend;
  live.blend = blend;
}

/** 取（并按需启动）实时流体云。首次调用会同步预热约 WARMUP_SECONDS 秒的模拟。 */
export function getLiveCloud(): LiveCloud {
  if (live) return live;

  const canvas = document.createElement('canvas');
  canvas.width = CLOUD_W;
  canvas.height = CLOUD_H;
  ctx = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'low-power' });
  ctx.setPixelRatio(1);
  ctx.setSize(CLOUD_W, CLOUD_H, false);

  solver = new CloudSolver(ctx);
  solver.setHour(LIVE_HOUR);
  solver.setWind(LIVE_WIND_X, LIVE_WIND_Y);
  solver.reset();

  // 预热：一次跑 WARMUP_SECONDS 秒（每拍 0.5s = 游戏的地面结算节奏）
  const warmSteps = Math.round(WARMUP_SECONDS * 2);
  for (let i = 0; i < warmSteps; i++) solver.update(0.5);
  lastBlend = solver.getBlend();

  const bufA = new Uint8Array(CLOUD_W * CLOUD_H * 4);
  const bufB = new Uint8Array(CLOUD_W * CLOUD_H * 4);
  readComposite(ctx, solver, bufA);
  texPool[0] = makeDataTex(bufA);
  texPool[1] = makeDataTex(bufB);
  curIdx = 0;
  live = { cur: texPool[0], prev: texPool[0], blend: 1, steps: warmSteps };
  lastBlend = 1;

  if (typeof console !== 'undefined') {
    let sum = 0;
    for (let i = 3; i < bufA.length; i += 4) sum += bufA[i];
    const mean = sum / (bufA.length / 4) / 255;
    console.log(`[cloud] 实时流体云启动（与游戏同源）：预热 ${warmSteps} 步，平均密度 ${mean.toFixed(3)}，512²`);
  }

  lastTime = 0;
  raf = requestAnimationFrame(tick);
  return live;
}

/** 已经启动的实例（没启动返回 null，不会触发创建） */
export function peekLiveCloud(): LiveCloud | null {
  return live;
}

export function disposeLiveCloud(): void {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  live = null;
  solver?.dispose();
  solver = null;
  for (const t of texPool) t.dispose();
  texPool.length = 0;
  curIdx = 0;
  ctx?.dispose();
  ctx = null;
  lastTime = 0;
  lastBlend = 1;
}
