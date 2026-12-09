// ============================================================
// vfx/atomExport —— 形状原子导出（基础页面 → atom.json + 原子 FTX）
// ============================================================
// 输入：一个图层的 EffectShapeDef + 该图层的 FrameData（原始 FTX 数据）
// 输出：<id>.atom.zip
//   ├── atom.json
//   └── atoms/<id>.ftx3.gz
//
// 约定（文档 §26.3.1）：
//   · atom 只描述一个 node 骨架 + 自己的单帧纹理；
//   · node.tex.base.frame 是原子内部帧号，组合时由合并器重写为 atlas；
//   · 原子调色板独立，≤254 色。
//
// 本文件不触碰旧导出器（hit_effects.json / frames.ftx3.gz）。

import { packMultiFrameToBinary, type FrameExportData } from '../utils/multiFrameExport';
import { compressToGzip } from '../utils/binaryCompression';
import { packZip } from '../assetBundle/zipStore';
import { variantDuration } from '../effectShape/variantGenerator';
import type { EffectShapeDef } from '../effectShape/types';
import type { FrameData } from '../types';
import {
  hslToRgb01, sanitizeId, validateAtom,
  MAX_PALETTE,
  type Easing, type Space, type VfxAtom, type VfxNode,
} from './model';
import { keyCurve, rampCurve, sampleCurveJson } from './curves';

/** 只需要 id / h / s / l，避免把 store 类型引进来 */
export interface AtomPaletteColor {
  id: number;
  h: number;
  s: number;
  l: number;
}

export interface AtomExportInput {
  def: EffectShapeDef;
  layerId: string;
  layerName: string;
  frame: FrameData | undefined;
  palette: AtomPaletteColor[];
  /** 标称高度（米），默认 1 */
  size?: number;
  space?: Space;
}

export interface AtomExportResult {
  atom: VfxAtom;
  /** .atom.zip 字节 */
  bytes: Uint8Array;
  fileName: string;
  ftxByteLength: number;
  ftxCompressedByteLength: number;
}

/** EffectShapeDef → 原子节点（scale / alpha / rot 由形状参数转成曲线） */
function buildAtomNode(def: EffectShapeDef): VfxNode {
  const p = def.params;
  const life = Math.max(0.05, variantDuration(def));
  const easing: Easing = p.expand.easing === 'easeOut' ? 'easeOut' : 'linear';

  // 变体在运行时随机取 xMin~xMax；原子是确定性的，取中值作为代表
  const targetX = Math.max(1, (p.expand.xMin + p.expand.xMax) / 2);
  const targetY = Math.max(1, (p.expand.yMin + p.expand.yMax) / 2);
  const spin = p.spinWhileExpand ? Math.abs(p.spinSpeed) : 0;
  const alpha = Math.max(0, Math.min(1, def.fill.a));
  const [r, g, b] = hslToRgb01(def.fill.h, def.fill.s, def.fill.l);

  return {
    id: 'main',
    type: 'sheet',
    start: 0,
    life,
    at: [0, 0, 0],
    blend: 'add',
    tex: { slot: 'self', mode: 'ftx', base: { frame: 0 }, residual: { frame: 0 } },
    scale2: [
      sampleCurveJson(rampCurve(1, targetX, easing)),
      sampleCurveJson(rampCurve(1, targetY, easing)),
    ],
    // 末尾 15% 淡出，避免原子结束时硬切
    alpha: sampleCurveJson(keyCurve([
      { t: 0, v: alpha },
      { t: 0.85, v: alpha },
      { t: 1, v: 0 },
    ], 'linear')),
    rot: sampleCurveJson(rampCurve(0, spin * life, 'linear')),
    color: [[r, g, b, 1], [r, g, b, 1]],
    params: { bend: 0 },
    importance: 1,
  };
}

/**
 * 导出形状原子。
 * 需要该图层存在原始 FTX 数据（rawRegionIdTex + rawDeltaPacked）；
 * 只有显示用纹理（baseHslData / boundResidualTexture）时无法还原调色板 id，会明确报错。
 */
export async function exportAtom(input: AtomExportInput): Promise<AtomExportResult> {
  const { def, layerId, layerName, frame, palette } = input;

  if (!frame) throw new Error('该图层没有帧数据，无法导出原子');
  if (def.outline.length < 3) throw new Error('形状轮廓不足 3 个点');

  const raw = frame.rawRegionIdTex;
  const delta = frame.rawDeltaPacked;
  if (!raw || !delta) {
    throw new Error('该图层缺少原始 FTX 数据（regionId / 残差）；请先导入多帧数据或刷新区域');
  }

  // ---------- 1. 调色板：只保留被使用的颜色，全局 id → 1..N ----------
  const used = new Set<number>();
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== 0) used.add(raw[i]);
  }
  if (used.size === 0) throw new Error('该图层没有任何颜色像素，无法导出原子纹理');

  const exported = palette.filter(c => used.has(c.id));
  if (exported.length === 0) {
    throw new Error('调色板中找不到该图层使用的颜色（可能尚未刷新区域）');
  }
  if (exported.length > MAX_PALETTE) {
    throw new Error(`该图层使用 ${exported.length} 色，超过 FTX 上限 ${MAX_PALETTE}`);
  }

  const idToIndex = new Map<number, number>();
  exported.forEach((c, idx) => idToIndex.set(c.id, idx));

  const width = frame.sourceResolution || 512;
  const height = frame.sourceHeight || width;
  const bbox = frame.rawBbox ?? { x: 0, y: 0, w: width, h: height };

  // 与 assetBundleExport 保持同一编码：0=空，1..N=调色板序号
  const regionIdTex = new Uint16Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const globalId = raw[i];
    regionIdTex[i] = globalId === 0 ? 0 : (idToIndex.get(globalId) ?? 0) + 1;
  }

  // ---------- 2. 单帧 FTX + gzip ----------
  // 传给打包器的 id 只用于上限检查（不写入文件），统一压到 1..N
  const packPalette = exported.map((c, idx) => ({
    id: idx + 1, h: c.h, s: c.s, l: c.l, frameIds: [] as string[], area: 0,
  }));

  const frameExport: FrameExportData = {
    name: layerName || 'atom',
    width,
    height,
    bbox,
    regionIdTex,
    deltaPacked: delta,
    blockFlags: frame.rawBlockFlags ?? 0n,
  };

  const ftxBytes = packMultiFrameToBinary(packPalette, [frameExport], true);
  const gzBlob = await compressToGzip(ftxBytes);
  const gzBytes = new Uint8Array(await gzBlob.arrayBuffer());

  // ---------- 3. 原子描述 ----------
  const id = `atom_${sanitizeId(layerId)}`;
  const atom: VfxAtom = {
    v: 1,
    kind: 'atom',
    id,
    name: layerName || '未命名',
    size: input.size && input.size > 0 ? input.size : 1,
    space: input.space ?? 'billboard',
    blend: 'add',
    node: buildAtomNode(def),
    tex: {
      width,
      height,
      frames: 1,
      palette: exported.map(c => ({ h: c.h, s: c.s, l: c.l })),
      ftx: `atoms/${id}.ftx3.gz`,
    },
  };

  const errors = validateAtom(atom);
  if (errors.length > 0) throw new Error('原子校验失败：' + errors.join('；'));

  // ---------- 4. 打包 ----------
  const atomJson = new TextEncoder().encode(JSON.stringify(atom, null, 2));
  const bytes = packZip([
    { path: 'atom.json', data: atomJson },
    { path: atom.tex.ftx, data: gzBytes },
  ]);

  return {
    atom,
    bytes,
    fileName: `${id}.atom.zip`,
    ftxByteLength: ftxBytes.length,
    ftxCompressedByteLength: gzBytes.length,
  };
}
