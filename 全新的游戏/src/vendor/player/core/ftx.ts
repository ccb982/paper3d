import * as THREE from 'three';
import type { FrameTextureData, PaletteColor } from './types';

function invertDelta8(filtered: Uint8Array, stride: number): Uint8Array {
  const out = new Uint8Array(filtered.length);
  for (let i = 0; i < filtered.length; i++) {
    if (i % stride === 0) out[i] = filtered[i];
    else out[i] = filtered[i] + out[i - 1];
  }
  return out;
}

function unpackRGB565(packed: number): { s: number; h: number; l: number } {
  return { s: (packed >> 11) & 0x1F, h: (packed >> 5) & 0x3F, l: packed & 0x1F };
}

export interface DecodedMultiFrame {
  palette: PaletteColor[];
  frames: FrameTextureData[];
}

export function decodeMultiFrame(buffer: ArrayBuffer): DecodedMultiFrame {
  const view = new DataView(buffer);
  let offset = 0;

  const magic = view.getUint32(offset, false);
  offset += 4;
  if (magic !== 0x46545833) throw new Error('无效的 FTX3 格式 (Magic 不匹配)');

  const version = view.getUint8(offset);
  offset += 1;
  if (version !== 3) throw new Error(`不支持的 FTX 版本: ${version}`);

  const predictionFlag = view.getUint8(offset);
  offset += 1;
  const enablePrediction = predictionFlag === 1;

  const frameCount = view.getUint16(offset, true);
  offset += 2;
  const paletteCount = view.getUint16(offset, true);
  offset += 2;

  const palette: PaletteColor[] = [];
  for (let i = 0; i < paletteCount; i++) {
    palette.push({
      h: view.getFloat32(offset, true),
      s: view.getFloat32(offset + 4, true),
      l: view.getFloat32(offset + 8, true),
    });
    offset += 12;
  }

  const frames: FrameTextureData[] = [];
  let prevDecodedRegion: Uint8Array | null = null;

  for (let f = 0; f < frameCount; f++) {
    const nameLen = view.getUint8(offset);
    offset += 1;
    const nameBytes = new Uint8Array(buffer, offset, nameLen);
    const name = new TextDecoder().decode(nameBytes);
    offset += nameLen;

    const width = view.getUint16(offset, true); offset += 2;
    const height = view.getUint16(offset, true); offset += 2;
    const bboxX = view.getUint16(offset, true); offset += 2;
    const bboxY = view.getUint16(offset, true); offset += 2;
    const bboxW = view.getUint16(offset, true); offset += 2;
    const bboxH = view.getUint16(offset, true); offset += 2;
    const bbox = { x: bboxX, y: bboxY, w: bboxW, h: bboxH };

    const blockFlags = view.getBigUint64(offset, true);
    offset += 8;

    const regionIdTexLen = view.getUint32(offset, true);
    offset += 4;
    let regionIdTex: Uint8Array;
    if (regionIdTexLen > 0) {
      const regionDiff = new Uint8Array(buffer, offset, regionIdTexLen);
      offset += regionIdTexLen;
      const processedRegion = invertDelta8(regionDiff, bbox.w);

      if (!enablePrediction) {
        regionIdTex = new Uint8Array(processedRegion.length);
        for (let i = 0; i < processedRegion.length; i++) {
          const val = processedRegion[i];
          regionIdTex[i] = val === 0 ? 0 : val - 1;
        }
      } else {
        if (prevDecodedRegion === null) {
          regionIdTex = new Uint8Array(processedRegion.length);
          for (let i = 0; i < processedRegion.length; i++) {
            const val = processedRegion[i];
            regionIdTex[i] = val === 0 ? 0 : val - 1;
          }
        } else {
          regionIdTex = new Uint8Array(processedRegion.length);
          for (let i = 0; i < processedRegion.length; i++) {
            const val = processedRegion[i];
            if (val === 1) {
              regionIdTex[i] = prevDecodedRegion[i];
            } else {
              regionIdTex[i] = val === 0 ? 0 : val - 1;
            }
          }
        }
        prevDecodedRegion = regionIdTex;
      }
    } else {
      regionIdTex = new Uint8Array(0);
    }

    const deltaPackedLen = view.getUint32(offset, true);
    offset += 4;
    let deltaPacked: Uint16Array;
    if (deltaPackedLen > 0) {
      const deltaBytes = new Uint8Array(buffer, offset, deltaPackedLen);
      offset += deltaPackedLen;
      const totalPixels = bbox.w * bbox.h;
      const hDiff = deltaBytes.slice(0, totalPixels);
      const sDiff = deltaBytes.slice(totalPixels, totalPixels * 2);
      const lDiff = deltaBytes.slice(totalPixels * 2, totalPixels * 3);
      const hChannel = invertDelta8(hDiff, bbox.w);
      const sChannel = invertDelta8(sDiff, bbox.w);
      const lChannel = invertDelta8(lDiff, bbox.w);
      deltaPacked = new Uint16Array(totalPixels);
      for (let i = 0; i < totalPixels; i++) {
        deltaPacked[i] = ((sChannel[i] & 0x1F) << 11) | ((hChannel[i] & 0x3F) << 5) | (lChannel[i] & 0x1F);
      }
    } else {
      deltaPacked = new Uint16Array(0);
    }

    frames.push({ name, width, height, bbox, regionIdTex, deltaPacked, blockFlags });
  }

  return { palette, frames };
}

export function buildBaseHslData(
  frame: FrameTextureData,
  palette: PaletteColor[],
  /** ★★ 目标尺寸（可选）：直接按目标尺寸**采样生成**，不再"先建原尺寸再降采样"。
   *  这样尺寸压缩的实例（死亡特效）峰值内存只有 目标尺寸，不会瞬时多出原尺寸的大数组。 */
  targetW?: number,
  targetH?: number,
): { data: Float32Array; width: number; height: number } | null {
  const { bbox, regionIdTex } = frame;
  const sw = bbox.w;
  const sh = bbox.h;
  if (sw === 0 || sh === 0) return null;

  const w = Math.max(1, Math.min(sw, targetW ?? sw));
  const h = Math.max(1, Math.min(sh, targetH ?? sh));
  const data = new Float32Array(w * h * 4);
  const hasId = regionIdTex.length > 0;

  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, (((y + 0.5) * sh) / h) | 0);
    const rowS = sy * sw;
    const rowD = y * w;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, (((x + 0.5) * sw) / w) | 0);
      const src = rowS + sx;
      const idx4 = (rowD + x) * 4;
      const colorId = hasId ? regionIdTex[src]! : 0;
      if (colorId === 0) {
        data[idx4 + 3] = 0;
        continue;
      }
      const paletteIdx = colorId - 1;
      const base = paletteIdx < palette.length ? palette[paletteIdx]! : { h: 0, s: 0, l: 0 };
      data[idx4] = base.h;
      data[idx4 + 1] = base.s;
      data[idx4 + 2] = base.l;
      data[idx4 + 3] = 1.0;
    }
  }

  return { data, width: w, height: h };
}

/**
 * ★★ 8bit 版基础色（GPU 上传用；2026-12-11）：
 *   base 只是调色板色块，Nearest 采样、无插值需求 ⇒ Float32(16 B/px) 纯浪费。
 *   量化到 RGBA8(4 B/px)：色相步进 ≈ 1.4°、S/L ≈ 0.4%，像素风不可见。
 *   ★ 不能直接存 HSL 到块压缩格式（H 循环会在块内插值出青色），所以这里只做 8bit 线性量化。
 */
export function buildBaseHslDataU8(
  frame: FrameTextureData,
  palette: PaletteColor[],
  targetW?: number,
  targetH?: number,
): { data: Uint8Array; width: number; height: number } | null {
  const f = buildBaseHslData(frame, palette, targetW, targetH);
  if (!f) return null;
  const data = new Uint8Array(f.data.length);
  for (let i = 0; i < data.length; i++) data[i] = Math.round(f.data[i]! * 255);
  return { data, width: f.width, height: f.height };
}

/**
 * 生成残差纹理（Uint8，每通道 1 字节，统一 0.5 范围）。
 * 0.25 范围的块转换为 0.5 等价值（与编辑器 adjustResidualForUniformRange 一致）：
 *   8bit 空间: val' = val * 0.5 + 64
 * 这样 GPU shader 统一按 range=0.5 反量化，残差可参与通道平流。
 */
export function buildResidualData(
  frame: FrameTextureData,
  /** ★★ 目标尺寸（可选）：直接按目标尺寸采样生成（见 buildBaseHslData） */
  targetW?: number,
  targetH?: number,
): { data: Uint8Array; width: number; height: number } | null {
  const { bbox, deltaPacked, blockFlags } = frame;
  const sw = bbox.w;
  const sh = bbox.h;
  if (sw === 0 || sh === 0) return null;

  const w = Math.max(1, Math.min(sw, targetW ?? sw));
  const h = Math.max(1, Math.min(sh, targetH ?? sh));
  const data = new Uint8Array(w * h * 4);
  // ★ 预填充中性残差（R=G=B=128, A=0）：shape 外 = 中性（delta≈0）+ 透明。
  //   与主绘画页面/编辑器约定统一：合成 alpha 用「残差非中性度」判定，
  //   shape 外中性 → 不显示 → 纯透明背景；shape 内真实残差覆盖（alpha=255）。
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 128;
    data[i * 4 + 1] = 128;
    data[i * 4 + 2] = 128;
    data[i * 4 + 3] = 0;
  }

  if (deltaPacked.length === 0) {
    // 无残差：保持中性 + alpha=0（无残差内容 → 合成透明）
    return { data, width: w, height: h };
  }

  const hasId = frame.regionIdTex.length > 0;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, (((y + 0.5) * sh) / h) | 0);
    const rowS = sy * sw;
    const rowD = y * w;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, (((x + 0.5) * sw) / w) | 0);
      const src = rowS + sx;
      const colorId = hasId ? frame.regionIdTex[src]! : 0;
      if (colorId === 0) continue; // shape 外：保持中性+透明

      const packed = deltaPacked[src]!;
      const { s: qS, h: qH, l: qL } = unpackRGB565(packed);

      // 每块实际 range（★ 用**源坐标**判定块：块划分是按原尺寸划的）
      const blockIdx = getAdaptiveBlockIndex(sx, sy, sw, sh);
      const isSmall = (blockFlags & (1n << BigInt(blockIdx))) !== 0n;

      // 8bit 归一化：qH(0-63)→0-255, qS/qL(0-31)→0-255
      let r8 = Math.round((qH / 63) * 255);
      let g8 = Math.round((qS / 31) * 255);
      let b8 = Math.round((qL / 31) * 255);

      if (isSmall) {
        // 0.25 范围块 → 统一 0.5 范围等价转换（8bit: val' = val*0.5 + 64）
        r8 = Math.round(r8 * 0.5 + 64);
        g8 = Math.round(g8 * 0.5 + 64);
        b8 = Math.round(b8 * 0.5 + 64);
      }

      const idx4 = (rowD + x) * 4;
      data[idx4] = r8;
      data[idx4 + 1] = g8;
      data[idx4 + 2] = b8;
      // ★ alpha = 区域存在度：shape 内 255（合成 alpha 用「残差非中性度」判定显示）
      data[idx4 + 3] = 255;
    }
  }

  return { data, width: w, height: h };
}

export function buildFrameTexture(
  frame: FrameTextureData,
  palette: PaletteColor[],
  /** base 上传格式：世界模式传 'u8' 省显存；基地默认 'f32'（基地不吃缓存） */
  baseFormat: 'f32' | 'u8' = 'f32',
  prepared?:import('./ftxPrepare').PreparedFrame|null,
): { base: THREE.DataTexture; residual: THREE.DataTexture } {
  const baseHsl = prepared?.base??(baseFormat==='u8'?buildBaseHslDataU8(frame,palette):buildBaseHslData(frame,palette));
  const residual = prepared?.residual??buildResidualData(frame);
  if (!baseHsl || !residual) throw new Error('无法构建 HSL/残差数据');

  const baseTex = new THREE.DataTexture(
    baseHsl.data, baseHsl.width, baseHsl.height,
    THREE.RGBAFormat,
    baseFormat === 'u8' ? THREE.UnsignedByteType : THREE.FloatType,
  );
  baseTex.flipY = false;
  baseTex.needsUpdate = true;
  baseTex.minFilter = THREE.NearestFilter;
  baseTex.magFilter = THREE.NearestFilter;
  baseTex.wrapS = THREE.ClampToEdgeWrapping;
  baseTex.wrapT = THREE.ClampToEdgeWrapping;

  const resTex = new THREE.DataTexture(
    residual.data, residual.width, residual.height,
    THREE.RGBAFormat, THREE.UnsignedByteType,
  );
  resTex.flipY = false;
  resTex.needsUpdate = true;
  resTex.minFilter = THREE.NearestFilter;
  resTex.magFilter = THREE.NearestFilter;
  resTex.wrapS = THREE.ClampToEdgeWrapping;
  resTex.wrapT = THREE.ClampToEdgeWrapping;

  return { base: baseTex, residual: resTex };
}

const ADAPTIVE_BLOCK_COLS = 8;
const ADAPTIVE_BLOCK_ROWS = 8;

function getAdaptiveBlockIndex(x: number, y: number, w: number, h: number): number {
  const col = Math.min(Math.floor((x / w) * ADAPTIVE_BLOCK_COLS), ADAPTIVE_BLOCK_COLS - 1);
  const row = Math.min(Math.floor((y / h) * ADAPTIVE_BLOCK_ROWS), ADAPTIVE_BLOCK_ROWS - 1);
  return row * ADAPTIVE_BLOCK_COLS + col;
}

