import * as THREE from 'three';
import { regionNames } from './RegionStyle';
import { regionalFinish,finishStyle } from './RegionalFinish';
import { tileById } from './Tiles';
import { applyGroupTintHsl, SEMANTIC_THEME_MIX, type GroupPalette } from './TileGroups';
import { resolveTileLook } from './TileMaterials';
import { srgbHslToOklch, srgbHslJitterAmp } from './colorLab';
import { MATERIAL_SLOTS, type TileRenderConfig } from './TerrainMaterial';
import { materialFnIndex, writeSurfaceStyle, TERRAIN_QUIET, regionalLayerIndex } from './TerrainSurfaceCatalog';

/**
 * 构建每 chunk 的材质渲染配置：
 * 块 id 微纹理（15×15 R8，Nearest）+ 材质参数数组（按 tileId 索引打包）。
 * 有材质的地块 → 基色/表面/图案参数；无材质 → 默认值（叠加层提供颜色）。
 */
export function buildTileRenderConfig(
  chunkData: { blockTypes: Uint8Array; heights?:Float32Array; finishHints?:Uint16Array }, palette?: GroupPalette, lookup = tileById,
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
    const look = resolveTileLook(td);
    const region=palette?.region;
    const coating=regionalFinish(region,id);
    const deck=coating==='porcelain';
    const stone=coating==='quay'&&id===11;
    const pattern=deck?resolveTileLook(lookup(21)):stone?resolveTileLook(lookup(16)):look;
    const mat = pattern.mat;
    // 无材质时由 albedo 提供完整颜色，基色必须为白，避免重复相乘。
    const tintHsl = mat
      ? applyGroupTintHsl(look.baseHsl, palette, td.isDepression ? SEMANTIC_THEME_MIX : 1,id)
      : look.baseHsl;
    const lch = mat
      ? srgbHslToOklch(tintHsl.h, tintHsl.s, tintHsl.l)
      : { L: 1, C: 0, H: 0 };
    base[id * 4] = lch.L;
    base[id * 4 + 1] = lch.C;
    base[id * 4 + 2] = lch.H;
    base[id * 4 + 3] = mat?.detail.surface.roughness ?? 0.9;
    // ★ 逐地块抖动幅度：GPU 化（原 albedo 侧 CPU 抖动移除）→ uMatJitter[id].xyz
    const j = td.visual.jitter ?? { h: 0, s: 0, l: 0 };
    const jlch = td.visual.material
      ? srgbHslJitterAmp(tintHsl.h, tintHsl.s, tintHsl.l, j.h, j.s, j.l)
      : { L: 0, C: 0, H: 0 };
    jitter[id * 4] = jlch.L * TERRAIN_QUIET.jitter;
    jitter[id * 4 + 1] = jlch.C * TERRAIN_QUIET.jitter;
    jitter[id * 4 + 2] = jlch.H * TERRAIN_QUIET.jitter;
    const s = mat?.detail.surface;
    surface[id * 4] = s?.specular ?? 0;
    surface[id * 4 + 1] = s?.fresnel ?? 0;
    surface[id * 4 + 2] = s?.emissive ? s.emissive.strength : 0;
    // 浇筑缝本身沿 4 m 边界。错缝石板与木板有独立走向，弱化横穿板面的布防线。
    const line = mat?.fnId === 'cement' ? .12 : mat?.fnId === 'brick' || mat?.fnId === 'wood' ? .045 : .07;
    surface[id * 4 + 3] = td.visual.borderLine === false ? 0 : line;
    emissive[id * 4] = s?.emissive?.r ?? 0;
    emissive[id * 4 + 1] = s?.emissive?.g ?? 0;
    emissive[id * 4 + 2] = s?.emissive?.b ?? 0;
    // 材质图案参数：模板声明顺序打包（GLSL 端按同序索引读取）
    if (mat) {
      const merged = pattern.params;
      fn[id] = materialFnIndex(mat.fnId);
      lodEmissive[id] = mat.detail.lodEmissive ?? 0;
      let i = 0;
      for (const k of Object.keys(mat.detail.params)) {
        if (i === 8) throw Error('材质模板参数超过预留的 8 个槽位 ' + mat.fnId);
        params[id * 16 + i++] = merged[k] ?? mat.detail.params[k];
      }
      writeSurfaceStyle(params, id * 16, mat.fnId, merged);
      // ★ 通用装饰槽（slot 15）：条带装饰强度——全材质统一索引（模板无需声明），
      //   地块 material.params 加 { stripes: 0.6 } 即启用，0/缺省 = 关
      params[id * 16 + 15] = merged.stripes ?? 0;
      // ★ 通用装饰槽（slot 14）：警示贴画强度——沙土地块专属（黑黄警示方框），
      //   地块 material.params 加 { hazard: 0.85 } 即启用，0/缺省 = 关
      params[id * 16 + 14] = merged.hazard ?? 0;
      if(region && id>=10){
        // No training-ground paint or luminous platform outlines on natural landforms.
        params[id*16+14]=params[id*16+15]=0;
        surface[id*4+3]=0;
        lodEmissive[id]=0;
        if(coating){
          const data=finishStyle[coating];
          params.set(data.slice(0,6),id*16+8);
          base[id*4+3]=data[6];
          surface[id*4]=data[7];surface[id*4+1]=data[8];
          // RGB is still reserved for the original emission. The unused A
          // selects a filtered detail layer on both table storage paths.
          emissive[id*4+3]=regionalLayerIndex(coating);
        }
      }
    }
  }

  // Reuse the existing nearest lookup. Original maps keep R8, regional
  // maps add original lip elevation (0 = unknown), edges and vent address.
  const {blockTypes,heights,finishHints}=chunkData;
  const rich=!!(palette?.region&&heights&&finishHints);
  const texels=rich?new Uint8Array(blockTypes.length*4):Uint8Array.from(blockTypes);
  if(rich)for(let i=0;i<blockTypes.length;i++){
    const h=heights[(Math.floor(i/15)*4+2)*60+i%15*4+2];
    texels[i*4]=blockTypes[i];
    texels[i*4+1]=Math.min(255,Math.max(1,Math.round((h+60)*2)));
    texels[i*4+2]=finishHints[i]&255;
    texels[i*4+3]=finishHints[i]>>8;
  }
  const tileIds = new THREE.DataTexture(texels,15,15,
    rich?THREE.RGBAFormat:THREE.RedFormat,THREE.UnsignedByteType);
  tileIds.magFilter = THREE.NearestFilter;
  tileIds.minFilter = THREE.NearestFilter;
  tileIds.flipY = false;
  tileIds.needsUpdate = true;

  return { regionIndex:palette?.region?regionNames.indexOf(palette.region)+1:0, tileIds, base, jitter, surface, emissive, params, lodEmissive, fn };
}
