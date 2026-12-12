// ============================================================
// VramHud —— 显存占用统计（并入性能 HUD，默认显示）
// ============================================================
// 浏览器没有 VRAM 查询 API：只汇总"已登记/已扫描的大头"——
// 帧缓冲（按分辨率/MSAA 估算）+ 资产纹理 + 几何体 + 水体 + 流体网格 + 云 + 死亡预烘。
//
// ★ 两种口径：
//   · 记账（VramMeter）：纹理、流体网格、RT —— 创建/释放点显式登记
//   · 扫描（walkGeometryStats）：几何体 VBO/IBO —— 按当前挂载的对象树实时统计
//     （chunk/水体的几何体创建销毁点太多，逐个登记必漏；扫描才是真实驻留量）

import * as THREE from 'three';
import { vramTotals, type GeoStats } from './VramMeter';

const LABELS: Record<string, string> = {
  assets: '资产',
  cloud: '云',
  dye: '染料',
  death: '死亡',
  deathClip: '预烘',
  fluid: '流体',
  gacha: '抽卡',
};

/** 记账类分类的显示顺序（水体/几何体另算，见下） */
const ORDER = ['assets', 'cloud', 'deathClip', 'fluid', 'dye', 'death', 'gacha'];
/** 几何体属性名的中文标签（几何拆那行） */
const ATTR_LABELS: Record<string, string> = {
  position: '位置',
  normal: '法线',
  uv: 'uv',
  color: '色',
  apw: '岸距',
  shade: '阴影',
  index: '索引',
  instMatrix: '实例阵',
  instColor: '实例色',
};
const ATTR_ORDER = ['position', 'normal', 'uv', 'color', 'apw', 'shade', 'index', 'instMatrix', 'instColor'];
const _size = new THREE.Vector2();

function mb(bytes: number): string {
  return (bytes / 1048576).toFixed(1);
}

/** 可选的扫描值（几何体按对象树现扫；没传就不显示对应项） */
export interface VramScan {
  /** 场景内全部几何体字节（含水体） */
  sceneGeo?: number;
  /** 水体几何体字节（WaterStore.group） */
  waterGeo?: number;
  /** 场景几何体明细（属性拆分；用于第二行"几何拆"） */
  geo?: GeoStats;
}

/** 生成显存统计文本（一行总量 + 可选第二行几何明细；供性能 HUD 直接拼接） */
export function formatVramLine(renderer: THREE.WebGLRenderer, scan?: VramScan): string {
  renderer.getSize(_size);
  const pr = renderer.getPixelRatio();
  const w = Math.round(_size.x * pr);
  const h = Math.round(_size.y * pr);
  // ★ MSAA 颜色与深度/模板都是**逐样本**的，外加一份 resolve 后的后缓冲：
  //   颜色 4B/sample + 深度模板 4B/sample + 后缓冲 4B（非 MSAA 只有 1 份两者）
  const samples = (renderer.getContext().getContextAttributes()?.antialias ?? false) ? 4 : 1;
  const framebuffer = w * h * 4 * samples * 2 + w * h * 4;

  const { byCategory, total } = vramTotals();
  // 水体 = 记账（水面材质 RT 等）+ 扫描（水面几何体）
  const waterGeo = scan?.waterGeo ?? 0;
  const water = (byCategory.water ?? 0) + waterGeo;
  // 几何体 = 场景总量 - 水体（水体单列，避免重复计）
  const otherGeo = Math.max(0, (scan?.sceneGeo ?? 0) - waterGeo);

  const parts: string[] = [`帧缓冲 ${mb(framebuffer)}`];
  if (otherGeo > 0) parts.push(`几何 ${mb(otherGeo)}`);
  if (water > 0) parts.push(`水体 ${mb(water)}`);
  for (const cat of ORDER) {
    const bytes = byCategory[cat] ?? 0;
    if (bytes > 0) parts.push(`${LABELS[cat]} ${mb(bytes)}`);
  }

  // ★ three 的驻留计数兜底：纹理/几何体个数（对不上账时能看出"还有没登记的东西"）
  const mem = renderer.info.memory;
  let text = `显存 ${mb(framebuffer + total + otherGeo + waterGeo)}MB（已统计）  ${parts.join('  ')}`
    + `  | 纹理 ${mem.textures} 几何体 ${mem.geometries}`;

  // ★ 第二行：几何体按属性拆分 —— 决定"该砍哪个属性/换哪种格式"就靠这行
  const g = scan?.geo;
  if (g && g.total > 0) {
    const per = g.verts > 0 ? g.total / g.verts : 0;
    const items: string[] = [];
    for (const key of ATTR_ORDER) {
      const b = g.byAttr[key] ?? 0;
      if (b > 0) items.push(`${ATTR_LABELS[key] ?? key} ${mb(b)}`);
    }
    text += `\n几何拆 几何体 ${g.count} 顶点 ${(g.verts / 1e6).toFixed(2)}M 三角 ${(g.tris / 1e6).toFixed(2)}M`
      + `  ${per.toFixed(1)}B/顶点  ${items.join('  ')}`;
  }
  return text;
}
