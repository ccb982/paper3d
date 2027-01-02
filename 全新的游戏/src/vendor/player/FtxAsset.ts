import * as THREE from 'three';
import { textureBytes, vramAdd, vramRemove } from '../../services/debug/VramMeter';
import type { CharacterFxAssetSource } from '../../services/fx/AssetSource';
import { decodeMultiFrame, buildBaseHslData, buildBaseHslDataU8, buildResidualData } from './core/ftx';
import {maybeGunzip,type PreparedFtx,type PreparedFrame} from './core/ftxPrepare';
import {prepareFtxInWorker,ftxPrepareStats} from './core/ftxPrepareClient';
import { FTX_COMPOSITE_GLSL } from './core/ftxGlsl';
import { FrameResolver, type FrameNameEntry } from './core/frameResolver';
import type { FrameTextureData, PaletteColor, PhysicsConfig } from './core/types';
import { FluidEffect, DEATH_FLUID_MAX_PIXELS } from './fluid/FluidEffect';
import { FramePlaybackController, type PlaybackConfig, type FramePlaybackCallbacks } from './core/controller';

// ============================================================
// FtxAsset —— 纯 FTX 纹理包（无 .scene.zip 结构）
// ============================================================
//
// 用途：主角立绘/静态纹理直接做成 FTX 包加载，不需要
// manifest/per_frame_data/regionEntities 等特效包结构。
//
// 合成策略：GPU 合成（webgl shader 每帧合成），CPU 只保留原始数据。
//   - 每帧持有 base + residual 两个 DataTexture
//     ★ base 格式按使用场景选择：基地默认 Float32（基地不吃缓存）；
//       世界模式传 baseFormat:'u8' → RGBA8(4 B/px)，显存/上传 4×
//     ★ residual 始终 Uint8（流体平流/残差合成需要）
//   - getCompositeMaterial() 返回合成 shader（base+residual → RGB）
//   - 后续可对 residual 纹理做流体平流等操作（残差纹理保留可访问）
//
// ★ 帧名解析：解码时已读取每帧 name，FrameResolver 提供
//   getFrameNames()/resolveFrame(name) 等按名字取帧接口。

export type FtxBaseFormat = 'f32' | 'u8';

export interface FtxLoadOptions {
  /** base 纹理格式：'f32'（基地默认）| 'u8'（世界模式省显存） */
  baseFormat?: FtxBaseFormat;
}

export class FtxAsset implements CharacterFxAssetSource {
  readonly frames: FrameTextureData[];
  readonly palette: PaletteColor[];
  readonly frameCount: number;

  /** 帧名解析器（名字 → 帧索引） */
  readonly resolver: FrameResolver;

  /** 每帧的 base + residual 纹理对 */
  private _frameTextures: { base: THREE.DataTexture; residual: THREE.DataTexture }[] = [];
  private _fluidEffects: Map<number, FluidEffect> = new Map();
  private _controllers: Set<FramePlaybackController> = new Set();
  private _baseFormat: FtxBaseFormat;

  constructor(buffer: ArrayBuffer|PreparedFtx, options: FtxLoadOptions = {}) {
    this._baseFormat = options.baseFormat ?? 'f32';
    const decoded = buffer instanceof ArrayBuffer?decodeMultiFrame(buffer):buffer;
    this.frames = decoded.frames;
    this.palette = decoded.palette;
    this.frameCount = decoded.frames.length;
    this.resolver = new FrameResolver(this.frames.map((f) => f.name));

    for (let i = 0; i < this.frames.length; i++) {
      const pair = this.buildFramePair(i,buffer instanceof ArrayBuffer?undefined:buffer.pairs[i]);
      if (pair) this._frameTextures.push(pair);
    }

    // ★ 显存记账：base + residual（HUD 用）
    let vram = 0;
    for (const pair of this._frameTextures) {
      vram += textureBytes(pair.base, pair.base.type === THREE.FloatType);
      vram += textureBytes(pair.residual);
    }
    vramAdd('assets', this, vram);
  }

  static async load(input: ArrayBuffer | Uint8Array | string, options: FtxLoadOptions = {}): Promise<FtxAsset> {
    let buf: ArrayBuffer;
    if (typeof input === 'string') {
      if(typeof Worker!=='undefined'&&typeof location!=='undefined'){
        try{return new FtxAsset(await prepareFtxInWorker(input,options.baseFormat??'f32'),options);}
        catch(err){ftxPrepareStats.fallbackJobs++;console.warn('[ftx] worker prepare fallback',err);}
      }
      buf = await (await fetch(input)).arrayBuffer();
    } else if (input instanceof Uint8Array) {
      buf = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
    } else {
      buf = input;
    }
    return new FtxAsset(await maybeGunzip(buf), options);
  }

  /** 构建第 i 帧的 base + residual 纹理（数据保留，合成在 GPU） */
  private buildFramePair(index: number,prepared?:PreparedFrame|null): { base: THREE.DataTexture; residual: THREE.DataTexture } | null {
    const frame = this.frames[index];
    if (!frame||prepared===null) return null;

    // ★ 基地资产用 Float32（不吃缓存），世界模式用 RGBA8 省显存
    const baseHsl=prepared?.base??(this._baseFormat==='u8'?buildBaseHslDataU8(frame,this.palette):buildBaseHslData(frame,this.palette));
    const residualData=prepared?.residual??buildResidualData(frame);
    if (!baseHsl || !residualData) return null;

    const base = new THREE.DataTexture(
      baseHsl.data, baseHsl.width, baseHsl.height,
      THREE.RGBAFormat,
      this._baseFormat === 'u8' ? THREE.UnsignedByteType : THREE.FloatType,
    );
    base.flipY = false;
    base.needsUpdate = true;
    base.minFilter = THREE.NearestFilter;
    base.magFilter = THREE.NearestFilter;
    base.wrapS = THREE.ClampToEdgeWrapping;
    base.wrapT = THREE.ClampToEdgeWrapping;

    const residual = new THREE.DataTexture(
      residualData.data, residualData.width, residualData.height,
      THREE.RGBAFormat, THREE.UnsignedByteType,
    );
    residual.flipY = false;
    residual.needsUpdate = true;
    residual.minFilter = THREE.NearestFilter;
    residual.magFilter = THREE.NearestFilter;
    residual.wrapS = THREE.ClampToEdgeWrapping;
    residual.wrapT = THREE.ClampToEdgeWrapping;

    return { base, residual };
  }

  /** 第 i 帧的 base 纹理（RGBA8，HSL 归一化 0~1） */
  getBaseTexture(index: number): THREE.DataTexture | null {
    return this._frameTextures[index]?.base ?? null;
  }

  /** 第 i 帧的 residual 纹理（Uint8 量化残差，可操作/平流） */
  getResidualTexture(index: number): THREE.DataTexture | null {
    return this._frameTextures[index]?.residual ?? null;
  }

  /** 原始 base+residual 对 */
  getFramePair(index: number): { base: THREE.DataTexture; residual: THREE.DataTexture } | null {
    return this._frameTextures[index] ?? null;
  }

  /**
   * 合成 shader 材质（GPU 每帧合成 base + residual → RGB）。
   * 游戏渲染 FTX 纹理时用它：
   *   material.uniforms.uBase.value = ftx.getBaseTexture(frameIdx)
   *   material.uniforms.uResidual.value = ftx.getResidualTexture(frameIdx)
   * 也可后续把 residual 换成"平流后的残差纹理"——同一 shader 继续工作。
   */
  static createCompositeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uBase: { value: null },
        uResidual: { value: null },
        uResidualRangeH: { value: 0.5 },
        uResidualRangeSL: { value: 0.5 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uBase;
        uniform sampler2D uResidual;
        uniform float uResidualRangeH;
        uniform float uResidualRangeSL;
        varying vec2 vUv;

        ${FTX_COMPOSITE_GLSL}

        void main() {
          // ★ vUv 左下原点 → 翻转 v（纹理数据 row0=顶部，flipY=false），
          //   避免与 effects-player 相同的上下颠倒问题
          vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
          vec4 baseHSLA = texture2D(uBase, uv);
          vec4 residual = texture2D(uResidual, uv);
          vec3 rgb = ftxCompositeRgb(baseHSLA, residual.rgb, uResidualRangeH, uResidualRangeSL);
          gl_FragColor = vec4(rgb, baseHSLA.a);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
  }

  /** 帧实际像素尺寸 */
  getFrameSize(index: number): { width: number; height: number } | null {
    const f = this.frames[index];
    if (!f) return null;
    return { width: f.bbox.w, height: f.bbox.h };
  }

  /**
   * ★ 物理流体参数注入：纯纹理 + 公共物理参数（.phys.json）→ 流体效果。
   * 纯纹理无实体边界 → 无障碍物（全图平流 + 连续源注入），
   * 同一份参数可注入任意纹理（物理与纹理解耦）。
   */
  getFluidEffect(index: number, renderer: THREE.WebGLRenderer, physics: PhysicsConfig): FluidEffect | null {
    const frame = this.frames[index];
    if (!frame) return null;
    const cached = this._fluidEffects.get(index);
    if (cached) return cached;
    const effect = new FluidEffect(renderer, physics, frame, this.palette, []);
    this._fluidEffects.set(index, effect);
    return effect;
  }

  /**
   * ★ 创建独立流体效果（死亡动画用）：不缓存、与共享实例隔离。
   * 纯纹理包：无实体边界 → 无障碍物（全图平流）。强制矢量模式。
   * ★★ 速度上限 20000 → **200 px/s**（2026-09-18 定稿）：20000 太猛（纹理瞬间飞离视野）、50 太温（散度爆炸被限死）⇒ 200 正好。⚠ 同时决定平流子步数 substeps = ceil(maxVel·dt/minGrid)，200 @1/30s = 6.7px/步 ⇒ 正常贴片仍 1 子步。
   *  ★ 小力度推力：`gravity` 4000 → **20 px/s²**。这里只是初值，
   *   `DeathAnimEffect.play()` 会立刻 `updateConfig` 覆盖成随机方向的 20（见其 DEATH_PUSH_FORCE）。
   *   ★ 判据 = 稳态流速 `v_eq ≈ 1.63·g` 必须 < `maxVelocity`；g=20 ⇒ ≈33 px/s，留足余量。
   */
  /** ★ 原始帧数据（死亡特效池换帧复用用；用户定 2026-09-30） */
  getFluidFrame(index: number): FrameTextureData | null {
    return this.frames[index] ?? null;
  }

  createDeathFluidEffect(renderer: THREE.WebGLRenderer, frameIndex: number): FluidEffect | null {
    const frame = this.frames[frameIndex];
    if (!frame) return null;
    const physics: PhysicsConfig = {
      enableAdvection: true,
      vramCategory: 'death',
      enablePressure: true,
      // ★★ 2026-12-07 性能（用户定）：压力迭代 30 → 12。
      //  死亡是"黑雾消散"，不需要精确无散度；压力投影本体 = 迭代 × 红黑两趟
      //  ⇒ 30 迭代 = 60 个 pass/步，占死亡流体每步 ~72 pass 的 83%。
      //  降到 12 ⇒ 24 pass/步 + 其余 ~12 ⇒ 每步 ~36 pass（成本砍半）。
      //  ★ 12 是"仍然无散度、但收敛更松"的下限：再低（<8）会开始出现可见的
      //    漩涡/堆积，与 maxVelocity=200 搭配时流体会略"肉"，但黑雾观感不受影响。
      //  ★ 受击染料另有独立一处（20→10，见 createHitDyeEffect）；抽卡背景(30)/祖宗流体(Σ)不动。
      pressureIterations: 12,
      advectionMode: 'vector',
      gravity: { x: 0, y: 20 },
      velocityScale: 0.98,
      maxVelocity: 200,
      // ★ 2026-09-18：levelSet **开启**（此前 false）
      //  · 追踪模式（constrainLiquid=false）：φ 平流 + 每 reinitInterval 步重建 + 表面张力。
      //  · vector 模式下 φ 由 `colorGrid.alpha` 推断（`FluidSolver.initPhiField`）
      //    —— 死亡帧的残差 alpha 正好是角色剪影 ⇒ 张力把被炸散的残差收成"块"，不像烟雾。
      //  · ★ `surfaceTension > 0` 才真的施加（`FluidSolver.ts:1080`）；负值是"等效关闭"的写法。
      //  · ★ `reinitIterations` 在 step 里**没有兜底**（`FluidSolver.ts:1050`），必须显式给。
      //  · ★ reinitInterval 的单位是**解算步**：降频 1/30 后 10 步 ≈ 0.33s（不是 60fps 下的 0.17s）。
      //  · 开销：约 2 趟/步（advectPhi + surfaceTension）+ 每 10 步一次重建（≈0.4 趟/步）⇒ 很轻。
      levelSetConfig: {
        enabled: true,
        reinitInterval: 10,
        reinitIterations: 2,
        surfaceTension: 10000,
        smoothingRadius: 2,
        narrowBandWidth: 5,
        constrainLiquid: false,
        outwardDamping: 1,
        clampAirPhi: true,
        maxAirPhi: 0,
        compensateWaterPhi: true,
        waterCompensationRate: 0.1,
      },
    };
    // ★ 只有死亡特效压缩流体场（33 个实例 × 原尺寸 = 237MB）；其余调用点保持原分辨率
    return new FluidEffect(renderer, physics, frame, this.palette, [], DEATH_FLUID_MAX_PIXELS);
  }

  /** ★ 受击染料注入速度幅值（px/s）—— 由 `CharacterHitDye.spawn` 按
   *  "贴片中心 → 命中点"方向取用，并在每个解算步持续注入。
   *  ★ 只有本类（vector 路径）声明它；scalar 的 `Asset.createHitDyeEffect` 不声明
   *    ⇒ `hitDyeSpreadSpeed === undefined` ⇒ 那条路径不注入速度（保持它自己的浓度扩散）。 */
  readonly hitDyeSpreadSpeed = 70;

  /**
   * ★ 创建独立受击染料流体（角色受伤时注入 FTX 残差染料；矢量平流 + 压力投影，
   * 染料从注入点被水流带走 → "晕开"；dispose 即恢复原纹理）
   * ★★ 2026-09-18 起从"静态印章"改成"真晕开"：注入速度 + 恢复压力投影 + 限速；
   *   2026-12-10 提速：注入 70、限速 90（仍 1 个平流子步）。
   */
  createHitDyeEffect(renderer: THREE.WebGLRenderer, frameIndex: number): FluidEffect | null {
    const frame = this.frames[frameIndex];
    if (!frame) return null;
    const physics: PhysicsConfig = {
      enableAdvection: true,
      vramCategory: 'dye',
      // ★★ 恢复压力投影（2026-09-18）：现在**有注入速度**了，速度场不再恒 0
      //    ⇒ 必须投影出无散场，否则局部推速会堆出"吹气球"式的假流动。
      //    代价：20 迭代 × 红黑两趟 = 40 趟 GPU pass/step —— 由 CharacterHitDye 的
      //    `step = 1/30` 降频抵消（解算次数本来就砍半）。
      //    （历史：此处曾为 false，因为那时注入 velocity = {0,0} ⇒ ∇·u ≡ 0 ⇒ 投影纯白烧。）
      enablePressure: true,
      // ★★ 2026-12-07 性能（用户定）：20 → 10。
      //  这是**唯一持续解算**的特效：最多 4 套（3 敌人 + 玩家豁免）、战斗里几乎一直在跑，
      //  且分辨率**未压缩**（帧 bbox 原尺寸，约为死亡 181² 的 4 倍）⇒ 填充率是大头。
      //  压力投影 = 迭代 × 红黑两趟 ⇒ 20 迭代 = 40 pass/步；降到 10 = 20 pass/步，
      //  整步 ~50 → ~30 pass（省 40%）。死亡特效那边相反 —— 稀疏爆发，迭代不是瓶颈。
      //  ★ 8 是下限：再低压力收敛不足，注入速度会堆出可见的"鼓包"，不再无散。
      pressureIterations: 10,
      advectionMode: 'vector',
      gravity: { x: 0, y: 0 },
      // 速度阻尼（★ 语义：FluidSolver.step 里**每 step 乘一次**，不按 dt 折算）。
      // 0.85 → 0.97：0.85 @30 步/s 一秒后只剩 0.76%，染料刚注入就被刹住 = 看不到晕开；
      // 0.97 留出"拖尾"的时间尺度（同时持续注入速度会把流速稳定顶在 maxVelocity）。
      velocityScale: 0.97,
      // ★ 3000 → 50（2026-09-18）→ 90（2026-12-10）：把"晕开"从缓慢扩散提速；
      //   子步数 substeps = ceil(maxVel·dt/minGrid)，90×(1/30)≈3px 仍远小于
      //   贴片 minGrid（≥40px）⇒ 依然恒定 1 个子步，不提 GPU 成本。
      maxVelocity: 90,
    };
    const effect = new FluidEffect(renderer, physics, frame, this.palette, []);
    // ★★ 受击染料血红：复用既有 composite pass 按残差 alpha 掩码混向血红色
    //   —— 不加 draw call / 纹理 / pass，只多一次片元 mix。
    effect.solver.dyeTintStrength = 0.94;
    return effect;
  }

  /** 第 index 帧的 FTX 帧数据 */
  getFtxFrame(index: number): import('./core/types').FrameTextureData | null {
    return this.frames[index] ?? null;
  }

  // ============ 帧名解析（FrameResolver） ============

  /** 全部帧清单（名字 + 索引） */
  getFrameNames(): FrameNameEntry[] {
    return this.resolver.list();
  }

  /** 全部帧名（按顺序） */
  frameNames(): string[] {
    return this.resolver.names();
  }

  /** 名字 → 帧索引；不存在返回 null */
  resolveFrame(name: string): number | null {
    return this.resolver.resolve(name);
  }

  /** 是否存在该帧名 */
  hasFrame(name: string): boolean {
    return this.resolver.contains(name);
  }

  /** 按名字跳帧（驱动所有已创建的播放控制器） */
  gotoFrame(name: string): boolean {
    const idx = this.resolver.resolve(name);
    if (idx === null) return false;
    for (const ctrl of this._controllers) ctrl.goto(idx);
    return true;
  }

  createController(config?: PlaybackConfig, callbacks?: FramePlaybackCallbacks): FramePlaybackController {
    const ctrl = new FramePlaybackController(this as any, this.frameCount, config, callbacks);
    this._controllers.add(ctrl);
    return ctrl;
  }

  /** ★ 释放并**从集合移除**控制器（与 `Asset.disposeController` 同口径）：
   *  否则实体销毁后控制器仍被本资产持有 ⇒ 每个曾经存在的实体留一份残留。 */
  disposeController(ctrl: FramePlaybackController): void {
    ctrl.dispose();
    this._controllers.delete(ctrl);
  }

  /** 清除某帧（或全部）流体效果（重新注入参数后调用） */
  clearFluidEffect(index?: number): void {
    if (index === undefined) {
      for (const [, eff] of this._fluidEffects) eff.dispose();
      this._fluidEffects.clear();
      return;
    }
    const eff = this._fluidEffects.get(index);
    if (eff) {
      eff.dispose();
      this._fluidEffects.delete(index);
    }
  }

  /**
   * ★ 只释放 GPU 显存，保留 CPU 数据与资产对象。
   *   用于「进战场时清掉基地资产」：下次在基地渲染时 three 会自动重新上传。
   */
  releaseGpuMemory(): void {
    for (const pair of this._frameTextures) {
      pair.base.dispose();
      pair.residual.dispose();
      pair.base.needsUpdate = true;
      pair.residual.needsUpdate = true;
    }
  }

  dispose(): void {
    vramRemove('assets', this);
    for (const ctrl of this._controllers) ctrl.dispose();
    this._controllers.clear();
    for (const pair of this._frameTextures) {
      pair.base.dispose();
      pair.residual.dispose();
    }
    this._frameTextures.length = 0;
    this.clearFluidEffect();
  }
}
