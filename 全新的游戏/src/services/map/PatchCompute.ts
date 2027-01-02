// ============================================================
// PatchCompute —— 地块破坏几何计算的共享纯函数（主线程/Worker 同源）
// ============================================================
// 语义（§14.10）：给定 chunk 的补丁掩码 → 产出顶面/侧壁几何字节。
// 输入面收敛于 Refinements「统一输入面」（ChunkDataLite：heights+blockTypes，
// 3×3 邻域 chunk）——与 RasterMap.surfaceBlocks（makeChunkSource 闭包）完全
// 同源，Worker 端把拷出的数组喂同一工厂 → 字节级一致（由构造保证，验收 ⑧ 锁定）。
// 本文件不 import three —— Worker 依赖最小（与 terrainBake.worker 同哲学）。
// ============================================================

import { splitSharedFineTop,splitSharedFineWall } from "./SharedFineGeometry";
import { buildFaceTable, type FaceTable } from "./FaceTable";
import { setFineS, FINE_S_NEAR, FINE_S_FAR } from "./FaceBuild";
import { tileById } from "./Tiles";
import { CHUNK_SIZE, BLOCKS_PER_SIDE, hash2 } from "./ChunkGenerator";
import { applyGroupTintHsl, SEMANTIC_THEME_MIX, type GroupPalette } from "./TileGroups";
import { resolveTileLook, DEFAULT_BASE_HSL } from "./TileMaterials";
import { TERRAIN_QUIET } from './TerrainSurfaceCatalog';
import { shadeFieldPatchMid, terrainMacroLight,regionMacroLight,regionWash } from "./materialLow";
import {
  buildTopGeometry,
  buildWallGeometry,
  buildLevelOverlay,
  topFineCells,
  topFineCellsFor,
  toU8,
  quantizePositions,
  buildCoarseGeometry,
  COARSE_CELL,
  type FaceGeometry,
  type GeoUpdateRanges,
  type LevelAtWorld,
} from "./FaceBuild";
import {
  incrementalGeometry, incrementalDropCache, seedBaseGeometry, partitionGroundCells, PHYS_GRID,
  inGeometryCacheWindow, onGeometryCacheWindow, hasBaseGeometry,
} from "./IncrementalGeometry";
import { buildWaterSurface, levelsHash, type WaterSurfaceRaw } from "./WaterSurface";
import {
  makeChunkSource,
  refineChunkSource,
  type BlockSource,
  type ChunkDataLite,
} from "./Refinements";

/** 几何 y 范围（Worker 单遍扫出；主线程解析构造包围球，免 O(n) 重扫） */
export interface GeomBounds {
  minY: number;
  maxY: number;
}

/** ★ 物理分区 trimesh（slot = pcz*grid+pcx；grid 默认 3×3=9 分区） */
export interface PatchGroundCell {
  slot: number;
  vertices: Float32Array;
  indices: Uint32Array;
}

/** Worker ↔ 主线程传输的几何结果（typed arrays；buffer 可 transfer）
 *  ★ 顶点属性已打包：colors = RGBA8（RGB 补丁色 + A 补丁权重），无 normal（片元导数重建） */
export interface PatchGeomRaw {
  top: {
    vertices: Float32Array;
    /** ★ 量化顶点（Uint16 normalized ×3）；粗块路径不产（MeshBasic 不认解码） */
    vertices16?: Uint16Array;
    uvs: Uint16Array;
    colors: Uint8Array;
    indices: Uint16Array | Uint32Array;
    topTriCount: number;
    /** ★ 增量局部更新区间（缺省 = 整块上传；主线程只拷/传这些区间） */
    updateRanges?: GeoUpdateRanges;
    sharedFine?: FaceGeometry["sharedFine"];
  };
  wall: {
    vertices: Float32Array;
    vertices16?: Uint16Array;
    uvs: Uint16Array;
    colors: Uint8Array;
    indices: Uint16Array | Uint32Array;
    topTriCount: number;
    /** ★ 增量局部更新区间（缺省 = 整块上传） */
    updateRanges?: GeoUpdateRanges;
    sharedFine?: FaceGeometry["sharedFine"];
  };
  /** ★ 水体静止基面（水位 0 平面 + 坑水帘；无起伏/动画，见 《地形与渲染管线架构.md》）
   *   ★ null = 本次【不产水面】（waterMode:'none'）——调用方保持旧水面，
   *     由后续异步水任务覆盖。与"空水面（0 quad）"语义不同：空水面会拆掉旧网格。 */
  water: WaterSurfaceRaw | null;
  /** ★ 物理分区（全量构建 = 全部 grid²；增量构建 = 受影响分区 → 主线程只换这些） */
  cells: PatchGroundCell[];
  /** ★ y 范围（Worker 单遍扫出 → 主线程解析构造包围球；创建/原地更新共用） */
  topBounds: GeomBounds;
  wallBounds: GeomBounds;
}

export type PatchGeomResult = PatchGeomRaw;

// ★ 自检开关：true 时增量/全量字节对比，失配则回退全量（验证期开，生产关）
const INCREMENTAL_SELF_CHECK = false;

/**
 * ★ 唯一几何生成函数（表驱动 + 补丁层数覆盖；增量/全量同源）：
 * readChunk 闭包 = 共享源数据（主线程 = RasterMap.getChunkData；Worker =
 * 传输拷贝）；levels = 中心 chunk 的层数表（§14.11；缺省 undefined = 无补丁）。
 * dirty = 本次 dig 直接挖到的世界 4m 块 key 列表（缺省 = 全量求解水体重建；
 * 供其中【连通分量 + 边界探针】做增量）。
 * 内部与 RasterMap.chunkSource 同一路径：makeChunkSource →
 * refineChunkSource(seed, cx, cz) → buildFaceTable → 双 builder。
 * ★ 增量（2026-09-08）：有补丁时走 IncrementalGeometry 的"基座缓存 + 受影响
 *   地块重发"（其余字节级复用）；无补丁时全量构建并播种基座缓存（供首次挖坑
 *   即时命中）。Worker 与主线程回退共用本函数 → 字节一致由构造保证。
 */
/** ★ 粗块表：所有 weld/bevel 边降级为 hard（粗块=硬边，fine 细分/弧边由细化阶段补） */
function coarseFaceTable(t: FaceTable): FaceTable {
  const cells = t.cells.map((c) => {
    let dirty = false;
    const sides = c.sides.map((s) => {
      if (s.kind === 'hard') return s;
      dirty = true;
      return { ...s, kind: 'hard' as const };
    }) as unknown as FaceTable['cells'][number]['sides'];
    return dirty ? { ...c, sides } : c;
  });
  return { ...t, cells };
}

/** HSL→RGB（0~1；粗块纯色化用，Worker 不依赖 three） */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number): number => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

/** sRGB → 线性（顶点色进渲染管线要线性；MeshBasic 不做解码） */
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** ★ 粗块底色化（材质一级）——无细节渲染路径：
 *   顶点色 = 地块一级底色（地块覆盖 → 材质底色）+ 组调色板 + 逐 4m 抖动，
 *   与细化基底（uMatBaseLCH + uMatJitter）同规则同盐 → 粗/细切换不跳色；
 *   侧壁压暗一档。★ 顶点色 = RGBA8（A 通道保留补丁权重，此处不动）。 */
function colorizeCoarse(
  g: FaceGeometry, table: FaceTable, src: BlockSource,
  darken: boolean, palette: GroupPalette | undefined, seed: number,
): void {
  const col = g.colors;
  if (!col) return;
  const ox = table.cx * CHUNK_SIZE, oz = table.cz * CHUNK_SIZE;
  const HALF = CHUNK_SIZE * 0.5;
  const B = 4; // 4m 块
  let lastBx = NaN, lastBz = NaN;
  let r = 0.6, gr = 0.6, b = 0.6;
  for (let i = 0; i < g.vertices.length; i += 3) {
    const wx = ox + HALF + g.vertices[i];
    const wz = oz + HALF + g.vertices[i + 2];
    const bx = Math.floor(wx / B), bz = Math.floor(wz / B);
    if (bx !== lastBx || bz !== lastBz) {
      lastBx = bx; lastBz = bz;
      const info = src.blockAt(bx, bz);
      const td = info ? tileById(info.id) : undefined;
      // 语义色（水/坑）只吃部分组调色（与细化/烘焙同规则）
      const th = applyGroupTintHsl(
        td ? resolveTileLook(td).baseHsl : DEFAULT_BASE_HSL,
        palette,
        td?.isDepression ? SEMANTIC_THEME_MIX : 1,td?.id,
      );
      // 逐 4m 抖动（与 bake/外观同 hash 盐；粗块一次即可，无需逐像素）
      const j = td?.visual.jitter;
      const h = j ? th.h + (hash2(bx, bz, seed + 101) - 0.5) * 2 * j.h * TERRAIN_QUIET.jitter : th.h;
      const s = j ? Math.min(1, th.s * (1 + (hash2(bx, bz, seed + 202) - 0.5) * 2 * j.s * TERRAIN_QUIET.jitter)) : th.s;
      let l = j ? Math.min(1, th.l * (1 + (hash2(bx, bz, seed + 303) - 0.5) * 2 * j.l * TERRAIN_QUIET.jitter)) : th.l;
      if (td?.visual.material) {
        const px=(bx+.5)*B,pz=(bz+.5)*B;
        const tint=palette?.region&&td.id>=10&&td.id!==18
          ?regionMacroLight(regionWash(px,pz,seed,palette.region),palette.region):0;
        l = Math.min(1, Math.max(0, l + terrainMacroLight(shadeFieldPatchMid(px,pz))+tint));
      }
      if (darken) l *= 0.84;
      const rgb = hslToRgb(h, s, l);
      r = srgbToLinear(rgb[0]); gr = srgbToLinear(rgb[1]); b = srgbToLinear(rgb[2]);
    }
    const o = (i / 3) * 4;
    col[o] = toU8(r); col[o + 1] = toU8(gr); col[o + 2] = toU8(b);
  }
}

// ★ 2026-10-27 删除：旧粗块静水实现（每 4m 液块一张平 quad）。
//   旧：buildCoarseWater(table, src) —— 粗块环最多 625 个 chunk × 225 quad
//       ⇒ 625 个水 draw call + 14 万 quad。
//   新：粗块路径不产水面；远景水面由 WaterStore 按**水体**出（一张大 quad，body 级）
//       ⇒ 每片水体 1 个 draw call + 4 个顶点。
//   ⚠️ 取舍：大 quad 覆盖 body 包围盒 ⇒ **远处的坑（y<0）会被水面填平**
//       （陆地 y>0 会被深度测试自然遮住，没问题）。待公用水纹理的掩码通道到位后修。

export function computeTableGeometry(
  readChunk: (ccx: number, ccz: number) => ChunkDataLite | undefined,
  seed: number,
  cx: number,
  cz: number,
  levels?: Uint8Array,
  dirty?: number[] | null,
  masks?: { top: Uint8Array; side: Uint8Array } | null,
  levelAt?: LevelAtWorld,
  /** ★ 粗块模式：只出硬边几何（无 fine/弧边/物理分区），顶点色=材质一级底色；
   *  水面 = 液块平 quad 静水（不抖动；粗加载/航行期可见湖盆/孤岛） */
  coarse = false,
  /** ★ 粗块组调色（与细化 uMatBase 同源；缺省 = 中性不调色） */
  palette?: GroupPalette,
  /** ★ 构建档位（每 1m cell 细分段数：8=0.125m 近环 / 4=0.25m 远环；缺省近档） */
  fineS: number = FINE_S_NEAR,
  /**
   * ★ 水面求解档（2026-09-16）：水体求解（initSolve/updateSolve + 5cm 边界探针采样）
   *   在有水 chunk 上是最贵的一跳，原先与几何串行 → 打水边坑洞时整体变慢。
   *     'full' = 同步算水面（现状；首建/无水异步能力缺失时的回退）
   *     'none' = 跳过水面求解，返回 water:null（调用方保持旧水面，稍后异步覆盖）
   *   —— 坑洞几何（top/wall/物理分区）恒优先产出，不再被水体拖住。
   */
  waterMode: 'full' | 'none' = 'full',
  /** ★ 粗块 cell 边长（m）：航行期用细一档（无细块兜底）、落地后用最粗档 */
  coarseCell: number = COARSE_CELL,
): PatchGeomResult {
  setFineS(fineS); // ★ 档位注入：顶面/侧壁/增量布局统一按此档位
  // ★ 每 chunk 静态数据缓存：refined src + FaceTable 只依赖 heights/blockTypes
  //   （与 levels 无关）→ 同一 chunk 连打不必每枪重跑 planRefinements/buildFaceTable
  const { src, table: baseTable } = getRefinedSource(readChunk, seed, cx, cz);
  if (coarse) {
    // ★ 粗块：硬边表 + 4m cell 粗粒度几何 + 纯色化（无补丁/增量/水面/物理）
    const table = coarseFaceTable(baseTable);
    const { top, wall } = buildCoarseGeometry(table, src, coarseCell);
    colorizeCoarse(top, table, src, false, palette, seed);
    colorizeCoarse(wall, table, src, true, palette, seed);
    return {
      top: {
        vertices: top.vertices, uvs: top.uvs as Uint16Array,
        colors: top.colors as Uint8Array, indices: top.indices, topTriCount: top.topTriCount,
      },
      wall: {
        vertices: wall.vertices, uvs: wall.uvs as Uint16Array,
        colors: wall.colors as Uint8Array, indices: wall.indices, topTriCount: wall.topTriCount,
      },
      water: null,   // ★ 2026-10-27：粗块路径**不再产水面**（旧实现「每 4m 一张 quad」已删）
                     //   远景水面改由 WaterStore 按**水体**出（一张大 quad，body 级）——
                     //   见 water/WaterStore.ts 的 rebuildCoarseMesh。

      cells: [],
      topBounds: yBoundsOf(top.vertices),
      wallBounds: yBoundsOf(wall.vertices),
    };
  }
  const table = baseTable;
  const patch = levels && levels.length > 0 ? buildLevelOverlay(levels, cx, cz, undefined, undefined, levelAt) : undefined;
  let top: FaceGeometry, wall: FaceGeometry, fineE: Uint8Array;
  if (patch) {
    const inc = incrementalGeometry(seed, cx, cz, fineS, table, src, patch, masks ?? undefined);
    top = inc.top; wall = inc.wall;
    // ★ 分区布局 = 输出 fine 掩码（补丁强制 fine 区∪基座 fine 区）
    fineE = topFineCellsFor(table, src, patch);
    if (INCREMENTAL_SELF_CHECK) {
      const fTop = buildTopGeometry(table, src, patch);
      const fWall = buildWallGeometry(table, src, patch);
      if (bytesDiff(top, fTop) || bytesDiff(wall, fWall)) {
        console.error(
          `[PatchCompute] chunk(${cx},${cz}) 增量几何与全量失配！回退全量`,
        );
        top = fTop; wall = fWall;
      }
    }
  } else {
    const baseFine = topFineCells(table, src);
    fineE = baseFine;
    top = buildTopGeometry(table, src);
    wall = buildWallGeometry(table, src);
    seedBaseGeometry(seed, cx, cz, fineS, table, src, baseFine, top, wall); // 播种基座缓存
  }
  // ★ waterMode:'none' → 完全不碰水体求解（也不建 waterStateFor 状态），
  //   直接返回 null：坑洞几何先走，水面由独立水 Worker 异步慢算覆盖。
  const water = waterMode === 'none'
    ? null
    : buildWaterSurface(
        table, src, patch,
        patch ? { dirty: dirty ?? undefined, layersHash: levels ? levelsHash(levels) : 0 } : undefined,
      );
  // ★ 物理分区：全量 = 全部 grid²；增量 = 受影响 1m cell 掩码 → 所属分区（提前返回，
  //   只输出命中分区，主线程只换这些 collider —— 顶点焊接跨界已由 ±1 环掩码覆盖）
  // ★ 物理分区恒用【粗档 0.25m】（2026-09-14 用户定：物理与视觉解耦）——
  //   近档视觉（0.125m）时另建一份 4 档几何专供分区 collider（隧道随建随释放），
  //   既保住近处细弧观感，又让 rapier 恒吃粗档 trimesh（BVH/步进都轻）。
  const affectedCells = deriveAffectedCells(masks, PHYS_GRID);
  let cells: { slot: number; vertices: Float32Array; indices: Uint32Array }[];
  if (fineS === FINE_S_FAR) {
    cells = partitionGroundCells(top, wall, fineE, fineS, PHYS_GRID, affectedCells);
  } else {
    setFineS(FINE_S_FAR);
    const topP = buildTopGeometry(table, src, patch);
    const wallP = buildWallGeometry(table, src, patch);
    setFineS(fineS); // 还原视觉档
    cells = partitionGroundCells(topP, wallP, fineE, FINE_S_FAR, PHYS_GRID, affectedCells);
  }
  // ★ 顶点位置 16 位量化（只给 GPU 上传用；浮点 vertices 仍保留给物理分区/包围球）
  //   必须在 partitionGroundCells / yBoundsOf **之后**（它们都读浮点顶点）
  top.vertices16 = quantizePositions(top);
  wall.vertices16 = quantizePositions(wall);
  // Compute visual partition only after full geometry served the physics pipeline.
  top.sharedFine=splitSharedFineTop(top,table,src,fineE,fineS);
  wall.sharedFine=splitSharedFineWall(wall,table,fineS);
  return {
    top: {
      vertices: top.vertices,
      vertices16: top.vertices16,
      uvs: top.uvs as Uint16Array,
      colors: top.colors as Uint8Array,
      indices: top.indices,
      topTriCount: top.topTriCount,
      updateRanges: top.updateRanges, sharedFine:top.sharedFine,
    },
    wall: {
      vertices: wall.vertices,
      vertices16: wall.vertices16,
      uvs: wall.uvs as Uint16Array,
      colors: wall.colors as Uint8Array,
      indices: wall.indices,
      topTriCount: wall.topTriCount,
      updateRanges: wall.updateRanges, sharedFine:wall.sharedFine,
    },
    water,
    cells,
    topBounds: yBoundsOf(top.vertices),
    wallBounds: yBoundsOf(wall.vertices),
  };
}

// ------------------------------------------------------------
// ★ 只算水面（2026-09-16 破坏/水体解耦）——供【独立水 Worker】异步慢算：
//   破坏重建走 waterMode:'none' 先出坑洞，水面随后由本函数在专属 worker 上补算，
//   主线程收到结果后只换水网格。不碰 top/wall/物理分区/装饰，成本只是
//   「精修源（命中 chunk 静态缓存）+ 补丁覆盖层 + 水体重解」。
//   ★ 必须是【固定单 Worker】：WaterSurface 的 waterStates 是模块级 Map，
//     换 worker 会丢增量状态 → 退化为全量重解（更慢）。见 WaterSolve 服务说明。
// ------------------------------------------------------------
export function computeWaterOnly(
  readChunk: (ccx: number, ccz: number) => ChunkDataLite | undefined,
  seed: number,
  cx: number,
  cz: number,
  levels?: Uint8Array,
  dirty?: number[] | null,
  levelAt?: LevelAtWorld,
  /** ★ body 级统一水位（2026-10-27）：透传给求解器（跳过探针唇位计算） */
  forcedLevel?: number,
): WaterSurfaceRaw {
  const { src, table } = getRefinedSource(readChunk, seed, cx, cz);
  const patch = levels && levels.length > 0
    ? buildLevelOverlay(levels, cx, cz, undefined, undefined, levelAt)
    : undefined;
  return buildWaterSurface(
    table, src, patch,
    patch
      ? { dirty: dirty ?? undefined, layersHash: levels ? levelsHash(levels) : 0, forcedLevel }
      : undefined,
  );
}

// ------------------------------------------------------------
// ★ 每 chunk 静态数据缓存（2026-09-10）：
//   refined src（3×3 高度/块类型 → 精修源）与 FaceTable 只依赖 heights/blockTypes，
//   与 levels 无关 → 同一 chunk 反复挖坑不必每枪重跑 planRefinements/buildFaceTable。
//   Worker 与主线程回退各自的模块实例各持一份；切风格/dispose/换代经
//   dropPatchSourceCache()（TerrainPatch.clearCaches / Worker clearCache）清空。
//   3×3 邻域缺块时不入缓存（缺块可能后续才生成，缓存会固化作废快照）。
// ------------------------------------------------------------
interface PatchSourceEntry { src: BlockSource; table: FaceTable; cx: number; cz: number }
const patchSourceCache = new Map<string, PatchSourceEntry>();
// ★ CPU 内存探针：补丁源缓存（3×3 邻域快照：heights/blockTypes/FaceTable）
import { registerMemProbe, deepBytes } from './MemProbe';
registerMemProbe('补丁源缓存', () => deepBytes(patchSourceCache));
/**
 * ★ 容量按 **per-worker 口径**（2026-11-14 修内存爆炸）：
 *   粘性路由后每台 Worker 只服务约 1/3 缓存窗口（半径 3 ⇒ 7×7 = 49 块
 *   ⇒ 每台 ≈ 16 块）。本缓存无 fineS 维度 ⇒ 32 条 = 2 倍余量（含双缓冲
 *   保留的上一窗口多出的一列）。
 *   旧值 64 是"全局总量"口径误当 per-worker：3 台几何 Worker + 水 Worker +
 *   主线程回退各持一份 ⇒ 4 × 64 条常驻（单条 3×3 精修源 ≈ 130KB + FaceTable）
 *   ⇒ 跨天累积后内存失控。
 */
const PATCH_SOURCE_CACHE_CAP = 32;

/** ★ 缓存窗口平移 ⇒ 同口径裁剪（「只存舰船周围」，与基座缓存同一窗口） */
onGeometryCacheWindow(() => {
  for (const [key, e] of patchSourceCache) {
    if (!inGeometryCacheWindow(e.cx, e.cz)) patchSourceCache.delete(key);
  }
});

/** 清空每 chunk 静态数据缓存（数据换代时与基座缓存一并清） */
export function dropPatchSourceCache(): void {
  patchSourceCache.clear();
}

function getRefinedSource(
  readChunk: (ccx: number, ccz: number) => ChunkDataLite | undefined,
  seed: number, cx: number, cz: number,
): PatchSourceEntry {
  const key = `${seed}/${cx},${cz}`;
  const hit = patchSourceCache.get(key);
  if (hit) {
    // ★ 真 LRU：命中移到队尾（旧实现只 get 不移 → FIFO，热块反被先逐）
    patchSourceCache.delete(key);
    patchSourceCache.set(key, hit);
    return hit;
  }
  const src = refineChunkSource(makeChunkSource(readChunk), seed, cx, cz);
  const table = buildFaceTable(src, cx, cz);
  // 完整性守卫：3×3 邻域全部就绪才缓存（避免把"未生成邻块"的快照固化）
  let complete = true;
  for (let dz = -1; dz <= 1 && complete; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!readChunk(cx + dx, cz + dz)) { complete = false; break; }
    }
  }
  // ★ 窗口外不写入（「只存舰船周围」）：与基座缓存同一窗口口径
  if (complete && inGeometryCacheWindow(cx, cz)) {
    if (patchSourceCache.size >= PATCH_SOURCE_CACHE_CAP) {
      const oldest = patchSourceCache.keys().next();
      if (!oldest.done) patchSourceCache.delete(oldest.value);
    }
    patchSourceCache.set(key, { src, table, cx, cz });
  }
  return { src, table, cx, cz };
}

/**
 * ★ 基座预热（2026-11-14 用户定调「缓存只缓存出生点附近，1 秒一块」）：
 *   只构建**无补丁全量基座**（top/wall + 布局表）并写入缓存，
 *   不产出调色 / 水面 / 物理分区 —— 与渲染/破坏路径完全解耦。
 *   返回 false = 窗口外 / 已缓存 / 3×3 邻域未就绪（调用方稍后重试）。
 *   ★ 只在 Worker（warmBase 消息）里调用：单块基座构建约 0.5~1s，绝不能占主线程。
 */
export function warmBaseCache(
  readChunk: (ccx: number, ccz: number) => ChunkDataLite | undefined,
  seed: number, cx: number, cz: number, fineS: number = FINE_S_NEAR,
): boolean {
  if (!inGeometryCacheWindow(cx, cz)) return false;
  if (hasBaseGeometry(seed, cx, cz, fineS)) return false;
  // 邻域必须齐全：缺块构建出来的基座会把"未生成邻块"固化进缓存
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!readChunk(cx + dx, cz + dz)) return false;
    }
  }
  setFineS(fineS);
  const { src, table } = getRefinedSource(readChunk, seed, cx, cz);
  const baseFine = topFineCells(table, src);
  const top = buildTopGeometry(table, src);
  const wall = buildWallGeometry(table, src);
  seedBaseGeometry(seed, cx, cz, fineS, table, src, baseFine, top, wall);
  return true;
}

/** ★ 受影响 1m cell 掩码（top，已含补丁∪1 圈）→ 所属物理分区 slot（null = 全部分区） */
const N = CHUNK_SIZE;
const BPS = BLOCKS_PER_SIDE;
function deriveAffectedCells(
  masks?: { top: Uint8Array; side: Uint8Array } | null,
  grid = PHYS_GRID,
): number[] | null {
  if (!masks) return null;
  const set = new Set<number>();
  for (let lz = 0; lz < N; lz++) {
    for (let lx = 0; lx < N; lx++) {
      if (!masks.top[lz * N + lx]) continue;
      const bx = lx >> 2, bz = lz >> 2; // 4m 块
      const pcx = Math.floor((bx * grid) / BPS), pcz = Math.floor((bz * grid) / BPS);
      set.add(pcz * grid + pcx);
    }
  }
  return [...set];
}

/** 顶点数组 y 范围（单遍扫；空数组 = {0,0}） */
function yBoundsOf(vertices: Float32Array): GeomBounds {
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < vertices.length; i += 3) {
    const y = vertices[i];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (minY === Infinity) { minY = 0; maxY = 0; }
  return { minY, maxY };
}

/** 增量/全量逐字节对比（仅自检用） */
function bytesDiff(a: FaceGeometry, b: FaceGeometry): boolean {
  const bytes = (v: Float32Array | Uint16Array | Uint32Array | Uint8Array | undefined): Uint8Array | null =>
    v ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : null;
  const same = (x: Uint8Array | null, y: Uint8Array | null): boolean => {
    if (!x || !y) return x !== y;
    if (x.byteLength !== y.byteLength) return false;
    for (let i = 0; i < x.byteLength; i++) if (x[i] !== y[i]) return false;
    return true;
  };
  return !(
    same(bytes(a.vertices), bytes(b.vertices)) &&
    same(bytes(a.uvs), bytes(b.uvs)) &&
    same(bytes(a.colors), bytes(b.colors)) &&
    same(bytes(a.indices), bytes(b.indices))
  );
}

/** 切风格/dispose 等 chunk 数据换代时清空基座缓存（Worker/主线程同源） */
export { incrementalDropCache };

/** FaceGeometry 窄化（FaceBuild 类型不可直接三线传输；这里只做类型别名收口） */
export type { FaceGeometry };
