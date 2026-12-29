// ============================================================
// PatchDecor —— 补丁装饰性纹理库（补丁属性的一部分，§14.10 延伸）
// ============================================================
// 语义（2026-09-05 用户定调）：坑洞/裂痕内部"坑坑洼洼"的观感 = 装饰性纹理，
//   作为补丁的属性挂在 PatchOverlay.decor 上（对齐"地块挂材质"的数据驱动风格）。
//   观感随补丁权重 u（depthOf / PATCH_DEPTH，几何侧逐顶点输出）渐变：
//     坑口（u≈0）        → 无装饰（与原地面连续）
//     坑缘坡降带（u 0.2~）→ 碎屑渐入（入坑带）
//     坑心/坑底（u≈1）   → ★ 满强度碎屑坑洼（2026-09-05 用户修正：坑底最需要
//                          凹凸噪点——原"剥蚀带向坑心收敛"设计作废）
//   渲染路径：geometry 逐顶点补丁权重（FaceGeometry.patchW → attribute "apw"）
//   → shader 每像素调图案函数（亮度乘数 + 伪法线扰动）——零烘焙、零贴图，
//   与地块材质库（TileMaterials/TerrainMaterial）同一程序化哲学。
//
// 本文件 = 注册表（声明式模板，对齐 TileMaterials）+ GLSL 图案函数库。
// 加装饰图案 = registerPatchDecor 登记 + PATCH_DECOR_GLSL 加函数 + patchDecor 分发行。
// ============================================================

/** 装饰图案定义（fnId 即注册表索引；params 为参数模板，v1 图案参数内置于 GLSL 常量） */
export interface PatchDecorDef {
  fnId: string;
  label: string;
  /** 参数模板（声明用；v1 由 GLSL 常量承载，uniform 化是后续扩展） */
  params: Record<string, number>;
}

const REGISTRY = new Map<string, PatchDecorDef>();

/** 扩展点：注册补丁装饰图案 */
export function registerPatchDecor(def: PatchDecorDef): void {
  REGISTRY.set(def.fnId, def);
}

/** 补丁装饰声明（PatchOverlay.decor 的类型；strength 缩放整体强度） */
export interface PatchDecorSpec {
  fnId: string;
  strength: number;
}

/** 默认装饰：碎屑坑洼（gravel）——弹坑/裂痕的通用"内部坑洼"观感 */
export const DEFAULT_PATCH_DECOR: PatchDecorSpec = { fnId: 'gravel', strength: 1 };

registerPatchDecor({
  fnId: 'gravel',
  label: '碎屑坑洼',
  params: {
    grainFreq: 52,     // ① 碎粒频率（1/m，高频 hash 亮度抖动）
    grainAmp: 0.30,    //    碎粒亮度幅度
    depressFreq: 9.0,  // ② 塌陷斑频率（1/m，value noise 负偏置）
    depressDepth: 0.85, //   塌陷暗斑深度
    rimGain: 0.20,     // ③ 碎屑堆缘微亮环
    bandEdge: 0.22,    // ④ 入坑带：碎屑渐入完成位置（u）→ 此后满强度直达坑底
  },
});

// ============================================================
// 坑底用原有地表明度与大尺度凹陷调制补丁。侧壁仍由 WALL_DECOR_GAIN 单独减弱。
export const PATCH_DECOR_GLSL = /* glsl */ `
  float patchDecor(vec2 w, float u, float surfaceL) {
    float k = u * smoothstep(.02,.22,u);
    float depression = vnoise2(w*.85)-.60;
    return 1. + (.24*depression + .50*surfaceL)*k;
  }
`;
