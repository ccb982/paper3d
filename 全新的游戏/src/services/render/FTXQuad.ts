// ============================================================
// FTXQuad —— 纯纹理帧渲染器（渲染管线①：ftx3 纹理包）
// ============================================================
// 继承 FxRendererBase：
//   - quad + 合成 shader（base HSL + residual 残差 → RGB，GPU 合成）
//   - bbox 区域映射（帧内容只占 bbox，透明外延）
//   - 反转（flipX/flipY 由基类应用 scale 取反）
//   - 流体注入（uFluidTex 分支）
// 读 FrameState.frameIndex → source.getFramePair → 渲染。

import { simNow } from '../SimClock';
import * as THREE from 'three';
import { FxRendererBase } from './FxRendererBase';
import type { FrameAssetSource } from '../fx/AssetSource';
import { FTX_COMPOSITE_GLSL } from '../../vendor/player/core/ftxGlsl';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import {filteredFtxFrame} from './MobileFtxLod';
import {createFtxRegionGeometry,type FtxRegion} from './FtxRegion';

/** 姿态临时对象（避免每帧分配） */
const _rollQ = new THREE.Quaternion();
const _lieQ = new THREE.Quaternion();
const _LOCAL_Y = new THREE.Vector3(0, 1, 0);
const _LOCAL_Z = new THREE.Vector3(0, 0, 1);

/** ★★ 共享平面几何（2026-12-12）：所有 FTXQuad 共用同一份 `PlaneGeometry(1,1)`。
 *  为什么可以共享：贴片的形状永远是 1×1 单位平面，**逐实例差异全在 mesh 的变换
 *  （position/quaternion/scale）与材质 uniform 上**，几何体本身从未被任何实例改写。
 *  收益：每个角色实体少一个 GPU 几何体 + 一份 JS BufferAttribute（升格/降格频繁
 *  创建销毁时尤其明显）。所有权归本模块常量 ⇒ dispose 时**不得释放**。 */
let _sharedQuadGeo: THREE.PlaneGeometry | null = null;
function sharedQuadGeometry(): THREE.PlaneGeometry {
  if (!_sharedQuadGeo) _sharedQuadGeo = new THREE.PlaneGeometry(1, 1);
  return _sharedQuadGeo;
}

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uBaseTexture;
  uniform sampler2D uResidual;
  uniform sampler2D uFilteredColor;
  uniform float uFilteredLevel;
  uniform sampler2D uFluidTex;
  uniform float uUseFluid;
  uniform float uFluidClip;
  /** 染料混入系数（0 = 纯基础色，1 = 纯染料结果）；受击染料渐入渐出用 */
  uniform float uFluidMix;
  uniform vec2 uFrameSize;
  uniform vec4 uBbox; // x, y, w, h（像素）
  varying vec2 vUv;
  ${FTX_COMPOSITE_GLSL}
  uniform float uTime;
  uniform float uDistortEnabled;
  uniform float uFadeAlpha;
  uniform float uDialogueLight;
  uniform float uDistortAmplitude;
  uniform float uDistortFrequency;
  uniform float uDistortSpeed;
  uniform float uDistortRotation;
  uniform float uDistortTurbulance;
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }
  void main() {
    // 纹理数据 row0=顶部（flipY=false）→ vUv 左下原点，翻转 v
    vec2 texUV = (vec2(vUv.x, 1.0 - vUv.y) * uFrameSize - uBbox.xy) / uBbox.zw;
    // ★ 呼吸式扭曲（特效包每帧参数；标准实现：旋转 → 正弦偏移 → 反向旋转）
    if (uDistortEnabled > 0.5) {
      float time = uTime;
      float cosDR = cos(uDistortRotation);
      float sinDR = sin(uDistortRotation);
      vec2 dUv = texUV - 0.5;
      vec2 rotUv = vec2(
        dUv.x * cosDR - dUv.y * sinDR,
        dUv.x * sinDR + dUv.y * cosDR
      );
      rotUv += 0.5;
      float amplitude = uDistortAmplitude * (0.5 + 0.5 * sin(time * 0.4));
      float frequency = uDistortFrequency;
      float phase = time * uDistortSpeed + 0.5 * sin(time * 0.3);
      float offsetX = amplitude * sin(frequency * rotUv.y + phase);
      rotUv.x += offsetX;
      float secondaryAmp = amplitude * 0.3;
      float secondaryFreq = frequency * 1.8;
      float secondaryPhase = time * 2.5;
      rotUv.x += secondaryAmp * sin(secondaryFreq * rotUv.y + secondaryPhase);
      // ★ 湍流（值噪声流动）：波形之上的乱向扭曲，uDistortTurbulance 控制强度
      if (uDistortTurbulance > 0.001) {
        float turbAmp = amplitude * 0.7 * uDistortTurbulance;
        float tf = frequency * 1.3;
        rotUv.x += (vnoise(rotUv * tf + vec2(0.0, time * 0.7)) - 0.5) * 2.0 * turbAmp;
        rotUv.y += (vnoise(rotUv * tf + vec2(7.3, time * 0.5)) - 0.5) * 2.0 * turbAmp * 0.8;
      }
      vec2 backUv = rotUv - 0.5;
      texUV = vec2(
        backUv.x * cosDR + backUv.y * sinDR,
        -backUv.x * sinDR + backUv.y * cosDR
      );
      texUV += 0.5;
    }
    if (texUV.x < 0.0 || texUV.x > 1.0 || texUV.y < 0.0 || texUV.y > 1.0) {
      discard;
    }
    if (uUseFluid > 1.5) {
      vec4 base = texture2D(uBaseTexture, texUV);
      if (base.a < 0.5) discard;
      vec3 res = texture2D(uResidual, texUV).rgb;
      vec4 stain = texture2D(uFluidTex, texUV);
      float h = fract(base.r + res.r - 0.5);
      float s = clamp(base.g + res.g - 0.5, 0.0, 1.0);
      float l = clamp(base.b + res.b - 0.5, 0.0, 1.0);
      float blood = uUseFluid > 2.5 ? clamp(stain.r, 0.0, 1.0) : 1.0 - smoothstep(0.40, 0.93, stain.a);
      float weight = blood * 0.94 * uFluidMix;
      float bh = fract((h - 0.5) * 0.035 + (res.r - 0.5) * 0.014);
      float bs = clamp(0.79 + (s - 0.5) * 0.30 + (res.g - 0.5) * 0.22, 0.55, 1.0);
      float bl = clamp(0.055 + l * 0.45 + (res.b - 0.5) * 0.15, 0.025, 0.49);
      vec3 rgb = mix(ftxHsl2rgb(h,s,l), ftxHsl2rgb(bh,bs,bl), weight);
      gl_FragColor = vec4(rgb * uDialogueLight, base.a * uFadeAlpha);
      return;
    }
    if (uUseFluid > 0.5) {
      vec4 fluid = texture2D(uFluidTex, texUV);
      // ★ 魂体模式（uFluidClip=1，祖宗等）：流体 alpha 裁到基础色轮廓——
      //   背景不参与混合、不写深度（不挡水/子弹）；默认关（受击染料要能溢出体外）
      float fa = fluid.a;
      vec4 baseForMix;
      if (uFluidClip > 0.5) {
        baseForMix = texture2D(uBaseTexture, texUV);
        // The same alpha cutout as the ordinary sprite. Never display dye beyond it.
        if (uFluidClip > 1.5 && baseForMix.a < 0.5) discard;
        fa = uFluidClip > 1.5 ? baseForMix.a : min(fa, baseForMix.a);
      }
      // ★ 全透明背景 discard（不写深度 → 水可透过贴片透明背景显示）：
      //   残差流动痕迹是渐变 alpha（>0.02），不受影响——仅在 alpha≈0 的
      //   纯背景处丢弃，保留"残差平流到基础色=0 区域"的流动表现。
      if (fa < 0.02) discard;
      // ★★ 渐入渐出（2026-11-13）：受击染料不再"瞬间出现 / 到点突变消失"，
      //   而是与**基础色**做插值 —— mix=1 时与原实现逐像素相同；mix<1 时才多采两次。
      //   用的是与基础色同源的合成结果，所以淡入淡出的终点就是角色本来的颜色，无跳变。
      if (uFluidMix < 0.999) {
        if (uFluidClip <= 0.5) baseForMix = texture2D(uBaseTexture, texUV);
        vec4 resForMix = texture2D(uResidual, texUV);
        vec3 baseRgb = ftxCompositeRgb(baseForMix, resForMix.rgb, 0.5, 0.5);
        gl_FragColor = vec4(
          mix(baseRgb, fluid.rgb, uFluidMix),
          mix(baseForMix.a, fa, uFluidMix)
        );
        return;
      }
      gl_FragColor = vec4(fluid.rgb, fa);
      return;
    }
    // Filter the already-composited RGB/alpha, never hue/residual channels separately.
    if(uFilteredLevel>0.5){
      vec4 col=texture2D(uFilteredColor,texUV,uFilteredLevel-1.0);
      if(col.a<0.5)discard;
      gl_FragColor=vec4(col.rgb*uDialogueLight,col.a*uFadeAlpha);
      return;
    }
    vec4 base = texture2D(uBaseTexture, texUV);
    if (base.a < 0.5) discard;
    vec4 res = texture2D(uResidual, texUV);
    gl_FragColor = vec4(ftxCompositeRgb(base, res.rgb, 0.5, 0.5)*uDialogueLight, base.a * uFadeAlpha);
  }
`;

/** 纸片角色、分段蒙皮和普通四边形共用同一套 FTX 合成与受击染色。 */
export function createFtxMaterial(frameSize=new THREE.Vector2(1,1),bbox=new THREE.Vector4(0,0,1,1)) {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uBaseTexture: { value: null as unknown as THREE.Texture },
      uResidual: { value: null as unknown as THREE.Texture },
      uFilteredColor: {value:null as unknown as THREE.Texture},
      uFilteredLevel:{value:0},
      uFluidTex: { value: null as unknown as THREE.Texture },
      uUseFluid: { value: 0 },
      /** ★ 魂体模式：流体 alpha 裁到基础色轮廓（祖宗等；默认 0） */
      uFluidClip: { value: 0 },
      /** ★ 染料混入系数（受击染料渐入渐出；默认 1 = 原行为） */
      uFluidMix: { value: 1 },
      uFrameSize: { value: frameSize },
      uBbox: { value: bbox },
      uTime: { value: 0 },
      uDistortEnabled: { value: 0 },
      uFadeAlpha: { value: 1 },
      uDialogueLight: { value: 1 },
      uDistortAmplitude: { value: 0.06 },
      uDistortFrequency: { value: 5.0 },
      uDistortSpeed: { value: 1.2 },
      uDistortRotation: { value: 0 },
      uDistortTurbulance: { value: 0 },
    },
    transparent: true,
    // ★ 角色贴片写深度（2026-09-07）：水面（透明 pass renderOrder=10）要正确
    //   遮挡——水线上角色盖水、水线下水盖角色——必须以角色像素为深度依据。
    //   原 depthWrite=false 会让水面按"地形深度"测试 → 水整片盖住角色。
    depthWrite: true,
    // ★ depthTest 开启：贴片读深度缓冲 → 被地形（高台/墙）挡住的实体
    //   自动被深度裁剪（地形先渲染写深度，透明贴片后渲染读深度）
    depthTest: true,
    // ★ 深度轻微拉近：贴片与高台立面接近平行/贴边时防 z-fighting 闪动
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
}

export function updateFtxMaterial(material:THREE.ShaderMaterial,source:FrameAssetSource,frameIndex:number,
  fluidTexture?:THREE.Texture|null,fluidMix=1,lodLevel=0) {
  const pair = source.getFramePair(frameIndex);
  if (!pair) return;
  const u = material.uniforms;
  u.uBaseTexture.value = pair.base;
  u.uResidual.value = pair.residual;
  const low=MOBILE_RUNTIME&&lodLevel>0&&!fluidTexture?filteredFtxFrame(pair.base,pair.residual):null;
  u.uFilteredColor.value=low;
  u.uFilteredLevel.value=low?lodLevel:0;
  u.uTime.value = simNow();
  if (fluidTexture) {
    u.uFluidTex.value = fluidTexture;
    const dyeField = fluidTexture.userData.characterDyeResidual;
    u.uUseFluid.value = dyeField === 'density' ? 3 : dyeField === true ? 2 : 1;
    // ★ 渐入渐出（0 = 纯基础色 → 1 = 纯染料结果）
    u.uFluidMix.value = fluidMix;
  } else {
    u.uUseFluid.value = 0;
    u.uFluidTex.value = null;
  }
}

export class FTXQuad extends FxRendererBase {
  protected material: THREE.ShaderMaterial;
  private _frameSize = new THREE.Vector2(512, 512);
  private _bbox = new THREE.Vector4(0, 0, 512, 512);
  /** 纹理宽高比（h/w，非正方形纹理保持比例用） */
  private _texAspect = 1;
  /** ★ 贴片底部锚点（脚踩地面）：setPosition 时 y 自动 + 贴片半高 */
  private anchorBottom = true;
  /** ★ 底部锚点抬升覆写（世界单位；null = 默认 baseScale.y/2；载具躺乘压低中心用） */
  private anchorLift: number | null = null;
  /** ★ 平面内整体滚转（弧度；绕贴片法线，横过来用） */
  private rollRad = 0;
  /** ★ 侧躺下沉角（弧度；绕贴片自身纵轴 → 横躺后贴向地面，带透视深度） */
  private lieRad = 0;
  /** ★ 按纹理宽高比设置 quad 缩放（避免竖长/横长纹理被压扁） */
  setScaleKeepAspect(baseSize: number): void {
    this.setScale(baseSize, baseSize * this._texAspect);
  }

  /** ★ 覆写 setPosition：底部锚点 → y 自动抬升贴片半高（脚踩地面，不在地底） */
  override setPosition(x: number, y: number, z = 0): void {
    const halfH = this.anchorBottom ? (this.anchorLift ?? Math.abs(this.baseScale.y) / 2) : 0;
    super.setPosition(x, y + halfH, z);
  }

  /** 切换底部锚点（默认 true：脚踩地面） */
  setAnchorBottom(v: boolean): void {
    this.anchorBottom = v;
  }

  /**
   * ★★ 视锥判据球（2026-11-08）：贴片的真实锚点决定球心。
   *   ★ 为什么覆写基类：基类假设「底部锚定 ⇒ 中心 = 半高」，但本类有三种锚点：
   *     ① 底部锚定（默认，脚踩地面）→ 中心 = anchorLift（默认半高）
   *     ② 接地补偿（setGroundSink）→ 中心 = 半高 − sink（贴片下沉，贴地更实）
   *     ③ 非底部锚定（anchorBottom=false，如无人机/装备层）→ 中心 = 0（position.y 即中心）
   *   半径 = max(半宽, 半高) × 1.1（薄片不必用半对角线 ⇒ 少罩一倍）。
   */
  override visBounds(): { centerH: number; radius: number } {
    const w = Math.abs(this.baseScale.x);
    const h = Math.abs(this.baseScale.y);
    const centerH = this.anchorBottom ? (this.anchorLift ?? h / 2) : 0;
    return { centerH, radius: Math.max(w / 2, h / 2) * 1.1 };
  }

  /** ★ 覆写底部锚点抬升量（世界单位；null = 还原默认半高） */
  setAnchorLift(v: number | null): void {
    this.anchorLift = v;
  }

  /** ★ 接地补偿：把贴片按 sink（世界单位）往下压，让"纹理底透明余量"不再表现为悬空。
   *   等价于把底部锚点抬升量从"半高"改成"半高 − sink"（用 setAnchorLift 实现，
   *   两套语义共用一个字段，避免出现两个锚点来源互相打）。 */
  setGroundSink(sink: number): void {
    if (!(sink > 0)) {
      this.anchorLift = null; // 无补偿 → 还原默认（脚踩地面 = 半高）
      return;
    }
    this.anchorLift = Math.abs(this.baseScale.y) / 2 - sink;
  }

  /** ★ 平面内滚转（弧度；setBillboard 时绕贴片法线应用；0 = 还原） */
  setRoll(rad: number): void {
    this.rollRad = rad;
  }

  /** ★ 侧躺下沉角（弧度；setBillboard 时绕贴片自身纵轴应用；
   *  横过来后 -90° = 完全平躺（正面向上）、0 = 仍站立） */
  setLie(rad: number): void {
    this.lieRad = rad;
  }

  constructor(
    scene: THREE.Scene,
    private source: FrameAssetSource,
  ) {
    super();
    this.material = createFtxMaterial(this._frameSize,this._bbox);
    this.mesh = new THREE.Mesh(sharedQuadGeometry(), this.material);
    this.geometryShared = true;
    this.mesh.position.set(0, 0, 0);
    // ★ 渲染剔除由**统一可见性判据**决定（services/visibility.ts 的真 3D 视锥，
    //   经 EntityBase.setCulled → renderer.setVisible），
    //   关闭 three 自带视锥兜底（避免双剔除 + O(场景mesh) 遍历）
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /** ★ 贴片 mesh（子节点挂载 / 载具读取宿主姿态用；构造后恒非空） */
  get meshObject(): THREE.Mesh | null {
    return this.mesh;
  }

  override render(
    state: { frameIndex: number },
    fluidTexture?: THREE.Texture | null,
    fluidMix = 1,
  ): void {
    updateFtxMaterial(this.material,this.source,state.frameIndex,fluidTexture,fluidMix,this.lodLevel);
  }

  /**
   * ★ yaw-only billboard：贴片垂直地面（立牌式），只绕 Y 轴水平面向相机。
   * 相机俯视时看到角色的"正面上部"、侧面看是薄片——有 3D 立体感
   * （方舟/八方旅人式 2D 角色融入 3D 场景的标准做法）。
   * 注：全姿态 billboard 会让角色永远平视贴屏幕，没有"站立"感。
   */
  setBillboard(camera: THREE.Camera): void {
    if (!this.mesh) return;
    const dir = new THREE.Vector3().subVectors(camera.position, this.mesh.position);
    dir.y = 0; // 只取水平方向
    if (dir.lengthSq() > 1e-8) {
      dir.normalize();
      this.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    }
    // ★ 姿态：先平面内横倒（绕局部 +Z），再绕身体纵轴侧躺下沉（局部 +Y）
    //   → 纹理横过来的同时有真实深度（贴向凳面），不是纯屏幕面内旋转
    if (this.rollRad) {
      this.mesh.quaternion.multiply(_rollQ.setFromAxisAngle(_LOCAL_Z, this.rollRad));
    }
    if (this.lieRad) {
      this.mesh.quaternion.multiply(_lieQ.setFromAxisAngle(_LOCAL_Y, this.lieRad));
    }
    this.applyFlip();
  }

  /** ★ 设置呼吸式扭曲参数（特效包每帧参数；关 = 停用）。
   *   波形分量默认开启；湍流分量 0~1 由 setTurbulance 单独控制（默认 0=关） */
  setDistort(opts: { enabled: boolean; amplitude: number; frequency: number; speed: number; rotation: number }): void {
    const u = this.material.uniforms;
    u.uDistortEnabled.value = opts.enabled ? 1 : 0;
    u.uDistortAmplitude.value = opts.amplitude;
    u.uDistortFrequency.value = opts.frequency;
    u.uDistortSpeed.value = opts.speed;
    u.uDistortRotation.value = opts.rotation;
  }

  /** ★ 单独开关湍流分量（默认 1 = 波形+湍流都开；0 = 仅波形） */
  setTurbulance(mix: number): void {
    this.material.uniforms.uDistortTurbulance.value = Math.max(0, Math.min(1, mix));
  }

  setDialogueLight(level=1): void { this.material.uniforms.uDialogueLight.value = level; }

  /** ★ 渐隐透明度（0~1；LOD 远距离 → 半透明"看不清"） */
  setFadeAlpha(a: number): void {
    this.material.uniforms.uFadeAlpha.value = Math.max(0, Math.min(1, a));
  }

  /**
   * ★★ 连续渐隐（2026-11-07 架构重构）：**按距离插值**，不再按 LOD 档位硬切。
   * ★ 为什么：旧实现 `setLodLevel` 把档位映射成 1 / 0.45 / 0 三个离散值，
   *   敌人在 90m / 140m 边界两侧抖动 ⇒ alpha 反复跳变 = **视觉闪烁**（用户反馈：
   *   「远处的处于 lod 的雾之内的敌人居然一闪一闪」）。
   *   连续函数没有跳变 ⇒ 边界处平滑淡入淡出。
   * @param fade 0~1 表现强度（1 = 完全可见，0 = 完全透明）
   */
  setFade(fade: number): void {
    this.setFadeAlpha(fade);
  }

  /** ★ LOD 响应（基类节流；渐隐改由 setFade 连续驱动，此处不再硬切 alpha） */
  override setLodLevel(level: number): void {
    super.setLodLevel(level);
    // Restore the original pair immediately when returning to the near tier.
    if(this.lodLevel===0){this.material.uniforms.uFilteredLevel.value=0;this.material.uniforms.uFilteredColor.value=null;}
  }

  /** ★ 双面渲染（缺省单面）：炮台这类"绕竖直轴转的实体"需要背面也有像素，
   *  否则转到背面就整帧消失。无光照着色 ⇒ 背面直接复用正面纹理（镜像），够用。 */
  setDoubleSide(v: boolean): void {
    this.material.side = v ? THREE.DoubleSide : THREE.FrontSide;
    this.material.needsUpdate = true;
  }

  /** ★ 非 billboard 固定朝向：绕 Y 轴旋转（0=朝 +z，π=朝 -z） */
  setYaw(rad: number): void {
    if (!this.mesh) return;
    this.mesh.rotation.y = rad;
    this.applyFlip();
  }

  /** 按资产帧数据更新 bbox 映射（资产加载后调用一次即可；★ 记录纹理宽高比） */
  setFrameMapping(frameSize: { width: number; height: number }, bbox: { x: number; y: number; w: number; h: number }): void {
    this._frameSize.set(frameSize.width, frameSize.height);
    this._bbox.set(bbox.x, bbox.y, bbox.w, bbox.h);
    this._texAspect = frameSize.height / frameSize.width;
    this.material.uniforms.uFrameSize.value.needsUpdate = true;
  }

  /** 仅当前贴片裁剪几何，UV 继续使用共享的原始 base/residual 纹理。 */
  setRegion(region:FtxRegion):void {
    if(!this.mesh)return;
    if(!this.geometryShared)this.mesh.geometry.dispose();
    this.mesh.geometry=createFtxRegionGeometry(region);
    this.geometryShared=false;
    this.setFrameMapping({width:region.sourceWidth,height:region.sourceHeight},
      {x:0,y:0,w:region.sourceWidth,h:region.sourceHeight});
    this._texAspect=region.height/region.width;
  }

  /** ★ 魂体模式：流体 alpha 裁到基础色轮廓（祖宗等；默认关——受击染料需可溢出体外） */
  setFluidClipToBase(v: boolean, preserveBase = false): void {
    this.material.uniforms.uFluidClip.value = v ? (preserveBase ? 2 : 1) : 0;
  }

  /** ★ 深度写入开关（祖宗：透明背景不挡水/子弹；默认 true 保留水面遮挡语义） */
  setDepthWrite(v: boolean): void {
    this.material.depthWrite = v;
    this.material.needsUpdate = true;
  }

  /** ★ 深度测试开关（"永远画在最上层"用：不受任何几何遮挡。
   *   例：基地彩蛋的普瑞赛斯立绘要始终压在地球之上，不允许被星球切掉。） */
  setDepthTest(v: boolean): void {
    this.material.depthTest = v;
    this.material.needsUpdate = true;
  }

  override dispose(): void {
    super.dispose();
  }
}
