// ============================================================
// DeathAnimEffect —— 角色死亡动画（单纯特效，纯表现层）
// ============================================================
// 实体死亡 → 纹理所有权转移：冻结在死亡帧，交给独立流体求解器
// （矢量模式）先被散度爆炸推开、再缓缓漂离，最后淡出。实体正常销毁（掉落/结算不阻塞），
// 本类只做这几件事：
//   ① PUSH    —— 随机方向**小**推力（把纹理整体缓缓推离）
//   ② 速度冲击 —— 随机方向**小**冲量（轻推一下）
//   ③ 散度爆炸 —— 往散度场注入源项 → 压力投影把流体从中心**径向推开**
//   ④ FADE    —— alpha 平滑淡出 → 销毁
// ★ 2026-09-18（一）：解算改为**降频 1/30**（此前每帧 step）。
// ★ 2026-09-18（二）：推力 4000 → 20 px/s²，冲量 800~2000 → 20~40 px/s（"小力度"）。
// ★ 2026-09-18（三）用户定调："死亡动画速度上限改为200再加比较大的散度注入吧"
//   ⇒ 资产侧 `maxVelocity` 50 → **200 px/s**；并重新启用散度爆炸（见 DEATH_EXPLODE_*）。
//   ★ 力度判据仍是**稳态流速** `v_eq ≈ 1.63·g`（见常量注释）—— 上限是 200 时，
//     g=20 的 v_eq≈33 远在限内 ⇒ 小推力 + 大散度爆发的组合是成立的。
// 渲染：世界空间 quad 采样流体 composite 纹理，面向相机 billboard。

import * as THREE from 'three';
import type { CharacterFxAssetSource } from './AssetSource';
import type { FluidEffect } from '../../vendor/player/fluid/FluidEffect';
import type { DeathClip } from './DeathClip';

/** ★ 死亡动画力度常量
 *  ★★ 推力为什么是 20：`step` 里是 `v ← (v + g·dt) × velocityScale(0.98)`
 *     ⇒ 流速收敛到稳态 **v_eq ≈ g / (步率 × (1 − velocityScale)) = g / (30 × 0.02) ≈ 1.63·g**。
 *     判据是 **v_eq 必须 < 资产侧 `maxVelocity`**，否则被钳位、怎么调都是同一个结果。
 *     g = 20 ⇒ v_eq ≈ 33 px/s（上限 200 ⇒ 留足余量，是"小推力"）。
 *     （1.2s 寿命内漂移 ≈ 40px ⇒ 看得出在动，但不抢散度爆炸的戏。） */
const DEATH_PUSH_FORCE = 20; // px/s²，随机方向；原 4000
const DEATH_IMPULSE_MIN = 20; // px/s，一次性冲量（一次轻推后随 0.98 衰减）
const DEATH_IMPULSE_MAX = 40; // px/s

/** ★★ 视觉限幅：一次性冲量的上界（px/s）。
 *  冲量只是"定向小漂移"，上界压到资产硬上限（maxVelocity=200）的 60% ⇒
 *    · 避免「冲量 + 推力」叠加后贴顶被钳平，随机差异消失；
 *    · 保证每发都能看出方向/大小差异，而不是"全都一样快"。
 *  ★ 硬上限见资产 `createDeathFluidEffect` 的 `maxVelocity`。 */
const DEATH_VIS_IMPULSE_MAX = 120;

/** ★★ 视觉限幅：每发随机化的速度上限区间（px/s）。
 *  死亡视觉的主速度是散度爆炸，最终被 `maxVelocity` 钳住 ⇒
 *  随机这个上限 = 随机"这一发炸开多快"，比随机冲量更直观。
 *  取硬上限的 80%~100%（160~200），始终不越界。 */
const DEATH_VIS_MAX_VELOCITY_MIN = 160;
const DEATH_VIS_MAX_VELOCITY_MAX = 200;

/** ★★ 散度爆炸（走 `FluidSolver.explode()`；在 step 3.6 写 divergenceGrid，**压力投影之前**）
 *  ★ 符号：**strength 必须为负才是"向外"**。两处证据：
 *    · `ExplosionConfig.strength` 文档："负 = 向外爆炸（源），正 = 向内收缩（汇）"；
 *    · 代码 `radialSpeed = -strength × envelope × 0.12`，而 `injectRadialVelocity`
 *      的约定是"正 = 向外推" ⇒ 需要 `-strength > 0` ⇒ `strength < 0`。
 *  ★ 量级参照旧库爆炸的 25000 量级（本处取 30000 = "比较大"）。
 *    注意：爆炸产生的径向流速最终仍受 `maxVelocity = 200 px/s` 钳制，
 *    所以 strength 主要决定"多快拉满"，而不是超过 200 的峰值。
 *  ★★ **本注入跑在"降频后"的节拍上**：`processExplosions()` 只在 `step()` 内被调（step 3.6），
 *    而 `DeathAnimEffect.update` 把 `step()` 降到 **30 次/s** ⇒ 0.25s 窗口内只注入 **7 次**
 *    （60fps 下是 14 次）。
 *    · `duration` 不失真：`ex.elapsed += dt` 用的是**累积真实 dt** ⇒ 仍是 0.25s 墙钟。
 *    · ★ 但 `envelope ×= decay` 是**按调用次数**衰减，而散度源 `strength × envelope` **不乘 dt**
 *      （对比：`radialSpeed × dt` 与 `velImpulse × dt` 都乘 dt ⇒ 那两项节拍无关）
 *      ⇒ **总散度注入量 ≈ 60fps 时的 68%**（Σenvelope 4.70 vs 6.94）。
 *    · ★ 峰值不受影响：当前 strength 大到「一步就顶到 `maxVelocity = 200`」
 *      ⇒ 两种情况峰值相同，只是 30/s 的尾巴短约 30%。**只有把 strength 调到不再饱和时，
 *      这 68% 才会真的显形**。
 *    · 想精确复刻 60fps 设计量：`strength × (6.94/4.70) ≈ -44000`。
 *  ★ 前提：`enablePressure` 必须为 true —— 散度源是**压力方程的源项**，
 *    压力投影关掉时没人消费它，注入等于白写（死亡流体一直是 true）。 */
const DEATH_EXPLODE_STRENGTH = -30000; // 负 = 向外推（符号推导见上）
const DEATH_EXPLODE_RADIUS = 0.4; // 归一化半径
const DEATH_EXPLODE_DURATION = 0.25; // 秒（包络指数衰减，默认 decay 0.9/步）
/** Feather the rectangular texture perimeter rather than shrinking smoke into a circle. */
const VIGNETTE_START = 0.475;

/** ★★ 每兵种稳定的"炸开方向 / 收圈形状"档案（2026-12-07 用户："随机性大点，但别过大"）。
 *  方向：每个兵种一个基准角，每次播放 ±30° 抖动 ⇒ **兵种之间方向不同**、同一兵种大致一致。
 *  ★★ 力度 / 时长 / 散度强度**一律不动**（用户反复强调：参数太大会把雾吹出 uv 边界 =
 *    看起来"没有死亡特效"）。随机性只放在**方向**与 **composite 收圈参数**（不进求解器）。 */
interface DeathTypeProfile {
  /** 基准炸开方向（rad） */
  dir: number;
  /** 外圈半径基准（0.495~0.50，纯 alpha 裁切） */
  vignetteOuter: number;
  /** 内圈目标基准（0.37~0.44，纯 alpha 裁切） */
  vignetteTarget: number;
}
const _typeProfile = new WeakMap<object, DeathTypeProfile>();
function typeProfile(asset: object): DeathTypeProfile {
  let p = _typeProfile.get(asset);
  if (!p) {
    p = {
      dir: Math.random() * Math.PI * 2,
      vignetteOuter: 0.495 + Math.random() * 0.005,
      vignetteTarget: 0.39 + Math.random() * 0.035,
    };
    _typeProfile.set(asset, p);
  }
  return p;
}

export interface DeathAnimOptions {
  /** 世界尺寸（quad 边长，默认 2.0；角色贴片约 2m 高） */
  worldSize?: number;
  /** 推力大小（px/s²，随机方向；**默认 20**，原 4000）。
   *  ★ 判据不是"比谁小"，而是**稳态流速**：`v_eq ≈ 1.63·g` 必须 < 资产侧 `maxVelocity`，
   *    否则照样被钳掉、调了等于没调（g=160 ⇒ v_eq≈261 ⇒ 顶格）。 */
  pushForce?: number;
  /** 前段（推力段）时长（秒，默认 0.3）；**只用于推后 `fadeStart`**，不改变推力大小 */
  pushDuration?: number;
  /** ★ 散度爆炸强度：**必须为负**才向外推（见 `DEATH_EXPLODE_STRENGTH` 的符号说明） */
  explodeStrength?: number;
  /** ★ 散度爆炸半径（归一化，默认 0.4） */
  explodeRadius?: number;
  /** ★ 散度爆炸时长（秒，默认 0.25） */
  explodeDuration?: number;
  /** 淡出时长（秒，默认 1.2） */
  fadeDuration?: number;
  /** 硬性寿命上限（秒，默认 2.5） */
  maxLifetime?: number;
  /** ★ 随机速度冲击下限/上限（px/s；死亡特效池 3 档随机用，默认 20/40） */
  impulseMin?: number;
  impulseMax?: number;
}

export class DeathAnimEffect {
  private mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;
  private fluid: FluidEffect | null;
  /** ★ 烘焙模式：预解算好的灰度帧图集（有则跳过流体，纯采样播放） */
  private clip: DeathClip | null;
  /** ★ 烘焙模式：当前已绑定的图集纹理索引 / 通道（避免每帧重复写 uniform） */
  private lastClipTexIndex = -1;
  private lastClipChannel = -1;
  /** 已播放时长（秒；**公开**：死亡特效池「抢最接近播完的实例」用） */
  elapsed = 0;
  private fadeStart: number;
  /** ★ 本次死亡的柔化目标内半径（0.37~0.44；只做边界软化，消失靠 opacity） */
  private vignetteTarget = 0.42;
  private maxLifetime: number;
  private fadeDuration: number;
  private worldSize: number;
  /** ★ 复用状态（死亡特效池：CharacterFxManager 判断空闲用；play/replay 置 true，sleep 置 false） */
  inUse = false;
  /** ★ 本次变体的随机冲量范围（px/s；死亡特效池 3 档随机） */
  private impulseMin = DEATH_IMPULSE_MIN;
  private impulseMax = DEATH_IMPULSE_MAX;
  /** ★ 推力段时长（秒；fadeStart = pushDuration + 0.15） */
  private pushDuration = 0.3;
  /** 当前帧索引（换帧复用/静态兜底重挂纹理用） */
  private frameIndex = 0;
  /** ★ 推力（px/s²，随机方向）：小力度，让残差纹理**缓缓漂离**而不是被撕飞（默认 `DEATH_PUSH_FORCE`） */
  private pushForce: number;
  /** ★ 散度爆炸参数（见模块常量 `DEATH_EXPLODE_*`；strength 必须为负才是向外） */
  private explodeStrength: number;
  private explodeRadius: number;
  private explodeDuration: number;
  private scaleX = 1;
  private scaleY = 1;
  /** ★ 降频解算：累积到这个步长才 `step` 一次（与受击染料 / 祖宗流体共用 1/30 约定）。
   *  ★ 计时仍走真实 dt（`elapsed`）⇒ 总寿命/淡出节奏完全不变，只是解算次数减半。
   *  ★ 本效应走 **vector 路径（无衰减项）** ⇒ 降频在这里是**纯省算**，不改观感。 */
  private solveAccum = 0;
  private readonly solveStep = 1 / 30;

  /** 世界位置（管理器每帧更新） */
  readonly position = new THREE.Vector3();

  constructor(
    private scene: THREE.Scene,
    private readonly asset: CharacterFxAssetSource,
    frameIndex: number,
    renderer: THREE.WebGLRenderer,
    opts?: DeathAnimOptions,
    /** ★ 烘焙模式：传入预解算好的图集则跳过流体（纯采样播放） */
    clip?: DeathClip | null,
  ) {
    this.frameIndex = frameIndex;
    this.clip = clip ?? null;
    this.worldSize = opts?.worldSize ?? 2.0;
    this.fadeDuration = opts?.fadeDuration ?? 1.2;
    this.maxLifetime = opts?.maxLifetime ?? 2.5;
    this.pushForce = opts?.pushForce ?? DEATH_PUSH_FORCE;
    this.explodeStrength = opts?.explodeStrength ?? DEATH_EXPLODE_STRENGTH;
    this.explodeRadius = opts?.explodeRadius ?? DEATH_EXPLODE_RADIUS;
    this.explodeDuration = opts?.explodeDuration ?? DEATH_EXPLODE_DURATION;
    this.impulseMin = opts?.impulseMin ?? DEATH_IMPULSE_MIN;
    this.impulseMax = opts?.impulseMax ?? DEATH_IMPULSE_MAX;
    this.pushDuration = opts?.pushDuration ?? 0.3;

    // ★ 独立流体实例（矢量模式：残差缓慢流动 → 纹理缓缓漂离）
    // ★★ 烘焙模式：有 clip 就不建流体（运行期零解算）
    this.fluid = this.clip ? null : asset.createDeathFluidEffect(renderer, frameIndex);

    // ★ 世界宽高比：按死亡帧 bbox 比例（与角色贴片 setScaleKeepAspect 一致，
    //   竖长/横长纹理不被压扁）。worldSize 作为贴片高度，宽 = 高 × 宽高比
    const ftxFrame = this.clip ? undefined : asset.getFtxFrame(frameIndex);
    const aspect = this.clip ? this.clip.width / Math.max(1,this.clip.height)
      : ftxFrame ? ftxFrame.bbox.w / Math.max(1, ftxFrame.bbox.h) : 1;
    this.scaleY = this.worldSize;
    this.scaleX = this.worldSize * aspect;

    // ★ 渲染 quad（采样流体 composite 纹理；无流体时兜底显示原始帧对）
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uFluidTex: { value: this.fluid?.getCompositeTexture() ?? null },
        uUseFluid: { value: this.fluid ? 1 : 0 },
        uOpacity: { value: 1 },
        uColorTex: { value: null as THREE.Texture | null },
        // ★ 烘焙模式：图集纹理 + 通道索引（4 帧打包在 RGBA 四通道）
        uClipTex: { value: (this.clip?.textures[0] ?? null) },
        uClipChannel: { value: 0 },
        uUseClip: { value: this.clip ? 1 : 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uFluidTex;
        uniform sampler2D uColorTex;
        uniform sampler2D uClipTex;
        uniform float uClipChannel;
        uniform float uUseClip;
        uniform float uUseFluid;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          // ★ 纹理数据 row0=顶部（flipY=false）→ quad UV v=0 在底部，翻转 v
          vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
          vec4 c;
          if (uUseClip > 0.5) {
            // 烘焙模式：4 帧打包进 RGBA，按通道取灰度；黑雾用 alpha（灰度=透明度）作黑+透明
            vec4 p = texture2D(uClipTex, uv);
            float v = uClipChannel < 0.5 ? p.r
                    : uClipChannel < 1.5 ? p.g
                    : uClipChannel < 2.5 ? p.b : p.a;
            c = vec4(0.0, 0.0, 0.0, v);
          } else if (uUseFluid > 0.5) {
            c = texture2D(uFluidTex, uv);
          } else {
            c = texture2D(uColorTex, uv);
          }
          // Shape the existing density into a black core and charcoal fringes.
          float density = clamp(c.a, 0.0, 1.0);
          c.rgb = mix(vec3(0.16, 0.17, 0.185), vec3(0.012, 0.015, 0.020), density);
          c.a = density * (0.84 + 0.16 * density) * uOpacity;
          gl_FragColor = c;
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    this.material = mat;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    this.mesh.scale.set(this.scaleX, this.scaleY, 1);
    // ★ 底部锚点（与角色贴片一致）：贴片底边在地面，中心抬升半高 → 不埋地
    this.mesh.frustumCulled = false;
    this.mesh.visible = true;
    scene.add(this.mesh);

    // 无流体兜底：用死亡帧的静态纹理对（残差仍可显示，只是不流动）
    // ★ 烘焙模式有 clip，不走这个兜底
    if (!this.fluid && !this.clip) {
      const pair = asset.getFramePair(frameIndex);
      if (pair) {
        this.material.uniforms.uColorTex.value = pair.base;
        this.material.uniforms.uUseFluid.value = 0;
      }
    }

    // ★ 阶段规划：先推一段（`pushDuration`），再开始淡出。
    //  ★ 散度爆炸的**源项注入**发生在 `play()`（见下），这里只排淡出时间点。
    this.fadeStart = (opts?.pushDuration ?? 0.3) + 0.15;
  }

  /** 启动死亡动画：散度爆炸 + 随机方向小推力 + 一次性小冲量（底部锚点：中心抬升半高） */
  play(x: number, y: number, z: number): void {
    this.position.set(x, y + this.scaleY / 2, z);
    this.mesh.position.copy(this.position);

    // ★ PUSH：沿"兵种基准方向 ± 30°"的推力（把纹理整体**缓缓**推离）
    //   ★ 力度不变（pushForce）；只随机方向 ⇒ 不同兵种往不同方向散，但不会被吹出边界。
    const profile = typeProfile(this.asset as unknown as object);
    const dir = profile.dir + (Math.random() - 0.5) * (Math.PI / 3);
    const force = this.pushForce;
    // ★★ 视觉限幅（2026-12-10）：每发随机速度上限（硬上限的 80%~100%）。
    //  散度爆炸最终会把流速顶到这个上限 ⇒ 随机它 = 每发"炸开快慢"肉眼可辨；
    //  同时保证不超过资产声明的 maxVelocity（现为 200）。
    const hardCap = this.fluid?.solver.config.maxVelocity ?? DEATH_VIS_MAX_VELOCITY_MAX;
    const capHi = Math.min(DEATH_VIS_MAX_VELOCITY_MAX, hardCap);
    const capLo = Math.min(DEATH_VIS_MAX_VELOCITY_MIN, capHi);
    const visCap = capLo + Math.random() * Math.max(0, capHi - capLo);
    this.fluid?.solver.updateConfig({
      gravity: { x: Math.cos(dir) * force, y: Math.sin(dir) * force },
      maxVelocity: visCap,
    });

    // ★ 随机速度冲击（方向 = 基准 ± 15°；上界压到视觉限幅 120，避免贴顶被钳平）
    const impMax = Math.min(this.impulseMax, DEATH_VIS_IMPULSE_MAX);
    const impMin = Math.max(0, Math.min(this.impulseMin, impMax));
    const speed = impMin + Math.random() * Math.max(0, impMax - impMin);
    const vAngle = dir + (Math.random() - 0.5) * (Math.PI / 6);
    // ★ 炸开中心固定 0.5：**不偏移** —— 散度源位置一变，压力场解就不同，
    //   用户明确"求解器不稳定，力度/时间不要动"。方向随机已由 vAngle + gravity 提供。
    this.fluid?.solver.queueInjection({
      enabled: true,
      position: { x: 0.5, y: 0.5 },
      radius: 0.5,
      velocity: {
        x: Math.cos(vAngle) * speed,
        y: Math.sin(vAngle) * speed,
      },
      rate: 1.0,
    });

    // ★★ 渐出参数随机（2026-11-13）：黑雾的爆炸方向/强度每次随机，
    //   如果收圈曲线固定不变，多死几个就能看出"同一个模板"。
    //   ★ 2026-11-14 收敛：目标内径只 0.37~0.44（只软化边界），起点固定 0.475；
    //     外圈 0.495~0.50（决定"淡出到哪"，这是唯一真正改变形状的量）。
    // ★ 收圈参数：兵种基准 ± 0.02（纯 composite alpha，不进求解器）⇒ 形状有兵种差异，但不会缩没
    this.vignetteTarget = Math.max(0.37, Math.min(0.44, profile.vignetteTarget + (Math.random() - 0.5) * 0.04));
    if (this.fluid) {
      this.fluid.solver.vignetteInner = VIGNETTE_START;
      this.fluid.solver.vignetteOuter = Math.max(0.495, Math.min(0.50, profile.vignetteOuter + (Math.random() - 0.5) * 0.04));
    }

    // ★★ 散度爆炸（2026-09-18 用户定调"加比较大的散度注入"）
    //  · 在 step 3.6 往 divergenceGrid 写**源项**，压力投影（step 4）消费它
    //    ⇒ ∇²p = ∇·u + f，压力梯度把流体从中心**径向推开** = 真正的"炸开"而非平移。
    //  · ★ strength 必须**为负**才是向外（符号推导见 `DEATH_EXPLODE_STRENGTH`）。
    //  · ★ 必须是"一次"注入：`explode()` 自己按指数包络衰减（decay 0.9/步、duration 0.25s），
    //    不要每帧调 —— 那会持续往散度场灌，压力解不完（旧注释就警告过"填满纹理"）。
    this.fluid?.solver.explode({
      cx: 0.5,
      cy: 0.5,
      radius: this.explodeRadius,
      strength: this.explodeStrength,
      duration: this.explodeDuration,
    });
    this.inUse = true;
  }

  /** ★ 探针/统计：本实例流体的**实际**估算显存（已含压缩；无流体 = 0） */
  get fluidBytes(): number {
    return this.fluid?.estimatedBytes ?? 0;
  }

  /** ★ 烘焙：是否有可解算的流体（baker 判断能不能烘） */
  get hasFluid(): boolean {
    return this.fluid !== null;
  }
  /** ★ 烘焙：合成 RT 尺寸（0,0 = 无流体） */
  get fluidSize(): { w: number; h: number } {
    return this.fluid?.compositeSize ?? { w: 0, h: 0 };
  }
  /** ★ 烘焙：回读当前合成结果（须先 update/composite） */
  captureComposite(out: Uint8Array): boolean {
    return this.fluid?.captureComposite(out) ?? false;
  }
  captureCompositeAsync(out: Uint8Array): Promise<boolean> {
    return this.fluid?.captureCompositeAsync(out) ?? Promise.resolve(false);
  }
  /** ★ 烘焙模式（有 clip = 纯采样播放，无流体解算） */
  get isBaked(): boolean {
    return this.clip !== null;
  }

  /** ★ 探针：已播放时长（秒）与预计总时长，配合 `?fxdbg=1` 排查"播得太快" */
  get age(): number {
    return this.elapsed;
  }

  get plannedLifetime(): number {
    return this.fadeStart + this.fadeDuration;
  }

  /** ★ 池化：播完休眠（不销毁；CharacterFxManager 管理池） */
  sleep(): void {
    this.inUse = false;
    this.mesh.visible = false;
  }

  /** ★ 池化复用重播（用户定 2026-09-30）：换帧（流体 resetFrame）+ 换散度档参数 + 重新播。
   *  返回 false = 该实例不可安全复用（无流体/资产无原始帧）→ 调用方走新建兜底。 */
  replay(frameIndex: number, x: number, y: number, z: number, opts?: DeathAnimOptions): boolean {
    const frame = this.clip ? null : (this.asset.getFluidFrame?.(frameIndex) ?? null);
    if (this.clip) {
      // ★ 烘焙模式：图集固定，不换流体；下面统一复位计时/透明
    } else if (this.fluid && frame) {
      this.fluid.resetFrame(frame);
    } else if (!this.fluid) {
      // 静态兜底：换死亡帧纹理对
      const pair = this.asset.getFramePair(frameIndex);
      if (!pair) return false;
      this.material.uniforms.uColorTex.value = pair.base;
      this.material.uniforms.uUseFluid.value = 0;
    } else {
      return false;
    }
    this.frameIndex = frameIndex;
    if (opts) {
      this.worldSize = opts.worldSize ?? this.worldSize;
      this.pushForce = opts.pushForce ?? DEATH_PUSH_FORCE;
      this.explodeStrength = opts.explodeStrength ?? DEATH_EXPLODE_STRENGTH;
      this.explodeRadius = opts.explodeRadius ?? DEATH_EXPLODE_RADIUS;
      this.explodeDuration = opts.explodeDuration ?? DEATH_EXPLODE_DURATION;
      this.impulseMin = opts.impulseMin ?? DEATH_IMPULSE_MIN;
      this.impulseMax = opts.impulseMax ?? DEATH_IMPULSE_MAX;
      this.fadeDuration = opts.fadeDuration ?? this.fadeDuration;
      this.maxLifetime = opts.maxLifetime ?? this.maxLifetime;
      this.pushDuration = opts.pushDuration ?? 0.3;
    }
    this.fadeStart = this.pushDuration + 0.15;
    // ★ 尺寸随新死亡帧比例重算（贴片一致：竖长/横长不压扁）
    // ★ 烘焙模式用图集自身的宽高比（图集是从烘焙帧烘的，不随本次 frameIndex 变）
    const ftxFrame = this.clip ? undefined : this.asset.getFtxFrame(frameIndex);
    const aspect = this.clip
      ? this.clip.width / Math.max(1, this.clip.height)
      : (ftxFrame ? ftxFrame.bbox.w / Math.max(1, ftxFrame.bbox.h) : 1);
    this.scaleY = this.worldSize;
    this.scaleX = this.worldSize * aspect;
    this.mesh.scale.set(this.scaleX, this.scaleY, 1);
    this.mesh.visible = true;
    // 复位计时/透明/合成纹理
    this.elapsed = 0;
    this.solveAccum = 0;
    this.lastClipTexIndex = -1;
    this.lastClipChannel = -1;
    this.material.uniforms.uOpacity.value = 1;
    // ★ 池复用：轮廓淡出 / 径向柔化复位（上一发结束时分别是 0 和 ~0.49）
    if (this.fluid) {
      this.fluid.solver.baseFade = 1;
      this.fluid.solver.vignetteInner = VIGNETTE_START;
    }
    this.material.uniforms.uFluidTex.value = this.fluid?.getCompositeTexture() ?? null;
    this.play(x, y, z);
    return true;
  }

  /** 每帧推进：流体 step → 淡出 → 播完返回 true */
  update(dt: number, camera: THREE.Camera,frame?:import("../../fx/runtime/FxFrame").FxFrame): boolean {
    // ★ 卡顿保护：单帧最多推进 0.1s。首帧 dt 可能是几百 ms（建池/加载），
    //   直接累加会让"推散段"一帧跳过 ⇒ 观感就是"先快速播一下"。
    const step = Math.min(dt, 0.1);
    this.elapsed += Math.max(0,dt);
    if (this.elapsed >= this.maxLifetime||this.elapsed>=this.fadeStart+this.fadeDuration*.98) return true;
    if(frame){
      const p=this.position,r=Math.hypot(this.scaleX,this.scaleY)*.75;
      const px=frame.pixels(p.x,p.y,p.z,r);
      this.mesh.visible=frame.visible(p.x,p.y,p.z,r)&&frame.simple(1,1,Math.min(px,220),1,frame.near(p.x,p.y,p.z,r));
      // No hidden live fluid solve; atlas re-entry resumes exact age, live fallback fades at current age.
      if(!this.mesh.visible){this.solveAccum=0;return false;}
    }

    // ★★ 烘焙模式：纯图集播放（零解算）。帧 → 纹理索引 + 通道（4 帧/张 RGBA）。
    if (this.clip) {
      const clip = this.clip;
      const clipFrame = Math.min(clip.frameCount - 1, Math.floor(this.elapsed * clip.fps));
      const texIndex = clipFrame >> 2;
      const channel = clipFrame & 3;
      if (texIndex !== this.lastClipTexIndex || channel !== this.lastClipChannel) {
        const u = this.material.uniforms;
        u.uClipTex.value = clip.textures[texIndex] ?? clip.textures[0] ?? null;
        u.uClipChannel.value = channel;
        this.lastClipTexIndex = texIndex;
        this.lastClipChannel = channel;
      }
      let opacity = 1;
      if (this.elapsed >= this.fadeStart) {
        const t = Math.min(1, (this.elapsed - this.fadeStart) / this.fadeDuration);
        opacity = 1 - t;
        if (opacity <= 0.02) return true;
      }
      this.material.uniforms.uOpacity.value = opacity;
      this.mesh.quaternion.copy(frame?.view?.cameraQuaternion??camera.quaternion);
      return false;
    }

    // 流体推进（★ 降频：按 solveStep 累积后再 step；有实例才 step，静态兜底直接走淡出）
    if (this.fluid) {
      this.solveAccum += step;
      if (this.solveAccum >= this.solveStep) {
        // 单步上限 1/10s：卡顿一帧 300ms 时不会把一次解算推进 300ms（防突兀跳变）
        this.fluid.step(Math.min(this.solveAccum, 1 / 10));
        this.solveAccum = 0;
      }
    }

    // ★ FADE：淡出阶段 alpha 平滑衰减
    let opacity = 1;
    if (this.elapsed >= this.fadeStart) {
      const t = Math.min(1, (this.elapsed - this.fadeStart) / this.fadeDuration);
      opacity = 1 - t;
      if (opacity <= 0.02) return true;
    }
    this.material.uniforms.uOpacity.value = opacity;
    // ★ 轮廓淡出：与整体 alpha **同步**（原来 0.6× 抢跑 —— 轮廓先没、雾还没散，
    //   观感就是"先快速播一下，然后闪一下没了"）。
    if (this.fluid) {
      const bt = this.elapsed >= this.fadeStart
        ? Math.min(1, (this.elapsed - this.fadeStart) / this.fadeDuration)
        : 0;
      this.fluid.solver.baseFade = 1 - bt;
    }
    // ★★ 径向柔化推进（**写进流体 composite 的预计算**，不是显示 shader）：
    //   ★ 2026-11-14 重调：原来 1.0 → 0.35，等于"从不裁到裁掉一半半径"，
    //     且和 opacity 在同一个 1.65s 里跑完 ⇒ 双重收缩 ⇒ "快速缩成一个圆再闪没"。
    //   现在：**起点就有柔化（0.475，只裁四角）**，按 `maxLifetime` 慢慢推到 0.37~0.44，
    //     实际寿命内只走到 ~0.49 ⇒ 只做"边界软化"，消失交给 opacity。
    if (this.fluid) {
      const k = Math.min(1, this.elapsed / this.maxLifetime);
      this.fluid.solver.vignetteInner =
        VIGNETTE_START - (VIGNETTE_START - this.vignetteTarget) * k;
    }
    this.material.uniforms.uFluidTex.value = this.fluid?.getCompositeTexture() ?? null;

    // ★ billboard 面相机
    this.mesh.quaternion.copy(frame?.view?.cameraQuaternion??camera.quaternion);
    return false;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.fluid?.dispose();
    this.fluid = null;
    // ★ clip 归 CharacterFxManager 的按天图集缓存所有（实例只引用），这里**不 dispose**
    this.clip = null;
  }
}
