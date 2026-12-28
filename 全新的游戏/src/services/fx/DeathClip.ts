// ============================================================
// DeathClip —— 死亡特效的"预烘焙图集"（每兵种 / 每档一份）
// ============================================================
// 设计（用户 2026-12-07）：死亡特效改成**预先缓存**，运行期零解算。
//   烘焙：拿一个临时 DeathAnimEffect（带真实流体）按 fps 步进，
//         每帧回读 composite（RGBA8），只取 **alpha** 当灰度（黑雾 = 黑 + 透明）。
//   存储：4 帧打包进一张 RGBA 纹理的四个通道（R/G/B/A），1 B/px/帧。
//   播放：DeathAnimEffect 的烘焙模式，只换纹理 + 通道，零 GPU pass。
//
// ★★ 增量烘焙（2026-12-07 用户："在基地预渲染、几乎没额外开销"）：
//   `DeathClipJob` 把"一次烘一帧"拆到多次 `step()`，基地里每帧推进 1~2 帧，
//   单帧成本 ≈ 一次 step + 一次 readRenderTargetPixels（<1ms）⇒ 不卡基地。
//   `bakeDeathClip()` 是同步包装（探针/测试用）。
//
// ★ 为什么存 alpha 而不是 RGB：死亡是"黑雾"，最终像素 = (黑, alpha)。
// ★ 行序：DataTexture 默认 flipY=false（row0 = v=0 = 底），GL readPixels 也是底→顶，
//   与运行期 composite 的采样口径完全一致 ⇒ 不做翻转。
// ============================================================

import * as THREE from 'three';
import { vramAdd, vramRemove } from '../debug/VramMeter';
import type { CharacterFxAssetSource } from './AssetSource';
import type { DeathAnimOptions } from './DeathAnimEffect';
import { DeathAnimEffect } from './DeathAnimEffect';

/** 每张 RGBA 纹理打包 4 帧（R/G/B/A 各一帧） */
export const CLIP_PACK = 4;

export interface DeathClip {
  readonly width: number;
  readonly height: number;
  /** 实际烘焙出的帧数（≤ 请求帧数，流体会在寿命到点时提前结束） */
  readonly frameCount: number;
  readonly fps: number;
  /** ceil(frameCount / 4) 张 RGBA DataTexture */
  readonly textures: THREE.DataTexture[];
  dispose(): void;
}

export interface BakeOptions {
  /** 播放帧率（默认 30） */
  fps?: number;
  /** 最多烘焙几帧（默认 60 ≈ 2.0s，覆盖完整淡出） */
  frames?: number;
  /** 图集单边上限（默认 128；超过则最近邻降采样） */
  maxSize?: number;
}

/**
 * ★ 纯函数（可离屏断言）：把源 RGBA 的 alpha 最近邻降采样，写进目标 RGBA 的指定通道。
 *  行序不翻转（源与目标都是 GL 底→顶 / DataTexture v=0=底）。
 */
export function packAlphaChannel(
  src: Uint8Array,
  sw: number,
  sh: number,
  tw: number,
  th: number,
  dst: Uint8Array,
  ch: number,
): void {
  for (let y = 0; y < th; y++) {
    const sy = Math.min(sh - 1, ((y * sh) / th) | 0);
    const rowSrc = sy * sw;
    const rowDst = y * tw;
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(sw - 1, ((x * sw) / tw) | 0);
      dst[(rowDst + x) * 4 + ch] = src[(rowSrc + sx) * 4 + 3];
    }
  }
}

/** 一个可增量推进的烘焙任务：每次 step 只算 budget 帧 */
export class DeathClipJob {
  private frame = 0;
  private finished = false;
  private pendingRead = false;
  private cancelled = false;
  private readonly fps: number;
  private readonly frameCap: number;
  private readonly tw: number;
  private readonly th: number;
  private readonly sw: number;
  private readonly sh: number;
  private readonly packs: Uint8Array[];
  private readonly buf: Uint8Array;
  private readonly camera = new THREE.PerspectiveCamera();

  private constructor(
    private readonly inst: DeathAnimEffect,
    opts: { fps: number; frames: number; sw: number; sh: number; tw: number; th: number },
  ) {
    this.fps = opts.fps;
    this.frameCap = opts.frames;
    this.sw = opts.sw;
    this.sh = opts.sh;
    this.tw = opts.tw;
    this.th = opts.th;
    this.packs = [];
    const texCount = Math.ceil(this.frameCap / CLIP_PACK);
    for (let i = 0; i < texCount; i++) this.packs.push(new Uint8Array(this.tw * this.th * 4));
    this.buf = new Uint8Array(this.sw * this.sh * 4);
    // ★ 必须先 play()：散度爆炸 / 随机推力 / 冲量都在这里注入，
    //   不调就是"没炸开的静态流体"——烘出来是一条不动的雾。
    this.inst.play(0, 0, 0);
  }

  /** 创建（资产无流体 → null） */
  static tryCreate(
    renderer: THREE.WebGLRenderer,
    asset: CharacterFxAssetSource,
    frameIndex: number,
    variant?: DeathAnimOptions,
    opts?: BakeOptions,
  ): DeathClipJob | null {
    const fps = Math.max(1, opts?.fps ?? 30);
    const frameCap = Math.max(1, opts?.frames ?? 60);
    const maxSize = Math.max(8, opts?.maxSize ?? 128);
    const scene = new THREE.Scene();
    const inst = new DeathAnimEffect(scene, asset, frameIndex, renderer, variant);
    if (!inst.hasFluid) {
      inst.dispose();
      return null;
    }
    const size = inst.fluidSize;
    if (size.w <= 0 || size.h <= 0) {
      inst.dispose();
      return null;
    }
    const scale = Math.min(1, maxSize / Math.max(size.w, size.h));
    const tw = Math.max(8, Math.round(size.w * scale));
    const th = Math.max(8, Math.round(size.h * scale));
    return new DeathClipJob(inst, { fps, frames: frameCap, sw: size.w, sh: size.h, tw, th });
  }

  get done(): boolean {
    return !this.pendingRead && (this.finished || this.frame >= this.frameCap);
  }
  get frameCount(): number {
    return this.frame;
  }

  /** 推进最多 budget 帧；返回 true = 已结束（可 finish） */
  step(budget = 1): boolean {
    if (this.done) return true;
    const dt = 1 / this.fps;
    for (let k = 0; k < budget; k++) {
      // 结束（寿命到点 / 透明归零）就停，后面通道保持 0
      if (this.inst.update(dt, this.camera)) {
        this.finished = true;
        break;
      }
      if (!this.inst.captureComposite(this.buf)) {
        this.finished = true;
        break;
      }
      const pack = this.packs[this.frame >> 2]!;
      packAlphaChannel(this.buf, this.sw, this.sh, this.tw, this.th, pack, this.frame & (CLIP_PACK - 1));
      this.frame++;
      if (this.frame >= this.frameCap) break;
    }
    return this.done;
  }

  /** Mobile background path: submit just one simulation frame, then yield until
   * the GPU fence signals. Pack in exactly the same order and resolution as step(). */
  stepDeferred(): boolean {
    if(this.done||this.pendingRead)return this.done;
    if(this.inst.update(1/this.fps,this.camera)){this.finished=true;return true;}
    this.pendingRead=true;
    void this.inst.captureCompositeAsync(this.buf).then(ok=>{
      if(this.cancelled)return;
      if(!ok){this.finished=true;return;}
      const pack=this.packs[this.frame>>2]!;
      packAlphaChannel(this.buf,this.sw,this.sh,this.tw,this.th,pack,this.frame&(CLIP_PACK-1));
      this.frame++;
    },()=>{this.finished=true;}).finally(()=>{
      this.pendingRead=false;
      if(this.cancelled)this.inst.dispose();
    });
    return false;
  }

  /** 收尾：生成纹理并释放临时实例。frame=0 → null */
  finish(): DeathClip | null {
    const baked = this.frame;
    this.inst.dispose();
    if (baked === 0) return null;
    const textures: THREE.DataTexture[] = [];
    for (const data of this.packs) {
      const t = new THREE.DataTexture(data, this.tw, this.th, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.minFilter = THREE.LinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.wrapS = THREE.ClampToEdgeWrapping;
      t.wrapT = THREE.ClampToEdgeWrapping;
      t.generateMipmaps = false;
      t.colorSpace = THREE.NoColorSpace; // 数据通道，不是颜色
      t.needsUpdate = true;
      textures.push(t);
    }
    const clip: DeathClip = {
      width: this.tw,
      height: this.th,
      frameCount: baked,
      fps: this.fps,
      textures,
      dispose(): void {
        vramRemove('deathClip', clip);
        for (const t of textures) t.dispose();
        textures.length = 0;
      },
    };
    // ★ 显存记账
    vramAdd('deathClip', clip, textures.length * this.tw * this.th * 4);
    return clip;
  }

  cancel(): void {
    this.cancelled=true;
    if(!this.pendingRead)this.inst.dispose();
    this.frame = this.frameCap;
    this.finished = true;
  }
}
