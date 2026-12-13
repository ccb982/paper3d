// ============================================================
// vfx/presets —— 基础页面可用的「类型预设」定义
// ============================================================
// 对应文档 §26.1 / §26.3.2：
//   preset 是「环 / 条带尾气 / 火花 / 地面灼烧」这类类型模板，
//   只带参数与曲线，不带独立纹理（纹理走共享图集或 atom）。
//
// 本文件只放数据（参数定义 + 默认值 + 本地持久化），不含绘制。

import type { NodeTexture } from './model';

export type PresetId = 'ring' | 'ribbon' | 'smoke' | 'spark' | 'decal';

export interface PresetParamDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
}

export interface PresetDef {
  id: PresetId;
  name: string;
  desc: string;
  params: PresetParamDef[];
  defaults: Record<string, number>;
  /** 纹理通道默认值（文档 §27.8-2：环/条带 rgba，烟雾/灼烧 ftx，火花 rgba） */
  texture: NodeTexture;
}

const HUE: PresetParamDef = { key: 'hue', label: '色相', min: 0, max: 1, step: 0.01 };
const ALPHA: PresetParamDef = { key: 'alpha', label: '强度', min: 0, max: 1, step: 0.01 };
const LIFE: PresetParamDef = { key: 'life', label: '时长(秒)', min: 0.15, max: 2, step: 0.05 };

export const PRESETS: PresetDef[] = [
  {
    id: 'ring',
    name: '环',
    desc: '纯 SDF 冲击环：0 采样、0 额外 draw',
    params: [
      { key: 'width', label: '环宽', min: 0.02, max: 0.4, step: 0.01 },
      { key: 'softness', label: '边缘柔化', min: 0, max: 1, step: 0.01 },
      { key: 'segments', label: '分段', min: 8, max: 96, step: 1 },
      { key: 'innerFade', label: '内缘淡出', min: 0, max: 1, step: 0.01 },
      { key: 'startSize', label: '起始倍率', min: 0.05, max: 1, step: 0.01 },
      { key: 'endSize', label: '结束倍率', min: 0.5, max: 3, step: 0.01 },
      { key: 'duration', label: '扩张时长', min: 0.1, max: 1.5, step: 0.05 },
      HUE, { ...ALPHA, key: 'alpha', label: '亮度' },
    ],
    defaults: {
      width: 0.12, softness: 0.5, segments: 48, innerFade: 0.6,
      startSize: 0.15, endSize: 1.6, duration: 0.45, hue: 0.06, alpha: 1,
    },
    texture: { mode: 'cloud', uv: 'polar', slot: 'auto', tile: 2, gain: 1 },
  },
  {
    id: 'ribbon',
    name: '条带尾气',
    desc: '路径带 + 沿长度采样，适合拖尾 / 挥砍',
    params: [
      { key: 'length', label: '长度', min: 0.4, max: 3, step: 0.05 },
      { key: 'width', label: '带宽', min: 0.03, max: 0.5, step: 0.01 },
      { key: 'bend', label: '弯曲', min: 0, max: 1, step: 0.01 },
      { key: 'taper', label: '末端收窄', min: 0, max: 1, step: 0.01 },
      { key: 'scroll', label: '流动速度', min: 0, max: 2, step: 0.05 },
      LIFE, HUE, ALPHA,
    ],
    defaults: {
      length: 1.6, width: 0.18, bend: 0.5, taper: 0.7,
      scroll: 1, life: 0.8, hue: 0.55, alpha: 0.9,
    },
    texture: { mode: 'cloud', uv: 'length', slot: 'auto', tile: 1, gain: 1 },
  },
  {
    id: 'smoke',
    name: '烟雾',
    desc: '贴片 + 流场：上升 / 扩散 / 消散，1 层 2 采样',
    params: [
      { key: 'density', label: '密度', min: 0.1, max: 1, step: 0.01 },
      { key: 'rise', label: '上升', min: 0.1, max: 1.5, step: 0.05 },
      { key: 'spread', label: '扩散', min: 0.2, max: 2, step: 0.05 },
      { key: 'swirl', label: '涡旋', min: 0, max: 1, step: 0.01 },
      { key: 'dissipation', label: '消散', min: 0, max: 1, step: 0.01 },
      LIFE, HUE, ALPHA,
    ],
    defaults: {
      density: 0.7, rise: 0.8, spread: 1, swirl: 0.35,
      dissipation: 0.6, life: 1.4, hue: 0.58, alpha: 0.7,
    },
    texture: { mode: 'cloud', uv: 'planar', slot: 'auto', tile: 1, gain: 1 },
  },
  {
    id: 'spark',
    name: '火花',
    desc: 'instanced 粒子：VS 算轨迹，CPU 零模拟',
    params: [
      { key: 'count', label: '数量', min: 4, max: 64, step: 1 },
      { key: 'speed', label: '初速', min: 1, max: 12, step: 0.2 },
      { key: 'spread', label: '扩散角', min: 0, max: 360, step: 5 },
      { key: 'gravity', label: '重力', min: 0, max: 20, step: 0.5 },
      { key: 'drag', label: '阻力', min: 0, max: 1, step: 0.01 },
      { key: 'streak', label: '拖尾', min: 0, max: 0.4, step: 0.01 },
      LIFE, HUE, ALPHA,
    ],
    defaults: {
      count: 24, speed: 6, spread: 300, gravity: 9, drag: 0.1,
      streak: 0.06, life: 0.7, hue: 0.09, alpha: 1,
    },
    texture: { mode: 'cloud', uv: 'instance', slot: 'auto', tile: 1, gain: 1 },
  },
  {
    id: 'decal',
    name: '地面灼烧',
    desc: '地面贴片：接触痕迹，缺了特效会"浮空"',
    params: [
      { key: 'radius', label: '半径', min: 0.3, max: 2.5, step: 0.05 },
      { key: 'grow', label: '生长速度', min: 0.05, max: 1, step: 0.01 },
      { key: 'fade', label: '消退', min: 0, max: 1, step: 0.01 },
      LIFE, HUE, ALPHA,
    ],
    defaults: {
      radius: 1.2, grow: 0.6, fade: 0.8, life: 1.2, hue: 0.05, alpha: 0.8,
    },
    texture: { mode: 'cloud', uv: 'planar', slot: 'auto', tile: 1, gain: 1 },
  },
];

export const PRESET_IDS = PRESETS.map(p => p.id);

export type PresetValues = Partial<Record<PresetId, Record<string, number>>>;

const STORAGE_KEY = 'vfx-preset-values-v1';

function defaultsFor(id: PresetId): Record<string, number> {
  return { ...(PRESETS.find(p => p.id === id)?.defaults ?? {}) };
}

/** 读取本地预置值（缺失的参数用默认值补齐） */
export function loadPresetValues(): PresetValues {
  let stored: PresetValues = {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) stored = JSON.parse(raw) as PresetValues;
  } catch {
    stored = {};
  }
  const out: PresetValues = {};
  for (const p of PRESETS) {
    out[p.id] = { ...defaultsFor(p.id), ...(stored[p.id] ?? {}) };
  }
  return out;
}

export function savePresetValues(values: PresetValues): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(values));
  } catch {
    // 存储失败不阻塞编辑
  }
}

export function resetPresetValue(id: PresetId): Record<string, number> {
  return defaultsFor(id);
}

// ---------------- 纹理通道（持久化，与参数分开存） ----------------

const TEX_KEY = 'vfx-preset-tex-v1';

export type PresetTextures = Partial<Record<PresetId, NodeTexture>>;

function defaultTextureFor(id: PresetId): NodeTexture {
  return { ...(PRESETS.find(p => p.id === id)?.texture ?? {
    mode: 'none', uv: 'planar', slot: null, tile: 1, gain: 1,
  }) };
}

/** 读取本地纹理绑定（缺失的预设用默认值补齐） */
export function loadPresetTextures(): Record<PresetId, NodeTexture> {
  let stored: PresetTextures = {};
  try {
    const raw = localStorage.getItem(TEX_KEY);
    if (raw) stored = JSON.parse(raw) as PresetTextures;
  } catch {
    stored = {};
  }
  const out = {} as Record<PresetId, NodeTexture>;
  for (const p of PRESETS) {
    out[p.id] = { ...defaultTextureFor(p.id), ...(stored[p.id] ?? {}) };
  }
  return out;
}

export function savePresetTextures(values: Record<PresetId, NodeTexture>): void {
  try {
    localStorage.setItem(TEX_KEY, JSON.stringify(values));
  } catch {
    // 存储失败不阻塞编辑
  }
}

export function resetPresetTexture(id: PresetId): NodeTexture {
  return defaultTextureFor(id);
}
