import * as THREE from 'three';
import { tileById } from './Tiles';
import { applyGroupTintHsl, SEMANTIC_THEME_MIX, type GroupPalette } from './TileGroups';
import { resolveTileLook } from './TileMaterials';
import { srgbHslToOklch, srgbHslJitterAmp } from './colorLab';
import { MATERIAL_SLOTS, type TileRenderConfig } from './TerrainMaterial';
import { materialFnIndex, writeSurfaceStyle } from './TerrainSurfaceCatalog';

/**
 * 构建每 chunk 的材质渲染配置：
 * 块 id 微纹理（15×15 R8，Nearest）+ 材质参数数组（按 tileId 索引打包）。
 * 有材质的地块 → 基色/表面/图案参数；无材质 → 默认值（叠加层提供颜色）。
 */
export function buildTileRenderConfig(
  chunkData: { blockTypes: Uint8Array }, palette?: GroupPalette, lookup = tileById,
): TileRenderConfig {
  const base = new Float32Array(MATERIAL_SLOTS * 4);
  const jitter = new Float32Array(MATERIAL_SLOTS * 4);
  const surface = new Float32Array(MATERIAL_SLOTS * 4);
  const emissive = new Float32Array(MATERIAL_SLOTS * 4);
  const params = new Float32Array(MATERIAL_SLOTS * 16);
  const fn = new Int32Array(MATERIAL_SLOTS).fill(-1);
  const lodEmissive = new Float32Array(MATERIAL_SLOTS);

   for (let id = 0; id < MATERIAL_SLOTS; id++) {
     const td = lookup(id);
     const look = resolveTileLook(td); // ★ 两级解析：一级底色（基底）+ 二级细节材质
     const mat = look.mat;
      // ★ 无材质地块：基色由 albedo 纹理承载，uMatBaseLCH 必须置白（OKLab 白 = L1,C0,H0），
      //   否则 base=LCH 解码 × alb(已含完整基色) 会把颜色平方 → 坑/水/冰发黑
      // ★ 有材质地块：uMatBaseLCH = 组调色板(融合原 RegionTheme)调制后的材质一级底色，
      //   着色器 oklchShade = LCH + 二级细节逐像素偏移 + 每地块抖动
      //   （2026-08-31：旧实现直接喂 sRGB 值到 linear 管线 = srgb/linear bug；现整链路 OKLab）
      const tintHsl = mat
        ? applyGroupTintHsl(look.baseHsl, palette, td.isDepression ? SEMANTIC_THEME_MIX : 1)
        : look.baseHsl;
      const lch = mat
        ? srgbHslToOklch(tintHsl.h, tintHsl.s, tintHsl.l)
        : { L: 1, C: 0, H: 0 };   // OKLab 白
     base[id * 4] = lch.L;
     base[id * 4 + 1] = lch.C;
     base[id * 4 + 2] = lch.H;
    base[id * 4 + 3] = mat?.detail.surface.roughness ?? 0.9;
    // ★ 逐地块抖动幅度：GPU 化（原 albedo 侧 CPU 抖动移除）→ uMatJitter[id].xyz
    const j = td.visual.jitter ?? { h: 0, s: 0, l: 0 };
    const jlch = td.visual.material
      ? srgbHslJitterAmp(tintHsl.h, tintHsl.s, tintHsl.l, j.h, j.s, j.l)
      : { L: 0, C: 0, H: 0 };
    jitter[id * 4] = jlch.L;
    jitter[id * 4 + 1] = jlch.C;
    jitter[id * 4 + 2] = jlch.H;
    const s = mat?.detail.surface;
    surface[id * 4] = s?.specular ?? 0;
    surface[id * 4 + 1] = s?.fresnel ?? 0;
    surface[id * 4 + 2] = s?.emissive ? s.emissive.strength : 0;
    // 保留布防用的 4 米分界，但只压低本色的亮度，避免铺满黑色网格。
    const built = mat?.fnId === 'brick' || mat?.fnId === 'wood' || mat?.fnId === 'cement';
    surface[id * 4 + 3] = td.visual.borderLine === false ? 0 : built ? .32 : .19;
    emissive[id * 4] = s?.emissive?.r ?? 0;
    emissive[id * 4 + 1] = s?.emissive?.g ?? 0;
    emissive[id * 4 + 2] = s?.emissive?.b ?? 0;
    // 材质图案参数：模板声明顺序打包（GLSL 端按同序索引读取）
    if (mat) {
      const merged = look.params;
      fn[id] = materialFnIndex(mat.fnId);
      lodEmissive[id] = mat.detail.lodEmissive ?? 0;
      writeSurfaceStyle(params, id * 16, mat.fnId, merged);
      let i = 0;
      for (const k of Object.keys(mat.detail.params)) {
        params[id * 16 + i++] = merged[k] ?? mat.detail.params[k];
      }
      // ★ 通用装饰槽（slot 15）：条带装饰强度——全材质统一索引（模板无需声明），
      //   地块 material.params 加 { stripes: 0.6 } 即启用，0/缺省 = 关
      params[id * 16 + 15] = merged.stripes ?? 0;
      // ★ 通用装饰槽（slot 14）：警示贴画强度——沙土地块专属（黑黄警示方框），
      //   地块 material.params 加 { hazard: 0.85 } 即启用，0/缺省 = 关
      params[id * 16 + 14] = merged.hazard ?? 0;
    }
  }

  const tileIds = new THREE.DataTexture(
    Uint8Array.from(chunkData.blockTypes), 15, 15,
    THREE.RedFormat, THREE.UnsignedByteType,
  );
  tileIds.magFilter = THREE.NearestFilter;
  tileIds.minFilter = THREE.NearestFilter;
  tileIds.flipY = false;
  tileIds.needsUpdate = true;

  return { tileIds, base, jitter, surface, emissive, params, lodEmissive, fn };
}
