// ============================================================
// vfx/model —— VFX 原子 / 预设 / 节点的编辑期数据模型
// ============================================================
// 对应文档 §26.1 / §26.3：
//   atom   = 基础页面导出的「小特效」（单节点 + 自己的 FTX 帧）
//   preset = 基础页面维护的「类型模板」（环 / 条带尾气 / 火花，无独立纹理）
//   effect = 新页面装配出来的产物（B2 的 exportVfx 负责）
//
// 本文件只放类型与纯校验，不含 DOM / GL / 存储依赖。

export const VFX_SAMPLE_COUNT = 32;
export const MAX_NODES = 6;
export const MAX_PALETTE = 254;

export type NodeType =
  | 'flash' | 'ring' | 'sheet' | 'smoke' | 'spark'
  | 'debris' | 'decal' | 'lightning' | 'ribbon';

export type BlendMode = 'add' | 'normal' | 'screen' | 'multiply';
export type Easing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
export type Space = 'billboard' | 'ground' | 'axis';

export const NODE_TYPES: readonly NodeType[] = [
  'flash', 'ring', 'sheet', 'smoke', 'spark', 'debris', 'decal', 'lightning', 'ribbon',
];
export const BLEND_MODES: readonly BlendMode[] = ['add', 'normal', 'screen', 'multiply'];

// ---------------- 曲线 ----------------

/** 关键帧（t ∈ [0,1]，v 为值） */
export interface CurveKey { t: number; v: number }

/** 编辑期曲线：关键帧 + 段缓动 */
export interface Curve { keys: CurveKey[]; easing?: Easing }

/** 导出形态：32 点采样（文档 §8.1） */
export interface SampledCurve {
  valuerange: [number, number];
  valuecurve: number[];
}

// ---------------- 节点 ----------------

export interface TexRef {
  slot: string;
  mode: 'ftx' | 'rgba' | 'sdf';
  base?: { frame?: number; atlas?: [number, number, number, number] };
  residual?: { frame?: number };
  mask?: { frame: number; channel: 'r' | 'g' | 'b' | 'a' };
  flow?: { frame: number };
  frameCurve?: SampledCurve;
  uv?: { scroll?: SampledCurve; rot?: SampledCurve; scale?: SampledCurve };
}

export interface VfxNode {
  id: string;
  type: NodeType;
  start: number;
  life: number;
  at: [number, number, number];
  blend: BlendMode;
  tex?: TexRef;
  scale?: SampledCurve;
  scale2?: [SampledCurve, SampledCurve];
  alpha?: SampledCurve;
  rot?: SampledCurve;
  hue?: SampledCurve;
  residualGain?: SampledCurve;
  color?: [number, number, number, number][];
  matte?: string;
  softness?: number;
  depth?: boolean;
  params?: Record<string, number>;
  importance?: 0 | 1;
}

// ---------------- 原子 ----------------

/** 原子纹理卷（独立 ≤254 色，见 §26.3.1） */
export interface VfxAtomTex {
  width: number;
  height: number;
  frames: number;
  /** 调色板（HSL，索引与 FTX 的 8bit id 对应） */
  palette: { h: number; s: number; l: number }[];
  /** 原子包内相对路径，如 atoms/atom_x.ftx3.gz */
  ftx: string;
}

export interface VfxAtom {
  v: 1;
  kind: 'atom';
  id: string;
  name: string;
  /** 标称高度（米），组合时可覆盖 */
  size: number;
  space: Space;
  blend: BlendMode;
  node: VfxNode;
  tex: VfxAtomTex;
}

// ---------------- 纹理通道（文档 §27.2 / §27.6） ----------------

/** 纹理通道：none = 纯几何零采样；rgba = 1 采样；ftx = base+residual 两采样；
 *  cloud = 1 采样，直接取游戏同参数的云密度（fbm）——烟/尘的首选 */
export type TexMode = 'none' | 'rgba' | 'ftx' | 'cloud';

/** UV 生成方式：由 type 决定（§27.3），纹理只负责"长什么样" */
export type UvMode = 'auto' | 'polar' | 'length' | 'instance' | 'planar';

/** 节点的纹理通道（预设级默认值，装配时可覆盖） */
export interface NodeTexture {
  mode: TexMode;
  uv: UvMode;
  /** 纹理槽：'auto' = 当前激活图层；null/undefined = 不绑定 */
  slot: 'auto' | string | null;
  /** UV 平铺次数 */
  tile: number;
  /** 纹理增益（ftx 走残差增益，rgba 走 alpha 强度） */
  gain: number;
}

/** type → 默认 UV（文档 §27.6 的 DEFAULT_UV） */
export const DEFAULT_UV: Record<NodeType, UvMode> = {
  ring: 'polar', ribbon: 'length', lightning: 'length',
  spark: 'instance', debris: 'instance',
  sheet: 'planar', decal: 'planar', smoke: 'planar', flash: 'planar',
};

// ---------------- 预设（编辑器内部，不导出） ----------------

export interface VfxPreset {
  id: string;
  name: string;
  type: 'ring' | 'ribbon' | 'spark' | 'decal';
  /** 缩略图（可选，基础页面截图或 dataURL） */
  thumb?: string;
  params: Record<string, number>;
  curves?: { scale?: Curve; alpha?: Curve; rot?: Curve };
  color?: [number, number, number, number][];
  texHint: 'none' | 'sharedAtlas' | 'atom';
}

// ---------------- 纯工具 ----------------

/** HSL(0~1) → RGB(0~1)，与 EffectShapePanel 的 hslToRgb 保持同一口径 */
export function hslToRgb01(h: number, s: number, l: number): [number, number, number] {
  const hh = ((h % 1) + 1) % 1;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hh * 12) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

/** 生成 ASCII 安全的 id（用于 zip 内路径） */
export function sanitizeId(raw: string): string {
  const s = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return s || 'atom';
}

/** 原子校验：返回错误列表，空数组 = 通过 */
export function validateAtom(atom: VfxAtom): string[] {
  const errors: string[] = [];
  if (!atom.id) errors.push('atom.id 为空');
  if (!atom.name) errors.push('atom.name 为空');
  if (!(atom.size > 0)) errors.push('atom.size 必须 > 0');
  if (!NODE_TYPES.includes(atom.node.type)) errors.push(`未知节点类型：${atom.node.type}`);
  if (!BLEND_MODES.includes(atom.blend)) errors.push(`未知混合模式：${atom.blend}`);
  if (!(atom.node.life > 0)) errors.push('node.life 必须 > 0');
  if (atom.tex.palette.length > MAX_PALETTE) {
    errors.push(`调色板 ${atom.tex.palette.length} 色，超过上限 ${MAX_PALETTE}`);
  }
  if (atom.tex.frames <= 0) errors.push('tex.frames 必须 > 0');
  if (atom.node.tex?.mode === 'ftx' && atom.tex.palette.length === 0) {
    errors.push('FTX 原子缺少调色板');
  }
  return errors;
}
