// ============================================================
// SilhouetteShadow —— 实体贴地剪影影子（独立组件，所有实体统一使用）
// ============================================================
// 从实体当前帧纹理提取 alpha 剪影 → 铺在脚下的贴地网格上。
// 形状 = 纹理非透明区域轮廓；逐顶点贴地爬坡；支持任意地面仿射基
// （宽向量 R × 长向量 S —— 由 EntityBase 按太阳方向解析计算，实现
// "影子随日照方向/仰角变化"的 UV 投影扭曲）。
//
// 职责边界：
//   - 只做渲染：接收剪影源 + 世界仿射基 → 输出暗色剪影面片
//   - 不知道任何游戏逻辑（血量/阵营/AI/太阳时间等）
//
// 用法（EntityBase.syncShadow 统一驱动，子类只做声明）：
//   const shadow = new SilhouetteShadow(scene, width);
//   shadow.setSource(src);                        // 剪影源变化时（内部去重）
//   shadow.followAffine(x,z, rx,rz, sx,sz,len, sampler); // 每帧同步
//   shadow.dispose();
// ============================================================

import * as THREE from 'three';

/** ★ 剪影数据源：
 *   - { base }  FTX 帧 DataTexture 数据（每帧提取，内部去重）
 *   - { canvas} 现成剪影画布（多实例共享，如子弹共享一张） */
export type ShadowFrameSource =
  | { base: { width: number; height: number; data: Float32Array | Uint8Array } }
  | { canvas: HTMLCanvasElement };

/** 剪影像素（黑色 + alpha 裁形，可直接 putImageData） */
export interface SilhouettePixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** ★ 公共工具：从 FTX 帧 DataTexture 逐像素提取 alpha → 黑色剪影像素。
 *  全项目唯一实现。阈值 0.5 与 FTXQuad 的 alpha<0.5 discard 对齐
 *  → 影子形状 = 实际可见像素轮廓。
 *  ★ blockSample（2026-12-12，低分辨率档用）：目标宽远小于源宽时，**不能只取左上角**
 *    （会整体偏移 + 丢细边），改为按目标像素对应的源块取 **最大 alpha**：
 *    块内只要有一个像素不透明，剪影就保留 ⇒ 边缘（手指/武器/披风）不会缺失。
 *    默认 false = 原有的最近邻取样，近处像素结果与旧实现逐字节一致。 */
export function extractSilhouette(
  raw: Float32Array | Uint8Array,
  bw: number,
  bh: number,
  targetW = 20,
  blockSample = false,
): SilhouettePixels {
  const SW = targetW;
  const SH = Math.max(2, Math.round(SW * bh / bw)) || 2;
  const data = new Uint8ClampedArray(SW * SH * 4);
  // ★ 2026-12-11：base 已改为 RGBA8，alpha 是 0~255；Float32 路径仍是 0~1
  const aScale = raw instanceof Uint8Array ? 1 / 255 : 1;
  for (let sy = 0; sy < SH; sy++) {
    const y0 = Math.min(bh - 1, Math.floor((sy / SH) * bh));
    // 源块上边界（最近邻模式 = 只取 y0 一个像素）
    const y1 = blockSample
      ? Math.min(bh, Math.max(y0 + 1, Math.floor(((sy + 1) / SH) * bh)))
      : y0 + 1;
    for (let sx = 0; sx < SW; sx++) {
      const x0 = Math.min(bw - 1, Math.floor((sx / SW) * bw));
      const x1 = blockSample
        ? Math.min(bw, Math.max(x0 + 1, Math.floor(((sx + 1) / SW) * bw)))
        : x0 + 1;
      let a = 0;
      for (let ay = y0; ay < y1; ay++) {
        const row = ay * bw;
        for (let ax = x0; ax < x1; ax++) {
          const v = raw[(row + ax) * 4 + 3] * aScale;
          if (v > a) a = v;
        }
      }
      if (a > 1) a = 1; else if (a < 0) a = 0;
      const di = (sy * SW + sx) * 4;
      data[di]     = 0;                          // R=黑（影子色）
      data[di + 1] = 0;                          // G=黑
      data[di + 2] = 0;                          // B=黑
      data[di + 3] = a > 0.5 ? 255 : 0;          // A=剪影裁形
    }
  }
  return { data, width: SW, height: SH };
}

/** ★ 公共工具：提取 → 独立画布（供多实例共享一张剪影，如子弹池） */
export function makeSilhouetteCanvas(
  raw: Float32Array | Uint8Array,
  bw: number,
  bh: number,
  targetW = 16,
): HTMLCanvasElement {
  const px = extractSilhouette(raw, bw, bh, targetW);
  const c = document.createElement('canvas');
  c.width = px.width;
  c.height = px.height;
  c.getContext('2d')!.putImageData(new ImageData(px.data, px.width, px.height), 0, 0);
  return c;
}

/** ★ 共享半影渐变（alphaMap 绿通道，沿平面 V=影长方向：远端淡→近端浓）。
 *  模拟半影：影子拖得越长，末端越透明。全实例共享，永不 dispose。 */
let _penumbraRamp: THREE.CanvasTexture | null = null;

function ensurePenumbraRamp(): THREE.CanvasTexture {
  if (_penumbraRamp) return _penumbraRamp;
  const c = document.createElement('canvas');
  c.width = 2; c.height = 32;
  const g = c.getContext('2d')!;
  const img = g.createImageData(2, 32);
  for (let y = 0; y < 32; y++) {
    // 行 0（V=0，影子远端）→ 淡；行 31（V=1，脚跟）→ 浓
    const t = y / 31;
    const a = Math.round(90 + 165 * t * t); // 平方曲线：远端衰减更快
    for (let x = 0; x < 2; x++) {
      const i = (y * 2 + x) * 4;
      img.data[i] = 0;
      img.data[i + 1] = a;   // alphaMap 读 G 通道
      img.data[i + 2] = 0;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  _penumbraRamp = new THREE.CanvasTexture(c);
  return _penumbraRamp;
}

/** ★★ 共享剪影纹理缓存（2026-12-12）：键 = ① 帧原始像素数据（同一兵种、同一帧的
 *  所有实体拿到的是**同一个** DataTexture.image.data 数组）+ ② 提取宽度。
 *  为什么必须共享：影子剪影是**纯粹由帧像素推导的确定性结果**（与实体身份/血量/位置无关），
 *  原来每个实体各自建一块 canvas + 一张 CanvasTexture，同一兵种 100 只敌人就白拷 100 份
 *  ⇒ 每实例 +1 张纹理 + 每帧换帧时重复跑一次 extractSilhouette。
 *  所有权：纹理归本缓存常驻（永不 dispose）⇒ 任何实例销毁都不得释放它。 */
const _silTexCache = new WeakMap<
  Float32Array | Uint8Array,
  Map<number, THREE.CanvasTexture>
>();

function sharedSilhouetteTexture(
  raw: Float32Array | Uint8Array,
  bw: number,
  bh: number,
  targetW: number,
  blockSample: boolean,
): THREE.CanvasTexture {
  let byWidth = _silTexCache.get(raw);
  if (!byWidth) {
    byWidth = new Map<number, THREE.CanvasTexture>();
    _silTexCache.set(raw, byWidth);
  }
  const cached = byWidth.get(targetW);
  if (cached) return cached;

  const px = extractSilhouette(raw, bw, bh, targetW, blockSample);
  const c = document.createElement('canvas');
  c.width = px.width;
  c.height = px.height;
  c.getContext('2d')!.putImageData(new ImageData(px.data, px.width, px.height), 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  byWidth.set(targetW, tex);
  return tex;
}

// ============================================================
// ★★ 剪影分辨率分档（2026-12-12 用户提出："远处敌人极低的阴影采样不行吗"）
// ============================================================
// 影子在远处只是地面上一小片模糊暗面，20px 宽的剪影完全看不出细节 ⇒ 白花提取成本
// 与显存。按**距离**选档：近处保持原高精度（与改前逐字节一致），远处降到极低分辨率。
//   ★ 共享缓存键 = 「帧像素数组 × 宽度」⇒ 同一兵种同一帧的所有远处实例共用同一张
//     低分辨率纹理，不会退化成"每实例一份"。
/** 档位宽度（索引 = 档位号）：0 = 近处高精度（原值 20），1 = 远处极低（8） */
const SIL_TIER_W = [20, 8] as const;
/** 降档阈值（米）：水平距离 > 此值 → 用低分辨率档 */
const SIL_TIER_DOWN_M = 60;
/** 升档阈值（米）：水平距离 < 此值 → 回到高分辨率档。
 *  ★ 必须与降档阈值留滞回带（60 / 52 = 8m）：否则实体在阈值附近抖动时
 *    每帧跨档 ⇒ 每帧重建纹理（比一直用高精度更卡）。 */
const SIL_TIER_UP_M = 52;

/** ★ 共享画布纹理缓存（画布源 = 子弹池等"多实例共用一张画布"的路径；
 *  同一 canvas 只建一张 CanvasTexture，所有权归缓存）。 */
const _canvasTexCache = new WeakMap<HTMLCanvasElement, THREE.CanvasTexture>();
function sharedCanvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const hit = _canvasTexCache.get(canvas);
  if (hit) return hit;
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  _canvasTexCache.set(canvas, tex);
  return tex;
}

export class SilhouetteShadow {
  readonly mesh: THREE.Mesh;
  private mat: THREE.MeshBasicMaterial;
  private geo: THREE.PlaneGeometry;
  /** 单位深度网格的基础局部坐标（每帧仿射映射的输入，followAffine 重写 XZ/Y） */
  private baseXZ: Float32Array;
  private vertCount = 0;
  /** ★ 当前 alphaMap 纹理（**共享缓存里的对象**，本实例不拥有 ⇒ 不 dispose） */
  private alphaTex: THREE.CanvasTexture | null = null;
  /** ★ 去重标记：同一源对象不重复提取 */
  private lastSource: unknown = null;
  /** ★ 去重标记：同一份原始像素数据不重复提取（外层包装对象每帧新建，
   *  身份去重必须落在 data 引用上） */
  private lastRawData: Float32Array | Uint8Array | null = null;
  /** ★ 当前剪影档位（0 = 近处高精度 / 1 = 远处极低分辨率；带滞回，跨阈值才切） */
  private silTier = 0;
  /** ★ 已挂到材质上的纹理所用档位（≠ silTier ⇒ 需要换纹理） */
  private appliedTier = 0;
  private baseOpacity: number;

  constructor(
    scene: THREE.Scene,
    width: number,
    opacity = 0.38,
  ) {
    // 躺平网格：宽 w × 深 1（深度由仿射基的长度向量逐帧决定），分段用于贴地起伏。
    // ★ 性能：影子小、贴地只需少量采样点——2×4 段（15 顶点）比 6×10（77 顶点）
    //   少 5 倍 surfaceHeightAt 采样（每个实体每帧的大头，见 EntityBase.syncShadow）
    // ★ 深度平移到 [0,1]：局部 Z=0 是"脚跟"（锚点），Z=1 是影子末端——
    //   影子从脚下向太阳反方向长出，而不是以角色为中心对称展开
    this.geo = new THREE.PlaneGeometry(width, 1, 2, 4);
    this.geo.rotateX(-Math.PI / 2);
    this.geo.translate(0, 0, 0.5);

    this.mat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
      // ★ 半影：alphaMap 沿影长方向的渐变（远端淡）
      alphaMap: ensurePenumbraRamp(),
    });

    this.baseOpacity = opacity;
    const pos = this.geo.attributes.position as THREE.BufferAttribute;
    this.vertCount = pos.count;
    this.baseXZ = new Float32Array(this.vertCount * 2);
    for (let i = 0; i < this.vertCount; i++) {
      this.baseXZ[i * 2] = pos.getX(i);
      this.baseXZ[i * 2 + 1] = pos.getZ(i);
    }

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /**
   * ★ 设置剪影源（帧纹理数据或现成画布）。
   * 同一源对象自动跳过（动画帧未变 / 共享画布重复喂入均零开销）。
   * @param distance 实体到相机的水平距离（米，调用方已有则直接给；缺省 0 = 近处高精度）。
   *   档位切换只在**跨阈值**时发生，切换成本计入实体 present 的 shadow 计时。
   */
  setSource(src: ShadowFrameSource | null, distance = 0): void {
    if (!src) return;
    const tier = this.pickTier(distance);
    const tierChanged = tier !== this.appliedTier;
    if (!tierChanged && src === this.lastSource) return;
    this.lastSource = src;
    if ('canvas' in src) {
      this.lastRawData = null; // 切换到画布源：清空帧数据去重标记
      this.appliedTier = tier; // 画布源本身已是共享画布，档位不参与（保持状态一致）
      if (this.alphaTex && this.alphaTex.image === src.canvas) return;
      // ★ 画布源本身已是"多实例共享画布"（子弹池等）→ 直接引用其纹理，
      //   不再每实例 build 一张（同一 canvas 复用同一个 CanvasTexture 对象）
      this.setAlphaTexture(sharedCanvasTexture(src.canvas));
      return;
    }
    const b = src.base;
    if (!b?.data) return;
    if (!tierChanged && b.data === this.lastRawData) return;
    this.lastRawData = b.data;
    this.appliedTier = tier;
    const w = SIL_TIER_W[tier];
    // ★ 共享剪影纹理：同兵种同帧同档的所有实体引用同一张（不再逐实例建 canvas/纹理）
    this.setAlphaTexture(
      sharedSilhouetteTexture(b.data, b.width, b.height, w, w < SIL_TIER_W[0]),
    );
  }

  /** 距离 → 档位（带滞回：>60m 降档、<52m 升档；8m 滞回带内不切换） */
  private pickTier(distance: number): number {
    if (this.silTier === 0) {
      if (distance > SIL_TIER_DOWN_M) this.silTier = 1;
    } else if (distance < SIL_TIER_UP_M) {
      this.silTier = 0;
    }
    return this.silTier;
  }

  /** 挂 alphaMap（纹理来自共享缓存 ⇒ 永不 dispose；首次挂载才需要重编程序） */
  private setAlphaTexture(tex: THREE.CanvasTexture): void {
    if (this.alphaTex === tex) return;
    const firstBind = this.alphaTex === null;
    this.alphaTex = tex;
    this.mat.map = tex;
    // 首次出现 map ⇒ USE_MAP 定义变化（必须重编程序）；换档只是换纹理对象，
    // 程序不变。纹理本身的首次上传由 CanvasTexture 构造时的 needsUpdate 负责，
    // 已上传过的共享纹理再置 needsUpdate 会每次切档都重传 canvas（反而更卡）。
    if (firstBind) this.mat.needsUpdate = true;
  }

  /**
   * ★ 每帧同步：锚点 (x,z) + 地面仿射基 → 逐顶点重写位置并贴地爬坡。
   *   (rx,rz) 宽向量：局部 X 方向映射到世界（贴片右向量投影）
   *   (sx,sz) 长向量：局部 Z 方向映射到世界（太阳投影方向），len=影长
   * 采样点与顶点用同一公式 → 任意剪切/旋转下影子仍严格贴合地形。
   */
  followAffine(
    x: number,
    z: number,
    rx: number, rz: number,
    sx: number, sz: number, len: number,
    sampler: (wx: number, wz: number) => number,
  ): void {
    const pos = this.geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < this.vertCount; i++) {
      const bx = this.baseXZ[i * 2];
      const bz = this.baseXZ[i * 2 + 1];
      const wx = x + bx * rx + bz * sx * len;
      const wz = z + bx * rz + bz * sz * len;
      pos.setX(i, bx * rx + bz * sx * len);
      pos.setZ(i, bx * rz + bz * sz * len);
      pos.setY(i, sampler(wx, wz) + 0.04);
    }
    pos.needsUpdate = true;
    this.mesh.position.set(x, 0, z);
    this.mesh.rotation.set(0, 0, 0);
  }

  /** LOD 渐隐 × 日照浓度（只调透明度；可见性由 EntityBase 统一控制）。
   *  dayMul：白昼因子调制（夜晚影子自然淡出）。 */
  setLodOpacity(lod: number, dayMul = 1): void {
    const lodMul = lod >= 3 ? 0 : lod === 2 ? 0.45 : 1;
    this.mat.opacity = this.baseOpacity * lodMul * dayMul;
  }

  dispose(): void {
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose(); // alphaMap / map 均为共享静态资源，不在此释放
    // ★ 纹理所有权在共享缓存（同兵种同帧共用一张）⇒ 只解引用，绝不 dispose
    this.alphaTex = null;
    this.lastSource = null;
    this.lastRawData = null;
    this.silTier = 0;
    this.appliedTier = 0;
  }
}
