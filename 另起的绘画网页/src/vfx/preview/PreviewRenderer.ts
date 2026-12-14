// ============================================================
// vfx/preview/PreviewRenderer —— 预设特效的 GPU 预览（uber-shader）
// ============================================================
// 对应文档 §25.3 / §25.6 / §27.7：
//   · 一套 shader 源码，`uNodeType` 分支覆盖 ring/ribbon/smoke/spark/decal；
//   · 纹理通道只有三个分支：none（纯几何）/ rgba（1 采样）/ ftx（base+residual，2 采样）；
//   · FTX 合成走 runtime/ftxGlsl.ts 的同一段 GLSL ⇒ 预览所见 = 游戏所得。
//
// 与旧 Canvas2D 预览（previewDraw.ts）的区别：
//   1. 真的用 FTX 双通道解算（旧版只把解码后的 RGBA 当图案贴上去，颜色根本不是 FTX 的解算结果）；
//   2. 环/灼烧是片元 SDF + 噪声，不再是放大位图 ⇒ 放大不糊、边缘不脏；
//   3. 粒子（烟/火花）走 instanced + 顶点着色器算轨迹，CPU 每帧只写 6~8 个 uniform。
//
// 空间约定：正交相机，屏幕高度 = 2 单位（y ∈ [-1,1]），x 按宽高比扩展。
//   与旧预览的换算：旧版 `base = min(W,H)` 像素 → 单位 = 像素 * 2 / base。
//
// ★ 迁移契约（这套要整体进游戏，所以边界必须干净）：
//   本文件 + runtime/ftxGlsl.ts = 可直接拷进游戏的部分；
//   texturePool.ts = 编辑器侧适配器，迁入时删掉，换成游戏 `FxAssetCache` 产出的
//   `FtxFrame`（base/residual 皆 bbox 尺寸、RGBA8、Nearest）。除此之外不改一行。
//   因此这里**不出现任何编辑器概念**（FrameData / bbox / 图层），只认 FtxTextures。
// ============================================================

import * as THREE from 'three';
import { FTX_COMPOSITE_GLSL } from '../runtime/ftxGlsl';
import type { TexMode } from '../model';
import type { PresetId } from '../presets';
import type { FtxTextures } from '../texturePool';

/** 预设 → shader 分支编号（顺序与 shader 里的 if 链一致） */
export const NODE_TYPE: Record<PresetId, number> = {
  ring: 0, ribbon: 1, smoke: 2, spark: 3, decal: 4,
};

/** 纹理绑定：由调用方（面板）解析好后传进来 */
export interface PreviewTexture {
  mode: TexMode;
  tex: FtxTextures | null;
  tile: number;
  gain: number;
  /** 流体云密度图（alpha = 密度；形状调制与 cloud 模式共用。prev + blend 复刻游戏的 crossfade） */
  cloud?: {
    tex: THREE.Texture | null;
    prevTex?: THREE.Texture | null;
    blend?: number;
    scale: number;
  } | null;
}

const SMOKE_COUNT = 40;
const SPARK_COUNT = 64;
const RIBBON_SEGS = 44;

const VERTEX_SHADER = /* glsl */ `
  attribute vec4 aSeed;          // 实例种子（x: 归一序号, yzw: 随机）

  uniform int uNodeType;
  uniform float uTime;
  uniform float uLife;
  uniform vec2 uCenter;
  uniform float uRise;
  uniform float uSpread;
  uniform float uSwirl;
  uniform float uDensity;
  uniform float uDissipation;
  uniform float uSpeed;
  uniform float uSpreadAngle;
  uniform float uGravity;
  uniform float uDrag;
  uniform float uStreak;
  uniform float uQuadSize;

  varying vec2 vUv;
  varying vec2 vLocal;
  varying float vAlpha;
  varying float vAge;

  const float TAU = 6.28318530718;

  void main() {
    vUv = uv;
    vLocal = position.xy;
    vAlpha = 1.0;
    vAge = 0.0;
    vec3 pos = position;

    if (uNodeType == 2) {
      // ---- 烟雾：逐实例烟团（位置/尺寸/旋转/寿命全部由种子 + 时间决定）----
      float age = fract(uTime / uLife + aSeed.x);
      vAge = age;
      float drift = (aSeed.y - 0.5) * uSpread * 0.48 * age;
      float sway = sin(age * TAU + aSeed.x * TAU) * uSwirl * 0.11 * age;
      vec2 c = uCenter + vec2(drift + sway, age * uRise * 0.92 - pow(age, 1.4) * 0.06);
      float r = (0.09 + age * 0.44) * uSpread * (0.55 + aSeed.z * 0.85);
      float rot = aSeed.x * TAU + age * (aSeed.w - 0.5) * 1.6;
      float cs = cos(rot), sn = sin(rot);
      vec2 q = position.xy * (2.0 * r);
      pos.xy = c + vec2(q.x * cs - q.y * sn, q.x * sn + q.y * cs);
      vAlpha = uDensity * pow(1.0 - age, 1.3 + uDissipation * 1.9) * (0.45 + 0.55 * aSeed.w);
    } else if (uNodeType == 3) {
      // ---- 火花：抛物线 + 拖尾（把单位 quad 拉成 p0→p1 的线段）----
      float age = fract(uTime / uLife + aSeed.x);
      vAge = age;
      float ang = aSeed.y * TAU * (uSpreadAngle / 360.0) + aSeed.z * 1.1;
      float v0 = uSpeed * 0.2 * (0.35 + aSeed.w * 0.95);
      float k = 0.9 + uDrag * 5.5;
      float travel = (1.0 - exp(-k * age)) / k;
      float pAge = max(0.0, age - 0.07 - uStreak * 0.25);
      float pTravel = (1.0 - exp(-k * pAge)) / k;
      vec2 dir0 = vec2(cos(ang), sin(ang));
      vec2 p1 = uCenter + dir0 * v0 * travel * uLife
        + vec2(0.0, -0.5 * uGravity * age * age * 0.12);
      vec2 p0 = uCenter + dir0 * v0 * pTravel * uLife
        + vec2(0.0, -0.5 * uGravity * pAge * pAge * 0.12);
      vec2 d = p1 - p0;
      float len = max(length(d), 1e-4);
      vec2 dir = d / len;
      vec2 nrm = vec2(-dir.y, dir.x);
      float halfW = (0.016 + 0.022 * (1.0 - age)) * uQuadSize;
      float along = 0.5 + position.x;      // 0 → 尾, 1 → 头
      float across = 0.5 + position.y;     // 0 → 一侧, 1 → 另一侧
      vUv = vec2(along, across);
      pos.xy = p0 + dir * along * len + nrm * (across - 0.5) * 2.0 * halfW;
      vAlpha = clamp(pow(1.0 - age, 1.05) * 1.2, 0.0, 1.0);
    }

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform int uNodeType;
  uniform int uTexMode;           // 0 none / 1 rgba / 2 ftx
  uniform sampler2D uColorTex;
  uniform sampler2D uBaseTex;
  uniform sampler2D uResidualTex;
  uniform sampler2D uCloudTex;    // 流体云密度（当前帧，alpha = 密度）
  uniform sampler2D uCloudPrevTex;// 流体云密度（上一结算帧，crossfade 起点）
  uniform sampler2D uNoiseTex;    // ★ 噪声唯一来源（同一张云密度图）
  uniform float uShowNoise;       // ★ 1 = 直接显示流体云本身（调试视图）
  uniform float uCloudScale;
  uniform float uCloudBlend;      // prev → cur 过渡进度（游戏 CloudSolver.getBlend）
  uniform vec4 uBbox;             // 全帧像素矩形 x,y,w,h
  uniform vec2 uFrameSize;        // 全帧像素尺寸
  uniform float uTile;
  uniform vec2 uUvScroll;
  uniform float uHueShift;
  uniform float uResidualGain;
  uniform float uTexGain;

  uniform float uAlpha;
  uniform float uHue;
  uniform float uSoftness;
  uniform float uInnerFade;
  uniform float uSegments;
  uniform float uTime;
  uniform float uAge;
  uniform float uLight;

  varying vec2 vUv;
  varying vec2 vLocal;
  varying float vAlpha;
  varying float vAge;

  const float TAU = 6.28318530718;

  ${FTX_COMPOSITE_GLSL}

  // ★ 噪声唯一来源：天上的云（uNoiseTex / uCloudPrevTex）。
  //   采样方式与游戏穹顶一致：UV 直接映射（不额外滚动），
  //   两次 2 步/秒的结算之间用 uCloudBlend 在 prev↔cur 间插值消除跳变。
  float cloudNoise(vec2 uv) {
    vec2 p = fract(uv);
    float cur = texture2D(uNoiseTex, p).a;
    float prv = texture2D(uCloudPrevTex, p).a;
    return mix(prv, cur, uCloudBlend);
  }

  /** 纹理通道：UV 平铺 + 动画 + 三分支（none / rgba / ftx） */
  vec4 sampleTex(vec2 uv) {
    vec2 cuv = fract(vec2(uv.x * uTile, uv.y * uTile) + uUvScroll);
    float v = 1.0 - cuv.y;                    // 纹理 row0 = 顶部
    if (uTexMode == 1) {
      vec4 c = texture2D(uColorTex, vec2(cuv.x, v));
      return vec4(c.rgb, c.a * uTexGain);
    }
    if (uTexMode == 2) {
      vec2 buv = (vec2(cuv.x, v) * uFrameSize - uBbox.xy) / uBbox.zw;
      if (buv.x < 0.0 || buv.x > 1.0 || buv.y < 0.0 || buv.y > 1.0) return vec4(0.0);
      vec4 b = texture2D(uBaseTex, buv);
      // ★ 残差与 base 同尺寸、同布局（游戏里两张都是 bbox 尺寸）⇒ 同一个 UV
      vec3 res = texture2D(uResidualTex, buv).rgb;
      res = clamp(0.5 + (res - 0.5) * uResidualGain, 0.0, 1.0);
      vec3 rgb = ftxCompositeRgb(vec4(fract(b.r + uHueShift), b.g, b.b, b.a), res, 0.5, 0.5);
      return vec4(rgb, b.a * uTexGain);
    }
    if (uTexMode == 3) {
      // 流体云：一次采样，密度来自 alpha；同样走 prev→cur 过渡
      vec2 cuv2 = fract(cuv * uCloudScale);
      float d = mix(texture2D(uCloudPrevTex, cuv2).a, texture2D(uCloudTex, cuv2).a, uCloudBlend);
      return vec4(vec3(d), d * uTexGain);
    }
    return vec4(1.0);
  }

  void main() {
    vec3 col = vec3(0.0);
    float a = 0.0;
    bool useTex = uTexMode > 0;

    if (uNodeType == 0) {
      // ---- 冲击环：SDF 环体 + 锐利环线 + 放射拉丝 + 极坐标纹理 ----
      float r = length(vLocal);
      float ang = atan(vLocal.y, vLocal.x);
      float center = 0.74;
      float hw = 0.045 + uSoftness * 0.14;
      float body = exp(-pow((r - center) / (hw * 0.6), 2.0));
      float rim = exp(-pow((r - center) / (hw * 0.16), 2.0));
      float glow = exp(-pow((r - center) / (hw * 3.6), 2.0)) * 0.5;
      // 分段缺口：默认几乎不可见，只有 segments 很小时才看得出来
      float seg = max(4.0, uSegments);
      float s01 = fract((ang / TAU + 0.5) * seg);
      float gap = 0.015 + 0.05 * (1.0 - clamp(seg / 96.0, 0.0, 1.0));
      float dash = smoothstep(0.0, gap, s01) * smoothstep(0.0, gap, 1.0 - s01);
      dash = mix(1.0, dash, 0.45);
      // 放射拉丝（速度线）：环外侧的角向噪声
      float streak = pow(cloudNoise(vec2(ang * 2.6, (r - center) * 1.6)), 3.0)
        * smoothstep(center + hw, center + hw * 5.0, r) * 0.7;
      vec2 puv = vec2(ang / TAU + 0.5, clamp((r - center) / (hw * 4.0) + 0.5, 0.0, 1.0));
      vec4 t = sampleTex(puv);
      float detail = useTex ? (0.35 + 1.7 * dot(t.rgb, vec3(0.3333)) * t.a) : 1.0;
      vec3 tint = ftxHsl2rgb(fract(uHue), 0.9, 0.72);
      col = tint * (body * 0.9 + glow) * detail * dash;
      col += vec3(1.0, 0.95, 0.86) * rim * 0.9 * dash;
      col += tint * streak * dash;
      a = clamp(body + rim + glow * 0.6, 0.0, 1.0) * dash;
      a *= 1.0 - uInnerFade * smoothstep(center, 0.0, r) * 0.9;
      if (uAge < 0.24) {
        float k = 1.0 - uAge / 0.24;
        col += tint * exp(-r * r * 5.0) * k * 1.8;
        a += k * k * 0.5;
      }
    } else if (uNodeType == 1) {
      // ---- 条带：沿长度采样 + 核心亮线 ----
      float edge = smoothstep(0.0, 0.42, vUv.y) * smoothstep(1.0, 0.58, vUv.y);
      float head = smoothstep(0.0, 0.14, vUv.x);
      vec4 t = sampleTex(vec2(vUv.x, vUv.y));
      vec3 tint = ftxHsl2rgb(fract(uHue), 0.9, 0.66);
      // 云模式只借密度做调制，颜色仍走 tint（云是噪声，不是贴图）
      vec3 rgb = (uTexMode == 1 || uTexMode == 2) ? t.rgb : tint;
      float tA = useTex ? clamp(0.35 + t.a, 0.0, 1.0) : 1.0;
      col = rgb * (0.5 + 0.5 * edge) * head;
      col += vec3(1.0) * smoothstep(0.5, 0.0, abs(vUv.y - 0.5) * 2.6) * 0.55 * head;
      a = edge * head * tA;
    } else if (uNodeType == 2) {
      // ---- 烟：★ 只用一次云采样（多块采样会在同一团里拼出接缝）----
      float radial = 1.0 - smoothstep(0.30, 0.5, length(vUv - 0.5));
      float n1 = cloudNoise(vUv * 0.22 + 0.37);
      // 细节从同一次采样里派生（平方 = 高频对比），不再采第二块云
      float dens = clamp(n1 * (0.62 + 0.95 * n1 * n1) * 2.15, 0.0, 1.0);
      float mask = smoothstep(0.06, 0.5, dens);
      vec4 t = sampleTex(vUv * 0.86 + 0.07);
      vec3 tint = ftxHsl2rgb(fract(uHue), 0.3, mix(0.24, 0.6, uLight));
      vec3 rgb = (uTexMode == 1 || uTexMode == 2) ? mix(tint, t.rgb * 1.25, 0.85) : tint;
      a = vAlpha * (mask * 0.9 + dens * 0.1) * radial * 1.6;
      col = rgb * (0.55 + 0.6 * dens);
    } else if (uNodeType == 3) {
      // ---- 火花：拖尾剖面 + 头部辉光 ----
      float across = abs(vUv.y - 0.5) * 2.0;
      float core = exp(-across * across * 3.2);
      float tail = smoothstep(0.0, 0.45, vUv.x);
      vec4 t = sampleTex(vUv);
      vec3 tint = ftxHsl2rgb(fract(uHue + 0.03), 0.95, mix(0.62, 0.92, vUv.x));
      vec3 rgb = (uTexMode == 1 || uTexMode == 2) ? mix(tint, t.rgb, 0.8) : tint;
      float head = smoothstep(0.62, 1.0, vUv.x);
      col = rgb * core * tail * 2.4;
      col += vec3(1.0) * head * head * (1.0 - across) * 1.4;
      a = max(core * tail, head * (1.0 - across)) * vAlpha;
    } else {
      // ---- 地面灼烧：噪声咬边 + 焦芯 + 热环 ----
      float d = length(vLocal);
      float n = cloudNoise(vLocal * 0.45 + 0.37);
      float burn = 1.0 - smoothstep(0.35, 0.95 + (n - 0.5) * 0.25, d);
      float rim = exp(-pow((d - 0.72 - (n - 0.5) * 0.12) / 0.1, 2.0)) * (0.35 + 0.65 * n);
      vec4 t = sampleTex(vUv * 0.9 + 0.05);
      vec3 charCol = ftxHsl2rgb(fract(uHue), 0.42, 0.09);
      vec3 hotCol = ftxHsl2rgb(fract(uHue), 0.95, 0.56);
      vec3 rgb = uTexMode == 2 ? mix(charCol, t.rgb, 0.85) : charCol;
      col = mix(rgb, hotCol, clamp(rim * 0.9, 0.0, 1.0));
      a = burn * (0.45 + 0.55 * n) * (useTex ? clamp(0.3 + 0.7 * t.a, 0.0, 1.0) : 1.0);
      a = clamp(a + rim * 0.3, 0.0, 1.0);
    }

    // ★ 查看分形杂色本身：直接输出云密度（先于 discard，否则会被特效的透明区裁掉）
    if (uShowNoise > 0.5) {
      gl_FragColor = vec4(vec3(cloudNoise(vUv)), 1.0);
      return;
    }

    if (a <= 0.002) discard;
    gl_FragColor = vec4(col, a * uAlpha);
  }
`;

const BASE_UNIFORMS = () => ({
  uNodeType: { value: 0 },
  uTime: { value: 0 },
  uLife: { value: 1 },
  uCenter: { value: new THREE.Vector2(0, 0) },
  uRise: { value: 0.8 },
  uSpread: { value: 1 },
  uSwirl: { value: 0.35 },
  uDensity: { value: 0.7 },
  uDissipation: { value: 0.6 },
  uSpeed: { value: 6 },
  uSpreadAngle: { value: 300 },
  uGravity: { value: 9 },
  uDrag: { value: 0.1 },
  uStreak: { value: 0.06 },
  uQuadSize: { value: 1 },
  uAlpha: { value: 1 },
  uHue: { value: 0.06 },
  uSoftness: { value: 0.5 },
  uInnerFade: { value: 0.6 },
  uSegments: { value: 48 },
  uAge: { value: 0 },
  uLight: { value: 1 },
  uTexMode: { value: 0 },
  uColorTex: { value: null as THREE.Texture | null },
  uBaseTex: { value: null as THREE.Texture | null },
  uResidualTex: { value: null as THREE.Texture | null },
  uCloudTex: { value: null as THREE.Texture | null },
  uCloudPrevTex: { value: null as THREE.Texture | null },
  uNoiseTex: { value: null as THREE.Texture | null },
  uShowNoise: { value: 0 },
  uCloudScale: { value: 1 },
  uCloudBlend: { value: 1 },
  uBbox: { value: new THREE.Vector4(0, 0, 1, 1) },
  uFrameSize: { value: new THREE.Vector2(1, 1) },
  uTile: { value: 1 },
  uUvScroll: { value: new THREE.Vector2(0, 0) },
  uHueShift: { value: 0 },
  uResidualGain: { value: 1 },
  uTexGain: { value: 1 },
});

type Uniforms = ReturnType<typeof BASE_UNIFORMS>;

function hash01(i: number, salt: number): number {
  let x = Math.imul(i + 1, 374761393) + Math.imul(salt + 1, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/** ★ 全局调试开关：让所有预览直接显示分形杂色本身（由预设面板控制） */
let showNoiseGlobal = false;
export function setShowNoiseGlobal(on: boolean): void {
  showNoiseGlobal = on;
}

export class PreviewRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);

  private materials: THREE.ShaderMaterial[] = [];
  /** ★ 调试视图：直接输出分形杂色本身（让用户看清噪声长什么样） */
  private showNoise = false;
  private ribbonMaterial!: THREE.ShaderMaterial;
  private ribbonCoreMaterial!: THREE.ShaderMaterial;
  private ringMaterial!: THREE.ShaderMaterial;
  private smokeDarkMaterial!: THREE.ShaderMaterial;
  private smokeLightMaterial!: THREE.ShaderMaterial;
  private sparkMaterial!: THREE.ShaderMaterial;
  private decalMaterial!: THREE.ShaderMaterial;

  private ringMesh!: THREE.Mesh;
  private ribbonMesh!: THREE.Mesh;
  private ribbonCoreMesh!: THREE.Mesh;
  private smokeDarkMesh!: THREE.InstancedMesh;
  private smokeLightMesh!: THREE.InstancedMesh;
  private sparkMesh!: THREE.InstancedMesh;
  private decalMesh!: THREE.Mesh;

  private ribbonPositions = new Float32Array((RIBBON_SEGS + 1) * 2 * 3);
  private disposables: { dispose(): void }[] = [];
  private activeKind: PresetId | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
    });
    this.renderer.setClearColor(0x000000, 0);
    this.scene.add(this.camera);
    this.buildRing();
    this.buildRibbon();
    this.buildSmoke();
    this.buildSpark();
    this.buildDecal();
    this.setVisibleKind(null);
  }

  // ---------------- 构建 ----------------

  private makeMaterial(nodeType: number, blend: THREE.Blending, opts: { light?: number } = {}) {
    const uniforms = BASE_UNIFORMS();
    uniforms.uNodeType.value = nodeType;
    uniforms.uLight.value = opts.light ?? 1;
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: blend,
      side: THREE.DoubleSide,
    });
    this.materials.push(mat);
    return mat;
  }

  private buildRing() {
    const geo = new THREE.PlaneGeometry(2, 2);
    this.ringMaterial = this.makeMaterial(NODE_TYPE.ring, THREE.AdditiveBlending);
    this.ringMesh = new THREE.Mesh(geo, this.ringMaterial);
    this.ringMesh.frustumCulled = false;
    this.ringMesh.visible = false;
    this.scene.add(this.ringMesh);
    this.disposables.push(geo);
  }

  private buildRibbon() {
    const geo = new THREE.BufferGeometry();
    const uv = new Float32Array((RIBBON_SEGS + 1) * 2 * 2);
    const index: number[] = [];
    for (let i = 0; i <= RIBBON_SEGS; i++) {
      const u = i / RIBBON_SEGS;
      uv[i * 4] = u; uv[i * 4 + 1] = 0;
      uv[i * 4 + 2] = u; uv[i * 4 + 3] = 1;
      if (i < RIBBON_SEGS) {
        const a = i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(this.ribbonPositions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);

    this.ribbonMaterial = this.makeMaterial(NODE_TYPE.ribbon, THREE.NormalBlending);
    this.ribbonCoreMaterial = this.makeMaterial(NODE_TYPE.ribbon, THREE.AdditiveBlending);
    this.ribbonMesh = new THREE.Mesh(geo, this.ribbonMaterial);
    this.ribbonCoreMesh = new THREE.Mesh(geo, this.ribbonCoreMaterial);
    this.ribbonMesh.frustumCulled = false;
    this.ribbonCoreMesh.frustumCulled = false;
    this.ribbonMesh.visible = false;
    this.ribbonCoreMesh.visible = false;
    this.scene.add(this.ribbonMesh, this.ribbonCoreMesh);
    this.disposables.push(geo);
  }

  private buildSmoke() {
    const geo = new THREE.PlaneGeometry(1, 1);
    const seeds = new Float32Array(SMOKE_COUNT * 4);
    for (let i = 0; i < SMOKE_COUNT; i++) {
      seeds[i * 4] = i / SMOKE_COUNT;
      seeds[i * 4 + 1] = hash01(i, 3);
      seeds[i * 4 + 2] = hash01(i, 11);
      seeds[i * 4 + 3] = hash01(i, 19);
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));

    this.smokeDarkMaterial = this.makeMaterial(NODE_TYPE.smoke, THREE.NormalBlending, { light: 0 });
    this.smokeLightMaterial = this.makeMaterial(NODE_TYPE.smoke, THREE.AdditiveBlending, { light: 1 });
    this.smokeDarkMesh = new THREE.InstancedMesh(geo, this.smokeDarkMaterial, SMOKE_COUNT);
    this.smokeLightMesh = new THREE.InstancedMesh(geo, this.smokeLightMaterial, SMOKE_COUNT);
    for (const m of [this.smokeDarkMesh, this.smokeLightMesh]) {
      m.frustumCulled = false;
      m.visible = false;
      m.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      this.scene.add(m);
    }
    this.disposables.push(geo);
  }

  private buildSpark() {
    const geo = new THREE.PlaneGeometry(1, 1);
    const seeds = new Float32Array(SPARK_COUNT * 4);
    for (let i = 0; i < SPARK_COUNT; i++) {
      seeds[i * 4] = i / SPARK_COUNT;
      seeds[i * 4 + 1] = hash01(i, 2);
      seeds[i * 4 + 2] = hash01(i, 17);
      seeds[i * 4 + 3] = hash01(i, 23);
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));

    this.sparkMaterial = this.makeMaterial(NODE_TYPE.spark, THREE.AdditiveBlending);
    this.sparkMesh = new THREE.InstancedMesh(geo, this.sparkMaterial, SPARK_COUNT);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.visible = false;
    this.sparkMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    this.scene.add(this.sparkMesh);
    this.disposables.push(geo);
  }

  private buildDecal() {
    const geo = new THREE.PlaneGeometry(2, 2);
    this.decalMaterial = this.makeMaterial(NODE_TYPE.decal, THREE.NormalBlending);
    this.decalMesh = new THREE.Mesh(geo, this.decalMaterial);
    this.decalMesh.frustumCulled = false;
    this.decalMesh.visible = false;
    this.decalMesh.position.y = -0.28;
    this.scene.add(this.decalMesh);
    this.disposables.push(geo);
  }

  // ---------------- 尺寸 / 显隐 ----------------

  setSize(cssWidth: number, cssHeight: number): void {
    const w = Math.max(1, Math.floor(cssWidth));
    const h = Math.max(1, Math.floor(cssHeight));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.left = -aspect;
    this.camera.right = aspect;
    this.camera.top = 1;
    this.camera.bottom = -1;
    this.camera.updateProjectionMatrix();
  }

  private setVisibleKind(kind: PresetId | null) {
    const ring = kind === 'ring';
    const ribbon = kind === 'ribbon';
    const smoke = kind === 'smoke';
    const spark = kind === 'spark';
    const decal = kind === 'decal';
    this.ringMesh.visible = ring;
    this.ribbonMesh.visible = ribbon;
    this.ribbonCoreMesh.visible = ribbon;
    this.smokeDarkMesh.visible = smoke;
    this.smokeLightMesh.visible = smoke;
    this.sparkMesh.visible = spark;
    this.decalMesh.visible = decal;
    this.activeKind = kind;
  }

  /** 把纹理槽同步到全部材质（每帧调用，成本 = 十几个 uniform 赋值） */
  private syncTexture(tex: PreviewTexture | null) {
    const slot = tex?.tex ?? null;
    const frame = slot?.frame ?? null;
    const cloud = tex?.cloud ?? null;
    const mode = tex?.mode === 'ftx' && frame
      ? 2
      : tex?.mode === 'cloud' && cloud
        ? 3
        : (tex?.mode !== 'none' && slot?.color ? 1 : 0);
    for (const m of this.materials) {
      const u = m.uniforms as Uniforms;
      u.uTexMode.value = mode;
      u.uTile.value = tex?.tile ?? 1;
      u.uTexGain.value = tex?.gain ?? 1;
      u.uColorTex.value = slot?.color ?? null;
      u.uBaseTex.value = frame?.base ?? null;
      u.uResidualTex.value = frame?.residual ?? null;
      u.uCloudTex.value = cloud?.tex ?? null;
      u.uCloudPrevTex.value = cloud?.prevTex ?? cloud?.tex ?? null;
      // ★ 形状调制的唯一噪声源：即使纹理模式不是 cloud，也把云挂在这里
      u.uNoiseTex.value = cloud?.tex ?? null;
      u.uCloudScale.value = cloud?.scale ?? 1;
      u.uCloudBlend.value = cloud?.blend ?? 1;
      u.uShowNoise.value = (this.showNoise || showNoiseGlobal) ? 1 : 0;
      if (frame) {
        // ★ 与游戏同口径：base 与 residual 都是 bbox 尺寸 ⇒ 帧内 UV 直接采样（映射为恒等）。
        //   将来接图集时这里换成 cell 矩形（uBbox = cell 原点 + 尺寸，uFrameSize = 整张卷尺寸），
        //   shader 不用改。
        u.uBbox.value.set(0, 0, frame.width, frame.height);
        u.uFrameSize.value.set(frame.width, frame.height);
      }
    }
  }

  // ---------------- 每帧驱动 ----------------

  render(id: PresetId, params: Record<string, number>, time: number, tex: PreviewTexture | null): void {
    if (id !== this.activeKind) this.setVisibleKind(id);
    this.syncTexture(tex);

    if (id === 'ring') this.updateRing(params, time);
    else if (id === 'ribbon') this.updateRibbon(params, time);
    else if (id === 'smoke') this.updateSmoke(params, time);
    else if (id === 'spark') this.updateSpark(params, time);
    else this.updateDecal(params, time);

    this.renderer.render(this.scene, this.camera);
  }

  private updateRing(p: Record<string, number>, time: number) {
    const u = this.ringMaterial.uniforms as Uniforms;
    const dur = Math.max(0.05, p.duration ?? 0.45);
    const prog = (time % dur) / dur;
    const e = 1 - Math.pow(1 - prog, 2.7);
    const rad = ((p.startSize ?? 0.15) + ((p.endSize ?? 1.6) - (p.startSize ?? 0.15)) * e) * 0.72;
    const s = Math.max(0.001, rad / 0.74);
    this.ringMesh.scale.set(s, s, 1);
    u.uAge.value = prog;
    u.uSoftness.value = p.softness ?? 0.5;
    u.uSegments.value = p.segments ?? 48;
    u.uInnerFade.value = p.innerFade ?? 0.6;
    u.uHue.value = p.hue ?? 0.06;
    u.uAlpha.value = (p.alpha ?? 1) * (1 - Math.pow(prog, 1.7) * 0.78);
    u.uTime.value = time;
  }

  private updateRibbon(p: Record<string, number>, time: number) {
    const u = this.ribbonMaterial.uniforms as Uniforms;
    const uc = this.ribbonCoreMaterial.uniforms as Uniforms;
    const L = (p.length ?? 1.6) * 1.24;
    const bend = ((p.bend ?? 0.5) - 0.5) * 1.1;
    const x0 = -L / 2, x1 = L / 2;
    const y0 = -0.2, y1 = 0.2;
    const N = RIBBON_SEGS;
    const widthAt = (uu: number) => {
      const tail = Math.min(1, Math.max(0, uu / 0.14));
      return Math.max(0.004, (p.width ?? 0.18) * 0.34 * (1 - (p.taper ?? 0.7) * uu) * tail);
    };
    const pos = this.ribbonPositions;
    for (let i = 0; i <= N; i++) {
      const uu = i / N;
      const m = 1 - uu;
      const bx = m * m * x0 + 2 * m * uu * 0 + uu * uu * x1;
      const by = m * m * y0 + 2 * m * uu * bend + uu * uu * y1;
      const wob = Math.sin(uu * 7.5 - time * 3.1) * 0.036 * (0.25 + uu * 0.75)
        + Math.sin(uu * 3.2 + time * 1.6) * 0.022;
      const w = widthAt(uu);
      const o = i * 6;
      pos[o] = bx; pos[o + 1] = by + wob - w; pos[o + 2] = 0;
      pos[o + 3] = bx; pos[o + 4] = by + wob + w; pos[o + 5] = 0;
    }
    const geom = this.ribbonMesh.geometry;
    (geom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    geom.computeBoundingSphere();

    for (const uu of [u, uc]) {
      uu.uTime.value = time;
      uu.uHue.value = p.hue ?? 0.55;
      uu.uAlpha.value = p.alpha ?? 0.9;
      uu.uUvScroll.value.set(-time * (p.scroll ?? 1) * 0.35, 0);
    }
    this.ribbonCoreMaterial.uniforms.uAlpha.value = (p.alpha ?? 0.9) * 0.55;
  }

  private updateSmoke(p: Record<string, number>, time: number) {
    for (const m of [this.smokeDarkMaterial, this.smokeLightMaterial]) {
      const u = m.uniforms as Uniforms;
      u.uTime.value = time;
      u.uLife.value = Math.max(0.2, p.life ?? 1.4);
      u.uCenter.value.set(0, -0.28);
      u.uRise.value = p.rise ?? 0.8;
      u.uSpread.value = p.spread ?? 1;
      u.uSwirl.value = p.swirl ?? 0.35;
      u.uDensity.value = p.density ?? 0.7;
      u.uDissipation.value = p.dissipation ?? 0.6;
      u.uHue.value = p.hue ?? 0.58;
      u.uAlpha.value = p.alpha ?? 0.7;
      u.uLight.value = m === this.smokeDarkMaterial ? 0 : 1;
    }
    const visible = Math.max(6, Math.round(12 + (p.density ?? 0.7) * 26));
    this.smokeDarkMesh.count = Math.min(SMOKE_COUNT, visible);
    this.smokeLightMesh.count = Math.min(SMOKE_COUNT, visible);
  }

  private updateSpark(p: Record<string, number>, time: number) {
    const u = this.sparkMaterial.uniforms as Uniforms;
    u.uTime.value = time;
    u.uLife.value = Math.max(0.1, p.life ?? 0.7);
    u.uCenter.value.set(0, -0.04);
    u.uSpeed.value = p.speed ?? 6;
    u.uSpreadAngle.value = p.spread ?? 300;
    u.uGravity.value = p.gravity ?? 9;
    u.uDrag.value = p.drag ?? 0.1;
    u.uStreak.value = p.streak ?? 0.06;
    u.uQuadSize.value = 1.6;
    u.uHue.value = p.hue ?? 0.09;
    u.uAlpha.value = p.alpha ?? 1;
    this.sparkMesh.count = Math.max(1, Math.min(SPARK_COUNT, Math.round(p.count ?? 24)));
  }

  private updateDecal(p: Record<string, number>, time: number) {
    const u = this.decalMaterial.uniforms as Uniforms;
    const life = Math.max(0.2, p.life ?? 1.2);
    const prog = (time % life) / life;
    const grow = Math.min(1, prog / Math.max(0.05, p.grow ?? 0.6));
    const e = 1 - Math.pow(1 - grow, 3);
    const rx = Math.max(0.001, (p.radius ?? 1.2) * 0.6 * (0.35 + 0.65 * e));
    this.decalMesh.scale.set(rx, rx * 0.42, 1);
    u.uTime.value = time;
    u.uAge.value = prog;
    u.uHue.value = p.hue ?? 0.05;
    u.uAlpha.value = (p.alpha ?? 0.8) * (1 - prog * (p.fade ?? 0.8));
  }

  /** ★ 暴露 WebGL 渲染器：流体云生成需要它（编辑器与游戏共用同一套求解器） */
  getRenderer(): THREE.WebGLRenderer {
    return this.renderer;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    this.renderer.dispose();
  }
}
