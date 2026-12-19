// ============================================================
// vfx/texturePool —— 预览用的纹理池（FrameData → FTX 帧契约）
// ============================================================
// ★★ 本文件是**编辑器侧唯一的适配器**：它把编辑器的 FrameData 转成与游戏
//    `全新的游戏/src/vendor/player/core/ftx.ts` 完全同构的帧数据：
//
//      base      RGBA8 HSL（0~1 量化到 0~255），**bbox 尺寸**，NearestFilter
//      residual  RGBA8 量化残差（128 = 中性，alpha = 区域存在度），**bbox 尺寸**，NearestFilter
//
//    与 `buildFrameTexture(frame, palette, 'u8')` 逐项对齐：
//      · base 用 u8 而不是 Float32（游戏世界模式就是 u8，省 4 倍显存）；
//      · 两张纹理都裁到 bbox —— 游戏里两者都是 bbox 尺寸，采样是 1:1；
//      · 都用 Nearest —— base 是"色块"、残差按源像素比对，插值反而糊。
//
//    ★ 迁移到游戏时：删掉本文件，把 `FtxFrame` 换成游戏 `FxGpuFrame`
//      （`FxAssetCache.getFramePair`），预览/运行时一行不用改。
//
// 为什么必须裁 bbox：编辑器里 `boundResidualTexture` 是**全帧**尺寸（bbox 外填充
//   中性 128 + alpha 0），而 `baseHslData` 是 **bbox** 尺寸。之前预览把 base 按
//   bbox 映射、残差按全帧采样 —— bbox 不在 (0,0) 时两个通道会错位。裁齐之后
//   采样 UV = 帧内 UV，与游戏的 uFrameSize/uBbox 映射结果一致。

import * as THREE from 'three';
import type { FrameData } from '../types';

/** 一帧 FTX 数据（与游戏 buildFrameTexture 的产物同构） */
export interface FtxFrame {
  /** RGBA8 HSL（H,S,L,A 各 1 字节） */
  base: THREE.DataTexture;
  /** RGBA8 量化残差（RGB 128 = 中性，A = 区域存在度） */
  residual: THREE.DataTexture;
  width: number;
  height: number;
}

export interface FtxTextures {
  /** 槽 id（图层 id；迁移后 = 特效包内纹理卷的 cell/atom id） */
  slot: string;
  /** FTX 双通道；缺 base 或残差时为 null（只能走 rgba 模式） */
  frame: FtxFrame | null;
  /** 已解码的显示色（全帧尺寸），只给 mode = rgba 用 */
  color: THREE.DataTexture | null;
}

interface PoolEntry {
  fd: FrameData;
  baseSrc: object | null;
  residSrc: object | null;
  colorSrc: object | null;
  tex: FtxTextures;
}

const pool = new Map<string, PoolEntry>();

export function baseTexture(data: ArrayBufferView, w: number, h: number, type: THREE.TextureDataType): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, type);
  t.flipY = false;
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

/** Float32 HSL（bbox 尺寸）→ Uint8 HSL，与 buildBaseHslDataU8 同一量化 */
export function hslFloatToU8(src: Float32Array): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = Math.round(src[i] * 255);
  return out;
}

/** 全帧 ImageData 裁到 bbox（row0 = 顶部，与 flipY=false 一致） */
export function cropToBbox(
  img: ImageData, bx: number, by: number, bw: number, bh: number,
): { data: Uint8Array; width: number; height: number } {
  const out = new Uint8Array(bw * bh * 4);
  for (let y = 0; y < bh; y++) {
    const sy = by + y;
    if (sy < 0 || sy >= img.height) continue;
    const x0 = Math.max(0, -bx);
    const x1 = Math.min(bw, img.width - bx);
    if (x1 <= x0) continue;
    const src = (sy * img.width + (bx + x0)) * 4;
    const dst = (y * bw + x0) * 4;
    out.set(img.data.subarray(src, src + (x1 - x0) * 4), dst);
  }
  return { data: out, width: bw, height: bh };
}

function disposeEntry(e: PoolEntry): void {
  e.tex.frame?.base.dispose();
  e.tex.frame?.residual.dispose();
  e.tex.color?.dispose();
}

/** 取（或建）某个图层的 FTX 帧；没有可用数据时返回 null */
export function getFtxTextures(slot: string, fd: FrameData | null | undefined, includeColor = true): FtxTextures | null {
  if (!fd) return null;
  const baseSrc = fd.baseHslData ?? null;
  const residSrc = fd.boundResidualTexture ?? null;
  const colorSrc = includeColor ? fd.boundBaseTexture ?? null : null;
  if (!baseSrc && !colorSrc) return null;

  const hit = pool.get(slot);
  if (hit && hit.fd === fd && hit.baseSrc === baseSrc
    && hit.residSrc === residSrc && hit.colorSrc === colorSrc) {
    return hit.tex;
  }
  if (hit) disposeEntry(hit);

  // bbox：rawBbox 缺失时认为整帧就是内容区
  const bb = fd.rawBbox;
  const fullW = fd.sourceResolution || residSrc?.width || colorSrc?.width || baseSrc?.width || 1;
  const fullH = fd.sourceHeight || residSrc?.height || colorSrc?.height || baseSrc?.height || 1;
  const bbox = bb
    ? { x: bb.x, y: bb.y, w: Math.max(1, bb.w), h: Math.max(1, bb.h) }
    : { x: 0, y: 0, w: baseSrc?.width ?? fullW, h: baseSrc?.height ?? fullH };

  let frame: FtxFrame | null = null;
  if (baseSrc && residSrc) {
    // 残差：全帧 → bbox，与 base 对齐（游戏里两者都是 bbox 尺寸）
    // ★ 尺寸以 baseSrc 为准（它就是 bbox 的量化结果），避免 rawBbox 与量化尺寸取整不一致
    const resid = cropToBbox(residSrc, bbox.x, bbox.y, baseSrc.width, baseSrc.height);
    frame = {
      base: baseTexture(hslFloatToU8(baseSrc.data), baseSrc.width, baseSrc.height, THREE.UnsignedByteType),
      residual: baseTexture(resid.data, resid.width, resid.height, THREE.UnsignedByteType),
      width: baseSrc.width,
      height: baseSrc.height,
    };
  }

  const tex: FtxTextures = {
    slot,
    frame,
    color: colorSrc
      ? baseTexture(new Uint8Array(colorSrc.data.buffer.slice(0)), colorSrc.width, colorSrc.height, THREE.UnsignedByteType)
      : null,
  };

  pool.set(slot, { fd, baseSrc, residSrc, colorSrc, tex });
  return tex;
}

/** 只保留当前预算已批准的图层，原始 FrameData 由绘画页持有。 */
export function retainTextureSlots(keep: ReadonlySet<string>): void {
  for (const [id, entry] of pool) {
    if (keep.has(id)) continue;
    disposeEntry(entry);
    pool.delete(id);
  }
}

/** 释放全部槽纹理（预览卸载时调用） */
export function disposeTexturePool(): void {
  for (const e of pool.values()) disposeEntry(e);
  pool.clear();
}

/** 纹理槽候选：有帧数据、且至少有一张可用纹理的图层 */
export interface TextureSlotInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  /** 是否有完整 FTX 双通道（base + residual） */
  hasFtx: boolean;
}

export function listTextureSlots(
  frameDataMap: Record<string, FrameData>,
  layers: { id: string; name: string }[],
): TextureSlotInfo[] {
  const out: TextureSlotInfo[] = [];
  for (const layer of layers) {
    const fd = frameDataMap[layer.id];
    if (!fd) continue;
    const hasFtx = !!fd.baseHslData && !!fd.boundResidualTexture;
    if (!hasFtx && !fd.boundBaseTexture) continue;
    out.push({
      id: layer.id,
      name: layer.name,
      width: fd.sourceResolution || fd.boundBaseTexture?.width || 0,
      height: fd.sourceHeight || fd.boundBaseTexture?.height || 0,
      hasFtx,
    });
  }
  return out;
}
