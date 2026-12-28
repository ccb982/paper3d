// ============================================================
// FaceBuild —— 表驱动的精修层几何构建（阶段 D，定稿）
//   架构权威文档：《地形与渲染管线架构.md》（定稿 2026-09-05）
// ============================================================
// 输入 FaceTable + src，直接产出顶面与侧壁几何：
//   · 顶面：coarse 1m（平面 + weld 坡进顶 + bevel 弧带下弯），
//     fine 0.25m 只落在 bevel 弧带与 weld 坡脚/角脊非线性 cell
//     （topFineCells 统一判定：顶面与侧壁共用同一张细分图）
//   · 侧壁：每边恒壁（表 depth = calc+保底）；壁顶沿节点列 = 顶网格
//     边界折线同列（fine cell 段 0.25m / 其余 1m）→ 壁顶与顶面逐段
//     同端点闭合，weld 坡脚/弧带处不再各自近似开口（2026-09-05 修）
// pit/crack 属后处理精细 pass（另行施加，不入本函数）。
// ============================================================

import { BLOCKS_PER_SIDE, CHUNK_SIZE } from "./ChunkGenerator";
import { type FaceTable, WALL_EPS, WALL_MIN_DEPTH } from "./FaceTable";
import { type BlockSource, surfaceHeightCore, rampWidthOf } from "./Refinements";
import { fineTopProfile, sampleFineTop, SHARED_BEVEL_R } from "./FineTopProfile";
import { DEFAULT_PATCH_DECOR, type PatchDecorSpec } from "./PatchDecor";

const N = CHUNK_SIZE; // 60
const BPS = BLOCKS_PER_SIDE; // 15
const HALF = N / 2;
/** 弧带半径（与旧体系一致；精修层形态常量，后续收敛到 RefinementConstants） */
export const BEVEL_R = SHARED_BEVEL_R;

const DIRS = [
  { dx: 1, dz: 0 },
  { dx: -1, dz: 0 },
  { dx: 0, dz: 1 },
  { dx: 0, dz: -1 },
] as const;

/** ★ 局部更新区间（**顶点/索引下标**；消费端按 attribute.itemSize 换算元素偏移，
 *  与 three BufferAttribute.addUpdateRange 的元素级语义对接）：
 *  增量重建输出里只有受影响 cell/side 的字节变化；区间齐全且布局未漂移时，
 *  主线程只拷贝/上传这些区间（省掉整块数 MB 的带宽），否则整块上传。 */
export interface GeoUpdateRanges {
  vertex: { start: number; count: number }[];
  index: { start: number; count: number }[];
}

/**
 * ★ 顶点属性显存优化（2026-12-12）：
 *   · color 与 apw 合并成一个 RGBA8（RGB = 补丁染色乘数，A = 补丁权重）——
 *     原 Float32×3 + Float32×1 = 16B → 4B；
 *   · normal 属性删除：法线由片元着色器用 cross(dFdx, dFdy) 重建（见 TerrainMaterial）；
 *   · shade 属性删除：无着色器读取（emitWallSide 恒写 1.0），纯冗余；
 *   · 索引按顶点数 ≤ 65536 降为 Uint16（12B/三角 → 6B）。
 *   ⇒ 每顶点 52B → 25B（position 12 + uv 8 + RGBA8 4 + 索引分摊 1~2）。
 */
export interface FaceGeometry {
  /** ★ 浮点顶点（Worker 侧构建/物理分区/包围球/粗块沿用；GPU 上传优先用 vertices16） */
  vertices: Float32Array;
  /** ★ 量化顶点（Uint16 normalized ×3，normalized 上传）；见 quantizePositions */
  vertices16?: Uint16Array;
  /** ★ uv：Uint16 normalized（0..1 够用；着色器仍按 float 读，无需解码） */
  uvs?: Uint16Array;
  /** ★ 顶点色 RGBA8（normalized 上传）：RGB = 补丁色乘数，A = 补丁权重 */
  colors?: Uint8Array;
  indices: Uint16Array | Uint32Array;
  topTriCount: number;
  /** ★ 增量局部更新区间（缺省 = 整块上传；布局漂移时缺省） */
  updateRanges?: GeoUpdateRanges;
  /** Visual-only partition: original arrays remain the physics/patch true source. */
  sharedFine?: SharedFineGeometry;
}
export interface SharedFineGeometry {
  kind: 'top' | 'wall';
  fineS: number;
  /** IDs keep membership stable across updates; each 16-float record is one instance. */
  ids: Uint32Array;
  params: Float32Array;
  regular: FaceGeometry;
}

// ------------------------------------------------------------
// ★ 顶点位置 16 位量化（2026-12-12 第二轮显存优化）
// ------------------------------------------------------------
// 顶点 position 原为 Float32×3（12B/顶点，占几何显存一半）。chunk 局部坐标
// 的取值窗极小 → 用 Uint16 归一（0..1 → 窗口）编码，GPU 侧在顶点着色器一行
// 还原，省 6B/顶点。
//   · x/z 窗口 = [-30, 90]（跨度 120m，1.83mm 步长）：既覆盖地形自身的
//     [-30,30]（chunk 中心坐标系），也覆盖洞顶岩板沿用 decor 层的 [0,60]
//     角坐标 —— 两套几何共用同一个地形材质，窗口必须都能装下。
//   · y 窗口 = [-112, 96]（跨度 208m，3.17mm 步长）：容纳 64m 山顶、岩板
//     与下切 52m 裂谷 + 255 层挖掘。粗块用浮点数，细块与增量基座必须能还原同一标高。
//   ★ 着色器里的解码式必须与这里逐字一致（见 TerrainMaterial 的 decPos）。
export const POS_XZ_OFF = -30;
export const POS_XZ_SPAN = 120;
export const POS_Y_OFF = -112;
export const POS_Y_SPAN = 208;

/** 0..1 浮点 → Uint16（四舍五入 + clamp） */
export function toU16(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 65535 : (v * 65535 + 0.5) | 0;
}

/** 浮点 uv 累加缓冲 → Uint16Array（normalized 0..1） */
export function packU16(src: number[]): Uint16Array {
  const out = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = toU16(src[i]);
  return out;
}

/** 浮点累加缓冲写入目标 Uint16Array 指定元素偏移处 */
export function writeU16(dst: Uint16Array, off: number, src: number[]): void {
  for (let i = 0; i < src.length; i++) dst[off + i] = toU16(src[i]);
}

let posRangeWarned = false;

/** 浮点顶点 → 量化顶点（Uint16 normalized；窗口见 POS_* 常量） */
export function quantizePositions(g: FaceGeometry): Uint16Array {
  const v = g.vertices;
  const out = new Uint16Array(v.length);
  const kx = 65535 / POS_XZ_SPAN, ky = 65535 / POS_Y_SPAN;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < v.length; i += 3) {
    const x = (v[i] - POS_XZ_OFF) * kx;
    const y = (v[i + 1] - POS_Y_OFF) * ky;
    const z = (v[i + 2] - POS_XZ_OFF) * kx;
    if (v[i + 1] < minY) minY = v[i + 1];
    if (v[i + 1] > maxY) maxY = v[i + 1];
    out[i] = x <= 0 ? 0 : x >= 65535 ? 65535 : (x + 0.5) | 0;
    out[i + 1] = y <= 0 ? 0 : y >= 65535 ? 65535 : (y + 0.5) | 0;
    out[i + 2] = z <= 0 ? 0 : z >= 65535 ? 65535 : (z + 0.5) | 0;
  }
  if (!posRangeWarned && (minY < POS_Y_OFF || maxY > POS_Y_OFF + POS_Y_SPAN)) {
    posRangeWarned = true;
    console.warn(
      `[FaceBuild] 顶点量化 y 超出窗口 [${POS_Y_OFF}, ${POS_Y_OFF + POS_Y_SPAN}]（实测 ${minY.toFixed(2)}~${maxY.toFixed(2)}）—— 已 clamp，需放宽 POS_Y_*`,
    );
  }
  return out;
}

/**
 * ★ 量化顶点 → 浮点顶点（`quantizePositions` 的逆变换，2026-12-12）：
 *   q = round((v - off) / span * 65535)  ⇒  v' = q / 65535 * span + off
 *   取值恒落在量化桶的重构点上 → `quantize(dequantize(q)) === q` 逐位成立
 *   （浮点误差远小于 0.5 个量化步长），故"A 处量化、B 处反量化、再量化上 GPU"
 *   与"全程 Float32 后再量化"产出的 GPU 字节完全一致。
 *   `src` 从第 0 个顶点读 `vertCount` 个（源段不是基座开头时，调用方先对 src 取
 *   subarray 对齐），`dst` 从 `vertOffset` 顶点处写 —— 两边偏移各自独立。
 */
export function dequantizePositions(
  src: Uint16Array, dst: Float32Array, vertOffset: number, vertCount: number,
): void {
  const kx = POS_XZ_SPAN / 65535, ky = POS_Y_SPAN / 65535;
  const d = vertOffset * 3;
  const end = d + vertCount * 3;
  for (let s = 0, i = d; i < end; s += 3, i += 3) {
    dst[i] = src[s] * kx + POS_XZ_OFF;
    dst[i + 1] = src[s + 1] * ky + POS_Y_OFF;
    dst[i + 2] = src[s + 2] * kx + POS_XZ_OFF;
  }
}

/** 0..1 浮点 → Uint8（四舍五入 + clamp） */
export function toU8(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
}

/** 浮点累加缓冲 → Uint8Array（color 的 RGBA 通道打包用） */
export function packU8(src: number[]): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = toU8(src[i]);
  return out;
}

/** 浮点累加缓冲写入目标 Uint8Array 指定顶点偏移处 */
export function writeU8(dst: Uint8Array, off: number, src: number[]): void {
  for (let i = 0; i < src.length; i++) dst[off + i] = toU8(src[i]);
}

/** 索引打包：顶点数装得进 16 位就用 Uint16（显存减半） */
export function packIndices(idx: number[], vertCount: number): Uint16Array | Uint32Array {
  return vertCount <= 65536 ? Uint16Array.from(idx) : Uint32Array.from(idx);
}

// ------------------------------------------------------------
// 补丁覆盖层（§14.10 剔除+打补丁：子弹撞地 → 区域内统一补丁材质）
// ------------------------------------------------------------
// 语义（2026-09-05 用户定调）：
//   1) 区域内每个 1m coarse cell 的顶面按「补丁深度场」逐顶点下挖，**坑缘自带坡面插值**：
//      由补丁边界线（depth=0，与原地面连续）向内 1m smoothstep 坡降 → 坑内满深 PATCH_DEPTH；
//      坡面即坑的侧壁，材质=补丁。
//   2) 坑内隔断壁剔除：两侧都是补丁的壁段整个不生成（坑是一个连贯凹陷，无内部隔墙）。
//   3) 坑缘壁保留且顶沿=原地面（边界线深度 0 → 与坡面起点同高），坑底才落地不悬空；
//      坑缘壁仍用补丁色（坑的侧壁材质依旧属于补丁）。
//   4) 物理=视觉同源（布局不变，外壳保持水密）。
// ★ 顶点色语义 = 乘性染色开关：中性白(1,1,1) → 不变（原 tile 材质）；非中性色
//   （补丁焦土乘数，通道不相等以便 shader 区分）→ albedo/base 乘上该色 → 保留
//   原纹理细节的"烧焦"观感（非替换——替换会丢纹理成贴纸；非 0.16 级深乘——会全黑）。
export const PATCH_DEPTH = 0.2;      // 补丁下挖深度（§13.2 T2 轻量档）
// ★ 补丁染色 = 乘性焦土调（线性空间乘到 albedo 上；白(1,1,1)=原样）。
//   2026-09-05 两轮修正：①原值 [0.16,0.135,0.12] 作为乘数在线性空间把纹理压到近黑
//   （用户：全黑看不到颜色）；②改为"整块替换纯色"又丢了纹理细节（用户：像贴纸）。
//   定案：保留原纹理明暗/颗粒（乘性不破坏相对亮度），乘数取可见的烧焦褐调
//   （≈ 原亮度 55~65% + R>G>B 暖褐偏色），草地/沙地烧完深浅自然不同。
export const PATCH_COLOR: [number, number, number] = [0.62, 0.52, 0.42]; // 乘性焦土调（线性）
/** 补丁颜色层数封顶：颜色 = 焦土色^层数（幂）——每满 1 层深度染色再叠一次，
 *  小数层平滑过渡（坑越深越焦，坑口→坑心渐变）；封顶防无限修补全黑。 */
export const PATCH_COLOR_MAX_LAYERS = 5;
const PATCH_SLOPE_CELLS = 1;   // 坡面宽度（m，一个 coarse cell；坑缘平滑坡降距离）

/** ★ 跨 chunk 层数查询：世界 1m cell 下标 → 层数（未加载/无数据 = 0）。
 *  包络场/深度场/补丁判定经此读邻 chunk，替代"出界=虚拟 0"的 seam 语义。 */
export type LevelAtWorld = (wx: number, wz: number) => number;

export interface PatchOverlay {
  /** 1m coarse cell(lx,lz)（chunk 局部）是否处于补丁区 */
  isPatched(lx: number, lz: number): boolean;
  /** ★ 世界 1m cell 下标是否补丁（跨 chunk；缺省实现 = 仅本 chunk） */
  isPatchedAtWorld?(wx: number, wz: number): boolean;
  /** 世界坐标补丁深度（逐顶点采样；坑内 = PATCH_DEPTH，坑缘坡降 → 0） */
  depthOf(wx: number, wz: number): number;
  /** 补丁顶点色（线性 rgb；材质替换基准色 = 焦土色） */
  color: [number, number, number];
  /** ★ 装饰性纹理声明（坑洞/裂痕内部"坑坑洼洼"观感；见 PatchDecor.ts） */
  decor: PatchDecorSpec;
}

/**
 * 由补丁标记（1 = 补丁 cell）构造 PatchOverlay。
 * depthOf 为世界函数：坑内满深，深度场 = 到「最近共边未补丁 cell」边界线的距离
 * （四方向射线法，只沿 ±x/±z 共边穿越补丁格；对角只共享角点的未补丁格不泄压，
 * 否则小坑中心永远到不了满深 → 子弹坑不可见）。
 * 距离 < 坡面宽 1m 内 smoothstep 坡降 → 坑口线 = 0，与原地面连续；
 * 跨 chunk 边界视作未补丁 → seam 两侧各自收口 0（封死不悬空）。


// ------------------------------------------------------------
// ★ 层数覆盖（§14.11 无限修补）：逐 1m cell 深度计数 + 连续包络场
// ------------------------------------------------------------

/** 每层过渡宽度（m/层；§14.11.2 原型锁定默认 0.5） */
export const PATCH_LEVEL_WIDTH = 0.5;

/**
 * 包络场（原型定稿，chunk 局部 + 跨 chunk 连续）：
 * u(p) = min over 4 卡氏射线 r of min_{k≥0}[ N[j+k] + d_k(p) / W ]
 *   - j = p 所在 cell；k=0 项 = N_p（自身 cell 常数地板，diag 不上射线 → 不泄压）
 *   - d_k = p 到第 k 个 cell 最近边的轴距（+x = k−frac；−x = frac+(k−1)；z 同理）
 *   - ★ 跨 chunk（2026-09-10）：出本 chunk 后经 levelAt 继续读邻 chunk 层数，
 *     坑口线/坡面跨 seam 连续；levelAt 缺省（旧兼容）= 出界视作层 0 收口。
 * 返回 u（层数，可为小数）；几何深度 = u × PATCH_DEPTH。
 */
export function envelopeLevelAt(
  levels: Uint8Array,
  chunkSize: number,
  cx: number,
  cz: number,
  x: number,
  z: number,
  W: number = PATCH_LEVEL_WIDTH,
  levelAt?: LevelAtWorld,
): number {
  const px = x - cx * chunkSize, pz = z - cz * chunkSize;
  const lx = Math.floor(px), lz = Math.floor(pz);
  const inOwnP = lx >= 0 && lz >= 0 && lx < chunkSize && lz < chunkSize;
  let own: number;
  if (inOwnP) {
    own = levels[lz * chunkSize + lx];
  } else if (levelAt) {
    // ★ 查询点落在邻 chunk（含恰在 seam 平面）：以邻 cell 作自身地板继续求值
    //   —— 两侧 mesh 共享边界顶点经同一路径 → 同值（不再一侧 0 一侧非 0 撕裂）
    own = levelAt(cx * chunkSize + lx, cz * chunkSize + lz);
  } else {
    return 0; // 旧兼容：出本 chunk = 0（seam 收口）
  }
  if (own === 0) return 0;
  const fx = px - lx, fz = pz - lz;
  const ox = cx * chunkSize, oz = cz * chunkSize;
  // At an integer corner all four incident cells own the same vertex.
  // The four original rays miss the diagonally opposite cell. Cap by that
  // cell as well: otherwise a three-quadrant pit lowers the pristine fourth
  // chunk's corner by up to N*PATCH_DEPTH, leaving a genuine opening.
  let best = own;
  if (fx === 0 && fz === 0) {
    const dx = lx - 1, dz = lz - 1;
    const diagonal = dx >= 0 && dz >= 0 && dx < chunkSize && dz < chunkSize
      ? levels[dz * chunkSize + dx]
      : (levelAt?.(ox + dx, oz + dz) ?? 0);
    best = Math.min(best, diagonal);
    if (best === 0) return 0;
  }
  const gx0 = ox + lx, gz0 = oz + lz;             // p 所在世界 cell 下标
  const edge = { px: chunkSize - px, nx: px, pz: chunkSize - pz, nz: pz };
  const maxK = chunkSize * 4; // 安全上限（W 剪枝后实际远小于此）
  const ray = (
    stepX: number,
    stepZ: number,
    dOf: (k: number) => number,
    edgeKey: 'px' | 'nx' | 'pz' | 'nz',
  ): void => {
    let v = best;
    for (let k = 1; k <= maxK; k++) {
      const wx = gx0 + stepX * k;
      const wz = gz0 + stepZ * k;
      const d = dOf(k);
      const inOwn = wx >= ox && wx < ox + chunkSize && wz >= oz && wz < oz + chunkSize;
      let lev: number;
      if (inOwn) {
        lev = levels[(wz - oz) * chunkSize + (wx - ox)];
      } else if (levelAt) {
        // ★ 跨 chunk：继续沿射线读邻 chunk 层数（未加载 = 0 → 自然收口）
        lev = levelAt(wx, wz);
      } else {
        // 旧兼容（无 provider）：出界 = 虚拟层 0，到 chunk 边界平面收口
        const cand = edge[edgeKey] / W;
        if (cand < v) v = cand;
        break;
      }
      const cand = lev + d / W;
      if (cand < v) { v = cand; if (v <= 0) break; }
      if (d / W >= v) break; // 轴距单调增 → 剪枝
    }
    if (v < best) best = v;
  };
  ray(1, 0, (k) => k - fx, 'px');
  ray(-1, 0, (k) => fx + (k - 1), 'nx');
  ray(0, 1, (k) => k - fz, 'pz');
  ray(0, -1, (k) => fz + (k - 1), 'nz');
  return Math.max(0, best);
}

/**
 * 层数掩码 → PatchOverlay（isPatched = 层>0；depthOf = 包络场 u × depth）。
 * 渲染几何/高度采样共用同一函数（§14.11 单一真源）。
 * ★ levelAt 传入时 depthOf/补丁判定跨 chunk 连续（2026-09-10）。
 */
export function buildLevelOverlay(
  levels: Uint8Array,
  cx: number,
  cz: number,
  depth: number = PATCH_DEPTH,
  color: readonly [number, number, number] = PATCH_COLOR,
  levelAt?: LevelAtWorld,
): PatchOverlay {
  const chunkSize = Math.round(Math.sqrt(levels.length));
  const ox = cx * chunkSize, oz = cz * chunkSize;
  const isPatched = (lx: number, lz: number): boolean =>
    lx >= 0 && lz >= 0 && lx < chunkSize && lz < chunkSize && levels[lz * chunkSize + lx] > 0;
  const isPatchedAtWorld = (wx: number, wz: number): boolean => {
    const lx = Math.floor(wx) - ox, lz = Math.floor(wz) - oz;
    if (lx >= 0 && lz >= 0 && lx < chunkSize && lz < chunkSize) {
      return levels[lz * chunkSize + lx] > 0;
    }
    return levelAt ? levelAt(Math.floor(wx), Math.floor(wz)) > 0 : false;
  };
  const depthOf = (wx: number, wz: number): number =>
    envelopeLevelAt(levels, chunkSize, cx, cz, wx, wz, undefined, levelAt) * depth;
  return { isPatched, isPatchedAtWorld, depthOf, color: color.slice() as [number, number, number], decor: { ...DEFAULT_PATCH_DECOR } };
}

// ------------------------------------------------------------
// 顶面高度（视觉面 + bevel 弧带下弯）
// ------------------------------------------------------------

/**
 * 指定视角块下的顶面高度（世界坐标，f64）：
 * base = 精修视觉面（该视角块的 weld 边插值/坡进顶）
 * 叠 bevel 弧带（该视角块的 bevel 棱带内下沉）。
 * ★ 视角块必须显式传入——块边界角点/墙顶线归属哪块就传哪块，
 *   不能用格点 floor 自推（否则取到邻块视角 → 地块边缘不平）。
 */
export function topYView(
  table: FaceTable,
  src: BlockSource,
  viewBx: number,
  viewBz: number,
  x: number,
  z: number,
): number {
  const base = surfaceHeightCore(src, viewBx, viewBz, x, z);
  const ccx = Math.floor(viewBx / BPS);
  const ccz = Math.floor(viewBz / BPS);
  const cell =
    ccx === table.cx && ccz === table.cz
      ? table.cells[(viewBz - ccz * BPS) * BPS + (viewBx - ccx * BPS)]
      : null;
  if (!cell) return base;
  let dMin = Infinity;
  for (let dir = 0; dir < 4; dir++) {
    if (cell.sides[dir as 0 | 1 | 2 | 3].kind !== "bevel") continue;
    let d: number;
    if (dir === 0) d = (viewBx + 1) * 4 - x;
    else if (dir === 1) d = x - viewBx * 4;
    else if (dir === 2) d = (viewBz + 1) * 4 - z;
    else d = z - viewBz * 4;
    if (d < dMin) dMin = d;
  }
  if (dMin >= BEVEL_R) return base;
  return base - (BEVEL_R - Math.sqrt(Math.max(0, 2 * BEVEL_R * dMin - dMin * dMin)));
}



// ------------------------------------------------------------
// 顶面网格（coarse 1m + fine 0.25m 拼 bevel 弧 / weld 坡脚角脊；坑/裂已废弃）
// ------------------------------------------------------------
/** ★ 构建档位（2026-09-14 分环双档）：每 1m cell 的细分段数——
 *  8 = 0.125m（近环）/ 4 = 0.25m（远环）；由 setFineS 在每次几何构建前设定。 */
export const FINE_S_NEAR = 8;
export const FINE_S_FAR = 4;
let currentFineS = FINE_S_FAR;
/** 设定当前构建档位（几何构建入口调用；worker/主线程同构） */
export function setFineS(v: number): void {
  currentFineS = v === FINE_S_NEAR ? FINE_S_NEAR : FINE_S_FAR;
}
export function getFineS(): number {
  return currentFineS;
}

/** weld 坡顶面非线性判据：cell 内网格边(1m 直线)与真实坡面的允许偏差（m） */
const WELD_FINE_EPS = 0.03;

/** cell(lx,lz)（视角=所属块）是否落在 bevel 弧带影响区（需 fine） */
function cellBevelFine(table: FaceTable, _src: BlockSource, lx: number, lz: number): boolean {
  const ox = table.cx * N, oz = table.cz * N;
  const vbx = table.cx * BPS + Math.floor(lx / 4);
  const vbz = table.cz * BPS + Math.floor(lz / 4);
  const ccx = Math.floor(vbx / BPS), ccz = Math.floor(vbz / BPS);
  if (ccx !== table.cx || ccz !== table.cz) return false;
  const cell = table.cells[(vbz - ccz * BPS) * BPS + (vbx - ccx * BPS)];
  for (let dir = 0; dir < 4; dir++) {
    if (cell.sides[dir as 0 | 1 | 2 | 3].kind !== "bevel") continue;
    // 该 bevel 棱到 cell 的最小距离（垂直方向）
    const wx0 = ox + lx, wz0 = oz + lz;
    let d: number;
    if (dir === 0) d = (vbx + 1) * 4 - wx0 - 1; // 东棱：cell 东边界到棱=0 → 带内
    else if (dir === 1) d = wx0 - vbx * 4;
    else if (dir === 2) d = (vbz + 1) * 4 - wz0 - 1;
    else d = wz0 - vbz * 4;
    // cell 覆盖 [0,1)，棱到 cell 近端/远端距离：带相交判 cell 距棱 < R
    const near = Math.max(0, d); // 简化：cell 起点距棱
    const far = near + 1;
    void far;
    if (near < BEVEL_R && near > -1) return true;
  }
  return false;
}

/**
 * ★ weld 坡面非线性检测（坡脚棱/双坡角脊跨过 cell 内部时，1m 直线网格边会
 *   悬离真实坡面可达 ~1m → 该 cell 必须进 fine 细分）。
 * 判据：cell 内 4 边中点 + 中心的真实顶面高度，与按网格三角形（对角剖分
 * 01-10）线性预测值之差 > WELD_FINE_EPS → 非线性。
 * 只需测「本块视角」；而视角面只被本块自己的 weld 边 ± 坡带宽影响 → 候选
 * = cell 与本块 weld 棱距离 < 坡带宽的格（跨棱 0 起算）。
 */
function cellWeldCurvFine(
  table: FaceTable,
  src: BlockSource,
  lbx: number, // 块局部列 0..14
  lbz: number,
  lx: number,  // chunk 局部米格 0..N
  lz: number,
): boolean {
  const wx0 = table.cx * N + lx, wz0 = table.cz * N + lz;
  const bx = table.cx * BPS + lbx, bz = table.cz * BPS + lbz;
  // cell 近端距棱（东 x=(bx+1)*4、西 x=bx*4、南 z=(bz+1)*4、北 z=bz*4；
  // cell 覆盖 [0,1)，距棱 = 近端与棱的差，< 0 表示跨棱/在棱带内 → 0）
  const nearD = [
    Math.max(0, (bx + 1) * 4 - wx0 - 1),
    Math.max(0, wx0 - bx * 4),
    Math.max(0, (bz + 1) * 4 - wz0 - 1),
    Math.max(0, wz0 - bz * 4),
  ];
  let hit = false;
  for (let dir = 0; dir < 4; dir++) {
    const s = table.cells[lbz * BPS + lbx].sides[dir as 0 | 1 | 2 | 3];
    if (s.kind !== "weld") continue;
    // weld 棱伸入 cell：cell 任一部分落在坡带（近端 < 坡带宽）
    if (nearD[dir] < rampWidthOf(src, bx, bz, dir as 0 | 1 | 2 | 3)) hit = true;
  }
  if (!hit) return false;
  // 顶面 4 角 + 4 边中点 + 中心（网格剖分线性预测对照；视角 = 本块）
  const y00 = topYView(table, src, bx, bz, wx0, wz0);
  const y10 = topYView(table, src, bx, bz, wx0 + 1, wz0);
  const y11 = topYView(table, src, bx, bz, wx0 + 1, wz0 + 1);
  const y01 = topYView(table, src, bx, bz, wx0, wz0 + 1);
  const dev = (p: number, e: number) => Math.abs(p - e) > WELD_FINE_EPS;
  // 中心与 4 边中点各对照所属网格边（对角剖分 01-10，同 buildTopGeometry 绕序）
  if (dev(topYView(table, src, bx, bz, wx0 + 0.5, wz0 + 0.5), (y01 + y10) / 2)) return true;
  if (dev(topYView(table, src, bx, bz, wx0 + 0.5, wz0), (y00 + y10) / 2)) return true;
  if (dev(topYView(table, src, bx, bz, wx0 + 0.5, wz0 + 1), (y01 + y11) / 2)) return true;
  if (dev(topYView(table, src, bx, bz, wx0, wz0 + 0.5), (y00 + y01) / 2)) return true;
  if (dev(topYView(table, src, bx, bz, wx0 + 1, wz0 + 0.5), (y10 + y11) / 2)) return true;
  return false;
}

/**
 * ★ 顶面 fine 细分图（N×N，1 = 该 1m cell 用 0.25m 子网格）：
 *   bevel 弧带 cell ∪ weld 非线性 cell（坡脚/角脊），外扩 1 格保水密
 *   （coarse/fine 之间不出现共享边 = 无 T 结）。
 *   顶面与侧壁共用同一张图 → 壁顶沿按同一节点列采样，闭合一致。
 */
const fineCache = new WeakMap<FaceTable, Uint8Array>();

export function topFineCells(table: FaceTable, src: BlockSource): Uint8Array {
  const cached = fineCache.get(table);
  if (cached) return cached;
  if (cached) return cached;
  const weldFine = new Uint8Array(N * N);
  const bevelFine = new Uint8Array(N * N);
  for (let lbz = 0; lbz < BPS; lbz++) {
    for (let lbx = 0; lbx < BPS; lbx++) {
      // 该块是否有 weld 边（无则其视角面恒平面，跳过曲率检测）
      let weld = false;
      for (let dir = 0; dir < 4; dir++) {
        if (table.cells[lbz * BPS + lbx].sides[dir as 0 | 1 | 2 | 3].kind === "weld") { weld = true; break; }
      }
      const b0x = lbx * 4, b0z = lbz * 4;
      for (let jz = 0; jz < 4; jz++) {
        for (let jx = 0; jx < 4; jx++) {
          const lx = b0x + jx, lz = b0z + jz;
          // ★ bevel：弧带圆角边界可能在 cell 边 → 外扩 1 格保水密（历史方案）
          if (cellBevelFine(table, src, lx, lz)) { bevelFine[lz * N + lx] = 1; continue; }
          // ★ weld：坡脚/角脊（含双坡交汇）跨过 cell 内部/边界 → 非线性 cell
          if (weld && cellWeldCurvFine(table, src, lbx, lbz, lx, lz)) { weldFine[lz * N + lx] = 1; }
        }
      }
    }
  }
  // bevel 外扩 1 格（coarse/fine 边界隔一格，无 T 结）——必须写独立数组，
  // 否则原地扩散会级联传染整片区域
  const bevelOut = new Uint8Array(N * N);
  for (let lz = 0; lz < N; lz++) {
    for (let lx = 0; lx < N; lx++) {
      if (!bevelFine[lz * N + lx]) continue;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx2 = lx + dx, nz2 = lz + dz;
          if (nx2 >= 0 && nz2 >= 0 && nx2 < N && nz2 < N) bevelOut[nz2 * N + nx2] = 1;
        }
      }
    }
  }
  // ★ 逐边扩张（代替整格外扩）：fine/coarse 共享边若在 fine 节点处偏离
  //   直线 > SLIT_EPS → 该 coarse cell 并入 fine（角脊弯曲贴近共享边端点的
  //   漏判区正是细缝源）。迭代至稳定；块边界/chunk 边界的边由墙封，跳过。
  //   并入 cell 的新边可能又弯曲 → 下一轮再查；弯曲集群有限，轮数小。
  const combined = new Uint8Array(N * N);
  for (let i = 0; i < combined.length; i++) combined[i] = weldFine[i] | bevelOut[i];
  const out = weldOut(table, src, combined);
  fineCache.set(table, out);
  return out;
}

/**
 * 补丁感知的 fine 掩码：基座 fine（bevel+weld 集群）∪ 补丁 cell ∪ 补丁外扩 1 圈。
 * ★ 防 T 结细缝（2026-09-05 用户实测：补丁坡面内部 & 与原面交界出现缝隙）：
 * 补丁深度场给原本平坦的 coarse 区引入 smoothstep 曲率——若补丁 cell 保持 coarse
 * （1m 单 quad 拉直线弦），与相邻 fine 格共享的边在曲率区会弦≠曲线 → 楔形开口；
 * 同理坑口外第一圈未补丁 cell 若为 coarse，其弦线与补丁 fine 沿（可能微弯的）边界线
 * 不符 → 交界开口。把「补丁 cell + 外扩 1 圈」全部并入 fine 后，坑内坡面与坑口交界
 * 全细分、粗细分界只落在深度/表面恒直的边上 → 弦与曲线重合，无缝隙。
 */
const patchedFineCache = new WeakMap<PatchOverlay, {table: FaceTable; fine: Uint8Array}>();
export function topFineCellsFor(table: FaceTable, src: BlockSource, patch?: PatchOverlay): Uint8Array {
  const base = topFineCells(table, src);
  if (!patch) return base;
  const cached = patchedFineCache.get(patch);
  if (cached?.table === table) return cached.fine;
  const out = new Uint8Array(base);
  const newlyFine: number[] = [];
  for (let lz = 0; lz < N; lz++) {
    for (let lx = 0; lx < N; lx++) {
      if (!patch.isPatched(lx, lz)) continue;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx2 = lx + dx, nz2 = lz + dz;
          if (nx2 >= 0 && nz2 >= 0 && nx2 < N && nz2 < N) {
            const idx = nz2 * N + nx2;
            if (!out[idx]) { out[idx] = 1; newlyFine.push(idx); }
          }
        }
      }
    }
  }
  // New fine cells also expose the original bevel/ramp profile. Reuse the
  // same edge-conformity propagation as the pristine mesh, not just a fixed
  // one-cell halo. Cached for this immutable build snapshot (top/wall/physics).
  const fine = newlyFine.length ? weldOut(table, src, out, newlyFine) : base;
  patchedFineCache.set(patch, {table, fine});
  return fine;
}

/** Mixed edges in the same 4m block must be geometrically identical. */
const SLIT_EPS = 1e-7;

/** weld fine 集 → 逐边扩张至无弯曲混合边 */
function weldOut(
  table: FaceTable,
  src: BlockSource,
  seed: Uint8Array,
  newlyFine?: number[],
): Uint8Array {
  const f = seed.slice();
  const N2 = N;
  const at = (lx: number, lz: number) =>
    lx >= 0 && lz >= 0 && lx < N2 && lz < N2 && f[lz * N2 + lx] === 1;
  const edgeDeviation = (lx: number, lz: number, dir: number): number => {
    // 本 cell(coarse) 视角；共享边两 cell 同块 → 同视角
    const vbx = table.cx * BPS + Math.floor(lx / 4);
    const vbz = table.cz * BPS + Math.floor(lz / 4);
    const wx0 = table.cx * N2 + lx, wz0 = table.cz * N2 + lz;
    let ax: number, az: number, bx2: number, bz2: number;
    if (dir === 0) { ax = wx0 + 1; az = wz0; bx2 = wx0 + 1; bz2 = wz0 + 1; }
    else if (dir === 1) { ax = wx0; az = wz0; bx2 = wx0; bz2 = wz0 + 1; }
    else if (dir === 2) { ax = wx0; az = wz0 + 1; bx2 = wx0 + 1; bz2 = wz0 + 1; }
    else { ax = wx0; az = wz0; bx2 = wx0 + 1; bz2 = wz0; }
    const yA = topYView(table, src, vbx, vbz, ax, az);
    const yB = topYView(table, src, vbx, vbz, bx2, bz2);
    let worst = 0;
    // Use the finest supported grid even when building the far/physics LOD;
    // the same mask must describe both resolutions.
    const FS = FINE_S_NEAR;
    for (let k = 1; k < FS; k++) {
      const t = k / FS;
      const yE = topYView(table, src, vbx, vbz,
        ax + (bx2 - ax) * t, az + (bz2 - az) * t);
      worst = Math.max(worst, Math.abs(yE - (yA + (yB - yA) * t)));
    }
    return worst;
  };
  // Only follow the boundary of actually promoted fine cells. A base
  // mask is already closed, so damage starts from its new fine halo instead
  // of repeatedly re-scanning all pristine terrain.
  const queue = newlyFine ? newlyFine.slice() : [];
  if (!newlyFine) for (let c = 0; c < f.length; c++) if (f[c]) queue.push(c);
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i], x = c % N2, z = Math.floor(c / N2);
    for (let dir = 0; dir < 4; dir++) {
      const nx = x + DIRS[dir].dx, nz = z + DIRS[dir].dz;
      if (nx < 0 || nz < 0 || nx >= N2 || nz >= N2 || at(nx, nz)) continue;
      // Different 4m blocks have their own structural skirts.
      if ((nx >> 2) !== (x >> 2) || (nz >> 2) !== (z >> 2)) continue;
      if (edgeDeviation(nx, nz, dir ^ 1) <= SLIT_EPS) continue;
      const next = nz * N2 + nx;
      f[next] = 1;
      queue.push(next);
    }
  }
  return f;
}

/**
 * ★ 侧壁沿边节点列取用的本块侧 fine 标记：dir 边沿 4 个 1m span，
 * 每个 span 对应一块本块侧 1m cell（该 cell 的边界段 = 顶网格边界折线段）。
 * dir0(+x)/dir1(-x) 沿 z → 本块侧 cell 列固定（lbx*4+3 / lbx*4），行随 span；
 * dir2(+z)/dir3(-z) 沿 x → 行固定（lbz*4+3 / lbz*4），列随 span。
 */
export function dirEdgeCells(dir: number, lbx: number, lbz: number, fineE: Uint8Array): Uint8Array {
  const out = new Uint8Array(4);
  if (dir === 0 || dir === 1) {
    const lx = lbx * 4 + (dir === 0 ? 3 : 0);
    for (let j = 0; j < 4; j++) out[j] = fineE[(lbz * 4 + j) * N + lx];
  } else {
    const lz = lbz * 4 + (dir === 2 ? 3 : 0);
    for (let j = 0; j < 4; j++) out[j] = fineE[lz * N + lbx * 4 + j];
  }
  return out;
}

/** 顶面构建缓冲（number[] 累加；full 与 incremental 共用）
 *  col 每顶点 4 个值 = RGBA（RGB 补丁色乘数 + A 补丁权重） */
export interface TopAccum {
  pos: number[]; uv: number[]; col: number[];
}

// ------------------------------------------------------------
// ★ 顶面 cell 级发射函数（full 与 incremental 共用：逐 cell 幂等，
//   输出只取决于 (table, src, patch, fineE) → 两路字节一致由构造保证）
// ------------------------------------------------------------

/** coarse 顶面 cell（4 顶点平面 + 补丁逐角下挖）；固定 4 顶点 */
export function emitTopCellCoarse(
  a: TopAccum,
  table: FaceTable, src: BlockSource, patch: PatchOverlay | undefined,
  lx: number, lz: number, vbx: number, vbz: number, ox: number, oz: number,
): void {
  const wx0 = ox + lx, wz0 = oz + lz;
  const x0 = lx - HALF, z0 = lz - HALF;
  const W = [1, 1, 1];
  // ★ 补丁 coarse cell：四角按深度场逐顶点下挖（坑缘坡降 0→depth）+ 补丁顶点色
  //   补丁色权重 = 深度场归一（0=坑口/坑外正常材质 → 1=坑内满深焦土）：
  //   颜色渐变与几何坡降同源同位（都是 depthOf），交界处"先变色后下凹"的
  //   硬色边消失（2026-09-05 用户：补丁与地面材质交界渲染不好看）。
  const pcell = patch && patch.isPatched(lx, lz);
  const cc = pcell ? patch!.color : W;
  const tint = (d: number): [number, number, number] => {
    const u = Math.min(d / PATCH_DEPTH, PATCH_COLOR_MAX_LAYERS);
    return [Math.pow(cc[0], u), Math.pow(cc[1], u), Math.pow(cc[2], u)];
  };
  const d00 = patch ? patch.depthOf(wx0, wz0) : 0;
  const d10 = patch ? patch.depthOf(wx0 + 1, wz0) : 0;
  const d11 = patch ? patch.depthOf(wx0 + 1, wz0 + 1) : 0;
  const d01 = patch ? patch.depthOf(wx0, wz0 + 1) : 0;
  const h00 = topYView(table, src, vbx, vbz, wx0, wz0) - d00;
  const h10 = topYView(table, src, vbx, vbz, wx0 + 1, wz0) - d10;
  const h11 = topYView(table, src, vbx, vbz, wx0 + 1, wz0 + 1) - d11;
  const h01 = topYView(table, src, vbx, vbz, wx0, wz0 + 1) - d01;
  a.pos.push(x0, h00, z0, x0 + 1, h10, z0, x0 + 1, h11, z0 + 1, x0, h01, z0 + 1);
  const c00 = tint(d00), c10 = tint(d10), c11 = tint(d11), c01 = tint(d01);
  // ★ RGBA 打包：RGB=补丁色、A=补丁权重
  a.col.push(
    c00[0], c00[1], c00[2], Math.min(1, d00 / PATCH_DEPTH),
    c10[0], c10[1], c10[2], Math.min(1, d10 / PATCH_DEPTH),
    c11[0], c11[1], c11[2], Math.min(1, d11 / PATCH_DEPTH),
    c01[0], c01[1], c01[2], Math.min(1, d01 / PATCH_DEPTH),
  );
  a.uv.push(lx / N, lz / N, (lx + 1) / N, lz / N, (lx + 1) / N, (lz + 1) / N, lx / N, (lz + 1) / N);
}

/** fine 顶面 cell（81 顶点：顶点 y = topYView − depthOf） */
export function emitTopCellFine(
  a: TopAccum,
  table: FaceTable, src: BlockSource, patch: PatchOverlay | undefined,
  lx: number, lz: number, vbx: number, vbz: number, ox: number, oz: number,
  base: number,
): void {
  const wx0 = ox + lx, wz0 = oz + lz;
  const W = [1, 1, 1];
  // ★ 补丁 fine cell：逐顶点深度场下挖 + 补丁色（细分不变 → 无 T 结）
  const pcell = patch && patch.isPatched(lx, lz);
  const cc = pcell ? patch!.color : W;
  // fine：0.25m 网格，顶点 y = topYView − depthOf（法线由片元导数重建，不再逐顶点算）
  const FS = getFineS();
  const G = FS + 1;
  const profile = fineTopProfile(table,src,lx,lz);
  for (let gy = 0; gy < G; gy++) {
    for (let gx = 0; gx < G; gx++) {
      const wx = wx0 + gx / FS;
      const wz = wz0 + gy / FS;
      const dV = patch ? patch.depthOf(wx, wz) : 0;
      const y = sampleFineTop(profile,gx / FS,gy / FS) - dV;
      const lxx = wx - ox - HALF;
      const lzz = wz - oz - HALF;
      a.pos.push(lxx, y, lzz);
      a.uv.push((wx - ox) / N, (wz - oz) / N);
      const u = Math.min(dV / PATCH_DEPTH, PATCH_COLOR_MAX_LAYERS);
      a.col.push(Math.pow(cc[0], u), Math.pow(cc[1], u), Math.pow(cc[2], u), Math.min(1, dV / PATCH_DEPTH));
    }
  }
}

export const TOP_COARSE_TRI = 2;       // coarse cell 三角形数


/** 顶面 cell 索引（coarse 6 / fine 384；相对 base；供 full 构建累加） */
export function pushTopIndices(idx: number[], base: number, fine: boolean): void {
  if (!fine) {
    idx.push(base, base + 3, base + 1, base + 3, base + 2, base + 1);
    return;
  }
  const FS = getFineS();
  const G = FS + 1;
  for (let jz = 0; jz < FS; jz++) {
    for (let jx = 0; jx < FS; jx++) {
      const v00 = base + jz * G + jx;
      const v10 = v00 + 1;
      const v01 = v00 + G;
      const v11 = v01 + 1;
      idx.push(v00, v01, v10, v01, v11, v10);
    }
  }
}

/** 顶面 cell 索引写入目标索引缓冲（incremental 装配用；Uint16/Uint32 皆可） */
export function writeTopIndices(
  dst: Uint16Array | Uint32Array, off: number, base: number, fine: boolean,
): void {
  if (!fine) {
    dst[off] = base; dst[off + 1] = base + 3; dst[off + 2] = base + 1;
    dst[off + 3] = base + 3; dst[off + 4] = base + 2; dst[off + 5] = base + 1;
    return;
  }
  const FS = getFineS();
  const G = FS + 1;
  let p = off;
  for (let jz = 0; jz < FS; jz++) {
    for (let jx = 0; jx < FS; jx++) {
      const v00 = base + jz * G + jx;
      dst[p] = v00; dst[p + 1] = v00 + G; dst[p + 2] = v00 + 1;
      dst[p + 3] = v00 + G; dst[p + 4] = v00 + G + 1; dst[p + 5] = v00 + 1;
      p += 6;
    }
  }
}

export function buildTopGeometry(
  table: FaceTable,
  src: BlockSource,
  patch?: PatchOverlay,
): FaceGeometry {
  const a: TopAccum = { pos: [], uv: [], col: [] };
  const idx: number[] = [];
  const ox = table.cx * N, oz = table.cz * N;
  let vi = 0;

  // ① fine 标记（bevel 带 + weld 坡脚/角脊 cell + 补丁 cell；已外扩/并入防 T 结细缝）
  const fineE = topFineCellsFor(table, src, patch);

  for (let lz = 0; lz < N; lz++) {
    for (let lx = 0; lx < N; lx++) {
      const vbx = table.cx * BPS + Math.floor(lx / 4);
      const vbz = table.cz * BPS + Math.floor(lz / 4);
      if (!fineE[lz * N + lx]) {
        emitTopCellCoarse(a, table, src, patch, lx, lz, vbx, vbz, ox, oz);
        pushTopIndices(idx, vi, false);
        vi += 4;
      } else {
        emitTopCellFine(a, table, src, patch, lx, lz, vbx, vbz, ox, oz, vi);
        pushTopIndices(idx, vi, true);
        vi += (getFineS() + 1) * (getFineS() + 1);
      }
    }
  }
  return {
    vertices: new Float32Array(a.pos),
    uvs: packU16(a.uv),
    colors: packU8(a.col),
    indices: packIndices(idx, vi),
    topTriCount: idx.length / 3,
  };
}

// ------------------------------------------------------------
// 侧壁（每边恒壁：顶沿采样贴顶面，深度 = 表 calc+保底）
// ------------------------------------------------------------

/** 侧壁构建缓冲（number[] 累加；full 与 incremental 共用）
 *  col 每顶点 4 个值 = RGBA（RGB 补丁色乘数 + A 补丁权重） */
export interface WallAccum {
  pos: number[]; uv: number[]; col: number[];
}

// ------------------------------------------------------------
// ★ 侧壁 4m 边发射函数（full 与 incremental 共用：给定块/向整条边发射
//   顶沿贴顶网格节点列 + 低侧基底；输出只取决于输入 → 两路字节一致）
// ------------------------------------------------------------

export function emitWallSide(
  a: WallAccum,
  table: FaceTable, src: BlockSource, patch: PatchOverlay | undefined, fineE: Uint8Array,
  lbx: number, lbz: number, dir: number, base: number, idx: number[],
): number {
  const ox = table.cx * N, oz = table.cz * N;
  const cell = table.cells[lbz * BPS + lbx];
  const bx = table.cx * BPS + lbx;
  const bz = table.cz * BPS + lbz;
  // 该块局部 tile 中心 uv（默认侧壁材质 = 本块 tile）
  const uU = (lbx + 0.5) / 15;
  const uV = (lbz + 0.5) / 15;
  const nbx = bx + DIRS[dir].dx;
  const nbz = bz + DIRS[dir].dz;
  // ★ 沿边节点列：按本块侧 4 个 1m cell 的 fine 标记定 0.25m/1m 步长。
  //   顶网格边界折线在 fine cell 上是 0.25m 折线、coarse cell 上是
  //   1m 直线 —— 壁顶沿取同一节点列 → 每段与顶网格边界段同端点，
  //   weld 坡脚/弧带处不再各自近似（否则壁顶低于网格边 = 开口）。
  const rowCells = dirEdgeCells(dir, lbx, lbz, fineE);
  const nodes: number[] = [];
  for (let span = 0; span < 4; span++) {
    const FS = getFineS();
    const sub = rowCells[span] ? FS : 1;
    for (let k = 0; k < sub; k++) nodes.push(span + k / sub);
  }
  nodes.push(4);
  const x0 = bx * 4, z0 = bz * 4;
  let ax: number, az: number, bx2: number, bz2: number;
  if (dir === 0) { ax = x0 + 4; az = z0; bx2 = x0 + 4; bz2 = z0 + 4; }
  else if (dir === 1) { ax = x0; az = z0; bx2 = x0; bz2 = z0 + 4; }
  else if (dir === 2) { ax = x0; az = z0 + 4; bx2 = x0 + 4; bz2 = z0 + 4; }
  else { ax = x0; az = z0; bx2 = x0 + 4; bz2 = z0; }
  // ★ 补丁感知：本边每段(span)两侧 coarse cell 的状态（§14.10）。
  //   坑缘壁顶沿 = 原地面（边界线 depth 0，与坡面起点同高 → 坑底落地不悬空）；
  //   两侧都补丁 → 坑内隔断壁整段剔除（坑是一个连贯凹陷，无内部隔墙）；
  //   某一侧补丁 → 该壁换补丁色（坑的侧壁材质 = 补丁）。
  const P = patch;
  const spanCellsOf = (j: number): { own: { lx: number; lz: number }; nb: { lx: number; lz: number } } => {
    let own: { lx: number; lz: number }, nb: { lx: number; lz: number };
    if (dir === 0) { own = { lx: lbx * 4 + 3, lz: lbz * 4 + j }; nb = { lx: lbx * 4 + 4, lz: lbz * 4 + j }; }
    else if (dir === 1) { own = { lx: lbx * 4, lz: lbz * 4 + j }; nb = { lx: lbx * 4 - 1, lz: lbz * 4 + j }; }
    else if (dir === 2) { own = { lx: lbx * 4 + j, lz: lbz * 4 + 3 }; nb = { lx: lbx * 4 + j, lz: lbz * 4 + 4 }; }
    else { own = { lx: lbx * 4 + j, lz: lbz * 4 }; nb = { lx: lbx * 4 + j, lz: lbz * 4 - 1 }; }
    return { own, nb };
  };
  const patchedOwn = (s: number): boolean => {
    if (!P) return false;
    const { own } = spanCellsOf(Math.min(3, Math.floor(s)));
    return own.lx >= 0 && own.lz >= 0 && own.lx < N && own.lz < N && P.isPatched(own.lx, own.lz);
  };
  const patchedNb = (s: number): boolean => {
    if (!P) return false;
    const { nb } = spanCellsOf(Math.min(3, Math.floor(s)));
    // ★ 跨 chunk（2026-09-10）：邻 cell 局部坐标直接平移成世界下标（chunk 无缝平铺），
    //   经跨 chunk 补丁查询 → 两侧都补丁时坑内隔断壁跨 seam 也被剔除（连续凹陷）。
    const wcx = table.cx * N + nb.lx, wcz = table.cz * N + nb.lz;
    if (P.isPatchedAtWorld) return P.isPatchedAtWorld(wcx, wcz);
    // 兼容无跨 chunk 能力的 overlay：出界视为未补丁（另一 chunk 自带状态）
    return nb.lx < 0 || nb.lz < 0 || nb.lx >= N || nb.lz >= N ? false : P.isPatched(nb.lx, nb.lz);
  };
  // 低侧基底（旧裙墙语义 lowBase = min(邻视觉顶, 两侧 hBase)）
  const nbH0 = src.blockAt(nbx, nbz)?.h ?? 0;
  const nbBase0 = src.blockAt(nbx, nbz)?.hBase ?? nbH0;
  const m = nodes.length;
  const topV = new Array<number>(m);
  const lowV = new Array<number>(m);
  const lxV = new Array<number>(m);
  const lzV = new Array<number>(m);
  // ★ 壁线深度比（depthOf/PATCH_DEPTH，封顶 MAX_LAYERS）：补丁墙顶沿的
  //   材质染色指数与装饰权重取值（2026-09-05 用户：侧壁材质渲染要过渡）——
  //   坑缘线=0（与坑外原地面同白无缝）、坑内台阶线=邻顶面同值（交界无缝）；
  //   底沿恒满染。GPU 逐像素插值 → 墙面焦土染色/碎屑噪点沿高度渐入。
  const wallU = new Array<number>(m);
  for (let i = 0; i < m; i++) {
    const s = nodes[i];
    const gx = ax + (bx2 - ax) * (s / 4);
    const gz = az + (bz2 - az) * (s / 4);
    // 墙顶沿采样：视角 = 本墙所属块（bx,bz）——weld 边在坡顶棱 crest；
    //   ★ 顶 = 原顶面 − 深度场（世界函数：坑缘壁线处=0 → 顶沿=原地面不悬空；
    //   坑内保留的台阶壁两侧同减 → 台阶差保持，轮廓完整不空洞）
    const top = topYView(table, src, bx, bz, gx, gz)
      - (P ? P.depthOf(gx, gz) : 0);
    // 邻视角（节点 + 下一节点 min，供本段底沿用）
    const nx2 = i < m - 1 ? nodes[i + 1] : s;
    const ngx2 = ax + (bx2 - ax) * (nx2 / 4), ngz2 = az + (bz2 - az) * (nx2 / 4);
    // ★ 底沿参照 = 深度场修正后的最终面：邻侧若是补丁坑内，原面已被压低 depth，
    //   若仍用原面定底，"埋入地下防破面"的预防性保底长度（WALL_EPS+WALL_MIN_DEPTH）
    //   会相对新坑底被吃掉 → 坑底接缝可能露线/渗光（2026-09-05 用户：补丁侧壁
    //   也要留预防性侧壁长度）。两节点同减 depthOf（世界函数；坑外=0 不变）。
    const nbTop = Math.min(
      surfaceHeightCore(src, nbx, nbz, gx, gz) - (P ? P.depthOf(gx, gz) : 0),
      surfaceHeightCore(src, nbx, nbz, ngx2, ngz2) - (P ? P.depthOf(ngx2, ngz2) : 0),
    );
    topV[i] = top;
    lowV[i] = Math.min(nbTop, cell.hBase, nbBase0);
    lxV[i] = gx - ox - HALF;
    lzV[i] = gz - oz - HALF;
    wallU[i] = P ? Math.min(P.depthOf(gx, gz) / PATCH_DEPTH, PATCH_COLOR_MAX_LAYERS) : 0;
  }
  // Do not drop a wall span just because its analytical endpoints are
  // flush. Near/far LOD edges (or a neighbouring chunk being rebuilt)
  // can have different piecewise-linear profiles between these points.
  // The existing buried skirt closes that opening and keeps the physical
  // partition's stable per-side quad layout intact. No extra mesh/pass.
  let vi = base;
  for (let i = 0; i < m - 1; i++) {
    const sa = nodes[i];
    // ★ 底 = 低侧基底 − EPS − 保底（埋入地下防破面）；
    //   weld 边全高：顶在坡顶棱 crest，底到低侧基底 → 坡面侧壁完整贴坡
    const botA = Math.min(topV[i], lowV[i]) - WALL_EPS - WALL_MIN_DEPTH;
    const botB = Math.min(topV[i + 1], lowV[i + 1]) - WALL_EPS - WALL_MIN_DEPTH;
    a.pos.push(lxV[i], topV[i], lzV[i], lxV[i + 1], topV[i + 1], lzV[i + 1],
      lxV[i + 1], botB, lzV[i + 1], lxV[i], botA, lzV[i]);
    const ownP2 = patchedOwn(sa);
    const nbP2 = patchedNb(sa);
    const pc = P && (ownP2 || nbP2) ? P.color : null;
    for (let c = 0; c < 4; c++) a.uv.push(uU, uV);
    if (pc) {
      // ★ 补丁墙材质/装饰权重沿高度渐变（2026-09-05 用户：坑底已有过渡，
      //   侧壁没有——墙面原为恒定满染，与坑外原地面交界处硬跳）。顶沿取
      //   壁线深度比（wallU：坑缘线=0 同白、台阶线=邻面同值 → 无缝），
      //   底沿满染（埋地不可见）。顶点序 = 0顶A / 1顶B / 2底B / 3底A。
      const uA = wallU[i], uB = wallU[i + 1];
      a.col.push(
        Math.pow(pc[0], uA), Math.pow(pc[1], uA), Math.pow(pc[2], uA), Math.min(1, uA),
        Math.pow(pc[0], uB), Math.pow(pc[1], uB), Math.pow(pc[2], uB), Math.min(1, uB),
        pc[0], pc[1], pc[2], 1,
        pc[0], pc[1], pc[2], 1,
      );
    } else {
      // 中性白：顶点色=材质替换开关（不染色不装饰）；A=0 无补丁装饰
      a.col.push(
        1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0,
      );
    }
    // ★ 绕序朝外（正面可见）：dir1/-x 与 dir2/+z 的墙法线因采样方向
    //   朝内，翻转索引；dir0/dir3 保持（2026-09-04 修正）
    if (dir === 1 || dir === 2) {
      idx.push(vi, vi + 3, vi + 2, vi, vi + 2, vi + 1);
    } else {
      idx.push(vi, vi + 2, vi + 3, vi, vi + 1, vi + 2);
    }
    vi += 4;
  }
  return vi - base;
}

/** 粗块档 cell 边长（m）——远景 LOD 专用（一个 FaceTable 视角块 = 4m） */
export const COARSE_CELL = 4;

/**
 * ★ 粗块档几何（4m cell）：远景 LOD 专用，2026-12-12。
 *
 * 语义：粗块是 200m 外、**纯色无贴图**的兜底 LOD —— 1m 网格纯属浪费：一块 60m
 * chunk 有 2.88 万顶点，而 240m 处一个 1m cell 只占约 4 像素。这里直接按 4m
 * 视角块出图：顶面 15×15 张 quad、侧壁每条 4m 边恒一张 quad（1m 档是 4 张）
 * ⇒ 每块 ~4.5k 顶点，比 1m 档少 16 倍（全环省 ~90MB 显存）。
 *
 * 不含：bevel 弧带细分 / weld 坡脚细分 / 补丁 / uv（粗块无贴图）/ 物理。
 * 侧壁恒发（与 1m 档「每边恒壁」同语义）：等高处壁埋在土里不可见，但保证
 * 高度台阶处不会漏空。
 */
export function buildCoarseGeometry(
  table: FaceTable, src: BlockSource, cell: number = COARSE_CELL,
): { top: FaceGeometry; wall: FaceGeometry } {
  const tp: TopAccum = { pos: [], uv: [], col: [] };
  const wp: WallAccum = { pos: [], uv: [], col: [] };
  const ti: number[] = [];
  const wi: number[] = [];
  const ox = table.cx * N, oz = table.cz * N;
  const L = cell;
  const n = N / L;   // 每边 cell 数（4m → 15 / 2m → 30 / 1m → 60）
  // 视角块（4m 粒度）由世界坐标反推：cell 细化时同一视角块内会有多个 cell
  const viewB = (wx: number): number => Math.floor(wx / 4);
  let tv = 0, wv = 0;

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x0 = ox + i * L, z0 = oz + j * L;
      const bx = viewB(x0), bz = viewB(z0);
      const lx = x0 - ox - HALF, lz = z0 - oz - HALF;
      // 顶面：4 角各采样一次（视角 = 本块，与 1m 档同规则）
      tp.pos.push(
        lx, topYView(table, src, bx, bz, x0, z0), lz,
        lx + L, topYView(table, src, bx, bz, x0 + L, z0), lz,
        lx + L, topYView(table, src, bx, bz, x0 + L, z0 + L), lz + L,
        lx, topYView(table, src, bx, bz, x0, z0 + L), lz + L,
      );
      for (let k = 0; k < 4; k++) tp.col.push(1, 1, 1, 0);
      ti.push(tv, tv + 3, tv + 1, tv + 1, tv + 3, tv + 2);
      tv += 4;

      // 侧壁：每 4m 边一张 quad；底沿 = min(自己, 邻居) − 保底深度
      for (let dir = 0; dir < 4; dir++) {
        let ax: number, az: number, ex: number, ez: number;
        if (dir === 0) { ax = x0 + L; az = z0; ex = x0 + L; ez = z0 + L; }
        else if (dir === 1) { ax = x0; az = z0; ex = x0; ez = z0 + L; }
        else if (dir === 2) { ax = x0; az = z0 + L; ex = x0 + L; ez = z0 + L; }
        else { ax = x0; az = z0; ex = x0 + L; ez = z0; }
        const tA = topYView(table, src, bx, bz, ax, az);
        const tB = topYView(table, src, bx, bz, ex, ez);
        const nbx = viewB(x0 + DIRS[dir].dx * L), nbz = viewB(z0 + DIRS[dir].dz * L);
        const bA = Math.min(tA, surfaceHeightCore(src, nbx, nbz, ax, az)) - WALL_EPS - WALL_MIN_DEPTH;
        const bB = Math.min(tB, surfaceHeightCore(src, nbx, nbz, ex, ez)) - WALL_EPS - WALL_MIN_DEPTH;
        // 顶点序与 1m 档一致：0顶A / 1顶B / 2底B / 3底A
        wp.pos.push(
          ax - ox - HALF, tA, az - oz - HALF,
          ex - ox - HALF, tB, ez - oz - HALF,
          ex - ox - HALF, bB, ez - oz - HALF,
          ax - ox - HALF, bA, az - oz - HALF,
        );
        for (let k = 0; k < 4; k++) wp.col.push(1, 1, 1, 0);
        // 绕序朝外：dir1/-x 与 dir2/+z 翻转（与 emitWallSide 同规则）
        if (dir === 1 || dir === 2) wi.push(wv, wv + 3, wv + 2, wv, wv + 2, wv + 1);
        else wi.push(wv, wv + 2, wv + 3, wv, wv + 1, wv + 2);
        wv += 4;
      }
    }
  }
  return {
    top: {
      vertices: new Float32Array(tp.pos),
      uvs: new Uint16Array(0),   // ★ 粗块无贴图 → 不产 uv（buildCoarseMesh 不设此属性）
      colors: packU8(tp.col),
      indices: packIndices(ti, tv),
      topTriCount: ti.length / 3,
    },
    wall: {
      vertices: new Float32Array(wp.pos),
      uvs: new Uint16Array(0),
      colors: packU8(wp.col),
      indices: packIndices(wi, wv),
      topTriCount: 0,
    },
  };
}

export function buildWallGeometry(
  table: FaceTable,
  src: BlockSource,
  patch?: PatchOverlay,
): FaceGeometry {
  const a: WallAccum = { pos: [], uv: [], col: [] };
  const idx: number[] = [];
  const fineE = topFineCellsFor(table, src, patch);
  let vi = 0;

  for (let lbz = 0; lbz < BPS; lbz++) {
    for (let lbx = 0; lbx < BPS; lbx++) {
      for (let dir = 0; dir < 4; dir++) {
        vi += emitWallSide(a, table, src, patch, fineE, lbx, lbz, dir, vi, idx);
      }
    }
  }
  return {
    vertices: new Float32Array(a.pos),
    uvs: packU16(a.uv),
    colors: packU8(a.col),
    indices: packIndices(idx, vi),
    topTriCount: 0,
  };
}

// ------------------------------------------------------------
// ★ 补丁圆覆盖判定（§14.10 剔除+打补丁；纯函数，可测）
// ------------------------------------------------------------

/**
 * 水平圆覆盖的 coarse cell 标记（AABB 中心最近点法判交）。
 * 返回每个 1m cell 的 chunk 坐标 (cx,cz) 与块内下标 (lx,lz)；
 * 越界 cell（块的整数除法边界之外）自动丢弃。
 */
export function circleCells(
  px: number,
  pz: number,
  r: number,
  chunkSize: number,
): { cx: number; cz: number; lx: number; lz: number }[] {
  const out: { cx: number; cz: number; lx: number; lz: number }[] = [];
  const l0x = Math.floor(px - r), l1x = Math.floor(px + r);
  const l0z = Math.floor(pz - r), l1z = Math.floor(pz + r);
  for (let wx = l0x; wx <= l1x; wx++) {
    for (let wz = l0z; wz <= l1z; wz++) {
      // cell AABB [wx,wx+1]×[wz,wz+1] 与水平圆（中心最近点法）
      const cox = Math.max(wx, Math.min(px, wx + 1));
      const coz = Math.max(wz, Math.min(pz, wz + 1));
      if ((cox - px) * (cox - px) + (coz - pz) * (coz - pz) > r * r) continue;
      const ccx = Math.floor(wx / chunkSize);
      const cra = Math.floor(wz / chunkSize);
      const lx = wx - ccx * chunkSize;
      const lz = wz - cra * chunkSize;
      if (lx < 0 || lx >= chunkSize || lz < 0 || lz >= chunkSize) continue;
      out.push({ cx: ccx, cz: cra, lx, lz });
    }
  }
  return out;
}
