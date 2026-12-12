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
import { vramTotals, type GeoStats, type TexStats } from './VramMeter';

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

/**
 * ★ 峰值棘轮（泄漏判据，2026-12-12）：纹理/几何体/JS 堆的历史峰值**只增不减**。
 *   作用：把「一个瞬间快照」变成「趋势」——如果峰值每分钟都在往上爬，就是没释放；
 *   如果跑十分钟峰值不动，那当前大数字只是水位，不是漏。
 *   放在本模块里自维护（本函数每秒被调一次），不需要往 scan 里加字段。
 */
const peaks = { tex: 0, geo: 0, heap: 0, out: 0 };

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
  /** ★ 场景纹理明细（按来源类型+尺寸分类；用于"纹理拆"那行） */
  tex?: TexStats;
  /** ★ CPU 侧审计：主线程地形基座几何缓存字节（IncrementalGeometry.incrementalCacheStats） */
  geoCacheBytes?: number;
  /** 对应的缓存块数 */
  geoCacheCount?: number;
  /** ★ CPU 侧审计：全部 Worker 的堆/缓存汇总（WorkerMem.workerMemTotals） */
  workerMem?: { heap: number; limit: number; cache: number; cacheCount: number; n: number };
  /** ★ CPU 侧审计：各模块自计的内存探针（MemProbe.memProbes，已按大小降序） */
  cpuProbes?: { name: string; bytes: number }[];
  /** ★ CPU 侧计数探针（MemProbe.memCounters；量"个数"而非字节） */
  cpuCounters?: { name: string; n: number }[];
  /** ★★ 增长榜：各字节探针相对上一次快照（≥15s 前）的净增，只留正的、从大到小。
   *  用途：抓"GC 后的最小值在慢慢往上爬"的慢性泄漏——总量大不等于在涨，
   *  净增持续为正的那一项才是漏点。 */
  cpuGrowth?: { name: string; bytes: number }[];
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

  // ★ 纹理拆：把第一行的「纹理 N」拆成成分（按图像类型+尺寸），并对账场景内外。
  //   场景外 = renderer.info 总数 - 场景可达 ⇒ 这批是"没挂在任何材质上"的纹理
  //   （烘焙缓存 / 资产缓存 / 模块级贴图表）——若它持续上涨就是真泄漏。
  const t = scan?.tex;
  let outsideTex = 0;
  if (t) {
    const top = t.buckets.slice(0, 6).map((b) => `${b.key} ${b.count}`).join('  ');
    outsideTex = Math.max(0, mem.textures - t.reachable);
    text += `\n纹理拆 ${top || '-'}  | 场景内 ${t.reachable} 画布 ${mb(t.bytes)}MB  场景外 ${outsideTex}`;
  }

  // ★ 第三行：内存审计（CPU 侧）—— 显存只是总账的一半。
  //   手机 OOM 通常死在「总进程内存」，不是 VRAM 打满；而 JS 堆 + 地形缓存正是
  //   显存表里完全看不见的那部分。JS 堆只能取主线程（Chromium 的 performance.memory，
  //   Worker 各有独立堆且无外查 API）；地形缓存是本模块自计，每台 Worker 各持一份。
  const pm = (performance as unknown as {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
  }).memory;
  const memItems: string[] = [];
  if (pm) {
    memItems.push(`JS堆 ${mb(pm.usedJSHeapSize)}/${mb(pm.jsHeapSizeLimit)}(上限)`);
    memItems.push(`已分配 ${mb(pm.totalJSHeapSize)}`);
  } else {
    memItems.push('JS堆 不可查');
  }
  if (scan?.geoCacheBytes !== undefined) {
    memItems.push(`地形缓存 ${mb(scan.geoCacheBytes)}(${scan.geoCacheCount ?? 0}块)`);
  }
  const wm = scan?.workerMem;
  if (wm && wm.n > 0) {
    // ★ Worker 侧 performance.memory 是 Window 专属 API，WorkerGlobalScope 里根本
    //   不存在（实测恒 undefined）→ 拿不到就明说，别显示 0.0 误导成"Worker 不占内存"。
    memItems.push(wm.heap > 0 ? `W堆 ${mb(wm.heap)}(${wm.n}台)` : `W堆 不可查(${wm.n}台)`);
    memItems.push(`W缓存 ${mb(wm.cache)}(${wm.cacheCount}块)`);
  }
  text += `\n内存 ${memItems.join('  ')}`;
  // ★ 峰值棘轮：纹理/几何体/JS 堆的趋势（只增不减；不再爬升 = 水位稳定，不是漏）
  if (mem.textures > peaks.tex) peaks.tex = mem.textures;
  if (mem.geometries > peaks.geo) peaks.geo = mem.geometries;
  const heapNow = pm?.usedJSHeapSize ?? 0;
  if (heapNow > peaks.heap) peaks.heap = heapNow;
  if (outsideTex > peaks.out) peaks.out = outsideTex;
  text += `  峰值 纹理 ${peaks.tex} 几何 ${peaks.geo}`
    + (peaks.out > 0 ? ` 纹理外 ${peaks.out}` : '')
    + (peaks.heap > 0 ? ` JS堆 ${mb(peaks.heap)}` : '');
  // ★ 再一行：CPU 侧成分（探针自计；主线程 JS 堆里"到底是谁"就靠这行）
  const probes = scan?.cpuProbes;
  if (probes && probes.length > 0) {
    text += `\nCPU ${probes.map((p) => `${p.name} ${mb(p.bytes)}`).join('  ')}`;
  }
  // ★ 增长榜：谁在涨（不是谁最大）。总量大可能是常驻，净增才是泄漏。
  const growth = scan?.cpuGrowth;
  if (growth && growth.length > 0) {
    text += `\n增长 ${growth.map((g) => `${g.name} +${mb(g.bytes)}`).join('  ')}`;
  } else if (growth) {
    text += `\n增长 （近 15s 无净增）`;
  }
  // ★ 计数行：容器条目数/遍历节点数（字节探针看不出的"无界堆积"靠这行）
  // ★★ 每行最多 4 项（2026-12-12 用户反馈"看不到内存那行"）：
  //   计数项的名字里带「字段路径 + 字节 + 实例数」（如
  //   `FTXQuad._frameSize 89.2MB×120`），十几项挤一行能有几百字符；
  //   HUD 又是右对齐的，超宽部分会在左边被裁掉。这里主动折成多行
  //   （续行用全角空格对齐，仍然读成一整段）。
  const counters = scan?.cpuCounters;
  if (counters && counters.length > 0) {
    const PER_LINE = 4;
    for (let i = 0; i < counters.length; i += PER_LINE) {
      const seg = counters
        .slice(i, i + PER_LINE)
        .map((c) => `${c.name} ${c.n}`)
        .join('  ');
      text += `\n${i === 0 ? '计数' : '　　'} ${seg}`;
    }
  }
  return text;
}
