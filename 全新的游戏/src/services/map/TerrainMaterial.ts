// ============================================================
// TerrainMaterial —— 地形材质（材质分发 + 光照图 + 装饰叠加层）
// ============================================================
// 合成公式（2026-08-27 阶段二定稿）：
//   base = 材质函数(tileId, 世界坐标, 参数)    ← 地块自挂材质（TileMaterials）
//   decal = uAlbedo（装饰叠加层：白底 + 贴图印章；无材质地块保留旧基色）
//   lit  = base × decal × (uAmbientColor×G + uSunColor×R)   ← 光照图（烘焙）
//        + 镜面高光 + 菲涅尔 + 自发光                         ← 表面属性（材质）
//   edge：4×4 地块边界描边（棋盘感；borderLine 标志控制强度）
//
// 输入：
//   uTileIds：15×15 块 id 微纹理（Nearest；每像素 = 站在哪个 4×4 地块上）
//   uMatBaseLCH[id]   = vec4(OKLab色 L,C,H, roughness)   ★ 感知均匀空间（见 colorLab）
//   uMatJitter[id]    = vec4(逐地块抖动幅度 dL,dC,dH, 0)  ★ GPU 化（原 albedo 侧 CPU 抖动移除）
//   uMatSurface[id]   = vec4(specular, fresnel, emissiveStrength, edgeStrength)
//   uMatEmissive[id]  = vec4(emissive rgb)
//   uMatParams[id*16] = 材质图案参数（16 个 float，顺序 = 注册模板声明顺序）
//
// 低频色来自区域烘焙，立面用投影坐标计算。中频材质和特写层来自同一张
// 二维纹理数组，层序见 TerrainSurfaceCatalog。移动和桌面共用一套过滤与表面光照。
//
// 职责边界：
//   - 材质不知道 SunCycle/RenderManager——被动接收 updateTerrainLighting
//   - 阴影/AO 全在烘焙光照图，实时域不重复计算
//   - 装饰纹理独立叠加（uAlbedo），不参与材质定义
// ============================================================

import { simNow } from '../SimClock';
import * as THREE from 'three';
import { winter,squall,groundSnow } from '../render/BlizzardWeather';
import {METEOR_GLSL,meteorUniforms} from '../render/MeteorLighting';
import { TERRAIN_RAW_POSITIONS } from '../../platform/RuntimeBudget';
import { terrainSurfaceUniform, TERRAIN_SURFACE_GLSL } from './TerrainSurface';
import { BASE_SURFACES, materialFnIndex, TERRAIN_QUIET, FRACTURE } from './TerrainSurfaceCatalog';
export { materialFnIndex };
import { PATCH_DECOR_GLSL } from './PatchDecor';
import { LOD_RANGES } from '../visibility';
import { POS_XZ_OFF, POS_XZ_SPAN, POS_Y_OFF, POS_Y_SPAN } from './FaceBuild';
import { SHARED_BEVEL_R } from './FineTopProfile';

/**
 * ★ 顶点位置 16 位量化解码（与 FaceBuild.quantizePositions 的窗口逐字对应）。
 *   几何 position 属性是 Uint16 normalized → 着色器里读到的已是 0..1，这里还原
 *   成 chunk 局部坐标（x/z ∈ [-30,30] 地形 / [0,60] 洞顶岩板，统一用 120m 窗口）。
 *   ★ 地形与洞顶共用同一份材质 → 解码式必须只有这一处。
 */
const POS_DECODE_GLSL = /* glsl */ `
  highp vec3 decPos(highp vec3 p) {
    return vec3(
      p.x * ${POS_XZ_SPAN.toFixed(1)} + ${POS_XZ_OFF.toFixed(1)},
      p.y * ${POS_Y_SPAN.toFixed(1)} + ${POS_Y_OFF.toFixed(1)},
      p.z * ${POS_XZ_SPAN.toFixed(1)} + ${POS_XZ_OFF.toFixed(1)});
  }
`;
/** Shared pristine grid: instanceMatrix carries profile data, not affine transform.
 *  Requantize exactly to the original terrain window so shared/unique seams coincide. */
const SHARED_FINE_GLSL = /* glsl */ `
  highp vec3 sharedQuantize(highp vec3 p) {
    highp vec3 q=(p-vec3(${POS_XZ_OFF.toFixed(1)},${POS_Y_OFF.toFixed(1)},${POS_XZ_OFF.toFixed(1)}))
      /vec3(${POS_XZ_SPAN.toFixed(1)},${POS_Y_SPAN.toFixed(1)},${POS_XZ_SPAN.toFixed(1)});
    return decPos(floor(clamp(q,0.0,1.0)*65535.0+0.5)/65535.0);
  }
  float sharedArcDrop(float d) {
    return d>=${SHARED_BEVEL_R.toFixed(4)}?0.0:${SHARED_BEVEL_R.toFixed(4)}-sqrt(max(0.0,${(2*SHARED_BEVEL_R).toFixed(4)}*d-d*d));
  }
`;


/** 直射保留地形走向，日间天空散射为背光面提供冷色补光。夜间仍按太阳和天气衰减。 */
export const TERRAIN_LIGHT_TUNING = {
  sunIntensity: .94,
  ambientDay: 0xc6d7e7,
  ambientDayIntensity: .55,
  ambientNight: 0x8196b7,
  ambientNightIntensity: .26,
};

/** 水体侧壁亮度基准（仅水墙路径用：× 0.32 = 深暗水面增益；非水墙增益恒 1.0，
 *  光照采样已与顶面同源——见 WALL_FRAG 2026-09-02 修正）。 */
export const WALL_BRIGHTNESS = 2.9;

/** 夜间柱面和地面使用同一份天空光，侧墙只补少量反弹光，避免山壁在夜里泛白。 */
export const WALL_EMISSIVE = 0.055;
export const WALL_NIGHT_DIRECT_FLOOR = 0.30;

/** ★ LOD 内实时太阳方向调制（2026-09-05 用户架构决策）：
 *  阴影烘焙一次（静态 BAKE_SUN 方向），近距离实时叠加"方向重映射"——
 *  dirMod = N·L / L.y：平地恒 1（亮度守恒），坡面/侧壁方向感随实时太阳旋转；
 *  距离 NEAR 内全强度、FAR 外平滑淡回纯烘焙（远场保持静态阴影形状）。
 *  clamp 幅度防止背光死黑/顺光过曝（背光轻压 -15%、顺光增强 +20%——
 *  2026-09-05 用户反馈背光太暗后 0.6→0.85，顺光太高后 1.4→1.2）。
 *  ★ 2026-09-12：近/远界从 LOD_RANGES 推导（放宽 LOD 时材质同步，见下）。 */
export const SUN_DIR_LOD_NEAR = LOD_RANGES[0] * 1.5;
export const SUN_DIR_LOD_FAR = LOD_RANGES[2] * 1.5;
export const SUN_DIR_MOD_MIN = 0.85;
export const SUN_DIR_MOD_MAX = 1.2;

/** ★ 材质 LOD 发光带（与 LOD_RANGES 对齐：主带/次带/近距微带；放宽时同步外扩）。
 *  推导式复现旧值（[20,40,60] → 60/12、40/28、22/14，逐值一致）。 */
const LOD_GLOW_MAIN = `${(LOD_RANGES[0] * 0.6).toFixed(1)}, ${LOD_RANGES[2].toFixed(1)}`;
const LOD_GLOW_SUB = `${(LOD_RANGES[1] * 0.7).toFixed(1)}, ${LOD_RANGES[1].toFixed(1)}`;
const LOD_GLOW_NEAR = `${(LOD_RANGES[0] * 0.7).toFixed(1)}, ${(LOD_RANGES[0] * 1.1).toFixed(1)}`;

/** 侧壁白天直射保底（2026-09-05）：墙光 = 所属列烘焙顶光，坡脚/坑谷列在
 *  台影+AO 带内 lm.r≈0.12~0.3，坡面侧壁系统性比断崖墙黑一块（断崖归高处
 *  列 0.745）。竖直墙物理上本就不靠上方直射（N·L≈0），烘焙 lm.r 只当"区域
 *  亮度代理"——白天钳到 ≥0.45，让坡底/影区墙回到可见档，与开墙差距收敛到
 *  ~1.6× 而不失真黑；坑谷真影仍比开阔明些。夜晚保底用 0.85（月光档）不变。 */
export const WALL_DIRECT_DAY_FLOOR = 0.45;

/** 顶面白天直射保底（2026-09-05）：深影列 lm.r≈0.09 时顶面/坡面(WELD/BEVEL
 *  facet 属顶网格)直接塌成纯黑（实测 rock 基色也只剩 0.066 sRGB）。白天钳到
 *  ≥0.28——影区仍读"深阴影"（≈开阔 38%）但不再死黑；夜晚不加保底（夜景靠
 *  环境光分层，见 updateTerrainLighting）。保留阴影可读性哲学（光=缺席而非黑块）。 */
export const TERRAIN_DIRECT_DAY_FLOOR = 0.28;

/** 侧壁装饰纹理增益（2026-09-05 用户：侧壁强度削弱即可，坑底保持满强度）。
 *  墙顶点权重恒 1 → patchDecor 全强度；乘此系数把墙面的碎粒/塌陷斑收敛到
 *  ~一半观感，坑底（k=1）仍最"坑坑洼洼"。 */
export const WALL_DECOR_GAIN = 0.5;

const registry = new Set<TerrainMaterial>();

/** 材质 uniform 数组尺寸（每 tile id 一槽；上限 = 可注册地块 id 上限）。
 *  ★ 加地块时只要 id < MATERIAL_SLOTS 即"注册即生效"，无需改数组尺寸。
 *    当前留 32 余量；如需更多，同步放大本常数与下方 GLSL 数组尺寸。 */
export const MATERIAL_SLOTS = 32;

// 墙面不能复用顶面的低频色图，保留与 materialLow 对应的慢变化部分。
const MATERIAL_LOW_DISPATCH = BASE_SURFACES
  .map((name, i) => name === 'water' || name === 'pebble' ? '' :
    `    if (fn == ${i}) low=mat_${name}_lo(f,w,id);`)
  .join('\n');

/**
 * 每 chunk 材质渲染配置（ChunkManager 从块数据构建；基色/参数全部打包成数组）
 */
export interface TileRenderConfig {
  regionIndex?:number;
  /** 15×15 块 id 微纹理（R8，Nearest，flipY=false） */
  tileIds: THREE.DataTexture;
  /** vec4×N：OKLab 基色 (L,C,H) + roughness（★ 感知均匀空间，见 colorLab） */
  base: Float32Array;
  /** vec4×N：逐地块抖动幅度 (dL,dC,dH,0)——GPU 化（原 albedo 侧 CPU 抖动移除） */
  jitter: Float32Array;
  /** vec4×N：specular, fresnel, emissiveStrength, edgeStrength */
  surface: Float32Array;
  /** vec4×N：emissive rgb */
  emissive: Float32Array;
  /** float×N×16：材质图案参数（id*16 + i） */
  params: Float32Array;
  /** float×N：LOD 高台发光强度（0=无；>0=近距离发光） */
  lodEmissive: Float32Array;
  /** int×N：每 tile id 的材质函数索引（uMatFn；-1 = 无材质） */
  fn: Int32Array;
}

/** Phones often expose only 224–256 fragment uniform vectors. Scalar arrays
 * are not guaranteed to pack into vector lanes; the old 512-float parameter
 * array plus seven other tables can exceed the actual driver limit.
 * Keep desktop's fast uniform path on capable GPUs, use exact float texels
 * on mobile / constrained GPUs. Same material functions, geometry and colors. */
let useMaterialTableTexture = false;
export function configureTerrainMaterialStorage(maxFragmentUniforms:number, mobile:boolean):void {
  // The shared ground-scorch table adds 80 fragment uniform vectors.
  useMaterialTableTexture = mobile || maxFragmentUniforms < 896;
}
const TABLE_COLUMNS=9;
export function packTerrainMaterialTable(cfg?:TileRenderConfig):Float32Array {
  const packed=new Float32Array(MATERIAL_SLOTS*TABLE_COLUMNS*4);
  for(let id=0;id<MATERIAL_SLOTS;id++){
    const base=id*TABLE_COLUMNS*4, v=id*4, p=id*16;
    if(cfg){
      packed.set(cfg.base.subarray(v,v+4),base);
      packed.set(cfg.jitter.subarray(v,v+4),base+4);
      packed.set(cfg.surface.subarray(v,v+4),base+8);
      packed.set(cfg.emissive.subarray(v,v+4),base+12);
      packed.set(cfg.params.subarray(p,p+16),base+16);
    }
    packed[base+32]=cfg?.fn[id]??-1;
    packed[base+33]=cfg?.lodEmissive[id]??0;
  }
  return packed;
}
interface TableEntry{texture:THREE.DataTexture;refs:number}
const tablePool=new WeakMap<object,TableEntry>();
const defaultTableKey={};
function materialBindings(cfg?:TileRenderConfig):{uniforms:Record<string,THREE.IUniform>;release?:()=>void;texture:boolean}{
  const uRegion={value:cfg?.regionIndex??0};
  if(!useMaterialTableTexture)return {texture:false,uniforms:{uRegion,
    uMatBaseLCH:{value:cfg?.base??new Float32Array(MATERIAL_SLOTS*4)},
    uMatJitter:{value:cfg?.jitter??new Float32Array(MATERIAL_SLOTS*4)},
    uMatSurface:{value:cfg?.surface??new Float32Array(MATERIAL_SLOTS*4)},
    uMatEmissive:{value:cfg?.emissive??new Float32Array(MATERIAL_SLOTS*4)},
    uMatFn:{value:cfg?.fn??new Int32Array(MATERIAL_SLOTS).fill(-1)},
    uMatParams:{value:cfg?.params??new Float32Array(MATERIAL_SLOTS*16)},
    uMatLODEmissive:{value:cfg?.lodEmissive??new Float32Array(MATERIAL_SLOTS)},
  }};
  const key=cfg??defaultTableKey;
  let entry=tablePool.get(key);
  if(!entry){
    const texture=new THREE.DataTexture(packTerrainMaterialTable(cfg),TABLE_COLUMNS,MATERIAL_SLOTS,THREE.RGBAFormat,THREE.FloatType);
    texture.name='terrain-material-table';texture.minFilter=texture.magFilter=THREE.NearestFilter;
    texture.generateMipmaps=false;texture.flipY=false;texture.needsUpdate=true;
    entry={texture,refs:0};tablePool.set(key,entry);
  }
  const current=entry;current.refs++;
  return {texture:true,uniforms:{uRegion,uMatTable:{value:current.texture}},release:()=>{if(--current.refs===0){current.texture.dispose();tablePool.delete(key);}}};
}

export const MATERIAL_GLSL = /* glsl */ `
  // ==================== 材质输入（★ 必须先声明后使用；放函数库最前） ====================
  uniform sampler2D uTileIds;
  #ifdef TERRAIN_TABLE_TEXTURE
    uniform highp sampler2D uMatTable;
    vec4 tileTable(int id,int col){return texelFetch(uMatTable,ivec2(col,id),0);}
    vec4 matBase(int id){return tileTable(id,0);}
    vec4 matJitter(int id){return tileTable(id,1);}
    vec4 matSurface(int id){return tileTable(id,2);}
    vec4 matEmissive(int id){return tileTable(id,3);}
    int matFn(int id){return int(tileTable(id,8).x);}
    float matLodEmissive(int id){return tileTable(id,8).y;}
    float matP(int id,int i){vec4 v=tileTable(id,4+i/4);return v[i-(i/4)*4];}
    vec4 matStyle(int id){return tileTable(id,6);}
    vec2 matDye(int id){return tileTable(id,7).xy;}
  #else
    uniform vec4 uMatBaseLCH[${MATERIAL_SLOTS}];
    uniform vec4 uMatJitter[${MATERIAL_SLOTS}];
    uniform vec4 uMatSurface[${MATERIAL_SLOTS}];
    uniform vec4 uMatEmissive[${MATERIAL_SLOTS}];
    uniform int uMatFn[${MATERIAL_SLOTS}];
    uniform float uMatParams[${MATERIAL_SLOTS * 16}];
    uniform float uMatLODEmissive[${MATERIAL_SLOTS}];
    vec4 matBase(int id){return uMatBaseLCH[id];}
    vec4 matJitter(int id){return uMatJitter[id];}
    vec4 matSurface(int id){return uMatSurface[id];}
    vec4 matEmissive(int id){return uMatEmissive[id];}
    int matFn(int id){return uMatFn[id];}
    float matLodEmissive(int id){return uMatLODEmissive[id];}
    float matP(int id,int i){return uMatParams[id*16+i];}
    vec4 matStyle(int id){return vec4(matP(id,8),matP(id,9),matP(id,10),matP(id,11));}
    vec2 matDye(int id){return vec2(matP(id,12),matP(id,13));}
  #endif
  uniform float uTime;   // 动画材质时钟（秒；updateTerrainLighting 每帧喂，静态材质不用）

  // ==================== 噪声基座（纯视觉，无需与 JS hash2 对齐） ====================
  float h21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise2(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x),
               mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm2(vec2 p) {
    return vnoise2(p) * 0.6 + vnoise2(p * 2.3) * 0.3 + vnoise2(p * 5.1) * 0.1;
  }

  ${TERRAIN_SURFACE_GLSL}

  // ==================== 解析线条抗锯齿 / 距离细节淡出（fwidth） ====================
  // aaStep/aaBand：线条/条纹的阈值带按像素足迹自动加宽——近处保持原锐度
  //   （minW 兜底）、远处随 fwidth 变软（minification 不再阶梯/闪噪）。
  float aaStep(float x, float edge, float minW) {
    float w = max(fwidth(x), minW);
    return smoothstep(edge - w, edge + w, x);
  }
  float aaBand(float x, float edge, float halfW, float minW) {
    float w = max(fwidth(x), minW);
    return 1.0 - smoothstep(halfW - w, halfW + w, abs(x - edge));
  }
  // 4m 地块的物理分界线，独立于材质纹理与警示贴画。
  // 一条线的物理宽度不能随像素变大而被 fwidth 放粗；按照连续 UV 的
  // 像素覆盖区间积分，分开处理两条轴，避免掠地观察时交点变成闪烁的点。
  float tileLineIntegral(float t, float width) {
    float u = t + width * 0.5;
    return floor(u) * width + min(fract(u), width);
  }
  float tileLineCoverage(float t, float foot) {
    const float width = 0.014; // 全宽 5.6 cm，固定世界尺度。
    float f = max(foot, 0.001);
    float cover = clamp((tileLineIntegral(t+f*0.5,width)-tileLineIntegral(t-f*0.5,width))/f,0.0,1.0);
    return cover * (1.0-smoothstep(0.018,0.055,f));
  }
  float tileEdgeMask(vec2 tuv, float distCam) {
    vec2 fw = abs(dFdx(tuv)) + abs(dFdy(tuv));
    float fade = 1.0-smoothstep(19.0,38.0,distCam);
    if(fade <= 0.001) return 0.0;
    float x = tileLineCoverage(tuv.x, fw.x);
    float y = tileLineCoverage(tuv.y, fw.y);
    return (x+y-x*y)*fade;
  }

  // ==================== OKLab 伪造渲染库（感知均匀空间，见 colorLab.ts） ====================
  // OKLab(L,a,b) → 线性 RGB。★ 输出 linear——ACES/colorspace_fragment 全在 linear 域。
  vec3 oklab2linear(vec3 lab) {
    float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
    float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
    float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
    float l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    return vec3(
       4.0767416613 * l - 3.3077115904 * m + 0.2309699287 * s,
      -1.2684380041 * l + 2.6097574007 * m - 0.3413193963 * s,
      -0.0041960865 * l - 0.7034186145 * m + 1.7076147009 * s);
  }

  // 低频场与 CPU 烘焙保持同尺度，细节由可过滤的表面纹理独立提供。
  vec2 shadeField(vec2 w) {
    w = mod(w, 2048.);
    return vec2(fbm2(w * .04), fbm2(w * .18)) * 2. - 1.;
  }
  vec4 mat_dirt_lo(vec2 f, vec2 w, int id) {
    float patchv = f.x * matP(id, 3) * 0.5;
    return vec4(patchv, f.y * 0.004, 0.0, patchv * 0.40);
  }
  vec4 mat_brick_lo(vec2 f, vec2 w, int id) {
    return vec4(f.y * 0.015, f.y * 0.002, 0.0, f.y * 0.08);
  }
  vec4 mat_grass_lo(vec2 f, vec2 w, int id) {
    float patchv = (vnoise2(w * 0.20) - 0.5) * 2.0 * matP(id, 0) * 0.28;      // 大斑软明暗
    float tuft  = (vnoise2(w * 0.55 + 13.0) - 0.5) * 2.0 * matP(id, 1) * 0.12; // 草丛起伏
    float dry   = vnoise2(w * 0.10 + 71.0);
    return vec4(
      patchv + tuft,
      f.y * 0.003 - patchv * 0.012,             // 弱色呼吸
      patchv * 0.006 + dry * 0.008,             // 大斑/枯草微偏黄（温和）
      patchv * 0.12);
  }
  vec4 mat_wood_lo(vec2 f, vec2 w, int id) {
    return vec4(0.0, f.y * 0.002, 0.0, 0.0);
  }
  vec4 mat_rock_lo(vec2 f, vec2 w, int id) {
    // 大理石实底：低频暖色斑（石头基色起伏）
    float base = (fbm2(w * 0.35 + 3.0) - 0.5) * 0.16;
    return vec4(base, 0.0, 0.0, 0.0);
  }
  vec4 mat_moss_lo(vec2 f, vec2 w, int id) {
    float covIn = f.x * 0.5 + 0.5 + f.y * 0.10;
    float cover = smoothstep(matP(id, 0), matP(id, 0) + max(matP(id, 1), 0.02) + 0.15, covIn);
    float drip = (vnoise2(vec2(w.x * 1.5, w.y * 0.20)) - 0.5) * matP(id, 2) * 0.16;
    float dL = -cover * 0.06 + drip;
    float dC = cover * 0.025;
    float dH = cover * 0.010;                       // 苔区微偏绿（温和）
    float reflect = cover * 0.12 + drip * 0.08;
    return vec4(dL, dC, dH, reflect);
  }
  vec4 mat_ice_lo(vec2 f, vec2 w, int id) {
    float depthv = (vnoise2(w * 0.30) - 0.5) * matP(id, 3) * 0.20;
    float frost = smoothstep(0.65, 0.88, vnoise2(w * 0.35 + 37.0)) * matP(id, 2) * 0.06;
    float shimmer = smoothstep(0.72, 0.95, vnoise2(w * 0.9)) * matP(id, 1) * 0.05;
    return vec4(
      depthv + frost + shimmer,
      -frost * 0.12,
      0.0,
      frost * 0.22 + depthv * 0.10 + shimmer * 0.14);
  }
  vec4 mat_ash_lo(vec2 f, vec2 w, int id) {
    float drift = (vnoise2(vec2(w.x * 0.22, w.y * 0.9)) - 0.5) * matP(id, 3) * 0.35;
    float clump = (vnoise2(w * 0.50 + 17.0) - 0.5) * matP(id, 1) * 0.30;
    return vec4(drift + clump, 0.0, 0.0, clump * 0.12 + drift * 0.06);
  }
  vec4 mat_mud_lo(vec2 f, vec2 w, int id) {
    float pn = vnoise2(w * 0.45 + 11.0);
    float puddle = smoothstep(1.0 - matP(id, 0), 1.05 - matP(id, 0) * 0.5, pn + 0.5);
    float wet = (vnoise2(w * 0.28) - 0.5) * matP(id, 2) * 0.10;
    return vec4(-puddle * 0.05 + wet, puddle * 0.010, 0.0, puddle * 0.25 + wet * 0.10);
  }
  vec4 mat_pit_lo(vec2 f, vec2 w, int id) {
    vec2 c = fract(w * 0.25) - 0.5;                   // 每 4m 一格的中心渐深
    float r = length(c) * 2.0;
    float depthv = (1.0 - smoothstep(0.0, 1.4, r)) * matP(id, 2) * -0.12;
    return vec4(depthv, 0.0, 0.0, depthv * 0.5);
  }
  vec4 mat_sand_lo(vec2 f, vec2 w, int id) {
    float macro = (vnoise2(w * 0.18) - 0.5) * 2.0 * matP(id, 2) * 0.50;  // 大波（大范围明暗）
    float meso  = (vnoise2(w * 0.75) - 0.5) * 2.0 * matP(id, 1) * 0.46;  // 中波（团块起伏）
    // 色彩呼吸：shade = 明暗场（不含细粒，保持大团块色彩整体感）
    float shade = macro * 0.6 + meso * 0.4;
    float hueDrift = (vnoise2(w * 0.22 + 31.0) - 0.5) * 2.0 * matP(id, 3) * 0.015;
    return vec4(
      macro + meso,
      -shade * 0.028 * matP(id, 3),                     // 暗→饱和+（湿）亮→褪色（干）
      shade * 0.016 * matP(id, 3) + hueDrift,           // 暗→偏冷灰 亮→偏黄暖 + 斑驳漂移
      (macro + meso) * 0.18);
  }
  vec4 mat_cement_lo(vec2 f, vec2 w, int id) {
    float macro = (vnoise2(w * 0.18) - 0.5) * 2.0 * matP(id, 2) * 0.25;  // 大波极弱
    float meso  = (vnoise2(w * 0.75) - 0.5) * 2.0 * matP(id, 1) * 0.35;  // 中波微起伏
    float shade = macro * 0.6 + meso * 0.4;
    float hueDrift = (vnoise2(w * 0.22 + 31.0) - 0.5) * 2.0 * matP(id, 3) * 0.008;
    return vec4(
      macro + meso,
      -shade * 0.020 * matP(id, 3),
      shade * 0.010 * matP(id, 3) + hueDrift,
      0.0);                                  // ★ 哑光：reflect 恒 1.0（delta 0）
  }

  // ==================== 条带装饰（《我画的第一个装饰性纹理》2026-09-05 定稿） ====================
  // 语义（用户定调）：规规矩矩的斑马线式标线——横平竖直 + 轻磨损。
  //   · 模板 = 用户手绘 JSON：右缘竖向车道（中心 x≈3.70m，半宽 0.10m）上三段
  //     虚线（沿轴 0.17~0.50 / 0.73~3.00 / 3.30~3.86m，按手绘坐标换算）；
  //   · 位置四选一 = 模板旋转 0°/90°/180°/270° → 车道偏右/偏上/偏左/偏下；
  //   · 出现条带的地块中，55% 单条 / 45% 两条不同旋转叠加；
  //   · ★ 20% 地块出现概率（tileH 门控）；沙土地块专属（TILE_FLAT_SAND 声明 stripes）；
  //   · 颜色 = 琥珀 sRGB(255,190,111) → OKLCH(0.846,0.122,0.196)；
  //     磨损 = 边缘噪声啃边（0~3cm，只蚀不胀）+ 内部轻斑驳（0.88~1.0）。
  // 门控：uMatParams slot15（stripes）=0 关（早退零成本）；仅顶面调用。
  // ★ reflect 贡献恒 0：oklchShade 的 sh = materialShade + stripeDeco + hazardDeco 的
  //   sh.w 是加性累积，材料已约 1.0；若叠加会让装饰区亮度×2+ 过曝，被 ACES 拉偏品红。
  vec4 stripeDeco(vec3 baseLCH, vec2 w, int id) {
    float amt = matP(id, 15);
    if (amt <= 0.001) return vec4(0.0, 0.0, 0.0, 0.0);
    vec2 wt = w - floor(w / 4096.0) * 4096.0;
    vec2 tc = floor(wt / 4.0);
    vec2 lp = wt - tc * 4.0;                            // 地块内坐标 0..4m
    // ★ 远处丢弃：像素足迹超过车道尺度（半宽 0.10m）后整体淡出——
    //   有 fwidth AA 兜底（亚像素时自动趋于均值），窗口放晚到接近彻底亚像素；
    //   提前于哈希门控/噪声前收敛（远景零后续 ALU）
    //   （foot 取 wt：连续坐标，避免 fract 边界处导数尖峰误杀）
    float foot = max(fwidth(wt.x), fwidth(wt.y));
    amt *= 1.0 - smoothstep(0.18, 0.55, foot);
    if (amt <= 0.001) return vec4(0.0, 0.0, 0.0, 0.0);
    float tileH = h21(tc);                              // 地块主哈希
    if (tileH > 0.20) return vec4(0.0, 0.0, 0.0, 0.0);  // ★ 20% 出现概率
    float two = step(h21(tc + 3.9), 0.45);              // 45% 双条叠加（独立哈希）
    float k1 = floor(h21(tc + 7.3) * 4.0);              // 旋转 0~3 四选一
    float k2 = mod(k1 + 1.0 + floor(h21(tc + 13.7) * 3.0), 4.0); // 第二条旋转必不同
    float mask = 0.0;
    for (int i = 0; i < 2; i++) {
      if (i == 1 && two < 0.5) break;
      float ki = i == 0 ? k1 : k2;
      vec2 d = lp - vec2(2.0);                          // 以地块中心为原点
      vec2 t = d;                                       // 逆旋转回模板空间
      if (ki > 2.5)      t = vec2(-d.y, d.x);           // 270° → 车道偏下
      else if (ki > 1.5) t = vec2(-d.x, -d.y);          // 180° → 车道偏左
      else if (ki > 0.5) t = vec2(d.y, -d.x);           //  90° → 车道偏上
      t += vec2(2.0);
      float aw = abs(vnoise2(t * 5.0 + ki * 23.7) - 0.5) * 0.06; // 磨损量 0~3cm
      // 车道：模板右缘竖向 |t.x - 3.70| ≤ 0.10；边缘被噪声啃蚀（只蚀不胀）
      // ★ fwidth AA：远景线宽随像素足迹变软，不出现横线段/闪噪
      float mLane = aaBand(t.x, 3.70, 0.10 + aw, 0.01);
      // 三段虚线（沿模板轴；段端同啃蚀 + fwidth AA）
      float mDash = 0.0;
      mDash = max(mDash, aaStep(t.y, 0.17 + aw, 0.03) * (1.0 - aaStep(t.y, 0.50 - aw, 0.03)));
      mDash = max(mDash, aaStep(t.y, 0.73 + aw, 0.03) * (1.0 - aaStep(t.y, 3.00 - aw, 0.03)));
      mDash = max(mDash, aaStep(t.y, 3.30 + aw, 0.03) * (1.0 - aaStep(t.y, 3.86 - aw, 0.03)));
      mask = max(mask, mLane * mDash);
    }
    if (mask <= 0.001) return vec4(0.0, 0.0, 0.0, 0.0);
    vec3 base = baseLCH;
    vec3 amber = vec3(0.846, 0.122, 0.196);
    float weather = 0.88 + vnoise2(lp * 9.0) * 0.12;    // 内部轻斑驳（0.88~1.0）
    vec3 dd = (amber - base) * mask * amt * weather;
    return vec4(dd, 0.0);                                // 颜色只走 sh.xyz，不碰亮度
  }

  // ==================== 警示贴画（《装饰性纹理，警示贴画》2026-09-06 定稿） ====================
  // 语义（用户定调）：内部一个方形（背景色面板），外部一圈黑黄交替的最经典 45°
  // 警示线框。铺在沙土地块顶面，约 10% 地块出现。
  //   · 模板 = 用户手绘 JSON：居中方形 + 外圈警示环（环厚 0.3m）。手绘线只是示意、
  //     密度不足——完整条纹在此程序化生成：每条外边约 10 对黑黄条纹（周期 P=0.32m，
  //     单条垂直宽 ~0.11m），无需逐根手画。
  //   · 底板保留原手绘黄漆，混合局部积尘，亮黄集中在警示带。
  //   · 做旧：无额外黑色描边；警示环边缘噪声啃蚀（0~2cm，
  //     只蚀不胀）；黄条内部轻斑驳（0.92~1.0）；黑条微明暗（±0.02 不呆板）；
  //     极淡斜向刮痕（约一半地块有）。
  //   · 颜色 = 警示黄 OKLCH(0.85, 0.175, 0.24) ≈ sRGB(约 255,197,0)；黑 OKLCH(0.015,0,0)。
  // ★ reflect 贡献恒 0：oklchShade 的 sh = materialShade + stripeDeco + hazardDeco 的
  //   sh.w 是加性累积，材料已约 1.0；若叠加会让贴画区亮度×2+ 过曝，被 ACES 拉偏品红。
  // 门控：uMatParams slot14（hazard）=0 关（早退零成本）；仅顶面调用（topSurf>0.5）。
  // 面板边界用连续世界坐标像素面积估计；不对分支内的 q/fract 求导。
  float hazardPanelCoverage(vec2 p, vec2 footprint, float halfSize) {
    vec2 a=max(p-footprint*.5,vec2(-halfSize));
    vec2 b=min(p+footprint*.5,vec2(halfSize));
    vec2 m=clamp((b-a)/footprint,0.,1.);
    return m.x*m.y;
  }
  float stripeIntegral(float t) {
    return .5*floor(t)+min(fract(t),.5);
  }
  vec4 hazardDeco(vec3 baseLCH, vec2 w, int id) {
    vec2 pixelDx=dFdx(w),pixelDy=dFdy(w);
    vec2 footprint=max(abs(pixelDx)+abs(pixelDy),vec2(.01));
    float amt = matP(id, 14);
    if (amt <= 0.001) return vec4(0.0, 0.0, 0.0, 0.0);
    vec2 wt = w - floor(w / 4096.0) * 4096.0;
    vec2 tc = floor(wt / 4.0);                            // 地块坐标（哈希盐）
    vec2 lp = wt - tc * 4.0;                              // 地块内坐标 0..4m
    float foot = max(footprint.x, footprint.y);
    // ★ 2026-12-01 用户：远处「黑黄交错的边」不淡没，换成平均色（灰橄榄）
    float far = smoothstep(0.18, 0.55, foot);
    float tileH = h21(tc + 7.31);                         // ★ 独立盐：~10% 出现
    if (tileH > 0.10) return vec4(0.0, 0.0, 0.0, 0.0);
    float k = floor(h21(tc + 3.17) * 2.0);                // 条纹方向变体（0=↘ / 1=↗）
    vec2 d = lp - vec2(2.0);                              // 以地块中心为原点
    const float OS = 1.55;                                // 外框半宽（贴画 3.1m）
    const float IS = 1.25;                                // 内部方形半宽（背景面板 2.5m）
    // 同一张旧漆的近远景共用底板色。避免整片黄漆与可交互物件争亮度。
    vec3 plate=mix(vec3(baseLCH.x-.056,baseLCH.y*.52,baseLCH.z),
                   vec3(.6626,.1348,.2500),.24+tileH*1.75);
    // ★ 远景快捷：只算形状 + 黑黄平均色（跳过噪声/条纹 ALU，保远景帧率）
    if (far >= 0.999) {
      float mOutF = hazardPanelCoverage(d,footprint,OS);
      if (mOutF <= 0.001) return vec4(0.0, 0.0, 0.0, 0.0);
      float mInF = hazardPanelCoverage(d,footprint,IS);
      float mStripeF = max(0.0,mOutF-mInF);
      vec3 avg = mix(vec3(0.015, 0.0, 0.0), vec3(0.85, 0.175, 0.24), 0.5);
      vec3 ddF = (avg - baseLCH) * mStripeF * amt
               + (plate - baseLCH) * mInF * amt;
      return vec4(ddF, 0.0);
    }
    // 做旧① 边缘啃蚀：0~2cm（只蚀不胀，外缘向内缩）；fwidth AA
    float wear = abs(vnoise2(lp * 5.0 + k * 17.0) - 0.5) * 0.04 * (1.0 - far);
    float mOut = hazardPanelCoverage(d,footprint,OS-wear);
    if (mOut <= 0.001) return vec4(0.0, 0.0, 0.0, 0.0);
    // 黑黄条纹直接延伸到贴画边界，不套额外黑框。
    float mIn = hazardPanelCoverage(d,footprint,IS);
    float mStripe = max(0.0,mOut-mIn);
    // 45° 条纹，沿对角坐标 u 每个周期 P 画一对黑黄条纹。
    float u = k < 0.5 ? d.x + d.y : d.x - d.y;
    const float P = 0.32;
    // 同时过滤黄色段首和段尾。使用分支前的导数，避免斜视移动时黑黄交界跳动。
    vec2 axis=vec2(1.,k<.5?1.:-1.);
    float fw=max((abs(dot(pixelDx,axis))+abs(dot(pixelDy,axis)))/P,.055);
    float yellowF=clamp((stripeIntegral(u/P+.5*fw)-stripeIntegral(u/P-.5*fw))/fw,0.,1.);
    // 做旧② 黄条轻斑驳 / 黑条微明暗 / 内部面板斑驳
    float mottle = 0.92 + vnoise2(lp * 9.0 + k * 29.0) * 0.08;
    float blackJit = (vnoise2(lp * 7.0 + k * 41.0) - 0.5) * 0.04;   // 黑条微明暗 ±0.02
    float inWear = 0.94 + vnoise2(lp * 9.0 + k * 31.0) * 0.06;      // 内部面板轻做旧
    // 做旧③ 斜向刮痕：细线，约一半地块有，极淡压暗
    float scPresence = step(h21(tc + 19.7), 0.5);
    float scU = d.x * 1.4 + d.y * 1.4 + (vnoise2(lp * 2.0 + k * 7.0) - 0.5) * 0.8;
    // ★ fwidth 取 scU（连续量）避免 fract 边界导数尖峰；远处自动变软
    float scFw = max(1.4*(footprint.x+footprint.y), 0.004);
    float scWeight = smoothstep(0.984 - scFw, 0.984 + scFw, fract(scU)) * scPresence * 0.30;
    // 目标色组装（OKLab delta）：环条纹 + 内部背景面板 + 描边 + 刮痕
    vec3 base = baseLCH;
    vec3 yellow = vec3(0.85, 0.175, 0.24);                 // 警示黄
    vec3 black = vec3(0.015, 0.0, 0.0);                   // 黑
    // 两个窄的折边和四角凹入式固定点。五金细节随像素足迹消失。
    float close=1.-smoothstep(.032,.13,foot);
    float lip=hazardPanelCoverage(d,footprint,IS-.029)-hazardPanelCoverage(d,footprint,IS-.057);
    float stud=1.-smoothstep(.032,.044+foot,length(abs(d)-vec2(1.10)));
    vec3 interior=plate*inWear;
    interior.x+=(.086*lip-.15*stud)*close;
    float worn = 1.0 + ((mottle - 1.0) * yellowF + blackJit) * (1.0 - far);
    // ★ 2026-12-01：远景把黑/黄交替收敛到平均色（mip 等价），贴画形状保留
    vec3 target = mix(mix(black, yellow, yellowF), mix(black, yellow, 0.5), far) * worn;
    vec3 dd = (target - base) * mStripe * amt;            // 警示环：黑黄交替（不含描边带）
    dd += (interior - base) * mIn * amt;                  // 中间方形：黄色面板
    dd += (base * 0.9 - base) * scWeight * mIn * (1.0 - far) * amt; // 刮痕把 base 压暗 10%
    // ★ reflect 贡献恒 0：oklchShade 里 sh = materialShade + stripeDeco + hazardDeco 的
    //   sh.w 是加性的，materialsShade 已约 1.0；这里若再加会导致贴画区 base×~2 过曝偏品。
    return vec4(dd, 0.0);                                  // 颜色只走 sh.xyz，不碰亮度
  }

  vec4 wallLow(vec2 f, vec2 w, int id) {
    int fn = matFn(id);
    vec4 low=vec4(0.);
${MATERIAL_LOW_DISPATCH}
    return low;
  }
  vec4 oklchShade(vec2 w, int id, vec2 field) {
    vec4 sh = wallLow(field, w, id)*${TERRAIN_QUIET.lowOffset};
    if (matFn(id) >= 0) sh.x += dot(field, vec2(${TERRAIN_QUIET.macroL},${TERRAIN_QUIET.midL}));
    sh.xyz += matBase(id).xyz + matJitter(id).xyz * (h21(floor(w/4.))*2.-1.);
    return sh;
  }

  // ==================== OKLab ↔ LCH / 线性 ↔ OKLab（顶面低频+高频合成用） ====================
  vec3 linear2oklab(vec3 c) {
    float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
    float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
    float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
    float lc = pow(max(l, 0.0), 0.3333333333);
    float mc = pow(max(m, 0.0), 0.3333333333);
    float sc = pow(max(s, 0.0), 0.3333333333);
    return vec3(
      0.2104542553 * lc + 0.7936177850 * mc - 0.0040720468 * sc,
      1.9779984951 * lc - 2.4285922050 * mc + 0.4505937099 * sc,
      0.0259040371 * lc + 0.7827717662 * mc - 0.8086757660 * sc);
  }
  vec3 oklabToLch(vec3 lab) {
    float C = length(lab.yz);
    // ★ 灰度色 a=b=0：atan(0,0) 驱动相关（可能 NaN）——按 H=0 兜底
    float H = C > 1e-5 ? atan(lab.z, lab.y) / 6.28318530718 : 0.0;
    return vec3(lab.x, C, fract(H));
  }
  vec3 lchToOklab(vec3 lch) {
    return vec3(lch.x,
      lch.y * cos(lch.z * 6.28318530718),
      lch.y * sin(lch.z * 6.28318530718));
  }

  float skyVisibility(float occlusion, float day) {
    // 深阴影仍受天空及邻近地面补光，接触处保留遮蔽层次。
    return mix(occlusion,1.,mix(.22,.34,day));
  }

  vec3 surfaceColor(vec4 low, SurfaceSample s) {
    vec3 lch = low.xyz+s.lch;
    lch.xy = clamp(lch.xy, vec2(0.), vec2(1.,.4));
    return max(vec3(0.),oklab2linear(lchToOklab(lch))) * (1.+low.w);
  }
`;

// ==================== 片元主函数（uniform 声明已在 MATERIAL_GLSL 顶部） ====================
const FRAGMENT_MAIN = /* glsl */ `
        uniform sampler2D uAlbedo;
        uniform sampler2D uLightmap;
        uniform sampler2D uMatLow;   // ★ 材质低频图（性能 Step 1：低频烘焙，顶面只跑高频）
        uniform vec3 uSunDir;
        uniform vec2 uSunSide;
        uniform float uSunDay;
        uniform vec3 uWinter;
        uniform vec4 uGroundSnow;
        uniform vec4 uSquall;
        uniform vec3 uAmbientColor;
        uniform vec3 uSunColor;
        varying vec2 vUv;
        varying vec2 vWorld;
        varying vec3 vColor;
        varying vec3 vWp;    // ★ 世界坐标（法线由屏幕导数重建）
        varying float vPw;   // ★ 补丁权重（补丁装饰纹理驱动）
        #include <common>
        #include <fog_pars_fragment>
        void main() {
          // ★ 补丁 = 乘性焦土染色（2026-09-05 定案）：顶点色 = 乘数（白=原样、非中性色=
          //   烧焦调）。albedo × vColor 保留纹理明暗/颗粒 → "地面被烧过"而非换纸；
          //   乘数亮度由 PATCH_COLOR 保证（0.16 级深乘会全黑；整块替换会丢纹理）。
          vec4 decal = texture2D(uAlbedo, vUv);
          vec3 alb = decal.rgb * vColor;
          vec3 lm = texture2D(uLightmap, vUv).rgb;      // r=直射 / g=AO / b=伪AO
          vec4 tile=texture2D(uTileIds,vUv)*255.;
          int id=int(tile.r+.5);

          vec3 lowLin = texture2D(uMatLow, vUv).rgb;
          float distCam = length(cameraPosition - vWp);
          // TileDecalBase 将有符号距离和积尘强度一起预滤。仅在裂纹附近重建细缝与断面的亮边。
          float pixel = max(length(dFdx(vWorld)),length(dFdy(vWorld)));
          if(decal.a<.998 && distCam<32.){
            float mask=max(.06,(1.-decal.r)/${FRACTURE.linearDrop});
            float sd=((1.-decal.a)/mask-${FRACTURE.bias})/${FRACTURE.perMeter};
            sd+=(vnoise2(vWorld*14.)-.5)*.043;
            float width=.005+.014*mask;
            float aa=max(.007,pixel*.62);
            float core=1.-smoothstep(width-aa,width+aa,abs(sd));
            float edge=1.-smoothstep(.006,.015+aa,abs(sd-width-.013));
            float fade=(1.-smoothstep(13.,32.,distCam))*(1.-smoothstep(.025,.15,pixel));
            // 区块图的像素中心与 4 m 板边不一定对齐。只在接缝附近核对本格，防止线头漏到邻板。
            vec2 cell=fract(vUv*15.);
            vec2 texels=vec2(textureSize(uAlbedo,0));
            if(any(lessThan(min(cell,1.-cell)*texels,vec2(15.)))){
              vec2 guard=vec2(15.)/texels;
              vec2 tap=(floor(vUv*15.)+clamp(cell,guard,1.-guard))/15.;
              if(texelFetch(uAlbedo,ivec2(tap*texels),0).a>.998)fade=0.;
            }
            alb*=1.+(.21*edge-.55*core)*min(mask,1.)*fade;
          }
          SurfaceSample detail = terrainSurface(vWorld,id,distCam,false,tile.gba);
          vec3 baseLch = oklabToLch(linear2oklab(max(lowLin, vec3(0.0))));
          vec4 low = vec4(baseLch, 0.0);
          low += stripeDeco(baseLch, vWorld, id);
          low += hazardDeco(baseLch, vWorld, id);
          vec3 base = surfaceColor(low, detail);

          // 4 米网格由地表本色压暗，远处按屏幕像素宽度淡出。
          base *= 1.0 - (tileEdgeMask(vUv * 15.0, distCam) * matSurface(id).w);

          // 伪 AO 仅作温和的大色块；真实接触遮蔽仍来自光照图 G。
          float ao = mix(1.0,lm.b,${TERRAIN_QUIET.pseudoAo});

          // ★ 顶面直射保底（2026-09-05）：深影列 lm.r≈0.09 一整片塌黑（坡面尤其）。
          //   白天钳到 ≥${TERRAIN_DIRECT_DAY_FLOOR.toFixed(2)}（见常量注释，影仍暗不死黑）；
          //   夜晚不保底（夜景 = 环境光分层）。
          float d = mix(lm.r, max(lm.r, ${TERRAIN_DIRECT_DAY_FLOOR.toFixed(2)}), uSunDay);

          // ★ LOD 内实时太阳方向重映射（2026-09-05 用户架构决策：阴影烘焙一次，
          //   LOD 内实时维护方向）——dirMod = N·L / L.y：平地恒 1（亮度守恒），
          //   坡面方向感随实时太阳旋转（朝阳坡>1 背坡<1，全天东升西落可见）；
          //   距离 30m 内全强度、90m 外平滑淡回纯烘焙（远场保持静态阴影形状）。
          //   clamp 幅度防背光死黑/顺光过曝。L 提前声明（下方镜面高光共用）。
          vec3 L = normalize(uSunDir);
          // ★ 世界法线 = 屏幕空间导数重建（几何不再带 normal 属性，省 12B/顶点）：
          //   cross(dFdx, dFdy) 与 three 内置 flatShading 同式；地形/侧壁网格均为
          //   正面朝外的 CCW 绕序 → 结果即外法线，无需 gl_FrontFacing 翻转。
          vec3 Nw = normalize(cross(dFdx(vWp), dFdy(vWp)));
          float dirMod = clamp(max(dot(Nw, L), 0.12) / max(L.y, 0.12),
            ${SUN_DIR_MOD_MIN.toFixed(2)}, ${SUN_DIR_MOD_MAX.toFixed(2)});
          float lodW = 1.0-smoothstep(${SUN_DIR_LOD_NEAR.toFixed(1)}, ${SUN_DIR_LOD_FAR.toFixed(1)}, distCam);
          vec3 N = surfaceNormal(Nw, detail.slope, true);
          d *= mix(1.0, dirMod, lodW) * clamp(1.0+.72*dot(N-Nw,L),.71,1.26);
          if (vPw > .001) alb *= patchDecor(vWorld, vPw, detail.lch.x);
          vec3 lit = base * alb * (uAmbientColor * skyVisibility(lm.g * ao, uSunDay) + uSunColor * d);

          // Physical glints move with the view. Keep the broad albedo still.
          lit+=detail.glow*(1.-smoothstep(.01,.48,vPw));
          float rough = mix(matBase(id).w-.24*detail.wear, .14, detail.wet);
          vec3 V = normalize(cameraPosition - vWp);
          float spec = matSurface(id).x;
          // 湿泥与冰面的反光随水洼与霜边遮罩变化。
          if (matFn(id)==${materialFnIndex('mud')} || matFn(id)==${materialFnIndex('ice')})
            spec *= mix(.24,1.,detail.wet);
          if (spec > 0.001) {
            vec3 H = normalize(L + V);
            float power = uRegion==0?mix(48.,8.,rough):mix(112.,10.,rough);          // 粗糙→模糊高光，光滑→锐利
            // 直射高光也受遮挡。积尘处保留漫反射，避免阴影里泛出一层白光。
            float incident = smoothstep(.08,.74,lm.r)*max(dot(N,L),0.);
            lit += uSunColor * incident * spec * (.75+.65*detail.wear) * pow(max(dot(N, H), 0.0), power);
          }
          float fres = matSurface(id).y;
          if (fres > 0.001) {
            float grazing=pow(1.-clamp(dot(N,V),0.,1.),3.);
            lit+=uAmbientColor*lm.g*fres*grazing*.72;
            if(uRegion!=0&&detail.wet>.001){
              // Partial sky reflection on polished, wet or vitreous inclusions.
              float sky=max(0.,reflect(-V,N).y);
              lit+=uAmbientColor*lm.g*detail.wet*(.035+.17*grazing)*sky;
            }
          }
          float emis = matSurface(id).z;
          if (emis > 0.001) {
            lit += matEmissive(id).rgb * emis * (.33 + 2.1*detail.heat);
          }
          // ---- LOD 高台发光（实时渲染层，增强版）----
          //   目标：相机调整（俯瞰/平移/转身）时能明显看到各地块的发光层次变化。
          //   三层调制叠加：
          //     distBand 距离带状呼吸（多个距离环带 → 俯瞰时区块明显分层）
          //     glance   镜头掠射角（侧面掠射更亮）
          //     sunLayer 太阳方位分层（转向太阳侧明显亮起 → 相机转动可见差异）
          float lodE = matLodEmissive(id);
          if (lodE > 0.001) {
            float dist = distCam;
            vec2 toCam  = cameraPosition.xz - vWorld;
            float toCamL = max(length(toCam), 1e-4);

            // ① 距离带状呼吸：多环带锯齿 → 俯瞰时邻近区域出现明暗环带，移动明显
            //   （与 LOD_RANGES 对齐：主带 = lod2 外沿 → 0.6×lod0，放宽时同步外扩）
            float ring1 = (1.0-smoothstep(${LOD_GLOW_MAIN}, dist));       // 主发光带（远→近亮起）
            float ring2 = (1.0-smoothstep(${LOD_GLOW_SUB}, dist)) * 0.6;  // 次带叠加
            float ring3 = (1.0-smoothstep(${LOD_GLOW_NEAR}, dist)) * 0.4; // 近距微带
            float distBand = clamp(ring1 + ring2 + ring3, 0.0, 1.6);

            // ② 掠射增强：降得越多（越俯视）掠射角越大越亮，侧看/俯瞰平台明显
            float zoneX = length(toCam);
            float glance = 0.72 + 0.28 * clamp(zoneX / max(dist, 0.001), 0.0, 1.0);

            // ③ 太阳方位分层（增强）：朝向太阳侧 + 随昼夜加强；转动相机亮面扫过
            float sunLayer = 0.62 + 0.28 * dot(toCam / toCamL, uSunSide) * uSunDay;
            sunLayer = clamp(sunLayer, 0.0, 1.0);

            // ④ 静态空间抖动（地块 id 级）：让相邻平台发光强度不一致，差异可见
            float idJit = 0.94 + 0.12 * h21(floor(vWorld * 0.25));

            // 亮度增强主要反射层：基色 × 强乘数（原 max≈0.025 → 现可达 ~1.0+）
            lit += base * lodE * mix(8.0,4.2,uSunDay) * distBand * glance * sunLayer * idJit;
          }

          // Close-up snow is real geometry. The far approximation must not
          // recolour the substrate in footprints and projectile furrows.
          float coverAmount=uGroundSnow.z>0.?uGroundSnow.w:uWinter.y;
          if (coverAmount > .001 && id!=2 && id!=4) {
            vec2 downwind=vec2(dot(vWorld,vec2(.925,.38)),dot(vWorld,vec2(-.38,.925)));
            float drift=.68*vnoise2(downwind*vec2(.11,.48))+.32*vnoise2(downwind*vec2(.38,1.7));
            if(uSquall.z>.03&&distCam<50.){
              float sweep=vnoise2(downwind*vec2(.21,1.1)-vec2(uSquall.x*2.42,0.));
              drift+=.32*uSquall.z*(sweep-.5)*(1.-smoothstep(20.,50.,distCam));
            }
            float cover = smoothstep(.05,.73, coverAmount + .76*(drift-.5));
            cover *= smoothstep(.0,.36,coverAmount)*smoothstep(.1,.82,Nw.y);
            if(uGroundSnow.z>0.)cover*=smoothstep(.73,1.,length(vWorld-uGroundSnow.xy)/uGroundSnow.z);
            float ambientSnow = (.19+.81*uSunDay)*(.45+.25*lm.g+.17*lm.r+.21*drift);
            vec3 snow = mix(vec3(.40,.57,.78),vec3(.90,.96,1.),drift)*ambientSnow;
            lit = mix(lit,snow,cover*.89);
          }
          if(uSiteCount>0||uScorchCount>0||uBolide.w>.001)lit=illuminateImpact(lit,vWp,Nw);
          gl_FragColor = vec4(lit, 1.0);
          #include <tonemapping_fragment>   // ★ 与全局 ACES 管线对齐（缺了会偏色）
          #include <colorspace_fragment>
          #include <fog_fragment>
        }
      `;

/** Roof is rock, not the nearest floor tile. This uses the same full rock function and
 * per-chunk material table as vertical terrain walls, projecting to the physical face plane. */
const CAVE_ROOF_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uSunDay;
  uniform vec3 uWinter;
  uniform vec4 uGroundSnow;
  uniform vec3 uAmbientColor;
  uniform vec3 uSunColor;
  varying vec3 vWp;
  varying vec3 vColor;
  varying float vRoofMaterial;
  #include <common>
  #include <fog_pars_fragment>
  void main() {
    int roofId=int(floor(vRoofMaterial+.5));
    vec3 Nw=normalize(cross(dFdx(vWp),dFdy(vWp)));
    // 竖直截面按法线主轴选取 zy 或 xy，避免斜面法线变化导致整块纹理跳动。
    vec2 p=abs(Nw.y)>.65?vWp.xz:vec2(abs(Nw.x)>abs(Nw.z)?vWp.z:vWp.x,vWp.y);
    vec2 field=shadeField(p);
    SurfaceSample detail=terrainSurface(p,roofId,length(cameraPosition-vWp),abs(Nw.y)<=.65);
    vec3 base=surfaceColor(oklchShade(p,roofId,field), detail);
    vec3 N=surfaceNormal(Nw,detail.slope,abs(Nw.y)>.65);
    float ao=mix(1.0,smoothstep(-.30,.30,field.x),${TERRAIN_QUIET.pseudoAo});
    float top=smoothstep(.25,.85,Nw.y), bottom=smoothstep(.25,.85,-Nw.y);
    float dir=clamp(dot(N,normalize(uSunDir)),0.,1.);
    // Roof tops receive sky, sheer rock/cut walls get lateral light,
    // ceilings get dim indirect daylight; no sunlight through the ceiling.
    float direct=mix(.32+.22*dir,.72+.18*dir,top)*(1.-.88*bottom);
    vec3 lit=base*vColor*(uAmbientColor*skyVisibility(ao,uSunDay)+uSunColor*direct);
    float weather=uGroundSnow.z>0.?uGroundSnow.w:uWinter.y;
    if(weather>.001){
      float cover=top*.65*weather;
      if(uGroundSnow.z>0.)cover*=smoothstep(.73,1.,length(vWp.xz-uGroundSnow.xy)/uGroundSnow.z);
      lit=mix(lit,vec3(.33,.53,.75)*(.17+.83*uSunDay),cover);
    }
    gl_FragColor=vec4(lit,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export class TerrainMaterial extends THREE.ShaderMaterial {
  private releaseTable?:()=>void;
  constructor(albedo: THREE.Texture, lightmap: THREE.Texture, matLow: THREE.Texture, cfg?: TileRenderConfig, useVertexColor = false) {
    // ★ 顶点色 + 补丁权重打包在同一个 RGBA8 里（§14.10 + 2026-12-12 显存优化）：
    //   useVertexColor=true 时必须由 geometry 提供 'color' 属性（itemSize=4, normalized）：
    //   RGB = 补丁染色乘数（白=原样），A = 补丁权重（原独立 apw 属性已并入）
    const vcVar = useVertexColor
      ? 'vColor = color.rgb;\n          vPw = color.a;'
      : 'vColor = vec3(1.0);\n          vPw = 0.0;';
    const vcAttr = useVertexColor
      ? 'attribute vec4 color;  // ★ RGBA8：RGB=补丁色乘数，A=补丁权重'
      : '';
    const table=materialBindings(cfg);
    super({
      defines:{...(table.texture?{TERRAIN_TABLE_TEXTURE:1}:{}),...(TERRAIN_RAW_POSITIONS?{TERRAIN_RAW_POSITION:1}:{})},
      uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), {
        uWinter:winter,uSquall:squall,uGroundSnow:groundSnow,...meteorUniforms,
        uSurfaces: terrainSurfaceUniform(),
        uAlbedo: { value: albedo },
        uLightmap: { value: lightmap },
        uMatLow: { value: matLow },
        uTileIds: { value: cfg?.tileIds ?? new THREE.DataTexture(new Uint8Array(225), 15, 15) },
        ...table.uniforms,
        uSunDir: { value: new THREE.Vector3(-0.342, 1.0, 0.940).normalize() },
        uSunSide: { value: new THREE.Vector2(-0.342, 0.940).normalize() },
        uSunDay: { value: 1 },
        uTime: { value: 0 },
        uAmbientColor: { value: new THREE.Color(TERRAIN_LIGHT_TUNING.ambientDay).multiplyScalar(TERRAIN_LIGHT_TUNING.ambientDayIntensity) },
        uSunColor: { value: new THREE.Color(0xfff7ec).multiplyScalar(TERRAIN_LIGHT_TUNING.sunIntensity) },
      }),
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec2 vWorld;
        varying vec3 vColor;
        varying vec3 vWp;    // ★ 世界坐标（片元用屏幕导数重建法线：删 normal 属性省 12B/顶点）
        varying float vPw;
        ${vcAttr}
        #include <common>
        #include <fog_pars_vertex>
        ${POS_DECODE_GLSL}
        ${SHARED_FINE_GLSL}
        void main() {
          vUv = uv;
          ${vcVar}
          #ifdef USE_INSTANCING
            vec3 o=instanceMatrix[3].xyz;
            vec2 t=mod(o.xz+30.0,4.0)+position.xz;
            vec4 d=vec4(4.0-t.x,t.x,4.0-t.y,t.y);
            vec4 ramps=instanceMatrix[0]*max(vec4(0.0),vec4(1.0)-d*instanceMatrix[1]);
            float h=o.y+max(max(ramps.x,ramps.y),max(ramps.z,ramps.w));
            vec4 edge=mix(vec4(100.0),d,instanceMatrix[2]);
            h-=sharedArcDrop(min(min(edge.x,edge.y),min(edge.z,edge.w)));
            vec3 raw=vec3(o.x+position.x,h,o.z+position.z);
            vUv=floor(((raw.xz+30.0)/60.0)*65535.0+0.5)/65535.0;
            vec3 lp=sharedQuantize(raw);
          #else
            #ifdef TERRAIN_RAW_POSITION
              highp vec3 lp = position; // Mobile compatibility: authoritative local meters.
            #else
              highp vec3 lp = decPos(position);
            #endif
          #endif
          vec4 wp = modelMatrix * vec4(lp, 1.0);
          vWorld = wp.xz;
          vWp = wp.xyz;
          vec4 mvPosition = modelViewMatrix * vec4(lp, 1.0);   // ★ fog_vertex 依赖它
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: MATERIAL_GLSL + PATCH_DECOR_GLSL + METEOR_GLSL + FRAGMENT_MAIN,
      fog: true, // ★ 场景有 THREE.Fog——必须参与雾，否则远端地形浮在背景外
    });
    // ★ 必须 false：vertexColors=true 时 three 会注入 `attribute vec3 color`（USE_COLOR），
    //   与本着色器自己声明的 `attribute vec4 color` 冲突（重复声明 → 编译失败）
    this.vertexColors = false;
    this.releaseTable=table.release;
    registry.add(this);
  }

  /** The roof borrows the source uniforms, including daylight and texture-table references;
   * it owns only its shader material. The chunk remains the owner of all baked textures. */
  makeCaveRoofMaterial(): THREE.ShaderMaterial {
    const m=new THREE.ShaderMaterial({
      defines:{...this.defines},uniforms:this.uniforms,vertexShader:'attribute float aRoofMaterial; varying float vRoofMaterial;\n'+this.vertexShader.replace('void main() {','void main() { vRoofMaterial=aRoofMaterial;'),
      fragmentShader:MATERIAL_GLSL+CAVE_ROOF_FRAG,fog:true,
    });
    m.name='cave-rock-surface';
    m.userData.cached=true;
    return m;
  }

  override dispose(): void {
    registry.delete(this);
    this.releaseTable?.();this.releaseTable=undefined;
    super.dispose();
  }
}

// ============================================================
// WallMaterial —— 断崖侧壁（与顶面同款 OKLab 材质纹理 + 同套光照公式）
// ============================================================
// 与 TerrainMaterial 共享 MATERIAL_GLSL（shadeField/材料函数/oklchShade/伪法线），
// 差异：
//   - ★ 光照与顶面完全统一：uAlbedo/uLightmap/uAmbientColor/uSunColor 同一套
//     （侧壁也采样烘焙光图，朝阳/背阳由烘焙的 lm.r 决定，而不是每面方向系数）
//   - 无 LOD 发光/水面描边（墙不需要地表那些）
//   - 地块 id 由墙顶点的"所属地块采样 uv"读 uTileIds（与顶面完全一致的微纹理）
// 效果：侧壁呈现与地面同款 dirt/brick/grass/rock… 逐像素材质纹理，且从任何
// 角度观察光照/明暗与顶面一致（墙 = 顶面的延展，碰撞=所见不变式）。
// ============================================================

/** 每帧昼夜调制注册表（WallMaterial 及 Boss4D 墙材质；updateWallMaterialsLighting 统一喂） */
type WallLightTarget = THREE.ShaderMaterial;
const wallRegistry = new Set<WallLightTarget>();

/** Boss4D 墙材质注册（同享昼夜喂值；材质 dispose 时由 disposeVisual 释放再退注册） */
export function registerWallLightTarget(m: WallLightTarget): void {
  wallRegistry.add(m);
}
export function unregisterWallLightTarget(m: WallLightTarget): void {
  wallRegistry.delete(m);
}

const WALL_VERT = (useVertexColor: boolean) => /* glsl */ `
  varying vec2 vUv;      // 地块中心 uv（采样 uTileIds 得所属 tile id）
  varying vec2 vUvC;     // chunk 连续 uv（采样 uAlbedo/uLightmap，与顶面同约定）
  varying vec3 vColor;   // ★ 补丁色通道（§14.10；无补丁 = vec3(1.0)）
  varying vec3 vWpos;    // ★ 世界坐标（导数重建法线 + LOD 距离衰减）
  varying float vPw;     // ★ 补丁权重（补丁装饰纹理驱动）
  ${useVertexColor ? 'attribute vec4 color;  // ★ RGBA8：RGB=补丁色乘数，A=补丁权重' : ''}
  #include <common>
  #include <fog_pars_vertex>
  ${POS_DECODE_GLSL}
  ${SHARED_FINE_GLSL}
  void main() {
    vUv = uv;
    vColor = ${useVertexColor ? 'color.rgb' : 'vec3(1.0)'};
    vPw = ${useVertexColor ? 'color.a' : '0.0'};
    #ifdef USE_INSTANCING
      float t=position.x;
      vec4 path=instanceMatrix[0],heights=instanceMatrix[1],shape=instanceMatrix[2];
      vec2 xz=path.xy+path.zw*t;
      float d=min(shape.x>0.5?t:100.0,shape.y>0.5?1.0-t:100.0);
      float top=mix(heights.x,heights.y,t)-sharedArcDrop(d);
      float y=mix(top,mix(heights.z,heights.w,t),position.y);
      vUv=shape.zw;
      vec3 lp=sharedQuantize(vec3(xz.x,y,xz.y));
    #else
      #ifdef TERRAIN_RAW_POSITION
        highp vec3 lp = position;
      #else
        highp vec3 lp = decPos(position);
      #endif
    #endif
    vUvC = lp.xz / 60.0 + 0.5;         // 局部坐标（中心原点）→ chunk 0..1
    vec4 wp = modelMatrix * vec4(lp, 1.0);
    vWpos = wp.xyz;
    // ★ 墙面 2D 纹理坐标（沿墙水平距离, 绝对高度）改在片元里由重建法线现算：
    //   几何已不带 normal 属性（省 12B/顶点），墙面为平面 → 每面法线恒定，
    //   逐像素算出的 (hor, along) 与旧顶点版逐值一致（纹理不漂移）。
    vec4 mvPosition = modelViewMatrix * vec4(lp, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const WALL_FRAG = /* glsl */ `
  uniform sampler2D uAlbedo;
  uniform sampler2D uLightmap;
  uniform vec3 uAmbientColor;
  uniform vec3 uWinter;
  uniform vec3 uSunColor;
  uniform float uSunDay;       // 0..1 白昼度（夜晚直射保底开关）
  uniform float uWallEmissive; // 侧壁自发光保底（夜晚 >0；× 材质本色）
  uniform vec3 uSunDir;        // ★ 实时太阳方向（LOD 内方向重映射用）
  varying vec2 vUv;
  varying vec2 vUvC;
  varying vec3 vColor;   // ★ 补丁色通道（乘性染色；白=原样）
  varying vec3 vWpos;    // ★ 世界坐标（法线重建 + LOD 距离衰减）
  varying float vPw;     // ★ 补丁权重（补丁装饰纹理驱动）
  #include <common>
  #include <fog_pars_fragment>
  void main() {
    vec4 tile=texture2D(uTileIds,vUv)*255.;
    int id=int(tile.r+.5);
    bool isWaterWall = (id == 4);   // ★ 水体侧壁（id 4 = water）独立路径
    // The wall inherits the upper tile id. Grass on a mountain shoulder
    // must not extend forty metres down into the working face.
    if(uRegion==1 && vWpos.y < -3. && (id==11||id==12||id==17||id==19))id=23;

    vec3 Nw = normalize(cross(dFdx(vWpos), dFdy(vWpos)));
    vec2 vTex = vec2(abs(Nw.x)>abs(Nw.z)?vWpos.z:vWpos.x,vWpos.y);

    // ★ 光照/装饰采样点（2026-09-02 修正"侧壁与顶部颜色不一致"）：
    //   墙面是竖直面，vUvC（xz 投影）塌缩到墙脚线一个点——烘焙光图里墙脚是
    //   AO/阴影深区，整面墙取到"坑底光照"，再靠 2.9 增益拉亮 → 与顶面系统性
    //   色偏。改为非水墙采样 vUv（墙顶所属地块中心，与 uTileIds 同源）——
    //   光照与顶面同源同值，wallGain 回归 1.0，颜色自然一致（墙 = 顶面延展）。
    //   水墙保持墙脚投影 + 低增益（深暗水面观感是专调效果）。
    // ★ 补丁 = 乘性焦土染色（与顶面同款：albedo × vColor，保留墙面纹理细节）
    vec3 alb = texture2D(uAlbedo, isWaterWall ? vUvC : vUv).rgb * vColor;
    vec3 lm = texture2D(uLightmap, isWaterWall ? vUvC : vUv).rgb;
    vec2 field = shadeField(vTex);
    float distCam = length(cameraPosition - vWpos);
    SurfaceSample detail = terrainSurface(vTex,id,distCam,true,tile.gba);
    vec3 base = surfaceColor(oklchShade(vTex, id, field), detail);
    vec3 N = surfaceNormal(Nw,detail.slope,false);
    if (vPw > .001) alb *= mix(1.,patchDecor(vTex,vPw,detail.lch.x),${WALL_DECOR_GAIN});

    // ★ 4×4 地块边界描边（与顶面同款：分界线在墙面上延展）
    //   ★ 2026-12-01：同上走 tileEdgeMask（AA + 远景淡出，远处不闪点）
    base *= 1.0 - (tileEdgeMask((isWaterWall ? vUvC : vUv) * 15.0, distCam) * matSurface(id).w);

    // 伪 AO 仅作温和的大色块；真实接触遮蔽仍来自光照图 G。
    float ao = mix(1.0,smoothstep(-0.3, 0.3, field.x),${TERRAIN_QUIET.pseudoAo});

    // 天光和侧向散射在岩壁、坡脚和水体侧壁保留少量明暗层次。
    float d = mix(max(lm.r, ${WALL_NIGHT_DIRECT_FLOOR.toFixed(2)}), max(lm.r, ${WALL_DIRECT_DAY_FLOOR.toFixed(2)}), uSunDay);

    // ★ LOD 内实时太阳方向重映射（与顶面同款，2026-09-05）：墙面法线水平 →
    //   方向感最明显（朝阳墙/背阳墙随实时太阳全天旋转）；水墙豁免（深暗水面
    //   是专调观感，不随方向变亮）
    {
      vec3 Lw = normalize(uSunDir);
      float dirMod = clamp(max(dot(Nw, Lw), 0.12) / max(Lw.y, 0.12),
        ${SUN_DIR_MOD_MIN.toFixed(2)}, ${SUN_DIR_MOD_MAX.toFixed(2)});
      float lodW = 1.0-smoothstep(${SUN_DIR_LOD_NEAR.toFixed(1)}, ${SUN_DIR_LOD_FAR.toFixed(1)},distCam);
      d *= mix(1.0, dirMod, isWaterWall ? 0.0 : lodW) * clamp(1.+.67*dot(N-Nw,Lw),.74,1.25);
    }

    // 水墙与河床使用独立增益。
    float wallGain = isWaterWall ? ${WALL_BRIGHTNESS.toFixed(2)} * 0.32 : 1.0;
    vec3 lit = base * alb * (uAmbientColor * skyVisibility(lm.g * ao, uSunDay) + uSunColor * d) * wallGain;

    // ★ 侧壁自发光保底（LOD 发光思路）：竖直面法线不受上方光照（N·L≈0），
    //   光照公式对墙天然偏暗 → 材质本色直接发光，不受 AO/直射遮挡影响
    //   （水体侧壁不参与——见 isWaterWall 独立路径）
    if (!isWaterWall) lit += base * alb * uWallEmissive;
    if(uRegion!=0&&!isWaterWall){
      lit+=detail.glow*(1.-smoothstep(.01,.48,vPw));
      if(detail.wet>.001){
        vec3 eye=normalize(cameraPosition-vWpos);
        float glancing=pow(1.-clamp(dot(eye,N),0.,1.),3.);
        float gloss=pow(max(0.,dot(N,normalize(eye+uSunDir))),55.);
        lit+=detail.wet*(uAmbientColor*lm.g*(.027+.14*glancing)+uSunColor*max(0.,dot(uSunDir,N))*lm.r*.14*gloss);
      }
    }

    if(uWinter.y>.001){
      float rim = .42+.10*sin(vWpos.x*1.7+vWpos.z*2.9+vWpos.y*.24);
      lit = mix(lit,vec3(.33,.53,.75)*(.17+.83*uSunDay),rim*uWinter.y);
    }
    if(!isWaterWall&&(uSiteCount>0||uScorchCount>0||uBolide.w>.001))lit=illuminateImpact(lit,vWpos,Nw);
    gl_FragColor = vec4(lit, 1.0);
    #include <tonemapping_fragment>   // ★ 与全局 ACES 管线对齐（顶面同款）
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export class WallMaterial extends THREE.ShaderMaterial {
  private releaseTable?:()=>void;
  constructor(
    albedo: THREE.Texture,
    lightmap: THREE.Texture,
    cfg?: TileRenderConfig,
    useVertexColor = false, // ★ 补丁色通道（§14.10）：乘性焦土染色
  ) {
    const table=materialBindings(cfg);
    const u = Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), {
      uWinter:winter,uSquall:squall,...meteorUniforms,
      uSurfaces: terrainSurfaceUniform(),
      uAlbedo: { value: albedo },
      uLightmap: { value: lightmap },
      // 以下全部来自 / 与 TerrainMaterial 同源（cfg 与顶面每 chunk 同一份）
      uTileIds: { value: cfg?.tileIds ?? new THREE.DataTexture(new Uint8Array(225), 15, 15) },
      ...table.uniforms,
      uAmbientColor: { value: new THREE.Color(TERRAIN_LIGHT_TUNING.ambientDay).multiplyScalar(TERRAIN_LIGHT_TUNING.ambientDayIntensity) },
      uSunColor: { value: new THREE.Color(0xfff7ec).multiplyScalar(TERRAIN_LIGHT_TUNING.sunIntensity) },
      uSunDay: { value: 1 },
      uWallEmissive: { value: 0 },
      uSunDir: { value: new THREE.Vector3(-0.342, 1.0, 0.940).normalize() },
      uTime: { value: 0 },
    });
    super({
      defines:{...(table.texture?{TERRAIN_TABLE_TEXTURE:1}:{}),...(TERRAIN_RAW_POSITIONS?{TERRAIN_RAW_POSITION:1}:{})},
      uniforms: u,
      vertexShader: WALL_VERT(useVertexColor),
      fragmentShader: MATERIAL_GLSL + PATCH_DECOR_GLSL + METEOR_GLSL + WALL_FRAG,
      fog: true,
    });
    this.releaseTable=table.release;
    wallRegistry.add(this);
    // ★ 必须 false：vertexColors=true 时 three 注入 `attribute vec3 color`（USE_COLOR），
    //   与本着色器声明的 `attribute vec4 color` 冲突（重复声明 → 编译失败）
    this.vertexColors = false;
  }

  override dispose(): void {
    wallRegistry.delete(this);
    this.releaseTable?.();this.releaseTable=undefined;
    super.dispose();
  }
}

/** 模式退出清空注册表（材质由 disposeVisual 释放；世界 Hot 段统一 reset 重来）。
 *  ★ 常驻共享材质（userData.decorShared，如 sharedWaterMaterial）不得清——
 *    它是模块单例，构造时注册一次，被清掉后不会重新注册 → uTime/昼夜喂值冻结
 *    （症状：返回舰船再进战场后水体静止、落水抖动失效）。 */
export function clearWallMaterialRegistry(): void {
  for (const m of [...wallRegistry]) {
    if ((m.userData as { decorShared?: boolean } | undefined)?.decorShared) continue;
    wallRegistry.delete(m);
  }
}

/**
 * 每帧昼夜调制（RenderManager.follow 调用；所有活跃地形材质统一喂值）。
 * @param sun 太阳状态（renderManager.querySun 同源）
 */
export function updateTerrainLighting(sun: {
  dir: { x: number; y: number; z: number };
  color: number;
  intensityScale: number;
  daylight: number;
}): void {
  const T = TERRAIN_LIGHT_TUNING;
  const ambient = terrainAmbient(sun.daylight);
  // ★ 水平太阳方向（实时层：每帧算一次，喂给 LOD 方位分层；避免 per-pixel 重复计算）
  const hxz = Math.hypot(sun.dir.x, sun.dir.z) || 1;
  const sunSide = new THREE.Vector2(sun.dir.x / hxz, sun.dir.z / hxz);
  for (const m of registry) {
    // ★ 视野锥外（ChunkManager.markLightVisibility 标记）→ 跳过；进视野下一帧恢复
    if (m.userData.lightVisible === false) continue;
    m.uniforms.uAmbientColor.value.copy(ambient);
    m.uniforms.uSunColor.value.setHex(sun.color).multiplyScalar(T.sunIntensity * sun.intensityScale);
    m.uniforms.uSunDir.value.set(sun.dir.x, sun.dir.y, sun.dir.z);
    m.uniforms.uSunSide.value.copy(sunSide);
    m.uniforms.uSunDay.value = sun.daylight;
    // ★ 动画材质时钟（水波/余烬闪烁；静态材质不读它，仅 uniform 更新零成本）
    if (m.uniforms.uTime) m.uniforms.uTime.value = simNow();
  }
}

/**
 * 每帧昼夜调制（RenderManager.follow 调用；侧壁 WallMaterial 统一喂值）。
 * ★ 与顶面完全相同的光照（2026-09-01）：侧壁重新采样烘焙光图 uLightmap，
 *   朝阳/背阳由烘焙的 lm.r 决定——不再有每面方向系数，任何角度看一致。
 *   这里只喂与顶面同源的 uAmbientColor/uSunColor（昼夜色温/强度）。
 */
export function updateWallMaterialsLighting(sun: {
  color: number;
  intensityScale: number;
  daylight: number;
  dir: { x: number; y: number; z: number };
}): void {
  const T = TERRAIN_LIGHT_TUNING;
  const ambient = terrainAmbient(sun.daylight);
  for (const m of wallRegistry) {
    // ★ 视野锥外（ChunkManager.markLightVisibility 标记）→ 跳过；进视野下一帧恢复
    if (m.userData.lightVisible === false) continue;
    m.uniforms.uAmbientColor.value.copy(ambient);
    m.uniforms.uSunColor.value.setHex(sun.color).multiplyScalar(T.sunIntensity * sun.intensityScale);
    // ★ 夜晚直射保底开关（WALL_FRAG 用；Boss4D 墙材质无此 uniform，跳过）
    if (m.uniforms.uSunDay) m.uniforms.uSunDay.value = sun.daylight;
    // ★ 实时太阳方向（LOD 内方向重映射用；守卫式，Boss4D 墙材质跳过）
    if (m.uniforms.uSunDir) m.uniforms.uSunDir.value.set(sun.dir.x, sun.dir.y, sun.dir.z);
    // ★ 侧壁自发光保底：墙面法线水平，上方来光几乎不受直射 → 夜晚用
    //   材质本色直接发光（白天 0，随 daylight 平滑淡入）
    if (m.uniforms.uWallEmissive) {
      m.uniforms.uWallEmissive.value = (1 - sun.daylight) * WALL_EMISSIVE;
    }
    // ★ 动画材质时钟（守卫式——Boss4D 墙材质无此 uniform 时跳过）
    if (m.uniforms.uTime) m.uniforms.uTime.value = simNow();
  }
}

// 先在各自的线性颜色上乘光强，再插值。天色与强度分开相乘会在清晨重复压暗。
const dayFill = new THREE.Color();
const nightFill = new THREE.Color();
export function terrainAmbient(daylight: number): THREE.Color {
  const T = TERRAIN_LIGHT_TUNING;
  dayFill.setHex(T.ambientDay).multiplyScalar(T.ambientDayIntensity);
  return nightFill.setHex(T.ambientNight).multiplyScalar(T.ambientNightIntensity).lerp(dayFill, daylight);
}
