import { MOBILE_RUNTIME, TERRAIN_RAW_POSITIONS, MOBILE_CPU_BUDGET } from '../../platform/RuntimeBudget';
// ============================================================
// ChunkManager —— 地图流式构建管理器
// ============================================================
// 职责（自 WorldMode 抽出）：
//   - 以玩家为中心的 chunk 流式扩张（RasterMap 数据环 → 视觉网格 + 地面刚体）
//   - 构建预算队列（每帧限时消化，跨区爆发不同帧全建，消卡顿）
//   - 异步烘焙管线（重计算在 Worker；换代作废 + 看门狗自愈空洞）
//   - 双风格：标准（异步烘焙）/ Boss4D 四维空间（同步直建）；风格热切换
//   - ★ 虚空地块（四维空间专属）：isBoss4DVoidChunk 命中的 chunk 只建
//     物理不建视觉——历史"有碰撞无纹理"bug 的主题化转正
//   - dispose：队列/在途/视觉/刚体/烘焙缓存一次清空
//
// 分层：services 不依赖 entity 层——地面刚体经 ChunkGroundHost 接口注入，
//       模式层用 EntityManager 适配（"services 可独立测试"约定）。
// ============================================================

import * as THREE from 'three';
import { CHUNK_SIZE, BLOCKS_PER_SIDE, BLOCK_SIZE } from './ChunkGenerator';
import travelConfig from '../../config/travel.json';
import { RasterMap, chunkKeyOf } from './RasterMap';
import type { TerrainDigArea } from './TerrainDigArea';

/** ★ 水面细网格档的判定半径（m）：body 中心距玩家在此范围内 ⇒ 1m 网格；否则粗（每块一张 quad） */
const WATER_FINE_DIST = MOBILE_RUNTIME ? 75 : 120;
/** ★ 细档 body 的块数上限（2026-11-15）：大水体按 1m 网格整体重建可达 100ms+，
 *  是「视野卡住」的主要尖峰源。超过此块数一律走粗档（每块一张 quad），
 *  细节交给水面的逐像素法线——视觉几乎无差。 */
const WATER_FINE_MAX_BLOCKS = MOBILE_RUNTIME ? 12 : 24;
/** ★ 超大水体上限（超过则永远粗档）：静止补精细也要控制单次成本 */
const WATER_FINE_HUGE_BLOCKS = MOBILE_RUNTIME ? 36 : 72;
/** ★ 静止多久才允许给「大水体」补精细档（秒） */
const WATER_FINE_IDLE_SEC = 1.5;
import {
  bakeChunkMaps, assembleChunkMaps,
  getCachedChunkMaps, cacheChunkMaps, trimBakeCache,
  type ChunkMaps,
} from './ChunkAppearance';
import { terrainBaker, type BakeResult } from './TerrainBaker';
import { terrainPatch } from './TerrainPatch';
import { ChunkPhysicsTier } from './ChunkPhysicsTier';
import { waterSolve } from './WaterSolve'; // ★ 水体异步慢算（破坏/水体解耦）
import { coarsePatch } from './CoarsePatch';
import { CoarseDelivery } from './CoarseDelivery';
import { TerrainCoverage } from './TerrainCoverage';
import { makeSharedFineMesh,updateSharedFineMesh,equalFineMembership,type SharedFineMesh } from './SharedFineMesh';
import { collectPrewarmed, COARSE_CHUNK_FLAG } from './CoarsePrewarm';
import { TerrainMaterial, MATERIAL_SLOTS, materialFnIndex, clearWallMaterialRegistry, type TileRenderConfig } from './TerrainMaterial';
import { tileById } from './Tiles';
import { groupByKey, applyGroupTintHsl, type GroupPalette } from './TileGroups';
import { resolveTileLook } from './TileMaterials';
import { srgbHslToOklch, srgbHslJitterAmp } from './colorLab';
import { circleCells, PATCH_LEVEL_WIDTH, POS_Y_OFF, POS_Y_SPAN, COARSE_CELL, quantizePositions, type FaceGeometry, type SharedFineGeometry } from './FaceBuild';
import { computeTableGeometry, type PatchGeomResult, type PatchGroundCell, type GeomBounds } from './PatchCompute';
import type { WaterSurfaceRaw } from './WaterSurface';
import { worldBlockKey, PLANE_Y_EPS } from './WaterSurface';
import { stageCrater, syncCoarseDepth } from './TerrainCrater';
import { createWaterMesh, sharedWaterMaterial } from './WaterMaterial';
import { WaterStore } from './water/WaterStore';
import { buildBodyWater } from './water/bodyWater';
import { WallMaterial } from './TerrainMaterial';
import {
  disposePropRenderers, PROP_LOD_FADE_FAR,
  unregisterPlantGustChunk, resetPlantGust,
  attachPlantBatchRoot, setPlantChunkVisible,
} from './decor/MapEntityDecorBase';
import { FINE_S_NEAR, FINE_S_FAR } from './FaceBuild';
import { PHYS_GRID } from './IncrementalGeometry';
import {
  buildBoss4DChunk, buildBoss4DChunkPhysics, isBoss4DVoidChunk,
} from './Boss4DArena';
import { planChunkDecals, type PlannedDecal } from './decor/TileDecalBase';
import {
  planChunkProps, buildPropLayer, computePropVolumes, mapDecorByKey,
  CRYSTAL_YIELD_MIN, CRYSTAL_YIELD_MAX,
  crystalBreakPiece, crystalMaterial, crystalGeometryFor, crystalRemovedCount, forEachCrystalWorldTip,
  type ChunkGroundHost, type PlannedProp,
} from './decor/MapEntityDecorBase';
// ★ 采集物植被（side-effect 注册：草丛/花丛/浆果丛/小树）
import { isCollectibleKey } from './decor/CollectibleProps';
import { caveUndersideY, buildCaveCaps, disposeCaveCapShared } from './decor/CaveCap';
import { disposeTileLabelCache } from './debug/TileLabels';
import { buildPlatformAprons, type ApronPhysics } from './decor/PlatformApron';
import { buildCementPlinths, disposeCementPlinthShared, type CementPlinthPhysics } from './decor/CementPlinth';

/**
 * ★ 粗块两档（2026-12-12 用户定调「航行期粗块高一档，落地后最低档」）：
 *   · 落地/探索：4m cell —— 远景 LOD，画面由细块主导，粗块越省越好；
 *   · 航行：2m cell —— 此时整片世界**没有细块**，粗块就是玩家脚下的地面，
 *     4m 的近距轮廓太方；2m 顶点数 ×4（单块 4.5k → 18k），仅航行期付出。
 */
const COARSE_CELL_LAND = COARSE_CELL;   // 4m
// Keep flight surface sampling identical across devices; mobile limits coverage and scheduling, not height fidelity.
const COARSE_CELL_FLIGHT = 2;           // 2m

/** 命中解析：装饰实体探测半径（m）——耗尽原石晶体碰撞半径 ~1.15×scale */
const PROP_PROBE_R = 3.0;

/** ★ 晶体开采碎块（真实掉块）：共享几何/材质，只做位移+自转动画 */
interface CrystalShardFx {
  mesh: THREE.Mesh;
  vx: number; vy: number; vz: number;
  rx: number; ry: number; rz: number;
  life: number;
  /** 已落地（停在原地一小会儿再消失，避免"一碰地就蒸发"） */
  landed?: boolean;
}

/**
 * ★ chunk 管线分项耗时袋（累计 ms / 计数；?perf=1 由 main.ts 暴露为 `window.__ppDig`）。
 *  用途：把「挖坑卡 / 停靠卡 / 进世界卡」拆到具体环节——同步落库 / 跨块联动 /
 *  掩码+拷贝投递 / Worker 往返 / 装配 / 分区 collider 原位换 / 装饰重贴地 /
 *  planDecor / bootstrap——纯数字累加，零分配零开销，常驻开启。
 */
export const digPerf = {
  /** 命中次数（playBulletImpact 进入次数） */
  hits: 0,
  /** 同帧所有普通地形接触共用批次，分账便于实际测量合并率。 */
  impactBatches: 0, impactChunks: 0, impactCells: 0, impactBatchMs: 0,
  /** 同步落库 + 包络差分（digCells） */
  digCells: 0,
  /** 跨块破坏联动登记（markNeighborsForDug） */
  neighbors: 0,
  /** 跨块联动入队的邻块数（用于观察是否被爆炸式放大） */
  neighborEnq: 0,
  /** 邻块入队时装饰被判为 full 的次数 vs 降级为局部 */
  decorFull: 0,
  decorLocal: 0,
  /** 主线程掩码预计算 + 3×3 邻域拷贝投递（terrainPatch.compute 同步段） */
  dispatch: 0,
  /** Worker 往返等待（异步，不计入帧内成本；用于判断 Worker 是否成瓶颈） */
  workerWait: 0,
  /** 破坏重建发起次数（flushPatchRebuilds 实投递） */
  rebuilds: 0,
  /** ★ 档位重建次数（requestDetailRebuild：细化档 NEAR↔FAR 切换 → **整块几何全变**）。
   *  2026-11-15「整个 chunk 都闪」取证：若这个数在持续增长，闪烁就是换档造成的，
   *  与挖坑/层数无关（挖坑只会改坑附近，不会让整块一起变）。 */
  detail: 0,
  /** 重建装配（rebuildTerrainOnly：视觉原地写 + 入物理队列） */
  assemble: 0,
  /** 分区 trimesh collider 原位换（GROUND_CELL 排空） */
  ground: 0,
  groundCount: 0,
  /** 装饰重贴地排空（full 段 / props 段 分别计时） */
  decorDrainFull: 0,
  decorDrainProps: 0,
  /** 整块重贴地四段拆分：计划 / 建层 / 碰撞体 / 围裙台座刚体 */
  decorPlan: 0,
  decorBuild: 0,
  decorColliders: 0,
  decorStruct: 0,
  /** 出生/停靠强制构建（bootstrap 直建那一块；其余走预算化队列） */
  bootstrap: 0,
  bootstrapN: 0,
  /** 主线程装饰计划 planDecor 累计（planChunkProps + computePropVolumes；每块一算） */
  planDecor: 0,
  planCount: 0,
  /** ★ 帧内分段（2026-11-14「区块 24ms」取证）：update 各子段累计 ms */
  upPatch: 0,
  upSync: 0,
  upPrefetch: 0,
  upDrain: 0,
  upCoarse: 0,
  upLod: 0,
  upSweep: 0,
  /** ★ 破坏/水体解耦（2026-09-16）：本次重建【跳过水面】次数（坑洞涉及区无水） */
  waterSkip: 0,
  /** ★ 水面转异步慢算次数（坑洞涉及区有水，但先出坑洞） */
  waterDefer: 0,
  /** ★ 异步水面落地次数（WaterSolve 回结果并换上水网格；失败/丢弃不计） */
  waterApplied: 0,
  /** 装配子项①：buildTerrainMeshes（BufferGeometry/材质/网格创建） */
  terrainMesh: 0,
  /** 装配子项②：createChunkGround（同步建分区 trimesh collider） */
  chunkGround: 0,
  /** 重置（脚本按段采样用） */
  reset(): void {
    this.hits = 0; this.digCells = 0; this.neighbors = 0; this.neighborEnq = 0;
    this.impactBatches = 0; this.impactChunks = 0; this.impactCells = 0; this.impactBatchMs = 0;
    this.decorFull = 0; this.decorLocal = 0; this.dispatch = 0; this.assemble = 0;
    this.workerWait = 0; this.rebuilds = 0;
    this.ground = 0; this.groundCount = 0; this.decorDrainFull = 0; this.decorDrainProps = 0;
    this.bootstrap = 0; this.bootstrapN = 0; this.planDecor = 0; this.planCount = 0;
    this.terrainMesh = 0; this.chunkGround = 0;
    this.waterSkip = 0; this.waterDefer = 0; this.waterApplied = 0;
    this.decorPlan = 0; this.decorBuild = 0; this.decorColliders = 0; this.decorStruct = 0;
  },
};

/**
 * ★ chunk 管线**每帧覆写**分段耗时（ms；HUD 直读，不做累计 ⇒ 反映最近一帧的真实分布）。
 *  与 digPerf 的区别：digPerf 是累计值（适合脚本采样），这里每帧重置（适合看 HUD 瞬时值）。
 *  取证目标：「区块 14.4ms」到底落在哪一段（2026-11-14）。
 */
export const chunkUpPerf = {
  /** 帧首杂项：热点标记 + 基座预热 + 前向键 + 构建优先级 + 烘焙 LRU */
  head: 0,
  /** 帧首里的水面巡检（checkWaterTiers：0.25s 一拍，含分区重算 + 全 body 档位判定） */
  waterTier: 0,
  /** 帧首里的水面几何分帧重建（drainWaterRebuildQueue：含排序） */
  waterRebuild: 0,
  /** 地形修改（坑洞）重建排空 */
  patch: 0,
  /** 数据环同步 + 构建环入队（raster.updateChunks + enqueue + processQueue） */
  sync: 0,
  /** 预烘焙投递 */
  prefetch: 0,
  /** 装配队列排空（drainAssembleQueue：烘焙结果换装） */
  drain: 0,
  /** 物理分区 collider 原位换 */
  ground: 0,
  /** 装饰补挂（planDecor + buildDecorLayer + 碰撞体 + 围裙台座） */
  decor: 0,
  /** 远景粗块（syncCoarse + flushCoarseQueue：含同步 ensureData） */
  coarse: 0,
  /** 道具 LOD */
  lod: 0,
  /** 封存/解封 + 看门狗 */
  sweep: 0,
  /** 整段合计（≈ HUD「区块」减去 pre/world） */
  total: 0,
};

/** 装饰计划（预渲染前放置完成；烘焙与装配两侧消费同一份） */
export interface DecorPlan {
  decals: PlannedDecal[];
  props: PlannedProp[];
  /** 装饰物阴影体积（世界坐标，5×N Float32Array，随快照进 Worker） */
  propVolumes: Float32Array;
}

/** 水体几何共享装配（createWaterMesh，WaterMaterial 统一管理闪烁/波/LOD） */

/** ★ 运行时装饰实体索引条目（权威=实际存在于场景的装饰物；含无碰撞采集物，
 *  与 propRegistry 同步登记/销毁；index = 本 chunk 装饰计划数组下标，采集用） */
export interface DecorPropInstance {
  key: string;
  cx: number;
  cz: number;
  /** 世界坐标（x/z 为底面中心；y 为底面高度） */
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  /** ★ 本 chunk 装饰计划序号（planChunkProps 输出下标；采集标记用） */
  index: number;
}

/** ★ 命中解析结果：地形修改 / 掉落 / 表现三端共用一份权威判定 */
export interface ImpactTile {
  cx: number;
  cz: number;
  /** 世界 4m 地块坐标 */
  bx: number;
  bz: number;
  /** 地块属性表 id（最终 TileDef.id） */
  id: number;
  /** 来自表的生成长相 role */
  role: string;
  /** 地块面高（米） */
  h: number;
}
export interface ImpactProp {
  key: string;
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  /** ★ 所在 chunk 与装饰计划序号（晶体击打损耗定位用；与 propRegistry 同源） */
  cx: number;
  cz: number;
  index: number;
}
export interface ImpactReport {
  x: number;
  y: number;
  z: number;
  tile: ImpactTile;
  /** 命中地块本身是水 / 紧邻水（4 邻块） / 无水 */
  water: 'hit' | 'edge' | 'none';
  /** 命中点附近（PROP_PROBE_R 内）的装饰性实体；无 = null */
  prop: ImpactProp | null;
  /** ★ 命中浮空洞顶岩板（2026-09-14）：是 → 挖岩板（digCaveCap），不挖地形/不掉落 */
  capHit?: boolean;
}

/** 体积列表 → 平面 Float32Array（每 5 个 [x,z,y,r,h]） */
function packVolumes(v: { x: number; z: number; y: number; r: number; h: number }[]): Float32Array {
  const out = new Float32Array(v.length * 5);
  for (let i = 0; i < v.length; i++) {
    out[i * 5] = v[i].x;
    out[i * 5 + 1] = v[i].z;
    out[i * 5 + 2] = v[i].y;
    out[i * 5 + 3] = v[i].r;
    out[i * 5 + 4] = v[i].h;
  }
  return out;
}

export class ChunkManager {
  private scene: THREE.Scene;
  private raster: RasterMap;
  private host: ChunkGroundHost;

  /** ★ 所有地形破坏的中央回调（子弹/战壕/任何 digCells 都经此）：告诉上层"这挖了"
   *  上层用它把挖改格刷进 L1 战壕层。由模式接线（CommanderWiring）在 enter 时设置。 */
  onTerrainDig: (x: number, z: number, r: number) => void = () => {};
  /** 同一帧的远近编辑窗口保持离散；不把遥远的两处坑合成巨幅包围盒。 */
  onTerrainDigBatch?: (areas: readonly TerrainDigArea[]) => void;
  private pendingGroundImpacts: {x:number;z:number}[] = [];

  /** 视觉网格（key → group/mesh） */
  private meshes = new Map<number, THREE.Object3D>();
  /** ★ 虚空地块（四维空间：只建物理不建视觉；key 集合，与 bodies 对齐） */
  private voidKeys = new Set<number>();
  /** 地面刚体 id（key → entity.id） */
  private bodies = new Map<number, number>();
  /** 装饰物碰撞体 id（key → entity.id[]；随 chunk 生灭） */
  private propBodies = new Map<number, number[]>();
  /** ★ 装饰实体运行时索引（key → 实例[]；与 propBodies 同生命周期，命中解析只在真实存在物上判定） */
  private propRegistry = new Map<number, DecorPropInstance[]>();
  /** ★ 石围裙地面刚体 id（key → entity.id；trimesh，与地形同管线，随 chunk 生灭） */
  private apronBodies = new Map<number, number>();
  /** 水泥台座地面刚体 id（chunkKey → id；同墙裙 trimesh 管线） */
  private plinthBodies = new Map<number, number>();
  /** ★ 浮空洞顶岩板刚体 id（chunkKey → id；caveCap 数据 → 固定 trimesh，随 chunk 生灭） */
  private caveBodies = new Map<number, number>();
  /** ★ 浮空洞顶岩板网格（chunkKey → mesh；挖洞重建时要替换） */
  private caveMeshes = new Map<number, THREE.Mesh>();
  /** ★ 地图风格：false=标准外观 / true=四维空间（最终 Boss 战地图，Boss4DArena） */
  private boss4D = false;
  /** ★ 晶体开采碎块动画（一次性视觉；落地或寿命到即移除，几何/材质共享不释放） */
  private shards: CrystalShardFx[] = [];
  private crystalShardPool: THREE.Mesh[] = [];
  private static readonly CRYSTAL_SHARD_LIMIT=96;

  // ---- ★ 构建预算队列：跨区爆发不再同帧全部构建 ----
  private queue: { cx: number; cz: number; rebuild: boolean }[] = [];
  private queuedKeys = new Set<number>();
  /** 每帧构建时间预算（毫秒）；单帧最多消耗这么多，剩余下帧继续 */
  private static readonly BUILD_BUDGET_MS = MOBILE_RUNTIME ? 3 : 4;
  /** ★ 降落冲刺期每帧构建预算（摊开 3×3；用户定 2026-09-30；单项快照超支已 ~20ms，不再叠加） */
  private static readonly RUSH_BUDGET_MS = MOBILE_RUNTIME ? 5 : 8;
  /** ★ 档位（2026-09-10）：可见构建半径（±2 chunk = 5×5）/ 数据+预烘焙半径
   *  ★ 2026-11-14：预烘 4 → **3**（与 PARK_RADIUS 对齐）：装配闸门会丢弃
   *    距离 > PARK_RADIUS 的结果 ⇒ 烘 ±4 的纹理/几何到不了装配，纯浪费 worker。 */
  private static readonly BUILD_RADIUS = 2;
  private static readonly PREFETCH_RADIUS = MOBILE_RUNTIME ? 2 : 3;
  /**
   * ★★ Worker 侧基座几何缓存的窗口半径（chunk 数，2026-12-13 用户定 B："按挖坑窗口裁剪"）。
   *   背景：基座几何**每台 Worker 各持一份**（实测 ≈0.9MB/条，一条 = 一个 chunk 的 f8+f4 两档），
   *   实测 W缓存封顶 177MB/6 台。窗口 3 环 = 49 块 × 2 档 ≈ 98 条，而条数上限只有 48
   *   ⇒ **窗口装不下**（老坑："每跨一块就整批淘汰重算，体感 = 跨 chunk 卡"）。
   *   收成 2 环 = 25 块 × 2 档 ≈ 50 条 ≈ 装得下 ⇒ 内存降、且不再整批淘汰重算。
   *   ★ 代价：窗口外的块回程要重算基座（比"整批淘汰"温和，因为窗口是跟着玩家走的）。
   */
  private static readonly WORKER_CACHE_RADIUS = 2;
  /** ★ 烘焙在途上限（构建请求）：防跨区/接缝批量时把多个烘焙任务同时塞进 worker
   *  ★ 2026-09-11：2 → 1（用户定调"减少同时计算 chunk 的数量"）——同一时刻只算一块 */
  private static readonly BUILD_INFLIGHT_MAX = 1;
  /** ★ 降落冲刺（WorldMode 进近）：窗口内放开**首建节流 + 在途闸门**（让细化立刻
   *  开工）；装配预算不放开（3/帧无冷却会造成帧时间尖刺 → 镜头抖动，用户反馈）。 */
  private static readonly RUSH_SECONDS = 30;
  private static readonly BUILD_INFLIGHT_MAX_RUSH = MOBILE_RUNTIME ? 2 : 4;
  private rushUntil = 0;
  /** ★ 降落进近的"当前方向"（舰船机头；优先块计算用） */
  private rushDirX = 0;
  private rushDirZ = 0;
  /** ★ 预烘焙投递间隔（ms）：空闲时每拍投"前方条带"chunk（★ 2026-09-11：每拍 1 个，
   *  x/y 轴交替，减少同时计算量） */
  private static readonly PREFETCH_INTERVAL_MS = MOBILE_RUNTIME ? MOBILE_CPU_BUDGET.backgroundPrefetchMs : 220;
  /** 每拍预烘焙个数（★ 2026-09-11：2 → 1，轴间交替） */
  private static readonly PREFETCH_PER_TICK = 1;
  /** 预烘焙轴交替开关（每拍翻转，保证 x/y 前方都被覆盖） */
  private prefetchLaneAlt = false;
  /** 预烘焙节拍累加器 */
  private prefetchAccum = 0;
  /** 预烘焙方向（位移差分；本拍位移 ≥0.5m 才更新，否则沿用上次朝向） */
  private prefetchDirX = 1;
  private prefetchDirZ = 1;
  private prefetchMoveX = 0;
  private prefetchMoveZ = 0;
  private prefetchLastPx = NaN;
  private prefetchLastPz = NaN;
  /** 玩家当前 chunk（队列最近优先 + 预烘焙环扫描用） */
  private hotPcx = 0;
  private hotPcz = 0;
  /** ★ 移动方向（逐帧平滑；构建队列的前向优先加权用） */
  private moveDirSmX = 0;
  private moveDirSmZ = 0;
  private moveLastPx = NaN;
  private moveLastPz = NaN;
  /** 平滑移动方向单位向量（站立 → 0,0；数据加载/粗块请求共用） */
  private moveDirUnit(): { x: number; z: number } {
    const l = Math.hypot(this.moveDirSmX, this.moveDirSmZ);
    return l > 0.05 ? { x: this.moveDirSmX / l, z: this.moveDirSmZ / l } : { x: 0, z: 0 };
  }
  /** 构建优先级方向/加权（update 每帧刷新；构建队列与装配队列共用） */
  private prioDirX = 0;
  private prioDirZ = 0;
  private prioBoost = 0;
  /** 刷新构建优先级参数（移动方向平滑后调用） */
  private refreshBuildPriority(): void {
    const l = Math.hypot(this.moveDirSmX, this.moveDirSmZ);
    const moving = l > 0.05;
    this.prioDirX = moving ? this.moveDirSmX / l : 0;
    this.prioDirZ = moving ? this.moveDirSmZ / l : 0;
    this.prioBoost = moving && this.forwardBuiltCount(this.prioDirX, this.prioDirZ) < ChunkManager.FORWARD_MIN_BUILT
      ? ChunkManager.FORWARD_BONUS
      : ChunkManager.FORWARD_BONUS * 0.3;
  }
  /** ★ 构建优先级评分（越小越先）：角色所在 chunk 绝对第一 → 正前方三层 →
   *  十字臂（对角惩罚）→ 移动方向加权 → 最近优先。
   *  构建队列（processQueue）与装配队列（update 内）共用同一评分。 */
  private buildPriorityScore(cx: number, cz: number): number {
    const qdx = cx - this.hotPcx, qdz = cz - this.hotPcz;
    const d = Math.max(Math.abs(qdx), Math.abs(qdz));
    if (d === 0) return -2e6; // ★ 角色/舰船所在 chunk 第一（用户定调）
    if (performance.now() < this.rushUntil) {
      // ★ 降落进近专属优先（用户定调）：
      //   ① 当前方向下一块 → ② 当前块的十字臂 → ③ 其余（对角最后）
      const along = qdx * this.rushDirX + qdz * this.rushDirZ;
      if (d === 1 && along > 0.5) return -1.9e6;
      const onAxis = qdx === 0 || qdz === 0;
      return d * 10 + (onAxis ? 0 : ChunkManager.CROSS_PENALTY);
    }
    if (this.frontKeys.has(chunkKeyOf(cx, cz))) return -1e6 + d;
    const cross = qdx !== 0 && qdz !== 0 ? ChunkManager.CROSS_PENALTY : 0;
    return d + cross - (qdx * this.prioDirX + qdz * this.prioDirZ) * this.prioBoost;
  }
  /** ★ 前向优先：构建环内前向已建数量低于该阈值 → 前向 chunk 加权抢占
   *  （用户定调：优先补角色当前移动方向上"数量不足"的 chunk） */
  private static readonly FORWARD_MIN_BUILT = 3;
  /** 前向投影加权系数（score = 距离 − 投影 × 系数；不足阈值全权重，足够时降权） */
  private static readonly FORWARD_BONUS = 1.2;
  /** ★ 细块十字形扩充（用户定调）：非轴（对角）格的惩罚——角色落点 chunk 起，
   *  十字臂（dx=0 或 dz=0）先铺满构建环，四角最后补（2 > 环距 1，臂优先于角） */
  private static readonly CROSS_PENALTY = 2;
  /** ★ 粗块请求前向加权（归一化投影；前向最多提前 ~1.5 环，环距仍是第一序） */
  private static readonly COARSE_FORWARD_BONUS = 1.5;
  /** ★ 地形光照可见距离（米）：超出 + 视野锥外的 chunk 材质不喂昼夜 uniform */
  private static readonly LIGHT_VISIBLE_DIST = 170;

  // ---- ★ 异步烘焙管线：重计算在 Worker，主线程零尖峰 ----
  /** 在途烘焙（key→请求；t=发起时刻供看门狗超时判定；bakeOnly=预烘焙只入缓存不建网格） */
  private pendingBakes = new Map<number, { cx: number; cz: number; gen: number; t: number; decor: DecorPlan; bakeOnly: boolean }>();
  /** 烘焙换代计数：dispose / 切地图风格时自增，使在途结果全部作废 */
  private bakeGen = 0;
  /** 看门狗节拍累加器 */
  private watchdogAccum = 0;
  /** 已激活 chunk 集合（激活回调只触发一次） */
  private activated = new Set<number>();
  /** 激活回调（玩家进入半径/首个网格落地时；特殊事件预留） */
  private onChunkActivated?: (cx: number, cz: number, key: number) => void;

  // ---- ★ 双 Worker 几何管线（2026-09-05：bake/geometry 两个 worker 并行） ----
  // 普通新建/重建 chunk 的几何生成全部走 terrainPatch worker（第二线程，与烘焙 worker
  // 流水并行），主线程只做"预算化装配"（BufferGeometry 上传 + rapier collider 重建），
  // 每帧最多 ASSEMBLE_PER_FRAME 个 → 流式创建不再出现几何计算的单帧尖峰。
  /** 几何在途（key → 占位；避免看门狗/重复请求在装配前二次派发） */
  private geoInflight = new Map<number, { cx: number; cz: number }>();
  /** 几何就绪、待帧预算装配的 chunk（maps/decor/几何字节就绪） */
  private assembleQueue: {
    key: number; cx: number; cz: number;
    interactive?: boolean; // 玩家直接改变的可见地形优先装配
    maps: ChunkMaps; decor: DecorPlan | null; // null = 破坏重建(只换地形，见 rebuildTerrainOnly)
    deferDecor?: boolean; // 首建：先上地形，装饰层延后见 pendingDecorJobs
    decorMode?: 'none' | 'props' | 'full'; // ★ 挖坑局部重贴地：无影响/仅道具/整块（缺省 full）
    /** ★ undefined = 保持旧水面（waterMode:'none'；异步水结果后到）；
     *     有值 = 换上新水面；null 不出现在此（null 在入口已折算成 undefined） */
    top: FaceGeometry; wall: FaceGeometry; water: WaterSurfaceRaw | undefined;
    cells?: PatchGroundCell[]; // ★ 物理分区（增量重建只含受影响分区；缺省 = 合并 trimesh）
    bounds?: { top: GeomBounds; wall: GeomBounds }; // ★ y 范围（Worker 扫出 → 解析构造包围球）
  }[] = [];
  /** 装配预算：几何就绪的 chunk 每帧最多 N 个（平滑 BufferGeometry/物理开销）
   *  ★ 2026-09：1 个/帧 + 耗时冷却（见 update）——单块装配超预算时，下一块推迟交付 */
  private static readonly ASSEMBLE_PER_FRAME = 1;
  /** 单块装配耗时预算（ms）：本次超过多少，下一块就等同等时间再装（把尖峰摊到后续帧） */
  private static readonly ASSEMBLE_BUDGET_MS = MOBILE_RUNTIME ? 2 : 3;
  /** 装配冷却截止时刻（performance.now；update 内消费） */
  private assembleCooldownUntil = 0;
  /** ★ 本帧装配耗时（ms；0 = 本帧未装配。WorldMode 读入 HUD，定位交付尖峰） */
  lastAssembleMs = 0;
  /** ★ 本帧起点（performance.now；帧内自适应门控用：已耗时过多就不再叠加装配） */
  private frameStartMs = 0;
  /**
   * ★★ 本帧「可推迟工作」软预算（2026-11-15 用户定调：**除了挖坑和必要的更新，
   *   其他事不能一帧干太多，队列化/预算化**）。
   *
   *  分档（改这里前先看这条）：
   *   · **不计入**（用户明说最高优先 / 必要更新）：
   *       `flushPatchRebuilds`   —— 挖坑重建，帧首无条件跑；
   *       `drainAssembleQueue`   —— 地形装配，自带 1 块/帧 + 12ms 帧门 + 耗时冷却；
   *       物理分区原位换         —— 保底 1 个，物理滞后玩家会立刻感觉到；
   *       `updatePropLod` / `sweepChunks` —— 纯读遍历 / 自带 0.5s 节流，微秒级。
   *   · **计入**（超预算直接留到下一帧，各自队列不丢）：
   *       `syncChunks`（数据环 + 构建投递，**保底最多连压 2 帧**，否则走位地形不出）；
   *       `prefetchChunks`（预烘，已有 220ms 节拍 + 积压上限）；
   *       装饰补挂（`pendingDecorJobs`，视觉保留旧层 → 晚几帧无感）；
   *       粗块（`syncCoarse` + `flushCoarseQueue`，探索期本来就是远景补位）。
   *
   *  为什么需要它：各段原本**各自**有 3~8ms 预算，叠加起来单帧 15ms+（HUD「区块 14.1」）。
   *  软预算只约束「可推迟」那半边，且按**本帧已耗时**（含前段水域巡检）判断，不重复计账。
   */
  private static readonly FRAME_SOFT_BUDGET_MS = MOBILE_RUNTIME ? MOBILE_CPU_BUDGET.backgroundChunkMs : 6;
  /** `syncChunks` 被软预算连续压住的帧数（保底用：最多连压 2 帧 ⇒ 第 3 帧强制放行） */
  private syncSkipStreak = 0;
  /** 装饰补挂冷却截止时刻（同上） */
  private decorCooldownUntil = 0;
  /** ★ 首建交付节拍（用户定调：700ms 交一块；挖坑重建不受限、优先放行） */
  private static readonly BUILD_RATE_MIN_INTERVAL_MS = 700;
  /**
   * ★ 降落冲刺窗口内的首建节拍（2026-11-14 用户反馈「按 F 降落期间卡」）。
   *   原实现：窗口内 `allowFirstBuild()` 无条件 true ⇒ **每帧装配一块首建**，
   *   单块 10~30ms（BufferGeometry 创建/上传 + rapier collider + 装饰）
   *   ⇒ 整个降落期锁死 20FPS。
   *   改为 150ms 一块：仍比平时快 4.7 倍（落地不至于慢吞吞），
   *   但把尖峰摊到多帧，平均 CPU 占用降到 ~13%。
   */
  private static readonly RUSH_BUILD_INTERVAL_MS = 150;
  /** 上一块首建交付时刻（performance.now；节拍依据） */
  private lastBuildStamp = 0;
  /** 预烘积压上限：待装配队列达到此长度暂停预烘（保住提前量的同时防内存/worker 过载）
   *  ★ 2026-09-11：12 → 6（配合 700ms 节拍，减少"算好堆着"的数量） */
  private static readonly PREFETCH_BACKLOG_MAX = MOBILE_RUNTIME ? 3 : 6;
  /** ★ 远处 chunk 封存半径（切比雪夫，chunk 数）：> 此距离停止渲染 + 物理停用，
   *  但保留网格/碰撞体/装饰实体（回程瞬间恢复，零重建）；< 此距离自动解封。
   *  ★ 2026-11-14：4 → **3**。场景雾 Fog(80, 200) 在 200m 全遮蔽（60m/格 = 3.3 格），
   *    第 4 环（210~270m）整环落在雾外 —— 不可见却仍在渲染（81 块 → 49 块，省 32 块）。 */
  private static readonly PARK_RADIUS = MOBILE_RUNTIME ? 2 : 3;
  /**
   * ★ 舰船保留半径（chunk 数，2026-12-12 用户定"只封存舰船所在周围的 chunk"）：
   *   离舰船 ≤ 该半径的 chunk 封存保留（回程看得见岛）；离玩家远、离舰船也远的
   *   ⇒ 直接销毁（不留封存缓冲）⇒ 内存不随行走距离增长。
   *   ★ 销毁判定仍锚**玩家**（玩家脚下 DESTROY_RADIUS 内永不销毁）—— 玩家脚下不能空。
   */
  private static readonly SHIP_PARK_RADIUS = MOBILE_RUNTIME ? 2 : 3;
  /** ★ 弧面双档（2026-09-14 用户定）：**≤60m 0.125m 细弧；≥70m 0.25m 粗弧；
   *  60~70m 为 10m 滞回带（保持现状，防边界抖动反复重建）**。
   *  ★ 物理恒用粗档（见 PatchCompute）：档位切换只需换视觉，物理分区不动。 */
  private static readonly DETAIL_NEAR_DIST = MOBILE_RUNTIME ? 48 : 60;
  private static readonly DETAIL_FAR_DIST = MOBILE_RUNTIME ? 60 : 70;
  /** ★★ chunk 缓存（缓存窗口 + 基座预热）总开关 —— **2026-11-15 停用**。
   *
   *  用户口径：「我做了个 chunk 的缓存之后就有 bug 了」。
   *  停用后：`setCacheWindow` 不再广播 ⇒ `IncrementalGeometry` 的 `winR` 保持 -1
   *  ⇒ `inGeometryCacheWindow()` 恒 true ⇒ 基座/精修源缓存**恢复"全保留、不裁剪"**的原行为；
   *  `pumpBaseWarm` 直接返回 ⇒ 不再往 Worker 投 0.5~1s 的基座预热。
   *  ⇒ 等价于回到"没有缓存窗口/没有预热"的旧路径（缓存本身仍在，只是不再按窗口裁剪）。
   *  ★ 重新开启前请先查清：窗口裁剪与增量几何的 `prev` 布局比对是否互相影响。 */
  private static readonly CHUNK_CACHE_ENABLED = false;

  /** ★ 封存上限：超过此距离才真正销毁（释放资源、防内存无限累积）；
   *  滞回：构建 ≤2 → 预烘 ≤3 → 封存 3 → 销毁 5
   *  ★ 2026-11-14：6 → **5**（配合 PARK 4→3）：封存区 = 4~5 环
   *    （11×11 − 7×7 = 72 块，只保留网格/碰撞体、不渲染）——比原 4/6 的 88 块更省，
   *    回程缓冲仍是 2 格（与旧配置一致）。 */
  private static readonly DESTROY_RADIUS = MOBILE_RUNTIME ? 4 : 5;
  /** 已封存 chunk key（网格已从场景摘除、刚体已停用） */
  private parkedKeys = new Set<number>();
  /** ★ 各 chunk 当前几何档位（8=0.125m / 4=0.25m；几何落地时写入） */
  private chunkFineS = new Map<number, number>();
  /** ★ 档位重建在途（防巡检重复入队；几何落地/失败时清除） */
  private detailPending = new Set<number>();
  /** ★ 档位重建的【目标档位】（finishStandardChunk 据此选档；落地/失败时清除） */
  private detailWant = new Map<number, number>();

  // ---- ★ 装饰物距离 LOD（2026-09-14）：可拾取小植被 近桶 ⇄ 远桶（低模 blob） ----
  /** 近桶切换距离（米）：此范围内全细节；范围外切低模（PARK 环内仍可见但顶点大减） */
  private static readonly PROP_LOD_NEAR = 70;
  private static readonly PROP_LOD_NEAR2 = ChunkManager.PROP_LOD_NEAR * ChunkManager.PROP_LOD_NEAR;
  /** ★ 装饰实例包围球膨胀（米）：预防「屏幕下缘 / 近处俯视」时整组被提前剔除
   *  （2026-11-14 用户定调「预防性增大不被剔除的范围」） */
  private static readonly DECOR_CULL_PAD = 12;
  /** ★ 整组隐藏距离（米）：chunk 中心超过「最远渲染带 + chunk 半对角」→ 任何实例都不可能
   *  进入可见带 → 整个装饰组不绘制（省掉整块 draw call；与植被着色器的 90m 逐实例剔除双层） */
  private static readonly PROP_HIDE_MARGIN = CHUNK_SIZE * Math.SQRT1_2; // ≈42.4m
  private static readonly PROP_HIDE_DIST = PROP_LOD_FADE_FAR + ChunkManager.PROP_HIDE_MARGIN;
  private static readonly PROP_HIDE_DIST2 = ChunkManager.PROP_HIDE_DIST * ChunkManager.PROP_HIDE_DIST;
  /** propLayer（wrap 或裸 propLayer 组）→ 调试好的近/远桶数组（懒收集 + WeakMap 缓存） */
  private propLodCache = new WeakMap<THREE.Object3D, { near: THREE.Object3D[]; far: THREE.Object3D[] } | null>();

  // ---- ★ 延迟装饰（首建/破坏重建共用）：地形先上，装饰延后重贴地重建 ----
  // 以 chunkKey 为 key 去重（多坑连射只保留一个任务，补挂时取最新 levels 重计划）
  private pendingDecorJobs = new Map<number, { cx: number; cz: number; maps: ChunkMaps; mode: 'full' | 'props' }>();
  /** 每帧补挂装饰预算（个）—— 延后补挂同一 chunk 的 planDecor+buildDecorLayer+colliders */
  private static readonly DECOR_PER_FRAME = 1;
  /** 装饰补挂耗时预算（ms）：超出则下一块推迟（与装配同款冷却） */
  private static readonly DECOR_BUDGET_MS = 3;

  // ---- ★ 装饰脏区局部重贴地（2026-09-10）：挖坑不再整 chunk 重排装饰 ----
  /** 最近一次构建的装饰计划（挖坑影响判定 + 道具 y 重贴地数据源） */
  private decorCache = new Map<number, DecorPlan>();
  /** 本 chunk 攒下的挖动 1m cell（局部 idx = lz*60+lx）；full = 必须整块重贴地（邻块联动等）
   *  props = 邻块联动降级标记：本 chunk 整块无 platform 地块 → 「整块重贴地」不可能必要，
   *  只需重贴一次道具 y（resnapProps，廉价）。 */
  private decorDirty = new Map<number, { cells: Set<number>; full: boolean; props: boolean }>();
  /** 已挂进 chunk group 的道具层引用（局部重贴地时只拆它，围裙/台座不动） */
  private propLayers = new Map<number, THREE.Object3D>();

  // ---- ★ 物理分区 collider 帧预算化（2026-09-10） ----
  /** 原位换队列：key = bodyId*1024+slot（同分区最新覆盖旧值）；典型一次挖 1 分区
   *  → 同帧排空；多分区/跨 chunk 联动时按 GROUND_CELL_PER_FRAME 分摊，避免单帧
   *  同步 cooking 尖峰（§17.8 的教训是 225 个 4m 小块逐帧 1 块 → 延迟过大，
   *  此处 9 分区 + 3/帧，最坏 3 帧，物理滞后可忽略） */
  private groundCellQueue = new Map<number, { bodyId: number; slot: number; vertices: Float32Array; indices: Uint32Array }>();
  private static readonly GROUND_CELL_PER_FRAME = 2;
  /** 物理分区原位换耗时预算（ms）：超出即停（防多分区同步 cooking 尖峰） */
  private static readonly GROUND_CELL_BUDGET_MS = 1.5;

  /**
   * ★★ 物理档（2026-12-12 内存取证）：分区几何留存 + "圈外摘除 / 进圈重建"。
   *   逻辑独立成模块（ChunkPhysicsTier），本类只调用它 —— 见该文件的头注释。
   */
  private readonly physTier = new ChunkPhysicsTier();

  /**
   * ★ 远期 chunk 物理分区延迟建（2026-09-15，针对实测 5.5~5.7ms/个的 collider）：
   *   原先每块 chunk 建成都把 9 个分区里的 8 个塞进 groundCellQueue →
   *   5×5 构建环 = 200 个待补 collider，按 1 个/帧排 = 约 2 秒的 5.7ms/帧尾巴
   *   （进世界/停靠/跨区建图那几秒一直在吃）。
   *   现在：只有玩家切比雪夫距离 ≤ LAZY_GROUND_RADIUS 的 chunk 才补建全部分区；
   *   更远的 chunk 只保留已同步建的那 1 个分区，其余 8 个等玩家靠近再补。
   *   安全性：角色 Y 由 clampCharacter 按 raster 高度场驱动，不依赖地面刚体；
   *   远期 chunk 只影响"那边掉落的动态物"，且玩家真走过去时会立刻补建。
   */
  private static readonly LAZY_GROUND_RADIUS = 1;
  /**
   * ★★ 是否为 chunk 建地形物理（Rapier trimesh 分区）——**默认关**
   *   （2026-12-13 用户定："chunk 的物理不要进入游戏后自动创建了，物理没那么重要"）。
   *   关掉后物理世界不再随区块加载膨胀（实测：分区 collider 457 个 / WASM 262MB）。
   *   代价见 createChunkGround 处的注释（子弹不落地 / 无击中地面特效 / 远处掉落物不落地）。
   *   ★ 要开回来改 true 即可（物理档的摘除/重建逻辑仍完整）。
   */
  private static readonly CHUNK_GROUND_PHYSICS = false;
  /** 待补分区（key → 该 chunk 尚未建 collider 的分区） */
  private lazyGround = new Map<number, {
    cx: number; cz: number; bodyId: number; cells: PatchGroundCell[];
  }>();

  /** ★ 玩家靠近后补建分区 collider（每帧调用；远期 chunk 的 8 个分区在此入队） */
  private flushLazyGround(): void {
    if (this.lazyGround.size === 0) return;
    // ★★ 每帧最多补 **1 个分区**（2026-11-15）：原来一次性把整个 chunk 的 8 个
    //   待补分区全塞进 groundCellQueue，会把后续几帧的 collider 预算占满
    //   （Rapier 同步 cooking 5ms/个）⇒ 输入/视野被推迟。现在逐帧摊开。
    for (const [key, rec] of this.lazyGround) {
      // chunk 已卸载 / 刚体已换（重建过）→ 整条作废（重建会自带新 cells）
      if (this.bodies.get(key) !== rec.bodyId
        || (!this.meshes.has(key) && !this.voidKeys.has(key))) {
        this.lazyGround.delete(key);
        continue;
      }
      const dist = Math.max(Math.abs(rec.cx - this.hotPcx), Math.abs(rec.cz - this.hotPcz));
      if (dist > ChunkManager.LAZY_GROUND_RADIUS) continue;
      const c = rec.cells.shift();
      if (c) {
        this.groundCellQueue.set(rec.bodyId * 1024 + c.slot, {
          bodyId: rec.bodyId, slot: c.slot, vertices: c.vertices, indices: c.indices,
        });
      }
      if (rec.cells.length === 0) this.lazyGround.delete(key);
      return; // 每帧只补一个分区
    }
  }

  /** 指定 chunk 的待补分区立即入队（该块被挖动时：交互已发生 → 不再偷懒） */
  private flushLazyChunk(key: number): void {
    const rec = this.lazyGround.get(key);
    if (!rec) return;
    this.lazyGround.delete(key);
    if (this.bodies.get(key) !== rec.bodyId) return;
    for (const c of rec.cells) {
      this.groundCellQueue.set(rec.bodyId * 1024 + c.slot, {
        bodyId: rec.bodyId, slot: c.slot, vertices: c.vertices, indices: c.indices,
      });
    }
  }

  // ---- ★ 地形修改性能重构（原地更新，2026-09-09） ----
  // 计算侧（Worker 内 IncrementalGeometry 逐 cell 重发）本就增量；主线程开销大头
  // 是「新建 BufferGeometry×3 + 材质×2 + 整块 trimesh 销毁重建 + 装饰销毁重挂」。
  // 重构后：视觉 = Mesh/材质常驻、attr.array 原地写（长度变了整体换 geometry）；
  // 物理 = 维持每 chunk 一个合并 trimesh（分块方案实测失败，见 §17.8）；
  // 装饰保持既有语义（销毁 → pendingDecorJobs 预算化重贴地）。
  /** 原地更新地形视觉登记（key → top/wall/water mesh 引用） */
  private terrainVisuals = new Map<number, { top: THREE.Mesh; wall: THREE.Mesh | null; fineS: number; sharedTop?:SharedFineMesh; sharedWall?:SharedFineMesh }>();

  // ---- ★ 地形补丁（§14.11 层数覆盖层） ----
  // ★ 单一真源 = RasterMap chunk 数据的 levels 表（生成不写、clearAll 随 chunk 回收）；
  //   ChunkManager 只是读/写者，不做副本（渲染几何/Worker/玩法高度采样同源）。
  /** ★ 测试地图（单 chunk 陈列馆 + 地块名标注；构造 opts.testChunk） */
  private readonly testChunk: boolean;
  /** ★ 水体独立存储（2026-10-27 架构收敛 P1-1）：水面网格不再挂 chunk group，
   *  由本仓库统一持有 ⇒ chunk 封存/销毁**不再删水几何**，水体得以脱离 chunk 存在。 */
  readonly water: WaterStore;

  /** ★ 玩家位置（水面 LOD 判档用：按 body 到玩家的距离选粗/细） */
  private playerX = 0;
  private playerZ = 0;

  constructor(
    scene: THREE.Scene, raster: RasterMap, host: ChunkGroundHost,
    opts?: { onChunkActivated?: (cx: number, cz: number, key: number) => void; testChunk?: boolean },
  ) {
    this.scene = scene;
    this.raster = raster;
    this.host = host;
    this.onChunkActivated = opts?.onChunkActivated;
    // ★ 测试地图：整个世界只有出生 chunk(0,0)，每块地块挂名字标牌
    //   （素材填充陈列馆；配合 TileGroups.setTestGroup 单组覆盖使用）
    this.testChunk = opts?.testChunk ?? false;
    this.water = new WaterStore(scene);
    // ★ 植被全局批池根（2026-12-13 合批）：所有植物 key 共用的 InstancedMesh 挂在
    //   场景原点，实例矩阵写**世界坐标**——不再随 chunk group 一起被添加/摘除。
    //   chunk 卸载由 disposeVisual 的 decorDispose 钩子回收段，封存由 setPlantChunkVisible 隐藏。
    attachPlantBatchRoot(scene);
    // ★★ 唇候选的统一上报口：**每个 chunk 的解只报告它的唇**，不自己决定水位。
    //   最终水位由 body 汇总（min）决定（用户定：body 内最终高度 = 各 chunk 水位里最低的那个）。
    this.water.onChunkSolved = (chunkKey, lip) => this.onWaterSolved(chunkKey, lip);
    // ★ 认领「基地阶段预创建」的粗块（2026-11-14）：基地回程时已把新一天出生点
    //   周围的粗块建好放进共享 scene（见 CoarsePrewarm）→ 这里接管它们，
    //   避免重复构建，也让玩家进场即完整地形（无空洞）。
    if (!this.testChunk && !this.boss4D) {
      for (const [key, group] of collectPrewarmed(scene)) {
        if (this.coarseMeshes.has(key)) continue;
        syncCoarseDepth(group,this.raster,key);
        this.coarseMeshes.set(key, group);
        // ★ 摘掉「预创建」标记（2026-11-14 跨天显存炸弹修复）：
        //   认领之后这块归本 ChunkManager 管（dropCoarse 时释放）；
        //   没摘标记的话，disposeOrphanPrewarmed 会把它当"无人认领的孤儿"
        //   连同几何一起清掉 ⇒ 刚认领的粗块凭空消失。
        delete (group.userData as Record<string, unknown>)[COARSE_CHUNK_FLAG];
        // ★ 预创建只出地形主体（无水）→ 这里补上水面归属与粗水体，
        //   与 buildCoarseMesh 同口径（否则粗块区域看不到湖盆水面）。
        const cx = Math.floor(key / 8192) - 4096;
        const cz = (key % 8192) - 4096;
        this.registerWaterOwnership(cx, cz);
        this.rebuildBodiesForChunk(cx, cz);
      }
    }
  }

  get isBoss4D(): boolean {
    return this.boss4D;
  }

  // ============================================================
  // 公共驱动入口（模式层每帧一行调用）
  // ============================================================

  /**
   * 出生区初始化：数据环扩张 + 出生 3×3 强制构建（不等队列调度）。
   * 标准风格走异步烘焙不阻塞主线程——角色 Y 由 clampCharacter 按
   * raster 高度场驱动，不依赖地面刚体先存在；
   * 地面视觉/刚体在头几帧内由烘焙结果补齐。
   *
   * ★ 2026-09-15 修「按 F 停靠单帧 150ms」：原来这里对 3×3 共 9 块**逐个直接**调
   *   `requestStandardBake`——绕过了 `processQueue` 的 8ms 帧预算与在途闸门。而
   *   `requestStandardBake` 在主线程要同步做 `planDecor`（逐道具采样地形高度 +
   *   打包阴影体积）+ 3×3 邻域数据快照，9 块叠在一帧就是那一记长任务。
   *   注意 `syncChunks()`（本函数第一行）已经把构建环 ±BUILD_RADIUS 内的所有块
   *   按优先级压进了 `this.queue`，并已按帧预算投递过一轮 → 这里的 9 连发本就是**重复劳动**。
   *   现在只保留「脚下那一块」同帧直建（保证落地瞬间地面/刚体在位），其余交给
   *   常规预算化队列铺开（约 0.1s 内铺完；进近过程有几秒，且外围仍由粗块 LOD 覆盖）。
   */
  bootstrap(px: number, pz: number): void {
    this.syncChunks(px, pz);
    this.markHotChunk(px, pz);
    // ★ 认领自预创建层的粗块此刻仍全部可见（setPrewarmedVisible(true) 点亮的）
    //   → 立即按雾距收紧，首帧不等 0.5s sweep（否则进场头几帧 draw call 爆表）
    this.applyCoarseVisibility(Math.floor(px / CHUNK_SIZE), Math.floor(pz / CHUNK_SIZE));
    this.syncCoverage();
    const scx = Math.floor(px / CHUNK_SIZE);
    const scz = Math.floor(pz / CHUNK_SIZE);
    if (this.testChunk) {
      // ★ 测试地图：仅建出生 chunk 一个（spawnPoint 恒在 (30,30) → chunk(0,0)）
      if (this.boss4D) this.buildChunkMesh(scx, scz);
      else this.requestStandardBake(scx, scz);
      return;
    }
    const _t0 = performance.now();
    if (this.boss4D) this.buildChunkMesh(scx, scz);
    else this.requestStandardBake(scx, scz);
    digPerf.bootstrap += performance.now() - _t0;
    digPerf.bootstrapN++;
    // 其余 8 块：已在 syncChunks 的构建环里排队 → 这里只做「确保入队」（幂等）
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dz === 0) continue;
        this.enqueueChunk(scx + dx, scz + dz, false);
      }
    }
    // ★ 几何缓存（2026-11-14 用户定调「只缓存出生点附近；不要和渲染放一起，
    //   1 秒一个 chunk 足够」）：窗口固定在出生点，不再随玩家平移；
    //   填充交给独立的后台预热（pumpBaseWarm，1 块/秒），渲染路径只被动命中。
    if (!this.boss4D && ChunkManager.CHUNK_CACHE_ENABLED) {
      // ★ 窗口半径用 WORKER_CACHE_RADIUS（2 环）而不是 PREFETCH_RADIUS（3 环）：
      //   基座几何每 worker 一份（≈0.9MB/条），窗口 3 环 = 98 条 > 条数上限 48
      //   ⇒ 装不下 ⇒ 整批淘汰重算（"跨 chunk 卡"的老坑）；收成 2 环后装得下。
      terrainPatch.setCacheWindow(scx, scz, ChunkManager.WORKER_CACHE_RADIUS);
      this.startBaseWarm(scx, scz);
    }
  }

  /** ★ 正前方三层 chunk（最高优先级：预烘与构建队列都最先处理；
   *  每层 = 前向第 k 排、横向铺满构建环宽度 ±BUILD_RADIUS） */
  private static readonly FRONT_LAYERS = 3;
  /** 当前正前方三层 chunk key 集（层内由近到远；每帧重算） */
  private frontKeys = new Set<number>();
  /** 角色正前方向（相机/朝向单位向量；WorldMode.update 传入） */
  private faceX = 0;
  private faceZ = 0;

  // ============================================================
  // ★ 地图两级构建：粗块（硬边/纯色/无物理/无水面/无装饰）→ 细化（全量）
  //   粗块：飞行期大半径铺（coarseOnly）＋ 探索期远景 LOD；
  //   细化：探索期近处环全量构建，完成时粗块退场（dropCoarse）。
  // ============================================================
  /** 粗块专属模式（航行期）：只走粗块管线，不投细化 */
  private coarseOnly = false;
  /** ★ 当前已建粗块用的 cell 边长（m；切换档位时整批重建） */
  private coarseCellNow = COARSE_CELL_LAND;
  /** 粗块半径（±8 = 约 480m 视距；2026-11-14 用户定调「放宽粗块创建阈值」）
   *  ★ 同时是**预创建**范围（prewarmCoarse 铺 ±8 方环 = 出生点周围一大片）。 */
  private static readonly COARSE_RADIUS = MOBILE_RUNTIME ? 6 : 8;
  /**
   * ★ 粗块**可见**环（格）—— 与 COARSE_RADIUS（保留/构建环）解耦：
   *   场景雾是 THREE.Fog(0xcccccc, 80, 200)（main.ts）⇒ **200m 外完全遮蔽**，
   *   60m/格 ⇒ 3.3 格。取 4 覆盖雾尾。
   *   预创建 ±8 = 289 块 ≈ 578 次绘制，绝大多数落在雾外 —— 纯白烧 draw call，
   *   实测把入场帧率压到十几帧。环外只 **visible=false**（几何仍驻留，飞近即恢复），
   *   观感零损失（雾里本来就看不见）。
   */
  private static readonly COARSE_VISIBLE_RADIUS = MOBILE_RUNTIME ? 3 : 4;
  /**
   * ★ 航行期粗块可见半径（格）＝ 6（360m）。
   *   2026-11-14 教训：把航行期也收到 4 格后，前向锥（6~10 格）建的块**全部出生即隐藏**
   *   → 飞行时只剩脚下 240m 有地形，用户看到「粗块没了」。
   *   航行期需要看到前方，但不能放到前向锥全长（10 格 = 600m，雾外纯浪费，
   *   实测 draw call 139→211、帧 26→19）。6 格 = 144 块 ≈ 288 draw，是折中点。
   */
  private static readonly COARSE_VISIBLE_RADIUS_FLIGHT = MOBILE_RUNTIME ? 5 : 6;
  /** ★ 航行前向延伸（2026-11-14 修正）：原 6→12、动态上限 20（=1200m），
   *  但场景雾只有 80~200m，超出部分全在雾里 → 白建白渲染，是「航行卡」主因。
   *  现基准 6 / 上限 10（600m），仍比雾远 3 倍，视觉无差别。 */
  private static readonly COARSE_FWD_RADIUS = MOBILE_RUNTIME ? 5 : 6;
  /** 当前前向延伸半径（0 = 关闭；仅航行期；航行中按速度动态调整） */
  private coarseFwd = 0;
  /** ★ 本帧剩余的数据生成额度（航行期 3 块/帧）。
   *  requestCoarse 里的 ensureData 是同步 generateChunk（单块 1~3ms），
   *  原先每帧最多 16 块 → 16~48ms，才是航行卡的真正来源（与缓存无关）。 */
  private coarseGenBudget = 0;
  /** ★ 动态前向阈值：速度 × 前置时间（秒）→ 需提前铺好的前向距离 */
  private static readonly COARSE_FWD_LEAD_SEC = 4;
  /** ★ 动态前向阈值上限（格）：防数据环过大拖慢数据加载 */
  private static readonly COARSE_FWD_MAX = MOBILE_RUNTIME ? 7 : 10;
  /** 前向锥方向（单位向量；来自移动方向） */
  private coarseDirX = 0;
  private coarseDirZ = 0;
  /** 动态粗块候选（包围盒过滤后的偏移表；方向/延伸变化时重建） */
  private coarseDynamic: { dx: number; dz: number }[] = [];
  /** 每帧最多装配粗块数（2026-11-14：3 → 6，铺块速度要赶得上飞行速度） */
  /**
   * ★ 探索期粗块半径（2026-11-14 用户定调：落地了不该铺一堆）。
   *   航行才需要 ±8 大范围远铺；落地后雾 200m（≈3.3 格）外看不见，
   *   只需 ±4（≈81 块）给精细环外补远景，其余在 parkFarChunks 里回收。
   */
  private static readonly COARSE_RADIUS_EXPLORE = MOBILE_RUNTIME ? 3 : 4;

  private static readonly COARSE_PER_FRAME = MOBILE_RUNTIME ? 3 : 6;
  /**
   * ★ 粗块装配耗时预算（ms）：至少建 1 块，之后超预算即停。
   *   2026-11-14 实测：buildCoarseMesh 单块 ≈ 2.4ms，6 块/帧 ≈ **14.6ms/帧**
   *   —— 与 HUD「区块 14.1」逐位吻合，是航行/粗块模式**持续**卡顿的直接原因。
   */
  private static readonly COARSE_BUILD_BUDGET_MS = MOBILE_RUNTIME ? 3 : 4;
  /** ★ 每帧粗块请求预算（ms）：含 requestCoarse 内的同步 ensureData 数据生成 */
  private static readonly COARSE_REQ_BUDGET_MS = MOBILE_RUNTIME ? 2 : 3;
  /** ★ 粗块几何在途上限（2026-11-14）：worker 只有 3 枚，若一次性把 200+ 块全投进去，
   *  队列尾部全是过时位置 → 正前方反而建不出来。限流后按请求顺序依次投递。 */
  private static readonly COARSE_INFLIGHT_MAX = MOBILE_RUNTIME ? 6 : 16;
  /** ★★ 探索期粗块在途上限（2026-11-15 用户定调「探索期间不能同时创建和载入很多粗块」）。
   *  探索期粗块只是**远景补位**（近处全由细化块覆盖），没理由同时挂十几个 worker 任务；
   *  航行期才需要按前向锥快速铺（保持 COARSE_INFLIGHT_MAX=16）。 */
  private static readonly COARSE_INFLIGHT_MAX_EXPLORE = MOBILE_RUNTIME ? 2 : 4;
  /** ★★ 探索期每帧发起上限（块）：1 = 严格串行。
   *  原实现只靠 `COARSE_REQ_BUDGET_MS` 兜底，可 requestCoarse 本身只是投递 worker
   *  （<0.1ms），而数据已存在时不消耗 genBudget ⇒ 一帧能把 16 个在途名额一次填满
   *  ⇒ "同时创建/载入很多粗块"。这里改成显式的每帧计数。 */
  private static readonly COARSE_REQ_PER_FRAME_EXPLORE = 1;
  /**
   * ★★ 起飞粗块冲刺窗口（2026-11-15 用户「局内再起飞没有用全力加载粗块的挡位吗」）：
   *
   *  局内起飞和**开局**的差别不在档位（`setCoarseMode(true)` 该开的都开了），在**存量**：
   *  · 开局：基地阶段 `MapPrewarm` 已把出生点 ±8 预创建好，`collectPrewarmed` 直接认领；
   *  · 局内起飞：探索期 `parkFarChunks` 把粗块收到 ±5（`COARSE_RADIUS_EXPLORE + 1`），
   *    起飞要重建 ±5→±8 + 前向锥 ⇒ 缺口 100+ 块，常态 6 块/帧要 20~30 帧才补齐
   *    ⇒ 起飞头一秒正前方是空的（用户观感 = "没全力加载"）。
   *
   *  因此起飞后 `COARSE_TAKEOFF_RUSH_MS` 内放开吞吐，之后**自动回落**到常态：
   *  装配 6 → 12 块/帧（带 8ms 时间预算，防 12×2.4≈29ms 的尖峰）、
   *  数据生成 5 → 8 块/帧、在途 16 → 24。
   */
  private static readonly COARSE_TAKEOFF_RUSH_MS = 3000;
  /** 冲刺期装配上限（块/帧）与时间预算（ms） */
  private static readonly COARSE_PER_FRAME_RUSH = MOBILE_RUNTIME ? 6 : 12;
  private static readonly COARSE_BUILD_BUDGET_MS_RUSH = MOBILE_RUNTIME ? 5 : 8;
  /** 冲刺期数据生成额度（块/帧）与在途上限 */
  private static readonly COARSE_GEN_BUDGET_RUSH = MOBILE_RUNTIME ? 4 : 8;
  private static readonly COARSE_INFLIGHT_MAX_RUSH = MOBILE_RUNTIME ? 8 : 24;
  /** ★ 冲刺窗口截止时刻（performance.now；0 = 无冲刺） */
  private coarseRushUntil = 0;
  /**
   * ★★ 飞行方向带半宽（格，2026-11-15 用户定调「斜着飞优先补飞行方向上的就行，
   *   补飞机将来路径上的，而不是看都看不到的地块」）。
   *  原实现：前向锥宽 `lat <= COARSE_RADIUS(8)` = 旋转矩形 960m 宽 —— 其中绝大部分
   *  在雾（360m）外，纯白建。现在只保留**将来会经过的路径**：半宽 2 格 = 120m。
   *  近处仍然整圈保留（见 inCoarseRing 的 near 分支），所以掉头/横滚不会露空洞。
   */
  private static readonly COARSE_BAND_HALF = 2;
  /** ★ 预测点邻域半径（格）：飞机按「当前平滑方向 × 前向格数」预测到的落点 ±2 格 */
  private static readonly COARSE_PREDICT_R = 2;
  /** ★ 粗块请求顺序（移动方向优先；方向稳定时复用上次排序，避免每帧重排） */
  private coarseOrder: number[] | null = null;
  private coarseOrderScore: Float32Array | null = null;
  private coarseOrderDirX = 0;
  /** 候选集对应的前向半径（动态阈值变了要重建候选） */
  private coarseOrderFwd = -1;
  private coarseOrderDirZ = 0;
  /** 已装配粗块（key → group） */
  private coarseMeshes = new Map<number, THREE.Group>();
  private readonly coarseQueue = new CoarseDelivery();
  private readonly coverage = new TerrainCoverage();
  /** ★ 烘焙缓存 LRU 上限（块数；在用块不淘汰）与节拍 */
  private static readonly BAKE_CACHE_CAP = MOBILE_RUNTIME ? 24 : 32;
  private bakeTrimAccum = 0;
  private _coarseMat: THREE.MeshBasicMaterial | null = null;

  /** ★ 粗块模式开关（WorldMode：航行开、停靠关；关后粗块保留作远景 LOD） */
  /** ★ 当前是否精细模式（水面预热完成后判断该不该隐藏水面用） */
  isFineMode(): boolean { return !this.coarseOnly; }

  setCoarseMode(v: boolean): void {
    this.coarseOnly = v;
    // ★ 粗块档位（航行 2m / 落地 4m）：变了就整批作废重建——已建网格的
    //   cell 粒度固定在几何里，不重建就会出现两种粒度混排（近处反而更方）
    const wantCell = v ? COARSE_CELL_FLIGHT : COARSE_CELL_LAND;
    if (wantCell !== this.coarseCellNow) {
      this.coarseCellNow = wantCell;
      this.coarseQueue.clear(); // 取消旧档工作，不移除仍在显示的网格
      // ★ 不做整批清空（2026-12-12 用户定调）：F 之后近处由细化管线升成细块、
      //   远处粗块按每拍迁移 pass 渐进降档、更远处交给范围剔除回收 ——
      //   一次性清空会让远景先"空一拍"再重铺，观感是整片地形闪一下。
    }
    // ★ 航行：前方延伸开启（半径由 update 每帧按飞行速度上限动态给足，
    //   见 dynamicCoarseFwd）——故此处不写死数值，避免覆盖动态阈值；
    //   落地：关闭前向锥（coarseFwd=0）。
    if (!v) this.coarseFwd = 0;
    this.coarseOrder = null;
    this.coarseDynamic = [];
    // ★ 回到粗块模式 = 降落期已结束（正常流程只有落地完成才回；
    //   异常路径如回基地也一并复位，避免残留"只建细块"导致视野空）。
    if (v) {
      this.landingWarmup = false;
      // ★ 起飞冲刺（见 COARSE_TAKEOFF_RUSH_MS）：探索期把粗块收到 ±5，
      //   起飞要补回 ±8 + 前向锥 —— 开头 3 秒放开吞吐，之后自动回落。
      this.coarseRushUntil = performance.now() + ChunkManager.COARSE_TAKEOFF_RUSH_MS;
    }
    // ★ 雾距过渡（2026-11-15 用户定调「航行期间雾大点，按 F 后再缩回去、不要一瞬间」）
    //   起飞 2.5s：粗块要先把 ±6 环铺出来，雾放太快会先露出没铺满的边缘（空洞感）。
    //   ★ 落地（2026-12-12 修）：**降落期不收雾** —— 按 F 时相机还在空中，此时把
    //     雾拉到 200m、可见环收到 ±4，整片地面瞬间白掉/消失（用户：按 F 全没了）。
    //     真正收雾放到落地完成（endLandingPhase）。
    if (v) this.startFogBlend(true, 2.5);
    else if (!this.landingWarmup) this.startFogBlend(false, 1.2);
  }

  /** ★ 雾距两档 —— 只动 near/far，颜色归昼夜系统（main.ts 的 horizon 插值）。
   *  · 探索/落地 = 80/200：与 main.ts 的基准一致，覆盖 ±4 环粗块（240m 可见环）；
   *  · 航行     = 120/360：粗块**可见**环是 ±6 格（最远 chunk 边缘 ≈402m），
   *    far 取 360 让"收边"落在雾里 —— 既看得远，又不会露出地形边界（空洞感）。
   *  ⚠️ 改 far 必须同时看 `COARSE_VISIBLE_RADIUS_FLIGHT`：far 超过可见环 = 看到断崖。
   *  ⚠️ 不改 `LIGHT_VISIBLE_DIST`（170m）：那是地形材质的昼夜 uniform 更新距离，
   *     航行期地形走粗块（MeshBasic 顶点色）不吃它；探索期雾没变，因此无需联动。 */
  private static readonly FOG_EXPLORE_NEAR = MOBILE_RUNTIME ? 60 : 80;
  private static readonly FOG_EXPLORE_FAR = MOBILE_RUNTIME ? 150 : 200;
  private static readonly FOG_FLIGHT_NEAR = MOBILE_RUNTIME ? 100 : 120;
  private static readonly FOG_FLIGHT_FAR = MOBILE_RUNTIME ? 280 : 360;

  // ---- ★ 雾过渡状态（起降两向都渐变，不硬切）----
  private fogFromNear = ChunkManager.FOG_EXPLORE_NEAR;
  private fogFromFar = ChunkManager.FOG_EXPLORE_FAR;
  private fogToNear = ChunkManager.FOG_EXPLORE_NEAR;
  private fogToFar = ChunkManager.FOG_EXPLORE_FAR;
  /** 过渡进度 0~1（1 = 已到位，不再逐帧写雾） */
  private fogT = 1;
  /** 过渡时长（秒） */
  private fogDur = 1;

  /**
   * ★★ 启动雾过渡（2026-11-15 用户定调「不要一瞬间加回来太明显，到落地前变回正常」）。
   *  · 起飞（`setCoarseMode(true)`）：1.0s 渐变到航行档；
   *  · **按 F 进近**（`rushTerrain`）：1.6s 渐变回探索档 —— 进近有几秒，
   *    落地那一刻雾已经是正常范围，不会"触地闪一下"；
   *  · 落地完成（`setCoarseMode(false)`）：再确认一次（幂等，通常已经到位）。
   *  幂等：目标相同且未走完时只缩短时长，不重置起点（避免来回抖动）。
   */
  private startFogBlend(flying: boolean, dur: number): void {
    const fog = this.scene?.fog;
    if (!(fog instanceof THREE.Fog)) return;
    const toNear = flying ? ChunkManager.FOG_FLIGHT_NEAR : ChunkManager.FOG_EXPLORE_NEAR;
    const toFar = flying ? ChunkManager.FOG_FLIGHT_FAR : ChunkManager.FOG_EXPLORE_FAR;
    // 已完全到位 → 什么都不做
    if (fog.near === toNear && fog.far === toFar) {
      this.fogT = 1;
      return;
    }
    // 目标没变且正在过渡 → 只缩短时长，不重启（防"按一下 F 又被打断"来回跳）
    if (this.fogToNear === toNear && this.fogToFar === toFar && this.fogT < 1) {
      this.fogDur = Math.min(this.fogDur, Math.max(0.1, dur));
      return;
    }
    this.fogFromNear = fog.near;
    this.fogFromFar = fog.far;
    this.fogToNear = toNear;
    this.fogToFar = toFar;
    this.fogT = 0;
    this.fogDur = Math.max(0.1, dur);
  }

  /** ★ 逐帧推进雾过渡（update 每帧调用，航行/探索都走；smoothstep 缓入缓出） */
  private tickFogBlend(dt: number): void {
    if (this.fogT >= 1) return;
    const fog = this.scene?.fog;
    if (!(fog instanceof THREE.Fog)) return;
    this.fogT = Math.min(1, this.fogT + dt / this.fogDur);
    const t = this.fogT;
    const k = t * t * (3 - 2 * t);
    fog.near = this.fogFromNear + (this.fogToNear - this.fogFromNear) * k;
    fog.far = this.fogFromFar + (this.fogToFar - this.fogFromFar) * k;
  }

  // ============================================================
  // ★ 精细化闸门（2026-11-14 修「舰船落地卡顿」）
  //   精细地形的 program（顶面 46KB / 侧壁 43KB 片元着色器）在 AMD 驱动上
  //   首次编译需 5~6 秒。落地那一刻首次渲染精细地形 → three 同步查
  //   ACTIVE_UNIFORMS → 主线程死等 → 单帧冻结 12+ 秒。
  //   对策：program 在进战场时后台异步编译（驱动侧并行编译），编译完成前
  //   **保持粗块渲染** —— 落地不等编译，精细地块就绪后自动切入。
  // ============================================================
  /** 闸门是否打开（program 已编译完） */
  private fineGateOpen = true;
  /** 闸门关闭期间挂起的"切精细"请求 */
  private pendingFine = false;
  /**
   * ★ 降落期（按 F → 落地完成；用户定调：按 F 后只创细块、不创粗块）：
   *   · 精细地块照常异步装配（并行预装配）→ 落地时地形已就位；
   *   · 粗块**不新建**（已有粗块保留作视觉底）——此刻新建既抢 CPU
   *     又随即被精细顶掉；
   *   · 落地后（explore）由 endLandingPhase 关闭 → 恢复粗块+细块正常创建。
   */
  private landingWarmup = false;

  /** 关闭精细化闸门（program 未编译完 → 保持粗块） */
  closeFineGate(): void {
    this.fineGateOpen = false;
  }

  /** 打开精细化闸门 → 补做挂起的切精细 + 落地冲刺（落地冲刺窗口顺延重开） */
  openFineGate(): void {
    this.fineGateOpen = true;
    if (!this.pendingFine) return;
    this.pendingFine = false;
    this.setCoarseMode(false);
    this.rushUntil = performance.now() + ChunkManager.RUSH_SECONDS * 1000;
    this.assembleCooldownUntil = 0;
    this.applyPendingRush();
  }

  /** 请求切精细：闸门未开则挂起（就绪后自动切） */
  requestFineMode(): void {
    if (this.fineGateOpen) {
      this.setCoarseMode(false);
      return;
    }
    this.pendingFine = true;
  }

  /** 强制切精细（探索期用：必须有精细地形，物理/碰撞依赖它） */
  forceFineMode(): void {
    this.fineGateOpen = true;
    this.pendingFine = false;
    this.setCoarseMode(false);
    // 闸门期间挂起的落点冲刺一并补做（落点 3×3 强制构建）。
    this.applyPendingRush();
  }

  /** ★ 降落期结束（落地完成 → explore）：恢复粗块+细块正常创建流程 */
  endLandingPhase(): void {
    this.landingWarmup = false;
    // ★ 真正落地才收雾/收可见环（降落途中收会让整片地面白掉，见 setCoarseMode）
    this.startFogBlend(false, 1.2);
  }

  private coarseMat(): THREE.MeshBasicMaterial {
    this._coarseMat ??= new THREE.MeshBasicMaterial({ vertexColors: true });
    return this._coarseMat;
  }

  /** ★ 水面网格显隐（航行期隐藏：不渲染水、不跑水面 FFT 着色；停靠恢复）。
   *  新装配的 chunk 水网格按当前开关创建。
   *  ★ 2026-10-27：水面网格已迁到 **WaterStore（独立存储）**，本方法只做转发。 */
  setWaterVisible(v: boolean): void {
    this.water.setVisible(v);
  }

  /**
   * ★ 出生点基座预热队列（2026-11-14 用户定调「缓存只缓存出生点附近，
   *   不要和渲染放一起，1 秒一个 chunk 足够」）：
   *   进世界时按距离由近到远排好出生点 ±PREFETCH_RADIUS 的块；
   *   每 1 秒投递一块给归属 Worker 建基座（不回传几何，纯填缓存）。
   *   Worker 忙（挖坑/重建在途）时本拍让路 —— 交互永远优先于缓存。
   */
  private warmQueue: { cx: number; cz: number }[] = [];
  private warmAccum = 0;
  /** ★ 上次观察到的命中计数（挖坑中 → 暂停预热，避免 Worker 队列里冒出 0.5~1s 的基座任务） */
  private lastDigHits = 0;

  /** 排出生点预热队列（bootstrap 调一次；窗口固定，不随玩家移动） */
  private startBaseWarm(scx: number, scz: number): void {
    const R = ChunkManager.PREFETCH_RADIUS;
    const list: { cx: number; cz: number; d: number }[] = [];
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        list.push({ cx: scx + dx, cz: scz + dz, d: dx * dx + dz * dz });
      }
    }
    list.sort((a, b) => a.d - b.d);
    this.warmQueue = list.map(({ cx, cz }) => ({ cx, cz }));
    this.warmAccum = 0;
  }

  /** 每帧累计；满 1 秒且 Worker 空闲 → 投递一块基座预热 */
  private pumpBaseWarm(dt: number): void {
    if (!ChunkManager.CHUNK_CACHE_ENABLED) return;   // ★ chunk 缓存停用（见常量说明）
    if (this.warmQueue.length === 0) return;
    // ★ 航行期不预热（2026-11-14）：飞行时烘焙/粗块本身就在抢 Worker/CPU，
    //   再压一个「1 秒一块基座（单块 0.5~1s）」会直接拖慢主线程；落地后再补。
    if (this.coarseOnly) return;
    this.warmAccum += dt;
    if (this.warmAccum < 1) return;
    this.warmAccum = 0;
    if (!terrainPatch.isIdle()) return; // 破坏/重建优先：下一拍再试
    // ★★ 有块在排队/在装配 → 不预热（2026-11-15「细块加载不出来」）：
    //   warmBase 在 Worker 里同步建一整块基座（0.5~1s），会把真正的 chunk 构建请求
    //   堵在消息队列后面。预热永远让路给实际加载。
    if (this.queue.length > 0 || this.assembleQueue.length > 0) return;
    // ★ 正在挖坑（本拍有命中）→ 不投递：预热一块基座要 0.5~1s，会顶在挖坑请求前面
    if (digPerf.hits !== this.lastDigHits) {
      this.lastDigHits = digPerf.hits;
      return;
    }
    const job = this.warmQueue[0];
    const ok = terrainPatch.warmBase(
      this.raster.worldSeed, job.cx, job.cz,
      (ccx, ccz) => this.raster.getChunkData(ccx, ccz),
    );
    // 未投递（Worker 不可用 / 邻域未就绪）→ 保留队首，下拍重试
    if (ok) this.warmQueue.shift();
  }

  /** ★ 取证：区块慢帧日志节流（1s 最多一条） */
  private lastSlowLogMs = 0;
  /** ★ 取证：装配内部分项的上次快照（慢帧日志按窗口打印增量） */
  private diagPrevTM = 0;
  private diagPrevCG = 0;
  /** ★ 取证：本次 flushLazyGround（远期 chunk 补物理）耗时 */
  private lastLazyGroundMs = 0;

  /** ★ 区块段超 8ms 打印分项（1s 最多一条）——航行/探索两个出口都调 */
  private logSlowFrame(): void {
    if (chunkUpPerf.total <= 8) return;
    const now = performance.now();
    if (now - this.lastSlowLogMs <= 1000) return;
    this.lastSlowLogMs = now;
    const tm = digPerf.terrainMesh - this.diagPrevTM;
    const cg = digPerf.chunkGround - this.diagPrevCG;
    this.diagPrevTM = digPerf.terrainMesh;
    this.diagPrevCG = digPerf.chunkGround;
    console.info(
      `[chunk] 慢帧 total=${chunkUpPerf.total.toFixed(1)} drain=${chunkUpPerf.drain.toFixed(1)}`
      + ` terrainMesh=${tm.toFixed(1)} chunkGround=${cg.toFixed(1)}`
      + ` decor=${chunkUpPerf.decor.toFixed(1)} coarse=${chunkUpPerf.coarse.toFixed(1)}`
      + ` sync=${chunkUpPerf.sync.toFixed(1)} lod=${chunkUpPerf.lod.toFixed(1)}`
      + ` sweep=${chunkUpPerf.sweep.toFixed(1)} patch=${chunkUpPerf.patch.toFixed(1)}`
      + ` prefetch=${chunkUpPerf.prefetch.toFixed(1)}`
      + ` waterTier=${chunkUpPerf.waterTier.toFixed(1)} waterRebuild=${chunkUpPerf.waterRebuild.toFixed(1)}`
      + ` ground=${chunkUpPerf.ground.toFixed(1)} lazyGround=${this.lastLazyGroundMs.toFixed(1)}`,
    );
  }

  /** ★ 本帧「可推迟工作」是否已超软预算（见 FRAME_SOFT_BUDGET_MS 的分档说明） */
  private overSoftBudget(): boolean {
    return performance.now() - this.frameStartMs >= ChunkManager.FRAME_SOFT_BUDGET_MS;
  }

  /** 每帧驱动：玩家驱动的无限扩张 + 看门狗自愈 + 几何装配预算 */
  update(px: number, pz: number, dt: number, faceX = 0, faceZ = 0): void {
    const _tAll = performance.now();
    // ★ 帧内自适应起点（装配/装饰门控用，见 drainAssembleQueue）
    this.frameStartMs = performance.now();
    // ★ 雾过渡推进（起降两向渐变；必须在 coarseOnly 早退**之前** —— 航行期也要走）
    this.tickFogBlend(dt);
    // ★ 晶体碎块下落（一次性视觉；在早退前推动，任何阶段都能自然落地消失）
    this.tickCrystalShards(dt);
    this.flushBulletImpactBatch(); // 上帧被转场/早退中断时的保底提交
    // ★ 玩家位置（水面 LOD 判档用：按 body 到玩家的距离选粗/细）
    this.playerX = px; this.playerZ = pz;
    // ★ 水面档位巡检（玩家走近/走远 ⇒ 粗↔细切换）
    let _tw = performance.now();
    this.checkWaterTiers(dt);
    chunkUpPerf.waterTier = performance.now() - _tw; _tw = performance.now();
    // ★★ 水面几何**分帧增量重建**（每帧限量 ⇒ 装配期不再尖峰卡顿）
    this.drainWaterRebuildQueue();
    chunkUpPerf.waterRebuild = performance.now() - _tw;
    // ★ 热点 chunk 标记（玩家当前所在，用于降低该 chunk 重建节流间隔）
    this.markHotChunk(px, pz);
    // ★ 出生点基座预热（1 块/秒；与渲染/破坏解耦，窗口固定不随玩家移动）
    this.pumpBaseWarm(dt);
    // ★ 正前方三层（最高优先级；沿主轴方向分层、横向铺满，视角变化每帧重算）
    const fl = Math.hypot(faceX, faceZ);
    if (fl > 1e-4) {
      this.faceX = faceX / fl;
      this.faceZ = faceZ / fl;
    }
    this.frontKeys.clear();
    const ax = Math.abs(this.faceX), az = Math.abs(this.faceZ);
    if (ax > 1e-3 || az > 1e-3) {
      const alongX = ax >= az;
      const s = alongX ? (this.faceX >= 0 ? 1 : -1) : (this.faceZ >= 0 ? 1 : -1);
      const R = ChunkManager.BUILD_RADIUS;
      for (let k = 1; k <= ChunkManager.FRONT_LAYERS; k++) {
        // 先中间后两侧（预烘/装配优先顺序更顺路）
        for (let j = 0; j <= R; j++) {
          const offs = j === 0 ? [0] : [j, -j];
          for (const off of offs) {
            const cx = alongX ? this.hotPcx + s * k : this.hotPcx + off;
            const cz = alongX ? this.hotPcz + off : this.hotPcz + s * k;
            this.frontKeys.add(chunkKeyOf(cx, cz));
          }
        }
      }
    }
    // ★ 移动方向平滑（构建队列前向优先加权；站立时自然衰减归零）
    if (!Number.isNaN(this.moveLastPx)) {
      const mdx = px - this.moveLastPx, mdz = pz - this.moveLastPz;
      // ★ 玩家水平速度（水面换档冻结判据；跑动/载具 >8m/s 时不换档）
      this.playerSpeed = Math.hypot(mdx, mdz) / Math.max(1e-3, dt);
      if (mdx * mdx + mdz * mdz > 1e-4) {
        this.moveDirSmX += (mdx - this.moveDirSmX) * 0.25;
        this.moveDirSmZ += (mdz - this.moveDirSmZ) * 0.25;
      } else {
        this.moveDirSmX *= 0.9;
        this.moveDirSmZ *= 0.9;
      }
    }
    this.moveLastPx = px;
    this.moveLastPz = pz;
    // ★ 构建优先级参数（角色 chunk 第一/十字/前向；构建+装配共用）
    this.refreshBuildPriority();
    // ★ 烘焙缓存 LRU 淘汰（2s 一拍；在用块跳过）——长距离跑图防显存无界增长
    this.bakeTrimAccum += dt;
    if (this.bakeTrimAccum >= 2) {
      this.bakeTrimAccum = 0;
      trimBakeCache(ChunkManager.BAKE_CACHE_CAP, (cx, cz) => {
        const key = chunkKeyOf(cx, cz);
        if (this.meshes.has(key) || this.voidKeys.has(key)) return true;
        // ★ 排队中/待装配的块也算"在用"（2026-11-15「细块加载不出来」）：
        //   烘焙已就绪但还没装配的块不在 meshes 里，若被窗口淘汰掉贴图
        //   ⇒ 装配时拿到空图 ⇒ 该块永远出不来。
        if (this.queuedKeys.has(key)) return true;
        for (const a of this.assembleQueue) if (a.key === key) return true;
        return false;
      });
    }
    // ★ 粗块专属模式（航行）：只铺粗块（大半径、无物理/水面/装饰），不投细化
    chunkUpPerf.head = performance.now() - _tAll;
    if (this.coarseOnly) {
      const md = this.moveDirUnit();
      // ★ 动态前向阈值（2026-11-14）：飞得越快，正前方越需要提前铺好，
      //   否则前向锥永远追不上（实测 48m/s 时前向恒缺 130 格）。
      //   前向格数 = 基准 + 速度 × 前置时间 / 块边长，并封顶（防数据环过大）。
      this.coarseFwd = this.dynamicCoarseFwd();
      this.raster.updateChunks(px, pz, this.dataRadius(), md.x, md.z, this.coarseFwd);
      if (this.landingWarmup) {
        // ★ 降落期（用户定调）：只创细块、不创粗块 —— 精细地块异步装配，
        //   落地时直接就有精细地形；粗块此刻新建既抢 CPU 又随即被精细顶掉。
        //   已有粗块保留作视觉底，不销毁。
        this.assembleFineChunks(px, pz);
      } else {
        this.syncCoarse(px, pz);
        this.flushCoarseQueue();
        this.parkFarChunks(px, pz);
      }
      this.syncCoverage();
      chunkUpPerf.total = performance.now() - _tAll;
      this.logSlowFrame();
      return;
    }
    // ★ 优先级：地形修改（坑洞）重建排在帧首，先于地形创建（2026-09-08 用户定调）
    let _uT = performance.now();
    this.flushPatchRebuilds();
    let _uD = performance.now() - _uT;
    digPerf.upPatch += _uD; chunkUpPerf.patch = _uD; _uT = performance.now();
    // ★★ 数据环 + 构建投递：软预算内正常跑；超预算可让位，但**最多连压 2 帧**
    //   （保底：否则装配一块 20ms 的帧会让 sync 永久饿死 ⇒ 走位时地形不出）。
    if (this.overSoftBudget() && this.syncSkipStreak < 2) {
      this.syncSkipStreak++;
    } else {
      this.syncSkipStreak = 0;
      this.syncChunks(px, pz);
    }
    _uD = performance.now() - _uT;
    digPerf.upSync += _uD; chunkUpPerf.sync = _uD; _uT = performance.now();
    // ★ 预烘焙（分批次提前生成）：空闲时向构建环外一档逐拍投递（只烘不建）
    //   ★ 软预算超了就让位（自带 220ms 节拍 + 积压上限，晚一帧无感）
    if (!this.overSoftBudget()) this.prefetchChunks(px, pz, dt);
    _uD = performance.now() - _uT;
    digPerf.upPrefetch += _uD; chunkUpPerf.prefetch = _uD; _uT = performance.now();
    // ★ 装配预算（时间感知 + 首建限流）：每帧最多 1 块；单块耗时超预算 → 冷却 (耗时−预算)；
    //   首建遵守滚动窗口 ≤2（挖坑重建不受限、优先放行）
    this.drainAssembleQueue();
    _uD = performance.now() - _uT;
    digPerf.upDrain += _uD; chunkUpPerf.drain = _uD; _uT = performance.now();
    // ★ 物理分区 collider 原位换：帧预算排空（典型单分区同帧生效；
    //   多分区联动按 3/帧分摊 + 耗时预算，防单帧同步 cooking 尖峰）
    //   （2026-09-15：曾试过"近处优先"重排序，但队列插入序本就≈优先级序，
    //     收益微乎其微 → 保持 FIFO，避免无谓的行为变更。）
    //   ★ 先处理"远期 chunk 待补分区"：玩家靠近的 chunk 在此入队，本帧即可开换
    const _tlg = performance.now();
    this.flushLazyGround();
    this.lastLazyGroundMs = performance.now() - _tlg;
    if (this.host.updateGroundCell) {
      let g = ChunkManager.GROUND_CELL_PER_FRAME;
      const _tg = performance.now();
      while (g-- > 0 && this.groundCellQueue.size > 0) {
        // 已超时且本帧已换过至少一个 → 停止（保底第一个必换，物理滞后最小）
        if (g < ChunkManager.GROUND_CELL_PER_FRAME - 1 && performance.now() - _tg > ChunkManager.GROUND_CELL_BUDGET_MS) break;
        const firstKey = this.groundCellQueue.keys().next().value;
        if (firstKey === undefined) break;
        const c = this.groundCellQueue.get(firstKey)!;
        this.groundCellQueue.delete(firstKey);
        try {
          this.host.updateGroundCell(c.bodyId, c.slot, c.vertices, c.indices);
          digPerf.groundCount++;
        } catch (e) {
          console.error('[ChunkManager] 分区 collider 原位换失败（保留旧碰撞体）', e);
        }
      }
      digPerf.ground += performance.now() - _tg;
      chunkUpPerf.ground = performance.now() - _tg;
    }
    // ★ 延迟装饰补挂：地形重建结束后重贴地（此刻 levels 已落库、
    //   surfaceHeightAt 含有挖坑下探）→ props 落到新坑面，不再浮空。
    //   每帧预算个 chunk（同样带耗时冷却）；同 chunk 多任务以更强模式合并（full > props）。
    // ★ 2026-11-14 探针取证（落地后「很长一段时间 20 帧」）：装配与装饰原本**并行**，
    //   每帧 = 装配 1 块（10~30ms）+ 装饰 1 块（6~12ms，planDecor 3ms + buildDecorLayer 6ms）
    //   ⇒ 单帧叠加到 20~40ms，持续 27 块 ≈ 1~2 秒。
    //   改为**串行**：装配队列清空后才补装饰（地形先出，装饰晚 1~2 秒出现）。
    //   ★★ 2026-11-15：再加软预算门 —— 本帧已忙（挖坑/装配/水域吃掉 6ms）就整段让位；
    //   装饰视觉保留旧层（teardownDecorOnly 不再提前拆）⇒ 晚几帧补挂零观感代价。
    let d = (this.assembleQueue.length > 0 || this.overSoftBudget())
      ? 0 : ChunkManager.DECOR_PER_FRAME;
    const _tDec = performance.now();
    while (d-- > 0 && this.pendingDecorJobs.size > 0
      && performance.now() >= this.decorCooldownUntil) {
      const _td = performance.now();
      const first = this.pendingDecorJobs.keys().next().value;
      if (first === undefined) break;
      const j = this.pendingDecorJobs.get(first)!;
      this.pendingDecorJobs.delete(first);
      const group = this.meshes.get(first);
      if (!group) continue; // chunk 已被销毁或为虚空
      if (j.mode === 'props') {
        // ★ 脏区局部：只重排/重贴受影响道具层（围裙/台座/碰撞体不动）——§17.11
        this.resnapProps(j.cx, j.cz, group);
        digPerf.decorDrainProps += performance.now() - _td;
        this.applyDecorCooldown(_td);
        continue;
      }
      // ★ 整块重贴地：以当前 levels 重计划整个 chunk 的装饰（props Y 含下探）
      const _t1 = performance.now();
      const decor = this.planDecor(j.cx, j.cz);
      this.cacheDecorPlan(first, decor);
      const _t2 = performance.now();
      // ★ 先拆旧装饰层再建（否则同 group 二次补挂 → 两份装饰叠加，用户见「混乱」）
      // ★ 2026-11-14 修「装饰/植被闪一下」：改为**先建新层、再拆旧层**（同帧无缝替换），
      //   原「先拆后建」在拆完到建好之间有一帧空档 → 视觉上闪一下。
      //   植被 gust 条目须在 build **之前**注销（buildPropLayer 会重新注册；
      //   放到 build 之后会把新注册的条目一起清掉 → 植被不再响应子弹扫掠）。
      unregisterPlantGustChunk(j.cx, j.cz);
      // ★ 旧视觉层此刻仍在 group 里（挖坑 full 不再提前拆，见 teardownDecorOnly）：
      //   道具引用先作废；洞顶结构不属于装饰，保持原样。
      this.propLayers.delete(first);
      const decorLayer = this.buildDecorLayer(j.cx, j.cz, decor);
      if (decorLayer) group.add(decorLayer.layer);
      this.removeDecorLayers(group, decorLayer?.layer ?? null);
      const _t3 = performance.now();
      // ★ 与 assembleTableChunk 同构：碰撞体与围裙/台座刚体独立于装饰层有无
      this.createDecorColliders(j.cx, j.cz, decor);
      const _t4 = performance.now();
      this.createStructuralGround(j.cx, j.cz, decorLayer?.apronPhysics ?? null, decorLayer?.plinthPhysics ?? null);
      const _t5 = performance.now();
      digPerf.decorPlan += _t2 - _t1;
      digPerf.decorBuild += _t3 - _t2;
      digPerf.decorColliders += _t4 - _t3;
      digPerf.decorStruct += _t5 - _t4;
      digPerf.decorDrainFull += performance.now() - _td;
      this.applyDecorCooldown(_td);
    }
    chunkUpPerf.decor = performance.now() - _tDec;
    // ★ 看门狗：自愈一切"数据在、网格丢"的状态（Worker 被杀/消息丢失/
    //   装配异常等任何原因造成的空洞，0.5s 内补请求）
    // ★ 远景粗块（探索期：近处细化，远处粗块 LOD）
    //   ★ 降落期（按 F → 落地完成）例外：只创细块、不创粗块（用户定调）——
    //     粗块此刻新建既抢 CPU 又随即被精细顶掉；已有粗块保留作视觉底。
    chunkUpPerf.coarse = 0;
    // ★★ 粗块 = 最低优先：本帧有别的活（超软预算）就整段让位。
    //   探索期粗块只是远景补位（雾 200m 外），早一帧晚一帧看不见；
    //   落地/挖坑/装配期间让路反而让精确地形先出。
    if (!this.landingWarmup && !this.overSoftBudget()) {
      const _tCo = performance.now();
      this.syncCoarse(px, pz);
      this.flushCoarseQueue();
      chunkUpPerf.coarse = performance.now() - _tCo;
    }
    digPerf.upCoarse += performance.now() - _uT; _uT = performance.now();
    this.updatePropLod(px, pz);
    _uD = performance.now() - _uT;
    digPerf.upLod += _uD; chunkUpPerf.lod = _uD; _uT = performance.now();
    this.sweepChunks(px, pz, dt);
    this.syncCoverage();
    _uD = performance.now() - _uT;
    digPerf.upSweep += _uD; chunkUpPerf.sweep = _uD;
    chunkUpPerf.total = performance.now() - _tAll;
    this.logSlowFrame();
  }

  /** 构建环内"移动方向前方"的已建数量（前向优先阈值判定；5×5 环最多 25 次查表） */
  private forwardBuiltCount(dirX: number, dirZ: number): number {
    const R = ChunkManager.BUILD_RADIUS;
    let n = 0;
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        if (dx * dirX + dz * dirZ <= 0.1) continue; // 只统计前向格
        const key = chunkKeyOf(this.hotPcx + dx, this.hotPcz + dz);
        if (this.meshes.has(key) || this.voidKeys.has(key)) n++;
      }
    }
    return n;
  }

  /** ★ 地形光照可见性（每帧由 WorldMode.render 传入相机位置/前向）：
   *  视野锥（半角 75° + 距离余量）外的 chunk 材质标记 lightVisible=false，
   *  updateTerrainLighting/updateWallMaterialsLighting 跳过——进视野即恢复刷新。 */
  markLightVisibility(camX: number, camZ: number, fwdX: number, fwdZ: number): void {
    const fl = Math.hypot(fwdX, fwdZ) || 1;
    const fx = fwdX / fl, fz = fwdZ / fl;
    const cosLimit = Math.cos((75 * Math.PI) / 180);
    const maxD = ChunkManager.LIGHT_VISIBLE_DIST;
    for (const [key, vis] of this.terrainVisuals) {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      const dx = (cx * CHUNK_SIZE + CHUNK_SIZE / 2) - camX;
      const dz = (cz * CHUNK_SIZE + CHUNK_SIZE / 2) - camZ;
      const dl = Math.hypot(dx, dz) || 1;
      const on = dl < maxD && (dx / dl) * fx + (dz / dl) * fz > cosLimit;
      (vis.top.material as THREE.Material).userData.lightVisible = on;
      if (vis.wall) (vis.wall.material as THREE.Material).userData.lightVisible = on;
    }
  }

  /** ★ 装饰物距离 LOD 驱动（每帧 update 末尾）：可拾取小植被近桶 ⇄ 远桶（低模）。
   *  按 chunk 中心到玩家距离切换；只在大跨度变化时改 visibility（无每帧分配）。
   *  propLayer 懒收集进 WeakMap（chunk 重建/采集重挂 → 新 Object3D 自动重收集）。 */
  private updatePropLod(px: number, pz: number): void {
    if (this.propLayers.size === 0) return;
    for (const [key, entry] of this.propLayers) {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      const dx = (cx * CHUNK_SIZE + CHUNK_SIZE / 2) - px;
      const dz = (cz * CHUNK_SIZE + CHUNK_SIZE / 2) - pz;
      const d2 = dx * dx + dz * dz;
      // ★ 整组隐藏：远到任何实例都不可能进入可见带 → 不绘制（藏进雾里）
      const wantVisible = d2 <= ChunkManager.PROP_HIDE_DIST2;
      if (entry.visible !== wantVisible) {
        entry.visible = wantVisible;
        // ★ 2026-12-13 合批：植被已不在 chunk group 里（全局批池），改 wrapper.visible
        //   对它无效 ⇒ 必须同步批段（隐藏 = 段内写置死矩阵 / 恢复 = 按留存数据重写）。
        //   这就是"每 key 一个 draw call"之后唯一剩下的 chunk 级剔除手段：
        //   只有跨过 HIDE_DIST 才写一次矩阵，逐帧零成本。
        setPlantChunkVisible(cx, cz, wantVisible);
      }
      if (!wantVisible) continue;
      const wantNear = d2 <= ChunkManager.PROP_LOD_NEAR2;
      if (entry.userData.propLodBand === (wantNear ? 'near' : 'far')) continue;
      entry.userData.propLodBand = wantNear ? 'near' : 'far';
      let cached = this.propLodCache.get(entry);
      if (cached === undefined) {
        cached = this.collectPropLod(entry);
        this.propLodCache.set(entry, cached);
      }
      if (!cached) continue;
      for (const m of cached.near) m.visible = wantNear;
      for (const m of cached.far) m.visible = !wantNear;
    }
  }

  /** 收集某 propLayer（wrap 组或裸组）下的近/远桶 InstancedMesh；无 LOD 装饰返回 null */
  private collectPropLod(root: THREE.Object3D): { near: THREE.Object3D[]; far: THREE.Object3D[] } | null {
    const out = { near: [] as THREE.Object3D[], far: [] as THREE.Object3D[] };
    let any = false;
    root.traverse((o) => {
      const branch = (o as THREE.Mesh).userData?.decorLodBranch as string | undefined;
      if (branch === 'far') {
        out.far.push(o);
        any = true;
      } else if (branch === 'near') {
        out.near.push(o);
        any = true;
      }
    });
    return any ? out : null;
  }

  /** 首建节拍判定：距上一块首建交付 ≥ BUILD_RATE_MIN_INTERVAL_MS 才放行
   *  （降落冲刺窗口内全放行） */
  private allowFirstBuild(): boolean {
    // ★ 2026-11-14：冲刺窗口不再「无条件放行」，改为更快的节拍（150ms/块）。
    //   原 `return true` 会导致降落期每帧装配一块首建 → 持续 20FPS。
    const interval = performance.now() < this.rushUntil
      ? ChunkManager.RUSH_BUILD_INTERVAL_MS
      : ChunkManager.BUILD_RATE_MIN_INTERVAL_MS;
    return performance.now() - this.lastBuildStamp >= interval;
  }

  /** ★ 降落冲刺（WorldMode 进近调用）：立刻转细化 + 落点 3×3 强制构建，
   *  并在 `seconds` 秒内放开首建节流/在途闸门/装配预算——
   *  让"按下 F"的瞬间就开始实时细化装配（不再 0.7s 一块慢慢吞）。
   *  dirX/dirZ = 机头方向（"下一块"优先判定用）。 */
  rushTerrain(px: number, pz: number, dirX = 0, dirZ = 0, seconds = ChunkManager.RUSH_SECONDS): void {
    // ★ 雾：按 F 进近就开始往探索档收（1.6s；进近有几秒 ⇒ 落地前已恢复正常范围）。
    //   不能等落地完成（setCoarseMode(false)）才切 —— 那样触地瞬间会"啪"一下变灰。
    this.startFogBlend(false, 1.6);
    this.rushUntil = performance.now() + seconds * 1000;
    this.assembleCooldownUntil = 0;
    const l = Math.hypot(dirX, dirZ);
    if (l > 1e-3) {
      this.rushDirX = dirX / l;
      this.rushDirZ = dirZ / l;
    }
    // ★ 降落期（用户定调）：按 F 后**只创细块、不创粗块** —— 精细地块在后台
    //   并行装配 → 落地时地形已就位，不必现场装配（避免落地帧 25 块堆积的尖峰）；
    //   粗块此刻新建既抢 CPU 又随即被精细顶掉。
    this.landingWarmup = true;
    // ★ 切精细走闸门（2026-11-14）：program 未编译完时**保持粗块**，
    //   落地不等驱动编译（单帧冻结 12s）→ 精细地块就绪后自动切入。
    //   落点 3×3 的强制入队一并挂起（粗块模式下装配队列不推进 → 由闸门统一补做）。
    this.pendingRush = { px, pz };
    this.requestFineMode();
    if (this.fineGateOpen) this.applyPendingRush();
  }

  /** ★ 待执行的落地冲刺（闸门打开后补做：落点 3×3 强制构建 + 冲刺窗口） */
  private pendingRush: { px: number; pz: number } | null = null;

  /** 闸门打开后补做挂起的落地冲刺（落点 3×3 强制构建） */
  private applyPendingRush(): void {
    const r = this.pendingRush;
    if (!r) return;
    this.pendingRush = null;
    // ★ 2026-11-14 用户定调「按 F 后这些乱七八糟的都改为异步」：
    //   把数据环刷新 + 邻域接缝重建整段挪到下一帧 —— 按下 F 的那一帧只做
    //   状态切换（零阻塞），落地先看粗块，精细随预算队列慢慢补。
    requestAnimationFrame(() => this.applyPendingRushNow(r.px, r.pz));
  }

  private applyPendingRushNow(px: number, pz: number): void {
    // ★ 2026-09-30 修 F 卡顿：**不再同帧直建中心块**（planDecor+9 邻快照会成单帧长任务）——
    //   进近/落稳有几秒，全部交给预算化队列（rush 期预算提到 RUSH_BUDGET_MS），中心块最高优先。
    //   角色 Y 由 clampCharacter 按高度场驱动，不依赖地面先建好。
    if (this.testChunk || this.boss4D) { this.bootstrap(px, pz); return; }
    this.syncChunks(px, pz);
    this.markHotChunk(px, pz);
    // ★ 认领自预创建层的粗块此刻仍全部可见（setPrewarmedVisible(true) 点亮的）
    //   → 立即按雾距收紧，首帧不等 0.5s sweep（否则进场头几帧 draw call 爆表）
    this.applyCoarseVisibility(Math.floor(px / CHUNK_SIZE), Math.floor(pz / CHUNK_SIZE));
    this.enqueueChunk(Math.floor(px / CHUNK_SIZE), Math.floor(pz / CHUNK_SIZE), false);
  }

  /** 装饰补挂耗时冷却：本次超过预算 → 下一块推迟同等时间（把尖峰摊到后续帧） */
  private applyDecorCooldown(t0: number): void {
    const cost = performance.now() - t0;
    if (cost > ChunkManager.DECOR_BUDGET_MS) {
      this.decorCooldownUntil = performance.now() + (cost - ChunkManager.DECOR_BUDGET_MS);
    }
  }

  /** ★ 地图风格切换：重建全部已加载 chunk 的物理+视觉 */
  setStyle(boss4D: boolean): void {
    if (this.boss4D === boss4D) return;
    this.boss4D = boss4D;
    // ★ boss4D 小水体 FFT 幅度略降（坑水帘走 waterWaveY 不受影响）；
    //   标准世界保持 1.0（L0 涌浪 hRms 0.10m，水池内半个波长——"面的起伏"可见）
    sharedWaterMaterial.uniforms.uAmpScale.value = boss4D ? 0.6 : 1.0;
    sharedWaterMaterial.uniforms.uChopScale.value = boss4D ? 0.6 : 1.0;
    // ★ 作废在途标准烘焙；未建成的 key 重新按当前风格构建
    this.bakeGen++;
    this.clearCoarse();
    coarsePatch.clearCaches();   // ★ 粗池静态源缓存同换代
    terrainPatch.clearCaches(); // ★ 增量基座缓存随 chunk 数据换代作废
    waterSolve.clearCaches();   // ★ 水 worker 的静态源/水体增量状态同换代
    this.waterMaskCache.clear(); // ★ 水体位图随地形数据换代作废
    this.water.clear();         // ★ 水面独立存储：风格换代 ⇒ 旧水面全部作废（重建时再 set）
    this.geoInflight.clear();      // ★ 几何在途/待装配随风格换代作废
    this.assembleQueue.length = 0;
    this.pendingDecorJobs.clear(); // 延迟装饰随风格换代作废
    this.decorCache.clear();
    this.decorDirty.clear();
    this.propLayers.clear();
    this.groundCellQueue.clear(); // 物理原位换队列随风格换代作废
    this.lazyGround.clear();      // 远期待补分区同作废（几何/刚体都已换代）
    for (const p of this.pendingBakes.values()) this.enqueueChunk(p.cx, p.cz, false);
    this.pendingBakes.clear();
    // ★ 可见 + 虚空一并重建（虚空块不在 meshes 里，漏掉会永远悬空）
    const keys = new Set<number>([...this.meshes.keys(), ...this.voidKeys]);
    for (const key of keys) {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      if (boss4D) this.buildChunkMesh(cx, cz);          // boss4D 同步重建
      else this.requestStandardBake(cx, cz);            // 标准异步重建
    }
  }

  /** 完整清理（模式退出调用）：队列/在途作废 → 刚体 → 视觉 → 烘焙缓存 */
  dispose(): void {
    this.flushBulletImpactBatch();
    this.queue.length = 0;        // ★ 清空构建队列
    this.queuedKeys.clear();
    this.bakeGen++;
    this.clearCoarse();
    this.coverage.dispose();
    this._coarseMat?.dispose();
    this._coarseMat = null;

    coarsePatch.clearCaches();    // ★ 粗池静态源缓存同清
    // ★ 基座/静态源缓存**不随 dispose 清**（2026-11-14 用户定调）：
    //   dispose 发生在返回基地；真正的清空交给下一次 enter 的跨天判定
    //   （WorldMode.enter → terrainPatch.clearCaches()「每天清前一天的」），
    //   当天内再出击可复用。切风格由 setStyle 统一作废。
    //   范围本身由缓存窗口锁在舰船周围（只存周围块），内存不会无界增长。
    waterSolve.clearCaches();     // ★ 水 worker 缓存/水体增量状态同作废（水面与 levels 相关）
    this.waterMaskCache.clear();
    this.geoInflight.clear();     // ★ 几何在途/待装配随 dispose 作废
    this.assembleQueue.length = 0;
    this.pendingDecorJobs.clear(); // 延迟装饰随 dispose 作废
    this.warmQueue.length = 0;     // ★ 出生点预热队列随 dispose 作废
    this.warmAccum = 0;
    this.decorCache.clear();
    this.decorDirty.clear();
    this.propLayers.clear();
    this.groundCellQueue.clear(); // 物理原位换队列随 dispose 作废
    this.lazyGround.clear();      // 远期待补分区随 dispose 作废
    // ★ 在途烘焙全部作废（Worker 结果到达后因换代+scene 空被丢弃）
    this.pendingBakes.clear();
    for (const id of this.bodies.values()) {
      this.host.destroyGround(id);
    }
    this.bodies.clear();
    for (const ids of this.propBodies.values()) {
      for (const id of ids) this.host.destroyGround(id);
    }
    this.propBodies.clear();
    this.propRegistry.clear();
    // ★ 晶体碎块动画随 dispose 清场景（共享几何/材质保留）
    for (const s of this.shards) this.scene.remove(s.mesh);
    this.shards.length = 0;
    this.crystalShardPool.length=0;
    this.pendingPatches.clear();
    this.patchRebuilds.clear();
    for (const id of this.apronBodies.values()) {
      this.host.destroyGround(id);
    }
    this.apronBodies.clear();
    for (const id of this.plinthBodies.values()) {
      this.host.destroyGround(id);
    }
    this.plinthBodies.clear();
    for (const id of this.caveBodies.values()) {
      this.host.destroyGround(id);
    }
    this.caveBodies.clear();
    this.caveMeshes.clear();
    disposeCaveCapShared();
    for (const v of this.meshes.values()) {
      this.scene.remove(v);
      this.disposeVisual(v);
    }
    this.meshes.clear();
    this.voidKeys.clear();
    this.activated.clear();
    this.terrainVisuals.clear(); // ★ 原地更新登记随 dispose 作废
    this.water.dispose();        // ★ 水体独立存储：模式退出时统一释放（几何 + 容器）
    clearWallMaterialRegistry();   // ★ 侧壁材质注册表清空（材质已由 disposeVisual 释放）
    disposePropRenderers(); // ★ 装饰共享几何/材质统一释放（chunk 重建不释放）
    resetPlantGust(); // ★ 子弹扫掠扭曲状态全清（脏条目/引用防残留）
    disposeCementPlinthShared(); // ★ 台座共享几何/材质统一释放（模块级单例）
    disposeTileLabelCache(); // ★ 测试地图标牌纹理/材质统一释放（共享缓存唯一 dispose 点）
    // ★ 烘焙贴图缓存**不随 dispose 清**（2026-11-14 用户定调「跨天复用精细渲染 chunk」）：
    //   一局一套地图（seed 固定）→ 同一 chunk 的外观贴图跨天不变 → 留着下次直接用，
    //   省掉整段烘焙（canvas 绘制，最慢的一步）。容量由 trimBakeCache 的 LRU 硬封顶；
    //   换 seed 走页面 reload ⇒ 模块级缓存随之整体清空，无陈旧残留。
  }

  // ============================================================
  // 内部管线
  // ============================================================

  /**
   * ★ 看门狗（每 0.5s 一拍）：
   *   ① 在途烘焙超时（>8s = Worker 被杀/消息丢失）→ 释放占位；
   *   ② 加载环内"有数据、无网格、不在途、不在队"的 chunk → 补请求。
   * 二者合流：任何原因造成的空洞都会在下一拍自动重建成完整 chunk。
   */
  private sweepChunks(px: number, pz: number, dt: number): void {
    this.watchdogAccum += dt;
    // ★ 2026-11-14 修「跨 chunk 掉帧」：封存/解封从 0.5s 门控里提出来独立分帧。
    //   原实现挂在下方的 0.5s 门控之后 ⇒ 跨 chunk 时把一批 park/unpark 攒到同一帧
    //   （最多 6 封存 + 12 解封；每块含 scene.add + 5 次 setBodyEnabled + 水面可见性切换）
    //   → 单帧尖峰。现改为每 3 帧一拍、每拍各 3 块（约 60 块/秒），观感是"渐显"而非顿一下。
    if ((++this.sweepTick % 3) === 0) this.parkFarChunks(px, pz);
    if (this.watchdogAccum < 0.5) return;
    this.watchdogAccum = 0;

    const now = performance.now();
    for (const [key, p] of [...this.pendingBakes]) {
      if (now - p.t > 8000) {
        console.warn(`[ChunkManager] chunk(${p.cx},${p.cz}) 烘焙超时，释放占位待重试`);
        this.pendingBakes.delete(key);
      }
    }

    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    // ★ 注意：parkFarChunks 在 sweepChunks 顶部每 3 帧调用一次（跨 chunk 掉帧修复）

    if (this.boss4D) return; // boss4D 同步构建，不存在异步空洞
    if (this.testChunk) {      // ★ 测试地图：只自愈 chunk(0,0)。注意邻居的"数据"是烘焙快照的
      //   ensureData 邻域采样（不可见、无物理），不等于加载——若不加此守卫，
      //   sweep 会见"有数据无网格"而把 8 个邻居全部重建出来。
      const key = chunkKeyOf(0, 0);
      if (!this.meshes.has(key) && !this.voidKeys.has(key)
        && !this.pendingBakes.has(key) && !this.queuedKeys.has(key)) {
        this.requestStandardBake(0, 0);
      }
      return;
    }
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const cx = pcx + dx, cz = pcz + dz;
        const key = chunkKeyOf(cx, cz);
        if (this.meshes.has(key)) continue;
        if (this.pendingBakes.has(key)) continue;
        if (this.geoInflight.has(key)) continue;
        if (this.queuedKeys.has(key)) continue;
        if (!this.raster.getChunkData(cx, cz)) continue; // 数据未生成=本来就没排
        this.requestStandardBake(cx, cz);
      }
    }
  }

  /** ★ 卸载远处 chunk：视觉/地面物理/装饰碰撞实体/全部运行时索引一起销毁；
   *  chunk 数据与烘焙缓存保留 → 回程 syncChunks 命中缓存快速重建。
   *  ★ 在途请求同步作废，防晚到的 Worker 结果把已卸载 chunk"复活"。 */
  /** ★ 封存 chunk（>PARK_RADIUS）：视觉从场景摘除 + 刚体停用（保留对象/句柄/索引），
   *  回程 unparkChunk 瞬间恢复；不释放任何资源 */
  private parkChunk(key: number): void {
    const v = this.meshes.get(key);
    if (v) this.scene.remove(v);
    this.parkedKeys.add(key);
    // ★ 植被合批后不在 chunk group 里（全局批池）⇒ 摘 chunk 不会连带隐藏植被：
    //   必须显式把该 chunk 在批里的段清零（封存保留槽位，解封按留存数据瞬时重写）。
    setPlantChunkVisible(Math.floor(key / 8192) - 4096, (key % 8192) - 4096, false);
    // ★ 水面已独立存储（不在 chunk group 里）⇒ 封存**只隐藏、不删几何** ⇒ 回程瞬时恢复
    this.water.setChunkVisible(key, false);
    const bodyId = this.bodies.get(key);
    if (bodyId !== undefined) {
      this.host.setBodyEnabled?.(bodyId, false);
      // ★ 把地形分区从物理世界摘掉（2026-12-12 内存取证）：分区 trimesh 在 Rapier 里
      //   ≈0.5MB/个 × 9 ≈ 5MB/chunk；"玩家靠近才补建"的分区补建后从不回收
      //   ⇒ 物理世界 collider 只增不减（实测 78 秒涨到 457 个）。顶点数据留在 chunkCells。
      this.host.removeTileColliders?.(bodyId);
    }
    const props = this.propBodies.get(key);
    if (props) for (const id of props) this.host.setBodyEnabled?.(id, false);
    const apron = this.apronBodies.get(key);
    if (apron !== undefined) this.host.setBodyEnabled?.(apron, false);
    const plinth = this.plinthBodies.get(key);
    if (plinth !== undefined) this.host.setBodyEnabled?.(plinth, false);
    const cave = this.caveBodies.get(key);
    if (cave !== undefined) this.host.setBodyEnabled?.(cave, false);
  }

  /** ★ 解封 chunk（≤PARK_RADIUS）：视觉挂回场景 + 刚体启用（零重建、瞬时）；
   *  同时粗块退场（细化视觉回归） */
  private unparkChunk(key: number): void {
    this.parkedKeys.delete(key);
    this.dropCoarse(key);
    const v = this.meshes.get(key);
    if (v && !v.parent) this.scene.add(v);
    // ★ 植被合批：解封时把该 chunk 的段按留存实例数据重写（瞬时，不重建几何/不重排）
    setPlantChunkVisible(Math.floor(key / 8192) - 4096, (key % 8192) - 4096, true);
    // ★ 水面独立存储 ⇒ 解封只恢复可见性（几何一直在，不必重解）
    this.water.setChunkVisible(key, true);
    const body = this.bodies.get(key);
    if (body !== undefined) this.host.setBodyEnabled?.(body, true);
    // ★ 地形分区不在这里重建：**由物理档统一管**（parkFarChunks 里
    //   d ≤ PHYS_ACTIVE_RADIUS 才 rebuildTileColliders）——避免解封时把
    //   远处 chunk 的分区又塞回物理世界。
    const props = this.propBodies.get(key);
    if (props) for (const id of props) this.host.setBodyEnabled?.(id, true);
    const apron = this.apronBodies.get(key);
    if (apron !== undefined) this.host.setBodyEnabled?.(apron, true);
    const plinth = this.plinthBodies.get(key);
    if (plinth !== undefined) this.host.setBodyEnabled?.(plinth, true);
    const cave = this.caveBodies.get(key);
    if (cave !== undefined) this.host.setBodyEnabled?.(cave, true);
  }

  /**
   * ★ 分环双档巡检（2026-09-14）：近环弧面 0.125m、远环 0.25m（滞回带防抖）。
   *  档位变化 → 整 chunk 重建（enqueue(rebuild) → 标准烘焙 → replaceChunk 全套换新：
   *  几何/物理/装饰/水）。在途去重走 detailPending。
   */
  /** ★ 档位重建在途上限（2026-11-14 修「跨 chunk 掉帧」）：
   *  环边界一圈会有十几块同时跨档，原来全部并发 compute → 回调在同一帧
   *  批量 applyTerrainPatchInPlace（每块 5ms 级排列/上传）⇒ 单帧尖峰。
   *  限流后环边界是"逐块换装"，观感为渐变而非顿一下。 */
  private static readonly DETAIL_MAX_INFLIGHT = MOBILE_RUNTIME ? 1 : 2;
  /** 当前在途的档位重建数 */
  private detailInflight = 0;
  /** ★ 封存/解封巡检节拍（每 3 帧一拍：每帧都遍历 120 个 key 会白烧 CPU） */
  private sweepTick = 0;

  private updateChunkDetail(px: number, pz: number): void {
    if (this.meshes.size === 0) return;
    for (const key of this.meshes.keys()) {
      if (this.parkedKeys.has(key)) continue;
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      const d = this.chunkDistToPlayer(cx, cz, px, pz);
      const cur = this.chunkFineS.get(key) ?? FINE_S_NEAR;
      // ★ 双阈值 + 10m 滞回：≤60m 细弧；≥70m 粗弧；60~70m 保持现状
      let want = cur;
      if (d <= ChunkManager.DETAIL_NEAR_DIST) want = FINE_S_NEAR;
      else if (d >= ChunkManager.DETAIL_FAR_DIST) want = FINE_S_FAR;
      if (want === cur) continue;
      if (this.detailPending.has(key)) continue;
      // ★ 在途限流：超限的块本轮不发起（want 未记录 → 下一帧重新判定），
      //   把环边界一圈的整批换装摊成逐块，避免回调同帧集中 apply。
      if (this.detailInflight >= ChunkManager.DETAIL_MAX_INFLIGHT) continue;
      this.detailWant.set(key, want);
      this.detailPending.add(key);
      // ★ 只换地形（原地换装，装饰不动、不重烘焙）——见 requestDetailRebuild
      this.requestDetailRebuild(cx, cz, want);
    }
  }

  /**
   * ★ 档位重建（轻量，2026-09-14）：只重算地形几何（顶/壁/水 + 物理分区）并原地换装，
   *  **装饰层不动、不重烘焙**（复用破坏重建的 applyTerrainPatchInPlace，decorMode='none'；
   *  `applyGeoInPlace` Tier B 支持顶点布局漂移的整 geometry 替换，Mesh/材质保留）。
   *  原地换装不可用/失败 → 回退整 chunk 标准重建（detailWant 保留，落地时统一清账）。
   */
  private requestDetailRebuild(cx: number, cz: number, want: number): void {
    const key = chunkKeyOf(cx, cz);
    const gen = this.bakeGen;
    this.detailInflight++;   // 与下方 .finally 成对（compute 链只有这一个出口）
    const levels = this.raster.levelsOf(cx, cz);
    const readChunk = (ccx: number, ccz: number) => this.raster.getChunkData(ccx, ccz);
    terrainPatch
      .compute({ seed: this.raster.worldSeed, cx, cz, levels: new Uint8Array(levels), fineS: want }, readChunk)
      .then((geom) => {
        if (this.bakeGen !== gen) return; // 换代作废
        if (!this.meshes.has(key) || this.parkedKeys.has(key)) {
          // 目标已消失（销毁/封存）→ 清账
          this.detailPending.delete(key);
          this.detailWant.delete(key);
          return;
        }
        if (!geom) {
          // Worker 失败 → 回退整块标准重建（detailPending 保留 → 巡检不重复入队）
          this.enqueueChunk(cx, cz, true);
          return;
        }
        // ★ 物理恒粗档（与视觉档解耦）→ 档位切换物理分区不变，cells 传空跳过 collider 换装
        const ok = this.applyTerrainPatchInPlace(
          key, geom.top, geom.wall, geom.water, [],
          { top: geom.topBounds, wall: geom.wallBounds }, 'none',
        );
        if (ok) {
          this.chunkFineS.set(key, want);
          digPerf.detail++;   // ★ 档位换装成功（整块几何换过一次）
          const entry = this.terrainVisuals.get(key);
          if (entry) entry.fineS = want;
          this.detailPending.delete(key);
          this.detailWant.delete(key);
          return;
        }
        // 原地换装不可用（无分区宿主等）→ 回退整块标准重建
        this.enqueueChunk(cx, cz, true);
      })
      .catch(() => {
        this.detailPending.delete(key);
        if (this.meshes.has(key)) this.enqueueChunk(cx, cz, true);
      })
      .finally(() => { this.detailInflight = Math.max(0, this.detailInflight - 1); });
  }

  /** 玩家点到 chunk 矩形最近点的水平距离（米；点在块内 = 0） */
  private chunkDistToPlayer(cx: number, cz: number, px: number, pz: number): number {
    // ★ 2026-09-30 修分环双档失效：原口径 = 到 chunk **矩形**的距离 → 玩家贴着块边时
    //   70m 外（中心 ~100m）仍是 fineS=8（顶面 90~135k 三角，占渲染大头）。
    //   改**块心距**：≤60m 细弧 / ≥70m 粗弧 真正落在中环；实测 >60m 的块 top 90k→30k（3×）。
    const x0 = cx * CHUNK_SIZE, z0 = cz * CHUNK_SIZE;
    const dx = px - (x0 + CHUNK_SIZE / 2);
    const dz = pz - (z0 + CHUNK_SIZE / 2);
    return Math.hypot(dx, dz);
  }

  /** ★ 销毁 chunk（>DESTROY_RADIUS）：释放全部视觉/物理/索引（封存上限，防内存累积）；
   *  数据与烘焙缓存保留 → 回程 syncChunks 命中缓存重建。 */
  private destroyChunk(key: number): void {
    this.parkedKeys.delete(key);
    const v = this.meshes.get(key);
    if (v) {
      this.scene.remove(v);
      this.disposeVisual(v);
      this.meshes.delete(key);
    }
    this.voidKeys.delete(key);
    this.terrainVisuals.delete(key);
    // ★ 水面独立存储（不在 chunk group 里）⇒ 销毁 chunk **不删水几何**，
    //   只隐藏（地形没了，水面不能孤零零留着）；几何留在 WaterStore（LRU 淘汰），
    //   回程重建时由 water.set() 换新 ⇒ 顺带省掉一次重解。
    this.water.setChunkVisible(key, false);
    this.chunkFineS.delete(key);
    this.detailPending.delete(key);
    this.detailWant.delete(key);
    const body = this.bodies.get(key);
    if (body !== undefined) {
      this.host.destroyGround(body);
      this.bodies.delete(key);
    }
    const props = this.propBodies.get(key);
    if (props) {
      for (const id of props) this.host.destroyGround(id);
      this.propBodies.delete(key);
    }
    this.propRegistry.delete(key);
    const apron = this.apronBodies.get(key);
    if (apron !== undefined) {
      this.host.destroyGround(apron);
      this.apronBodies.delete(key);
    }
    const plinth = this.plinthBodies.get(key);
    if (plinth !== undefined) {
      this.host.destroyGround(plinth);
      this.plinthBodies.delete(key);
    }
    const cave = this.caveBodies.get(key);
    if (cave !== undefined) {
      this.host.destroyGround(cave);
      this.caveBodies.delete(key);
    }
    this.caveMeshes.delete(key);
    // 运行时索引/缓存清理（装饰计划确定性重算，回程自动重建）
    this.decorCache.delete(key);
    this.propLayers.delete(key);
    this.decorDirty.delete(key);
    this.activated.delete(key);
    this.pendingDecorJobs.delete(key);
    // ★ 释放留存的分区几何（chunk 已销毁 ⇒ 回程会重新烘焙）
    this.physTier.drop(key);
    // 在途请求作废
    this.queuedKeys.delete(key);
    this.geoInflight.delete(key);
    // ★ 释放 worker 侧基座几何缓存（2026-12-12 内存取证）：基座每台 Worker 一份
    //   （实测 5.2MB/chunk）⇒ 不释放则 worker 内存只增不减（W缓存实测封顶 235MB/143 块）。
    //   回程重建走正常 compute（miss ⇒ 重算）。
    {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      terrainPatch.dropChunk(this.raster.worldSeed, cx, cz);
    }
    for (let i = this.assembleQueue.length - 1; i >= 0; i--) {
      if (this.assembleQueue[i].key === key) this.assembleQueue.splice(i, 1);
    }
  }

  /**
   * ★ 精细地块装配（每帧预算化）：与烘焙结果到达并行。
   *   精细分支与**降落期预装配**共用此方法（单一判据源）。
   */
  private drainAssembleQueue(): void {
    // ★ 装配预算（时间感知 + 首建限流）：每帧最多 1 块；单块耗时超预算 → 冷却 (耗时−预算)；
    //   首建遵守滚动窗口 ≤2（挖坑重建不受限、优先放行）
    this.lastAssembleMs = 0;
    // ★ 2026-11-14 帧内自适应门控（用户反馈「降落期还有高峰」）：
    //   单块装配 10~30ms，若直接叠加在本帧已用的 15ms 之上就是 45ms 尖峰。
    //   本帧（chunks.update 起算）已超 12ms 就跳过装配，留到下一帧 ——
    //   装配总进度不变，只是不再把两个重活压进同一帧。
    const urgent=this.assembleQueue.some(q=>q.interactive);
    if (!urgent&&this.frameStartMs > 0 && performance.now() - this.frameStartMs > 8) return;
    let n = ChunkManager.ASSEMBLE_PER_FRAME;
    // 玩家结果先越过背景装配冷却，但每帧仍只上一个地形块，避免整帧同步重建。
    while (n-- > 0 && this.assembleQueue.length > 0
      && (urgent || performance.now() >= this.assembleCooldownUntil)) {
      // ★ 装配顺序 = 构建优先级（角色所在 chunk 第一；用户定调 2026-09-12）：
      //   装配队列按 bake 结果**到达顺序**堆积，若按 FIFO 装配，角色 chunk 会被
      //   先到的远处结果插队 → 这里按 buildPriorityScore 选出最高优先级项。
      //   首建限流时只放行重建（decor===null，挖坑链路）；没有则本帧停装。
      const onlyRebuild = !this.allowFirstBuild();
      let idx = -1, bestScore = Infinity, bestInteractive=false;
      for (let i = 0; i < this.assembleQueue.length; i++) {
        const q = this.assembleQueue[i];
        if (onlyRebuild && q.decor !== null) continue;
        const sc = this.buildPriorityScore(q.cx, q.cz);
        const priority=!!q.interactive;
        if ((priority&&!bestInteractive)||(priority===bestInteractive&&sc<bestScore)) {bestInteractive=priority;bestScore=sc;idx=i;}
      }
      if (idx === -1) break;
      const a = this.assembleQueue.splice(idx, 1)[0];
      // ★ 卸载范围外作废：unload 后晚到的 Worker 结果/队列项不再装配（防复活）
      if (Math.max(Math.abs(a.cx - this.hotPcx), Math.abs(a.cz - this.hotPcz)) > ChunkManager.PARK_RADIUS) {
        this.geoInflight.delete(a.key);
        continue;
      }
      this.geoInflight.delete(a.key);
      const _ta = performance.now();
      if (a.decor === null || a.deferDecor) {
        // ★ 首建/破坏重建统一走增量地形：只挂 top/wall/water + trimesh。
        //   装饰按脏区模式处理（none=不动 / props=只重贴道具 / full=整块重贴）。
        //   2026-09-09：挖坑重建优先原地更新（attr 写入 + 分块 collider 原位换）
        const mode = a.decorMode ?? 'full';
        const _tr = performance.now();
        this.rebuildTerrainOnly(a.cx, a.cz, a.maps, a.top, a.wall, a.water, a.cells, a.bounds, mode);
        if (a.decor === null) digPerf.assemble += performance.now() - _tr; // 破坏重建（挖坑）路径
      } else {
        // ★★ 首建拆两段（2026-11-15「装配单块 11~36ms」）：
        //   本帧只做地形/物理/水；装饰与结构（实例化 + 实体碰撞 + 围裙/台座/洞顶）
        //   通常是大头，交给预算化的装饰队列在后续帧补 ⇒ 单帧不再有 36ms 尖峰。
        this.assembleTableChunk(a.cx, a.cz, a.maps, a.decor, a.top, a.wall, a.water, a.cells, a.bounds, true);
        this.queueDecorJob(a.cx, a.cz, a.maps, 'full');
      }
      if (a.decor !== null && a.deferDecor) this.lastBuildStamp = performance.now();
      const _cost = performance.now() - _ta;
      this.lastAssembleMs = _cost;
      // ★ 全功率档不设冷却（高速移动宁可吃帧重也要连续交付地形）
      if (_cost > ChunkManager.ASSEMBLE_BUDGET_MS) {
        this.assembleCooldownUntil = performance.now() + (_cost - ChunkManager.ASSEMBLE_BUDGET_MS);
      }
    }
  }

  /**
   * ★ 降落期精细地块预装配：粗块照铺的同时，投精细构建并装配
   *   → 烘焙（Worker 异步）与装配与降落**并行** → 落地时精细已就位。
   *   用户定调：落地瞬间用粗块顶，精细地块异步加载。
   */
  private assembleFineChunks(px: number, pz: number): void {
    this.flushPatchRebuilds();
    this.syncChunks(px, pz);
    this.drainAssembleQueue();
  }

  private syncChunks(px: number, pz: number): void {
    if (this.testChunk) {
      // ★ 测试地图：坐标钳在出生 chunk 内 + loadRadius 0 → 永远只有 chunk(0,0)
      const cx0 = Math.min(CHUNK_SIZE - 1, Math.max(1, px));
      const cz0 = Math.min(CHUNK_SIZE - 1, Math.max(1, pz));
      const added0 = this.raster.updateChunks(cx0, cz0, 0);
      for (const { cx, cz } of added0) this.enqueueChunk(cx, cz, false);
      this.processQueue();
      return;
    }
    // ★ 数据环 = 预烘焙半径（±3 = 7×7），构建环另按 BUILD_RADIUS 取
    //   ★ 移动方向优先（用户定调）：方向上的数据块先加载
    const mdir = this.moveDirUnit();
    const added = this.raster.updateChunks(px, pz, this.dataRadius(), mdir.x, mdir.z);
    // 数据新增 → 已有网格的 3×3 邻域变了 → 接缝重建（排在新建之后处理）
    for (const { cx, cz } of added) {
      for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nkey = chunkKeyOf(cx + nx, cz + nz);
        if (this.meshes.has(nkey)) {
          this.enqueueChunk(cx + nx, cz + nz, true);
        }
      }
    }
    // ★ 构建环（玩家 ±BUILD_RADIUS）：不依赖 added 列表——数据早已生成而 chunk
    //   尚未建成的（跨区后回到旧区域/预烘焙环进入视野）同样会被补齐
    const R = ChunkManager.BUILD_RADIUS;
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const cx = pcx + dx, cz = pcz + dz;
        const key = chunkKeyOf(cx, cz);
        if (this.meshes.has(key) || this.voidKeys.has(key)) continue;
        if (this.pendingBakes.has(key) || this.geoInflight.has(key)) continue;
        if (!this.raster.getChunkData(cx, cz)) continue;
        this.enqueueChunk(cx, cz, false);
      }
    }
    this.processQueue();
  }

  private enqueueChunk(cx: number, cz: number, rebuild: boolean): void {
    const key = chunkKeyOf(cx, cz);
    if (this.queuedKeys.has(key)) return;
    // 已建（可见或虚空，如出生区强制构建）
    if (!rebuild && (this.meshes.has(key) || this.voidKeys.has(key))) return;
    this.queuedKeys.add(key);
    this.queue.push({ cx, cz, rebuild });
  }

  /**
   * 每帧按时间预算消化构建队列。
   * ★ Boss4D 同步构建；标准风格走异步烘焙（本循环只做快照提取+投递，
   *   重计算在 Worker——单帧不再有"首项必建"的烘焙尖峰）。
   */
  private processQueue(): void {
    if (this.queue.length === 0) return;
    const t0 = performance.now();
    // ★ 优先级：坑洞重建在途/待投时压缩地形创建预算（地形创建优先级不高——
    //   2026-09-08 用户定调），把主线程+烘焙 worker 让给地形修改链路
    const patching = this.patchRebuilds.size > 0 || this.pendingPatches.size > 0;
    const budget = (performance.now() < this.rushUntil ? ChunkManager.RUSH_BUDGET_MS : ChunkManager.BUILD_BUDGET_MS) * (patching ? 0.5 : 1);
    while (this.queue.length > 0 && performance.now() - t0 < budget) {
      // ★ 在途闸门：构建类烘焙在途 ≤ BUILD_INFLIGHT_MAX
      //   （跨区新增一片/接缝重建批量时不再把多个烘焙任务同帧塞进 worker → 无爆发）
      //   ★ 降落冲刺窗口内放宽到 RUSH 上限（进近时限内把落点区铺出来）
      const inflightMax = performance.now() < this.rushUntil
        ? ChunkManager.BUILD_INFLIGHT_MAX_RUSH
        : ChunkManager.BUILD_INFLIGHT_MAX;
      if (!this.boss4D && this.countBuildInflight() >= inflightMax) break;
      // ★ 构建优先级（buildPriorityScore）：角色 chunk 绝对第一 → 正前方三层
      //   → 十字臂（对角惩罚）→ 前向加权 → 最近优先
      let best = 0, bestScore = Infinity;
      for (let i = 0; i < this.queue.length; i++) {
        const it = this.queue[i];
        const score = this.buildPriorityScore(it.cx, it.cz);
        if (score < bestScore) { bestScore = score; best = i; }
      }
      const item = this.queue.splice(best, 1)[0];
      const key = chunkKeyOf(item.cx, item.cz);
      this.queuedKeys.delete(key);
      if (this.boss4D) {
        if (item.rebuild) {
          // 可能已不在视野/已被销毁：有 mesh 才重建
          if (this.meshes.has(key)) this.buildChunkMesh(item.cx, item.cz);
        } else {
          this.buildChunkMesh(item.cx, item.cz);
        }
      } else {
        // 标准风格：重建与新建同走异步烘焙（结果到达后 replaceChunk 换装）
        if (!item.rebuild || this.meshes.has(key)) {
          this.requestStandardBake(item.cx, item.cz);
        }
      }
    }
  }

  /** 构建类（非预烘焙）在途数——processQueue 的闸门依据 */
  private countBuildInflight(): number {
    let n = 0;
    for (const p of this.pendingBakes.values()) if (!p.bakeOnly) n++;
    return n;
  }

  /** ★ 每拍卸载预算：远的优先（销毁/封存），防跨区一步销毁十几块的帧尖峰 */
  private static readonly UNLOAD_PER_SWEEP = 3;
  /** ★ 每拍迁移多少个「档位不对」的粗块（航行 2m ↔ 落地 4m 的渐进重建） */
  private static readonly COARSE_TIER_PER_SWEEP = 4;
  /** ★ 解封预算（回程回填视觉；超限下拍继续） */
  private static readonly UNPARK_PER_SWEEP = 3;
  /**
   * ★★ 物理活跃半径（chunk 数）：**只有玩家脚下这一圈保留地形分区 collider**，
   *   圈外的分区从物理世界摘掉（"较远处的不启用"，用户定 2026-12-12）。
   *   理由：分区 trimesh ≈0.5MB/个 × 9 分区 ≈ 5MB/chunk；视觉封存半径 3 环（49 块）
   *   若都带物理 ⇒ 常驻 ~250MB WASM，且补建后从不回收 ⇒ 只增不减。
   *   ★ 安全性同 LAZY_GROUND：角色 Y 由 clampCharacter 按 raster 高度场驱动，
   *   **不依赖地面刚体** ⇒ 摘掉远处分区不会让人掉下去；回程/走近时逐分区重建。
   */
  private static readonly PHYS_ACTIVE_RADIUS = 1;

  /** ★ 远处全量 chunk 封存/解封/销毁（探索期由 sweepChunks 每 0.5s 调用；
   *  飞行粗块期每帧调用）：按距离降序 + 每拍预算化，防单帧批量 dispose 尖峰 */
  private parkFarChunks(px: number, pz: number): void {
    this.updateChunkDetail(px, pz); // ★ 分环双档巡检（先于封存：只处理存活网格）
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    // ★ 封存锚点 = 舰船（host 提供；缺省 = 锚玩家 ⇒ 退化成旧行为）
    const anchor = this.host.parkAnchorChunk?.() ?? null;
    const parkR = ChunkManager.PARK_RADIUS;
    const destroyR = ChunkManager.DESTROY_RADIUS;
    const destroys: { key: number; d: number }[] = [];
    const parks: { key: number; d: number }[] = [];
    const unparks: { key: number; d: number }[] = [];
    for (const key of [...this.meshes.keys(), ...this.voidKeys]) {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      const d = Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz));
      // ★ 物理档（与视觉档解耦）：**玩家脚下 PHYS_ACTIVE_RADIUS 圈 + 舰船周围同半径**
      //   保留地形分区，其余圈外摘掉（"较远处的不启用"，用户定 2026-12-12）。
      //   理由：分区 trimesh ≈0.5MB/个 × 9 分区 ≈ 5MB/chunk；补建后从不回收
      //   ⇒ 物理世界 collider 只增不减（实测 78 秒涨到 457 个）。
      //   ★ 够用的依据（2026-12-12 核实）：Rapier 地形 collider 只被两处消费
      //   ——① 子弹**落地**的碰撞事件（只需覆盖玩家与敌人的活动范围）
      //   ——② 索敌遮挡射线（只关心墙/掩体这类 fixed cuboid，不依赖地形）。
      //   玩家/敌人高度查询走 raster 高度场，子弹命中敌人/装饰物走逻辑判定 ⇒ 不依赖地形刚体。
      const inPhys = d <= ChunkManager.PHYS_ACTIVE_RADIUS
        || (anchor !== null
          && Math.max(Math.abs(cx - anchor.cx), Math.abs(cz - anchor.cz)) <= ChunkManager.PHYS_ACTIVE_RADIUS);
      if (inPhys) {
        if (this.physTier.isOff(key)) {
          const bodyId = this.bodies.get(key);
          if (bodyId !== undefined) this.physTier.markOn(key, bodyId, this.groundCellQueue);
        }
      } else if (!this.physTier.isOff(key)) {
        const bodyId = this.bodies.get(key);
        if (bodyId !== undefined) {
          this.host.removeTileColliders?.(bodyId);
          // ★★ 同时清掉队列里该 body 的**待补分区**：否则排空时又把它们建回来
          //   ⇒ 摘了又建，永远摘不干净（实测 238 个分区下不来）。
          const base = bodyId * 1024;
          for (const qk of [...this.groundCellQueue.keys()]) {
            if (qk >= base && qk < base + 1024) this.groundCellQueue.delete(qk);
          }
          // ★ 也清掉"待补分区"表：否则玩家再走近时 flushLazyGround 又把它塞回队列
          //   （重建由 markOn 从 chunkCells 负责，不依赖 lazyGround）。
          this.lazyGround.delete(key);
          this.physTier.markOff(key);
        }
      }
      if (d > destroyR) {
        destroys.push({ key, d });
      } else if (d > parkR) {
        // ★ 封存锚在**舰船**（用户定 2026-12-12："只封存舰船所在周围的 chunk"）：
        //   玩家走过、且不在舰船保留区的地方 → **直接销毁**（不留封存缓冲），
        //   这样内存不随行走距离增长。舰船周围的那一圈才封存保留（回程看得见岛）。
        const da = anchor
          ? Math.max(Math.abs(cx - anchor.cx), Math.abs(cz - anchor.cz))
          : 0;
        if (anchor && da > ChunkManager.SHIP_PARK_RADIUS) {
          destroys.push({ key, d });
        } else if (!this.parkedKeys.has(key)) {
          parks.push({ key, d });
        }
      } else if (this.parkedKeys.has(key)) {
        unparks.push({ key, d });
      }
    }
    destroys.sort((a, b) => b.d - a.d); // 最远先卸
    parks.sort((a, b) => b.d - a.d);
    for (let i = 0; i < destroys.length && i < ChunkManager.UNLOAD_PER_SWEEP; i++) {
      this.destroyChunk(destroys[i].key);
    }
    for (let i = 0; i < parks.length && i < ChunkManager.UNLOAD_PER_SWEEP; i++) {
      this.parkChunk(parks[i].key);
    }
    // ★ 解封最近优先（用户定调）：回程时角色所在 chunk 先挂回视觉，
    //   而不是按 Map 迭代序（否则附近已解封一半、脚下还是粗块）
    unparks.sort((a, b) => a.d - b.d);
    for (let i = 0; i < unparks.length && i < ChunkManager.UNPARK_PER_SWEEP; i++) {
      this.unparkChunk(unparks[i].key);
    }
    // 粗块同样按范围剔除（超出粗块环 +1 即销毁重建；同样预算化）
    let coarseBudget = ChunkManager.UNLOAD_PER_SWEEP;
    for (const key of [...this.coarseMeshes.keys()]) {
      if (coarseBudget <= 0) break;
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      // ★ 各向异性：基准方环 + 航行前向锥内都保留；锥外（含正后方）超出才丢
      const rdx = cx - pcx, rdz = cz - pcz;
      // ★ 探索期只保留 ±(EXPLORE+1)：落地后不再维持航行期的 ±8 大范围粗块
      const keepR = this.coarseOnly || this.landingWarmup
        ? ChunkManager.COARSE_RADIUS + 1
        : ChunkManager.COARSE_RADIUS_EXPLORE + 1;
      if (!this.inCoarseRing(rdx, rdz) && Math.max(Math.abs(rdx), Math.abs(rdz)) > keepR) {
        this.dropCoarse(key);
        coarseBudget--;
      }
    }
    // ★ 档位迁移（航行 2m ↔ 落地 4m）：**先算好新档几何，再同帧替换** ——
    //   绝不能「先丢后建」（那是十几次 worker 往返的空洞，观感就是整片地形没了）。
    //   旧网格在新几何到达前一直可见，替换发生在同一帧 → 不露缝。
    //   方向：升档（cell 变小）近的先行（脚下先变细）；降档远的先行（近处马上
    //   被细化块盖掉，不值得重建）。
    {
      const want = this.coarseCellNow;
      const stale: { key: number; cx: number; cz: number; d: number; from: number }[] = [];
      for (const [key, g] of this.coarseMeshes) {
        // 预创建块没打档位标 → 视为落地最粗档（它就是在落地态预建的）
        const cell = (g.userData.coarseCell as number | undefined) ?? COARSE_CELL_LAND;
        if (cell === want) continue;
        if (this.coarseQueue.has(key)) continue;
        const cz = (key % 8192) - 4096;
        const cx = Math.floor(key / 8192) - 4096;
        stale.push({ key, cx, cz, d: Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)), from: cell });
      }
      if (stale.length > 0) {
        const up = want < stale[0].from;
        stale.sort((a, b) => (up ? a.d - b.d : b.d - a.d));
        const n = this.landingWarmup ? 0 : Math.min(
          ChunkManager.COARSE_TIER_PER_SWEEP - this.coarseQueue.tierCount, stale.length);
        for (let i = 0; i < n; i++) {
          const s = stale[i];
          this.coarseQueue.submit(s.key, true, () => coarsePatch.compute(
              {
                seed: this.raster.worldSeed, cx: s.cx, cz: s.cz,
                palette: this.chunkPalette(s.cx, s.cz), coarseCell: want,
              },
              (a, b) => this.raster.getChunkData(a, b),
            ), geom => this.buildCoarseMesh(s.cx, s.cz, geom, true));
        }
      }
    }
    // ★ 粗块可见性按雾距收紧（每拍一次）：预创建 ±8 全可见时 578 次绘制，
    //   雾外部分纯白烧 → 压到 ±COARSE_VISIBLE_RADIUS 环（≈162 次）。
    this.applyCoarseVisibility(pcx, pcz);
    // ★ 探索期兜底：把「已被精细块覆盖」的未认领预创建粗块清掉（防双层地形）
    if (!this.coarseOnly) this.reclaimPrewarmedOverFine();
  }

  // ============================================================
  // ★ 粗块管线（地图两级构建第一级）
  // ============================================================

  /** 数据环半径（异步预取范围）：粗块取数需要 → 取粗块半径+1。
   *  ★ 不再跟随动态前向半径增长（2026-11-14）：粗块请求已用 ensureData 同步
   *     补数据（见 requestCoarse），异步数据环无需覆盖整个前向锥 ——
   *     否则数据驻留涨到 40×40 块，异步加载（6 块/帧）反成拖累。 */
  private dataRadius(): number {
    return Math.max(ChunkManager.PREFETCH_RADIUS, ChunkManager.COARSE_RADIUS + 1);
  }

  /** ★★ 粗块范围判定（2026-11-15 重写为「预测路径」口径）：
   *  ① 近环（可见环 +1 格，探索期 = ±COARSE_RADIUS）：整圈都要 —— 掉头/横滚不露空洞；
   *  ② 预测点邻域（平滑方向 × 前向格数 × ±2 格）：飞机将来会飞到的位置；
   *  ③ 飞行方向带（长 coarseFwd、半宽 COARSE_BAND_HALF）：将来会经过的路径。
   *  ⇒ 不再为 ±8 方环的**侧后方**白建（那里在雾 360m 外，永远看不见）。 */
  private inCoarseRing(dx: number, dz: number, dirX = this.coarseDirX, dirZ = this.coarseDirZ): boolean {
    // ① 当前近环（可见环 +1 格余量）：整圈必须有 —— 掉头/横滚时不会瞬间露空洞。
    //   ★ 探索期维持原口径 ±COARSE_RADIUS（那边 coarseFwd=0，走不到 ②③）。
    const near = this.coarseOnly
      ? ChunkManager.COARSE_VISIBLE_RADIUS_FLIGHT + 1
      : ChunkManager.COARSE_RADIUS;
    if (Math.max(Math.abs(dx), Math.abs(dz)) <= near) return true;
    const fwd = dx * dirX + dz * dirZ;
    const lat = Math.abs(-dx * dirZ + dz * dirX);
    // ② 预测点邻域（★ 位置预测）：飞机按当前平滑方向 × 前向格数，将来会飞到那里。
    if (this.coarseFwd > 0) {
      const pdx = Math.round(dirX * this.coarseFwd);
      const pdz = Math.round(dirZ * this.coarseFwd);
      if (Math.max(Math.abs(dx - pdx), Math.abs(dz - pdz)) <= ChunkManager.COARSE_PREDICT_R) return true;
    }
    if (this.coarseFwd <= near) return false;
    // ③ 飞行方向带（只补将来路径；带外的侧后不再白建 —— 那里在雾外，看不见）
    return fwd > 0 && fwd <= this.coarseFwd && lat <= ChunkManager.COARSE_BAND_HALF;
  }

  /**
   * ★ 动态粗块前向半径（格）
   *   飞得越快 → 正前方越要提前铺好，否则前向锥永远追不上（2026-11-14 实测：
   *   48m/s 直飞时前向恒缺 130 格，玩家正前方长期是空洞）。
   *   判据：前向距离 = 速度 × 前置时间（留出铺块时间）÷ 块边长，
   *   叠加基准延伸，并封顶（防数据环过大拖慢数据加载）。
   *   ★ 速度取**飞行速度上限**（travelConfig.flightThrottleMax）而非当前速度
   *     （2026-11-14 用户反馈）：按当前速度算，起步 24m/s → 阈值偏小 →
   *     初期铺不够、正前方是空洞；等速度涨到 48 才铺满 → 前期体验差。
   *     上限口径：一开机就按最快能飞到的速度给足覆盖。
   */
  private dynamicCoarseFwd(): number {
    const base = ChunkManager.COARSE_FWD_RADIUS;
    const lead = (travelConfig.flightThrottleMax * ChunkManager.COARSE_FWD_LEAD_SEC) / CHUNK_SIZE;
    return Math.min(
      ChunkManager.COARSE_FWD_MAX,
      Math.max(base, Math.ceil(base + lead)),
    );
  }

  /**
   * ★★ 斜飞系数（2026-11-15 用户「粗块加载做点斜着飞的优化」）。
   *
   *  几何事实：chunk 是轴对齐网格。
   *   · 直飞跨一格 → 只需补**一侧边** `2R+1 = 17` 块；
   *   · 斜飞（对角）跨一格 → 同时跨两个轴 → 要补**两条边** `17+17-1 = 33` 块。
   *  而请求/装配额度（数据 5、装配 6、在途 16）是按直飞量级配的
   *  ⇒ 同样的世界速度下，斜飞的实际吞吐只有直飞的一半，正前方就更容易空。
   *
   *  系数 = 1 + |nx·nz| × 0.828：直飞（nx·nz=0）→ 1.0；45°（=0.5）→ **1.414**
   *  （= 对角位移 / 轴位移），正好等于"补两条边"的需求比。
   *  只用于**放大额度**，不改变任何判定/顺序 —— 探索期不用（那边是严格串行）。
   */
  private diagonalFactor(): number {
    const l = Math.hypot(this.moveDirSmX, this.moveDirSmZ);
    if (l <= 0.05) return 1;
    const nx = this.moveDirSmX / l;
    const nz = this.moveDirSmZ / l;
    return 1 + Math.abs(nx * nz) * 0.828;
  }

  /** ★ 粗块请求顺序（移动方向优先）：见 coarseRequestScore 注释。
   *  候选 = ±COARSE_RADIUS 方环 ∪ 航行期前方锥（inCoarseRing 过滤）。 */  private coarseRequestOrder(): number[] {
    const dir = this.moveDirUnit();
    const changed =
      !this.coarseOrder ||
      Math.abs(dir.x - this.coarseOrderDirX) > 0.15 ||
      Math.abs(dir.z - this.coarseOrderDirZ) > 0.15 ||
      this.coarseOrderFwd !== this.coarseFwd ||
      this.coarseDynamic.length === 0;
    if (changed) {
      this.coarseDirX = dir.x;
      this.coarseDirZ = dir.z;
      // ★ 候选范围必须盖住「预测点邻域」（前向格数 + PREDICT_R），否则预测点建不出来。
      const R = this.coarseOnly
        ? Math.max(ChunkManager.COARSE_RADIUS,
          this.coarseFwd + ChunkManager.COARSE_PREDICT_R)
        : ChunkManager.COARSE_RADIUS_EXPLORE;
      const list: { dx: number; dz: number }[] = [];
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          if (this.inCoarseRing(dx, dz, dir.x, dir.z)) list.push({ dx, dz });
        }
      }
      this.coarseDynamic = list;
      const n = list.length;
      this.coarseOrder = Array.from({ length: n }, (_, i) => i);
      this.coarseOrderScore = new Float32Array(n);
      const s = this.coarseOrderScore;
      for (let i = 0; i < n; i++) s[i] = this.coarseRequestScore(list[i], dir);
      this.coarseOrder.sort((a, b) => s[a] - s[b]);
      this.coarseOrderDirX = dir.x;
      this.coarseOrderDirZ = dir.z;
      this.coarseOrderFwd = this.coarseFwd;
    }
    return this.coarseOrder!;
  }

  /**
   * ★ 粗块请求评分（越小越先建）
   *   判据 = **沿飞行方向的投影距离**（格数），而非欧氏/方环距。
   *   理由（2026-11-14 实测）：直飞 48m/s 时，旧判据「环距优先」让
   *   ±6 方环（169 格）整体压在前向锥（12 格 = 720m）之前 → 前向锥恒缺 130 格，
   *   玩家正前方一直是空洞。改判据后：**正前方最优先**，其次侧向，最后身后。
   *   侧向紧邻仍靠前（投影小）→ 近处不丢。
   */
  private coarseRequestScore(o: { dx: number; dz: number }, dir: { x: number; z: number }): number {
    if (o.dx === 0 && o.dz === 0) return -1e6; // ★ 舰船所在块第一
    const ring = Math.max(Math.abs(o.dx), Math.abs(o.dz));
    if (ring <= ChunkManager.BUILD_RADIUS) return -1e5 + ring;
    if (this.coarseFwd <= 0) return ring;
    const proj = o.dx * dir.x + o.dz * dir.z; // 沿飞行方向的投影（格）
    const lat = Math.abs(-o.dx * dir.z + o.dz * dir.x); // 侧向偏离（格）
    // 投影为主序（正前方最急），侧向偏离为次序（同一投影层先铺中间的）
    let s = proj * 10 + lat;
    if (this.coarseFwd > 0) {
      // ★★ 分层（2026-11-15 用户定调「优先补飞行方向上的，补将来路径上的，
      //   而不是看都看不到的地块」）：
      //   · 方向带内（|lat| ≤ COARSE_BAND_HALF）= 将来路径 → 按 proj 沿途由近到远铺；
      //     **预测点就落在带子的最远端**（proj ≈ coarseFwd），自然排在带尾 ——
      //     不给它额外加权，否则 600m 外会抢在正前方之前建（起飞时近处还空着）。
      //   · 带外（侧向）→ +5000：雾外看不见，只在帧预算有余时才补；
      //   · 侧后（proj ≤ 0）→ 再 +20000：最后。
      const inBand = proj > 0 && proj <= this.coarseFwd
        && lat <= ChunkManager.COARSE_BAND_HALF;
      if (!inBand) s += 5000;
      if (proj <= 0) s += 20000;
    }
    return s;
  }


  /** 粗块请求/补齐：环内数据块（近处交给细化）→ coarsePatch worker；
   *  ★ 移动方向优先（用户定调）：正前方最优先，铺满速度要赶得上飞行速度 */
  private syncCoarse(px: number, pz: number): void {
    if (this.boss4D || this.testChunk) return;
    // 只有确实缺少可见网格时，才允许粗块在精细队列未清空前补位。
    if (!this.coarseOnly && !this.coverage.size && (this.assembleQueue.length || this.geoInflight.size)) return;
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    // ★ 请求预算（2026-11-14 持续卡顿取证）：每帧最多 COARSE_REQ_BUDGET_MS 用于
    //   「发起粗块请求」，其中含 requestCoarse 里的同步 ensureData（生成 60×60 数据，
    //   单块 2~3ms）。原先只按在途数量限流 16 → 单帧最多 16 次 ensureData ≈ 15ms，
    //   与 HUD「区块 14.1」吻合。保底发起 1 块保证推进。
    const _tReq = performance.now();
    // ★ 数据生成额度（2026-11-14「航行期间加载慢+卡」）：
    //   requestCoarse 里的 ensureData 是同步 generateChunk（1~3ms/块），
    //   航行期原先无预算、最多 16 块/帧 → 16~48ms/帧。
    //   限 3 块/帧：3×60 = 180 块/秒 ≫ 航行每格约需 40 块/秒，供应充足。
    // ★ 3 → 5（2026-11-14 探针取证「粗块建不出来」）：3 块/帧在帧率掉到
    //   25FPS 时只有 75 块/秒，而 48m/s 飞行每格约需 50 块/秒 —— 一旦卡顿
    //   就会进入「帧率低 ⇒ 数据更少 ⇒ 更虚空」的正反馈。5 块 ≈ 10ms 上限。
    //   探索期改为 1（用户定调：粗块优先级极低，先周围细块再慢慢补）。
    // ★★ 探索期（2026-11-15）：每帧最多发起 1 块 + 在途只留 4 —— 严格串行补远景，
    //   绝不在一帧里把 worker 名额填满。航行期保持原有"前向锥快速铺"口径不变。
    const explore = !this.coarseOnly;
    // ★ 起飞冲刺（见 COARSE_TAKEOFF_RUSH_MS）：探索期只剩 ±5 粗块，起飞要补到 ±8，
    //   3 秒内把数据额度/在途一起放开，之后自动回落（常态 5/16）。
    const rushing = !explore && performance.now() < this.coarseRushUntil;
    // ★★ 斜飞放大（见 diagonalFactor）：对角要补两条边（33 块 vs 17 块）⇒
    //   额度按 1.0~1.414 放大。直飞完全不变（系数恰为 1）。
    const diag = explore ? 1 : this.diagonalFactor();
    // ★ 数据生成（`ensureData` 是**同步** generateChunk，1~3ms/块）斜飞只小幅放开：
    //   常态 5 → 最多 6、冲刺 8 → 最多 9。再高就是 20ms+ 的同步预算，航行期帧率
    //   本来只有 26~30，不能这么吃 —— 缺口主要靠装配侧 + 起飞冲刺补。
    const genBase = rushing ? ChunkManager.COARSE_GEN_BUDGET_RUSH : (MOBILE_RUNTIME ? 3 : 5);
    const genCap = rushing ? (MOBILE_RUNTIME ? 5 : 9) : (MOBILE_RUNTIME ? 4 : 6);
    this.coarseGenBudget = explore
      ? 1
      : Math.min(genCap, Math.round(genBase * diag));
    const inflightMax = explore
      ? ChunkManager.COARSE_INFLIGHT_MAX_EXPLORE
      : Math.round((rushing ? ChunkManager.COARSE_INFLIGHT_MAX_RUSH : ChunkManager.COARSE_INFLIGHT_MAX) * (MOBILE_RUNTIME ? 1 : diag));
    let sent = 0;
    let _first = true;
    for (const oi of this.coarseRequestOrder()) {
      // ★ 在途限流（2026-11-14）：worker 只有 2 枚，若一次性把 200+ 块全投进去，
      //   队列尾部全是「位置已过时」的块 → 算力浪费、正前方反而没建出来。
      //   只保持少量在途，且按粗块请求顺序（正前方优先）依次投递。
      if (this.coarseQueue.fillCount >= inflightMax) break;
      if (explore) {
        // ★ 探索期：计数上限（不受时间预算影响 —— 预算拦不住"只投递不计算"的请求）
        if (sent >= ChunkManager.COARSE_REQ_PER_FRAME_EXPLORE) break;
      } else if (!_first
        && performance.now() - _tReq > ChunkManager.COARSE_REQ_BUDGET_MS) break;
      _first = false;
      const o = this.coarseDynamic[oi];
      if (!o) continue;
      if (this.requestCoarse(pcx + o.dx, pcz + o.dz)) sent++;
    }
  }

  /** ★ 请求单块粗块几何（动态补齐；出生点那片由 MapPrewarm 预创建并被认领）
   *  @returns true = 本次**真的投递了**一块（调用方按它计数，见探索期每帧发起上限） */
  private requestCoarse(cx: number, cz: number): boolean {
    const key = chunkKeyOf(cx, cz);
    // ★ 细→粗降级：已封存的细化块（视觉已摘除）允许粗块接管，避免"走过就空"
    if (this.voidKeys.has(key)) return false;
    if (this.meshes.has(key) && !this.parkedKeys.has(key)) return false;
    if (this.coarseMeshes.has(key) || this.coarseQueue.has(key)) return false;
    // ★ 同步确保数据（纯函数生成、幂等）：数据环异步加载跟不上粗块请求时兜底。
    //   但单块 generateChunk 是 1~3ms，一帧为十几块补齐会叠成 30ms+，
    //   故按 syncCoarse 给的帧内额度限流，超出的等下一帧（不是缓存问题）。
    if (!this.raster.getChunkData(cx, cz)) {
      if (this.coarseGenBudget <= 0) return false;
      this.coarseGenBudget--;
      this.raster.ensureData(cx, cz);
    }
    this.coarseQueue.submit(key, false, () => coarsePatch.compute(
        { seed: this.raster.worldSeed, cx, cz, palette: this.chunkPalette(cx, cz), coarseCell: this.coarseCellNow },
        (a, b) => this.raster.getChunkData(a, b),
      ), geom => {
        if (this.inCoarseRing(cx - this.hotPcx, cz - this.hotPcz)) this.buildCoarseMesh(cx, cz, geom);
      });
    return true;
  }

  /** ★ 粗块装配预算（每帧限量 + 耗时预算，防单帧几何创建尖峰） */
  private flushCoarseQueue(): void {
    // ★ 2026-11-14 用户定调：探索期粗块优先级极低 —— 每帧只装 1 块，慢慢补；
    //   航行期保持 6 块/帧（飞行时必须铺够，否则正前方会虚空）。
    // ★ 2026-11-15 起飞冲刺：起飞后 3 秒内 12 块/帧 + 8ms 时间预算
    //   （12×2.4ms≈29ms 会自己把自己卡住 ⇒ 必须带时间预算，不是纯数量）。
    // ★★ 斜飞放大（见 diagonalFactor）：对角补两条边 ⇒ 装配额度同样吃 1.0~1.414。
    //   ⚠️ 代价：航行常态 6 → 8 块/帧 ≈ +5ms/帧（原口径"飞行时铺多是应该的"，
    //      这里只放大数量、不加时间预算；若实测斜飞掉帧，把系数上限压到 1.25 即可）。
    const rushing = this.coarseOnly && performance.now() < this.coarseRushUntil;
    const diag = this.coarseOnly ? this.diagonalFactor() : 1;
    const cap = this.coarseOnly
      ? Math.round((rushing ? ChunkManager.COARSE_PER_FRAME_RUSH : ChunkManager.COARSE_PER_FRAME) * diag)
      : 1;
    let n = cap;
    const t0 = performance.now();
    while (n-- > 0 && this.coarseQueue.size > 0) {
      // 保底建 1 块（否则大几何永远推进不了），之后超预算即停。
      // ★ 预算只在**探索期**生效：航行期要保持 6 块/帧的铺设速度（用户定调：飞行时铺多是应该的）。
      //   ★ 起飞冲刺期例外：放开到 12 块，但要吃 8ms 时间预算（防单帧 29ms）。
      if (this.coarseOnly) {
        if (rushing && n < cap - 1
          && performance.now() - t0 > ChunkManager.COARSE_BUILD_BUDGET_MS_RUSH) break;
      } else if (n < cap - 1
        && performance.now() - t0 > ChunkManager.COARSE_BUILD_BUDGET_MS) break;
      if (!this.coarseQueue.flushOne()) break;
    }
  }

  /**
   * ★ 按玩家所在格收紧粗块可见性（雾外环只隐藏、不销毁；飞近即恢复）。
   *   入场时预创建 ±8 全部可见 → 578 次绘制，其中绝大多数在 200m 雾外，
   *   是持续低帧的主因。此函数把它压到 ±4 环（≈162 次绘制）。
   */
  private applyCoarseVisibility(pcx: number, pcz: number): void {
    const vr = ChunkManager.COARSE_VISIBLE_RADIUS;
    for (const [key, g] of this.coarseMeshes) {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      const rdx = cx - pcx, rdz = cz - pcz;
      // ★ 2026-11-14 二次修正：**建**与**画**分离。
      //   上一版把航行期可见性放开成"前向锥内全显"，但前向锥是 10 格（600m），
      //   雾只有 200m ⇒ 400m 的块在屏幕上纯雾色却仍在提交绘制（实测 draw call
      //   139→211、帧 26→19）。现在建块范围仍是前向锥（不虚空），
      //   但**只绘制雾距 240m 内的块**。
      const on = Math.max(Math.abs(rdx), Math.abs(rdz))
        <= (this.coarseOnly || this.landingWarmup
          ? ChunkManager.COARSE_VISIBLE_RADIUS_FLIGHT
          : vr);
      if (g.visible !== on) g.visible = on;
    }
  }

  /** ★ 由粗几何建粗网格：纯色顶点色 + MeshBasic + 静态水面（无烘焙/装饰/物理） */
  private syncCoverage(): void {
    if (this.boss4D || this.testChunk) return;
    const radius = this.coarseOnly || this.landingWarmup
      ? ChunkManager.COARSE_VISIBLE_RADIUS_FLIGHT : ChunkManager.COARSE_VISIBLE_RADIUS;
    this.coverage.sync(this.scene, this.raster, this.hotPcx, this.hotPcz, radius,
      this.meshes, this.coarseMeshes, this.voidKeys);
  }

  private buildCoarseMesh(cx: number, cz: number, g: PatchGeomResult, replace = false): void {
    const key = chunkKeyOf(cx, cz);
    // 封存记录仍在 meshes 内，但网格已经离开场景，允许粗块接管。
    if (this.coarseMeshes.has(key) !== replace || this.voidKeys.has(key) ||
      (this.meshes.has(key) && !this.parkedKeys.has(key)) || !g.top.indices.length) return;
    const mat = this.coarseMat();
    const group = new THREE.Group();
    // ★ 记录本块几何的 cell 档位（迁移 pass 据此判定要不要按新档重建）
    group.userData.coarseCell = this.coarseCellNow;
    const addPart = (part: { vertices: Float32Array; colors?: Uint8Array; indices: Uint16Array | Uint32Array }): void => {
      if (!part.indices || part.indices.length === 0) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(part.vertices, 3));
      const n = part.vertices.length / 3;
      // ★ 顶点色 RGBA8（normalized）；缺失时填中性白（RGB=1, A=0 无补丁）
      if (part.colors && part.colors.length === n * 4) {
        geo.setAttribute('color', new THREE.BufferAttribute(part.colors, 4, true));
      } else {
        const fill = new Uint8Array(n * 4);
        for (let i = 0; i < n; i++) { fill[i * 4] = 255; fill[i * 4 + 1] = 255; fill[i * 4 + 2] = 255; }
        geo.setAttribute('color', new THREE.BufferAttribute(fill, 4, true));
      }
      geo.setIndex(new THREE.BufferAttribute(part.indices, 1));
      geo.computeBoundingSphere();
      group.add(new THREE.Mesh(geo, mat));
    };
    addPart(g.top);
    addPart(g.wall);
    // ★ 粗块水面（2026-10-27 重做）：旧实现「每 4m 一张 quad、每 chunk 一张 mesh」已删
    //   （粗块环最多 625 个水 draw call + 14 万 quad）。
    //   新实现：**每个粗块 chunk 一张 60×60 quad，按 body 合并** ⇒ 每片水体 1 个 draw call。
    //   ★ 精细化的 chunk 由 WaterStore 自动跳过（防「远近都是两层水」）。
    //   不挂 isWater 旗标 → 航行期不被整批隐藏（航行时它就是可见的水面）。
    // ★ 水体归属**必须无条件登记**（2026-11-14 修「坑渲染异常」）：
    //   通行期建好的粗块会一直留在 coarseMeshes，requestCoarse 对已存在的 key
    //   直接 return ⇒ 航行期跳过的登记永远补不回来，坑/湖的水面就永久缺失。
    this.registerWaterOwnership(cx, cz);
    // 物理刚体只在非航行期建（船在空中；落地后精细块装配会重建 ±3 内物理）。
    if (!this.coarseOnly) {
      // ★ 粗水块**也按 body**（用户定）：建**粗**几何（4m/块一张 quad）
      //   ⇒ 精细化完成后（chunk 进 meshes）自动换成细几何（1m 网格）。
      this.rebuildBodiesForChunk(cx, cz);
    }
    group.position.set(cx * CHUNK_SIZE + CHUNK_SIZE / 2, 0, cz * CHUNK_SIZE + CHUNK_SIZE / 2);
    // ★ 出生即按可见半径设可见性（雾外建了也不绘制，省 draw call）；
    //   航行期用更大的 6 格（360m）：前向锥的块至少要能看见，否则飞行时"粗块没了"。
    const rdx = cx - this.hotPcx, rdz = cz - this.hotPcz;
    const bornVr = this.coarseOnly || this.landingWarmup
      ? ChunkManager.COARSE_VISIBLE_RADIUS_FLIGHT
      : ChunkManager.COARSE_VISIBLE_RADIUS;
    group.visible = Math.max(Math.abs(rdx), Math.abs(rdz)) <= bornVr;
    if (replace) this.dropCoarse(key);
    syncCoarseDepth(group,this.raster,key);
    this.scene.add(group);
    this.coarseMeshes.set(key, group);
  }

  /**
   * ★ 兜底：清掉「未被认领的预创建粗块」里已被精细块覆盖的那些（2026-11-15）。
   *   预创建 job 是分帧跑的，可能在 ChunkManager 认领之后才把块加进场景
   *   （旧实现：出击后还继续跑 1.5s）⇒ 这些块没人管、也没人回收，
   *   会一直盖在随后装配好的精细块上 =「已有细块、粗块没清除」的双层地形。
   *   每拍扫一次（0.5s、仅探索期）；封存块（视觉已摘除）不算覆盖，要留给粗块。
   */
  private reclaimPrewarmedOverFine(): void {
    for (const [key, group] of collectPrewarmed(this.scene)) {
      if (!this.meshes.has(key) || this.parkedKeys.has(key)) continue;
      this.scene.remove(group);
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      delete (group.userData as Record<string, unknown>)[COARSE_CHUNK_FLAG];
    }
  }

  /** ★ 粗块退场（细化就位 / 超出范围 / dispose） */
  private dropCoarse(key: number): void {
    const g = this.coarseMeshes.get(key);
    if (!g) return;
    this.scene.remove(g);
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.coarseMeshes.delete(key);
  }

  private clearCoarse(): void {
    for (const key of [...this.coarseMeshes.keys()]) this.dropCoarse(key);
    this.coarseQueue.clear();
    this.coverage.clear();
  }

  /**
   * ★ 预烘焙（分批次提前生成，2026-09-10）：空闲时每拍投 **1 个 x 轴前方 + 1 个 y 轴
   *   前方**的"只烘焙不建网格"chunk（沿移动方向的前方条带，横向由近到远）。
   *   进入构建环时缓存命中 → 直接几何+装配，零烘焙等待；不提前占网格/物理/装饰。
   */
  private prefetchChunks(px: number, pz: number, dt: number): void {
    if (this.boss4D || this.testChunk) return;
    if (Number.isNaN(this.prefetchLastPx)) {
      this.prefetchLastPx = px;
      this.prefetchLastPz = pz;
    }
    this.prefetchMoveX += px - this.prefetchLastPx;
    this.prefetchMoveZ += pz - this.prefetchLastPz;
    this.prefetchLastPx = px;
    this.prefetchLastPz = pz;
    this.prefetchAccum += dt;
    if (this.prefetchAccum < ChunkManager.PREFETCH_INTERVAL_MS) return;
    this.prefetchAccum = 0;
    // 方向：本拍实际位移 ≥0.5m 才更新（站立/微抖沿用上次朝向）
    if (Math.abs(this.prefetchMoveX) > 0.5) this.prefetchDirX = Math.sign(this.prefetchMoveX);
    if (Math.abs(this.prefetchMoveZ) > 0.5) this.prefetchDirZ = Math.sign(this.prefetchMoveZ);
    this.prefetchMoveX = 0;
    this.prefetchMoveZ = 0;
    // 有建造成本在途（raster 生成/烘焙/挖掘重建）→ 不抢 worker；
    // ★ 装配积压不再阻塞预烘（提前算好，等限流慢慢交付），仅以积压上限约束
    if (this.queue.length > 0 || this.pendingBakes.size > 0) return;
    if (this.patchRebuilds.size > 0 || this.pendingPatches.size > 0) return;
    if (this.assembleQueue.length >= ChunkManager.PREFETCH_BACKLOG_MAX) return;
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    // ★ 最高优先级：角色正前方三层先投（每拍上限内，层内由中间向两侧）
    let sent = 0;
    for (const key of this.frontKeys) {
      if (sent >= ChunkManager.PREFETCH_PER_TICK) break;
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      if (this.tryPrefetch(cx, cz)) sent++;
    }
    // 再走轴间交替（每拍 1 块，x/y 前方轮流覆盖）；都取不到再环扫兜底
    this.prefetchLaneAlt = !this.prefetchLaneAlt;
    const xFirst = this.prefetchLaneAlt;
    if (sent < ChunkManager.PREFETCH_PER_TICK && this.prefetchAxisLane(pcx, pcz, xFirst, xFirst ? this.prefetchDirX : this.prefetchDirZ)) sent++;
    if (sent < ChunkManager.PREFETCH_PER_TICK && this.prefetchAxisLane(pcx, pcz, !xFirst, xFirst ? this.prefetchDirZ : this.prefetchDirX)) sent++;
    if (sent < ChunkManager.PREFETCH_PER_TICK) this.prefetchRingFallback(pcx, pcz);
  }

  /** 沿 x/y 轴"前方"条带预烘一个：轴向前移（构建环外一档起），横向偏移按 |k| 由近到远 */
  private prefetchAxisLane(pcx: number, pcz: number, xAxis: boolean, dir: number): boolean {
    for (let ring = ChunkManager.BUILD_RADIUS + 1; ring <= ChunkManager.PREFETCH_RADIUS; ring++) {
      const base = (xAxis ? pcx : pcz) + dir * ring;
      for (const k of [0, 1, -1, 2, -2]) {
        const cx = xAxis ? base : pcx + k;
        const cz = xAxis ? pcz + k : base;
        if (this.tryPrefetch(cx, cz)) return true;
      }
    }
    return false;
  }

  /** 环扫兜底（角落/后方；从构建环外一档到预烘半径由近到远） */
  private prefetchRingFallback(pcx: number, pcz: number): void {
    for (let ring = ChunkManager.BUILD_RADIUS + 1; ring <= ChunkManager.PREFETCH_RADIUS; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          if (this.tryPrefetch(pcx + dx, pcz + dz)) return;
        }
      }
    }
  }

  /** 单个预烘投递（占用/已有缓存检查；命中即投 "只烘不建" 请求） */
  private tryPrefetch(cx: number, cz: number): boolean {
    const key = chunkKeyOf(cx, cz);
    if (this.meshes.has(key) || this.voidKeys.has(key)) return false;
    if (this.pendingBakes.has(key) || this.queuedKeys.has(key) || this.geoInflight.has(key)) return false;
    if (!this.raster.getChunkData(cx, cz)) return false;
    if (getCachedChunkMaps(this.raster.worldSeed, cx, cz)) return false;
    this.requestStandardBake(cx, cz, true);
    return true;
  }

  /**
   * ★ 装饰计划（预渲染前完成放置）：
   * 贴图 + 装饰物都在烘焙【之前】放置——装饰物高度参与预渲染结构
   * （其阴影体积随快照进 Worker 印进光照图；贴图印进 albedo）。
   * 确定性：同 seed 同 chunk 结果恒定，烘焙与装配两侧消费同一份计划。
   */
  /** 取本 chunk 所属组的调色板（融合原 RegionTheme；缺省中性） */
  private chunkPalette(cx: number, cz: number): GroupPalette | undefined {
    const key = this.raster.getChunkData(cx, cz)?.groupKey;
    return key ? groupByKey(key)?.palette : undefined;
  }

  private planDecor(cx: number, cz: number): DecorPlan {
    const key = chunkKeyOf(cx, cz);
    // ★ 计划缓存（2026-11-14 修帧率）：装饰计划是确定性的（seed/cx/cz + blockTypes），
    //   planChunkProps 要逐道具采样 surfaceHeightAt、computePropVolumes 再打包 ——
    //   单块数 ms。接缝重建/预烘升级/回访/挖坑收尾都会重复请求同一块，
    //   原实现每次全量重算 ⇒ processQueue 每帧被它吃掉大半预算。
    //   dirty 存在（挖坑未收尾）时不命中，保证重贴地拿到新表面。
    if (!this.decorDirty.has(key)) {
      const hit = this.decorCache.get(key);
      if (hit) return hit;
    }
    const chunkData = this.raster.getChunkData(cx, cz);
    if (!chunkData) {
      console.warn(`[ChunkManager][装饰] chunk(${cx},${cz}) 无 ChunkData，装饰跳过`);
      return { decals: [], props: [], propVolumes: new Float32Array(0) };
    }
    const base = {
      seed: this.raster.worldSeed, cx, cz,
      groupKey: chunkData.groupKey, blockTypes: chunkData.blockTypes,
    };
    const decals = planChunkDecals(base);
    const props = planChunkProps({
      ...base,
      // ★ 贴地采样 = 表驱动视觉面（含 Levels 覆盖；与角色脚底同函数）
      surfaceHeightAt: (x, z) => this.raster.surfaceHeightAt(x, z),
    });
    const vols = computePropVolumes(props, cx, cz);
    const plan: DecorPlan = { decals, props, propVolumes: packVolumes(vols) };
    this.decorCache.set(key, plan);
    return plan;
  }

  /**
   * ★ 标准风格构建①：装饰放置 → 缓存查询 → 快照投给 Worker
   * （无 Worker 时同步回退直建）。同 key 已在途则跳过；
   * 缓存命中则跳过烘焙直接装配（装饰计划确定性重算，结果一致）。
   * @param bakeOnly 预烘焙：只烘进缓存，不建网格（进入构建环时缓存命中即建）
   */
  private requestStandardBake(cx: number, cz: number, bakeOnly = false): void {
    const key = chunkKeyOf(cx, cz);
    const existing = this.pendingBakes.get(key);
    if (existing) {
      // ★ 预烘焙在途时来了正式构建需求 → 升级为"烘完即建"
      if (!bakeOnly) existing.bakeOnly = false;
      return;
    }
    const seed = this.raster.worldSeed;

    // ★ 装饰先行：预渲染（烘焙）前完成贴图与装饰物的放置
    const _tp = performance.now();
    const decor = this.planDecor(cx, cz);
    digPerf.planDecor += performance.now() - _tp;
    digPerf.planCount++;

    // ★ 烘焙缓存命中：接缝重建 / 风格切换往返零重烘（纹理复用）
    const cached = getCachedChunkMaps(seed, cx, cz);
    if (cached) {
      if (!bakeOnly) this.finishStandardChunk(cx, cz, cached, decor);
      return;
    }

    const gen = this.bakeGen;
    // ★ 快照前补齐覆盖区数据环（确定性纯生成，亚毫秒）：
    //   烘焙输出与加载顺序无关，射线永不见"未加载=0"的假邻域
    //   ——接缝重建从此只需重建几何，不再需要重烘焙
    const p = terrainBaker.request(
      (gcx, gcz) => {
        this.raster.ensureData(gcx, gcz);
        return this.raster.getChunkData(gcx, gcz);
      },
      seed, cx, cz,
      { propVolumes: decor.propVolumes, decals: decor.decals },
    );
    if (!p) {
      // Worker 不可用（如微信端未适配）：主线程同步烘 + 入缓存（+ 非预烘焙时立即建）
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) this.raster.ensureData(cx + dx, cz + dz);
      const maps = bakeChunkMaps(this.raster, cx, cz, {
        propVolumes: decor.propVolumes, decals: decor.decals,
      }, this.chunkPalette(cx, cz));
      cacheChunkMaps(seed, cx, cz, maps);
      if (!bakeOnly) this.finishStandardChunk(cx, cz, maps, decor);
      return;
    }
    this.pendingBakes.set(key, { cx, cz, gen, t: performance.now(), decor, bakeOnly });
    p.then((bufs) => {
      const rec = this.pendingBakes.get(key);
      if (rec?.gen !== gen) return; // 换代（切风格/dispose）已作废
      this.pendingBakes.delete(key);
      this.completeStandardBake(cx, cz, seed, bufs, decor, rec.bakeOnly);
    });
  }

  /**
   * ★ 烘焙完成落地（组装+入缓存；非预烘焙才建网格）。
   * 任何一步异常都回退主线程同步烘焙——绝不让 chunk 因单次失败而
   * 永久消失（"整片区域踩虚空"bug 的根因即此处的无兜底 rejection）。
   */
  private completeStandardBake(
    cx: number, cz: number, seed: number,
    bufs: BakeResult | null, decor: DecorPlan, bakeOnly = false,
  ): void {
    try {
      const maps = bufs ? assembleChunkMaps(bufs.albedo, bufs.light, bufs.low) : null;
      if (maps) {
        cacheChunkMaps(seed, cx, cz, maps);
        if (!bakeOnly) this.finishStandardChunk(cx, cz, maps, decor); // 预烘焙：只入缓存
        return;
      }
      throw new Error('空结果');
    } catch (e) {
      console.error(`[ChunkManager] chunk(${cx},${cz}) 异步装配失败，回退主线程同步烘焙`, e);
      try {
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) this.raster.ensureData(cx + dx, cz + dz);
        const maps = bakeChunkMaps(this.raster, cx, cz, {
          propVolumes: decor.propVolumes, decals: decor.decals,
        }, this.chunkPalette(cx, cz));
        cacheChunkMaps(seed, cx, cz, maps);
        if (!bakeOnly) this.finishStandardChunk(cx, cz, maps, decor);
      } catch (e2) {
        // 不入缓存：看门狗 sweep 会在下个周期重新走完整请求
        console.error(`[ChunkManager] chunk(${cx},${cz}) 同步回退也失败，交由看门狗重试`, e2);
      }
    }
  }

  /**
   * ★ 标准风格构建②：像素就绪 → 几何（Worker）→ 预算化装配。
   * 顶面几何走表驱动（coarse/fine 0.25m；§14.10/14.11 补丁、Levels 覆盖同源）；
   * 物理 trimesh = 顶面 + 侧壁同一份缓冲合并（碰撞=所见不变式）。
   * ★ 几何生成在 terrainPatch worker（与烘焙 worker 并行）；主线程只排队装配
   *   （每帧预算 ASSEMBLE_PER_FRAME）。Worker 不可用/故障 → 主线程同步同函数。
   */
  private finishStandardChunk(cx: number, cz: number, maps: ChunkMaps, decor: DecorPlan): void {
    const key = chunkKeyOf(cx, cz);
    if (this.geoInflight.has(key)) return; // 已在途：装配时自然带最新数据
    const gen = this.bakeGen;
    this.geoInflight.set(key, { cx, cz });
    const levels = this.raster.levelsOf(cx, cz);
    const readChunk = (ccx: number, ccz: number) => this.raster.getChunkData(ccx, ccz);
    // ★ 构建档位（≤60m 细弧 0.125m / ≥90m 粗弧 0.25m；优先取档位重建的目标档，
    //   未建过的 chunk 默认近档——只在近环首建）
    const fineS = this.detailWant.get(key) ?? this.chunkFineS.get(key) ?? FINE_S_NEAR;
    terrainPatch
      // ★ 首建/标准构建：waterMode 缺省 'full'（必须带水面——没有"旧水面"可保持）
      .compute({ seed: this.raster.worldSeed, cx, cz, levels: new Uint8Array(levels), fineS }, readChunk)
      .then((geom) => {
        if (this.bakeGen !== gen) return; // 换代（切风格/dispose）已作废
        if (geom) {
const key2 = chunkKeyOf(cx, cz);
          // ★ 几何落地：记账档位 + 解除档位重建在途标记
          this.chunkFineS.set(key2, fineS);
          this.detailPending.delete(key2);
          this.detailWant.delete(key2);
          // ★ 首建延迟装饰：chunk 无现存网格时先只上地形，装饰延后（无关紧要）
          const isFirstBuild = !this.meshes.has(key2) && !this.voidKeys.has(key2);
          this.assembleQueue.push({
            key: key2, cx, cz, maps,
            decor, // 仅 isFirstBuild=false（重建已有）时用于完整装配
            deferDecor: isFirstBuild,
            top: geom.top, wall: geom.wall, water: geom.water ?? undefined,
            cells: geom.cells,
            bounds: { top: geom.topBounds, wall: geom.wallBounds },
          });
          return;
        }
        // Worker 故障批 → 主线程同步同函数（字节一致；见 PatchCompute）
        this.geoInflight.delete(key);
        try {
          const g = computeTableGeometry(readChunk, this.raster.worldSeed, cx, cz, new Uint8Array(levels), null, null, this.raster.levelAtWorld, false, undefined, fineS);
          this.chunkFineS.set(key, fineS);
          this.detailPending.delete(key);
          this.detailWant.delete(key);
          this.assembleTableChunk(cx, cz, maps, decor, g.top, g.wall, g.water, g.cells, { top: g.topBounds, wall: g.wallBounds });
        } catch (e) {
          console.error(`[ChunkManager] chunk(${cx},${cz}) 同步几何失败，交看门狗重试`, e);
          this.detailPending.delete(key);
          this.detailWant.delete(key);
        }
      })
      .catch((e) => {
        console.error(`[ChunkManager] chunk(${cx},${cz}) Worker 几何异常，交看门狗重试`, e);
        this.geoInflight.delete(key);
        this.detailPending.delete(key);
        this.detailWant.delete(key);
      });
  }

  /**
   * ★ 表几何装配（几何字节 → 材质/Group/装饰/物理/换装）：
   * 新建/重建/破坏 Worker 结果与同步兜底共用同一装配（几何来源不同，装配唯一）。
   * 2026-09-09：网格/材质构建收敛到 buildTerrainMeshes（登记 terrainVisuals +
   * 包围球余量）；地面刚体经 replaceChunk 走整 chunk 合并 trimesh。
   */
  private assembleTableChunk(
    cx: number,
    cz: number,
    maps: ChunkMaps,
    decor: DecorPlan,
    topG: FaceGeometry,
    wallG: FaceGeometry,
    waterG?: WaterSurfaceRaw | null,
    cells?: PatchGroundCell[],
    bounds?: { top: GeomBounds; wall: GeomBounds },
    /** ★ 跳过普通装饰（预算化补挂）；洞顶始终随地形同步装配。 */
    skipDecor = false,
  ): void {
    const key = chunkKeyOf(cx, cz);
    const cfg = this.buildTerrainMeshes(cx, cz, maps, topG, wallG, bounds);
    const group = new THREE.Group();
    for (const m of cfg.meshes) group.add(m);
    group.position.set(cx * CHUNK_SIZE + CHUNK_SIZE / 2, 0, cz * CHUNK_SIZE + CHUNK_SIZE / 2);

    const decorLayer = skipDecor ? null : this.buildDecorLayer(cx, cz, decor);
    // ★ 装饰计划入缓存（挖坑脏区局部重贴地的判定/数据源；§17.11）
    this.cacheDecorPlan(key, decor);
    if (decorLayer) group.add(decorLayer.layer);
    (group.userData as { terrainCount?: number }).terrainCount = cfg.meshes.length;

    // 物理：分区优先（cells → grid×grid collider），兜底整 chunk 合并 trimesh
    this.replaceChunk(key, group, cx, cz, cfg.pv, cfg.pi, cells);
    // ★ 水面：**只取唇**（per-chunk 解保留作唇候选来源），几何按 **body** 存
    //   ⇒ 同一 body 内所有水面高度一致（body.L = min(各成员唇)）。
    this.registerWaterOwnership(cx, cz);
    if (waterG) {
        this.water.reportLip(key, waterG.level ?? 0);
        // ★ 逐块水位（body.L 按自己覆盖的块取 min ⇒ 不同水体不混 ⇒ 无「两层水」）
        this.applyBlockLevels(waterG);
      }
    this.rebuildBodiesForChunk(cx, cz);
    if (!skipDecor) {
      this.createDecorColliders(cx, cz, decor);
      this.createStructuralGround(cx, cz, decorLayer?.apronPhysics ?? null, decorLayer?.plinthPhysics ?? null);
    }
  }
/**
   * ★ 破坏重建/首建（2026-09-09 原地更新重构）：
   *   - 已有网格（挖坑重建）→ applyTerrainPatchInPlace：视觉 attr 原地写 +
   *     物理只换受影响 4m 块 collider + 装饰既有销毁重挂语义；任一步失败 →
   *     回退全量换装（replaceChunk，与旧路径一致）。
   *   - 首建 → 地形 mesh + 整 chunk 合并地面刚体。
   *   - void 保持虚空（levels 已落库，数据正确）。
   *   旧装饰层销毁语义不变（props 定位于挖坑前高度——重贴地由 pendingDecorJobs
   *   预算化重造）；围裙/台座刚体同样销毁重建（装饰补挂时 createStructuralGround）。
   */
  private rebuildTerrainOnly(
    cx: number, cz: number, maps: ChunkMaps,
    topG: FaceGeometry, wallG: FaceGeometry, waterG?: WaterSurfaceRaw | null,
    cells?: PatchGroundCell[],
    bounds?: { top: GeomBounds; wall: GeomBounds },
    decorMode: 'none' | 'props' | 'full' = 'full',
  ): void {
    const key = chunkKeyOf(cx, cz);
    if (this.meshes.has(key)) {
      // ★ 挖坑增量：视觉原地写 + 受影响物理分区原位换；失败回退全量换装
      if (cells && cells.length > 0 && this.applyTerrainPatchInPlace(key, topG, wallG, waterG, cells, bounds, decorMode)) {
        // ★ 原地更新成功：装饰按脏区模式排队（none = 完全不动，零重排/零重建）
        if (decorMode !== 'none') this.queueDecorJob(cx, cz, maps, decorMode === 'props' ? 'props' : 'full');
        return;
      }
      // ★ 全量换装会整体拆旧（★ 水面已独立存储 ⇒ 旧水面**不在**旧 group 里，不会被拆）
      //   旧的 per-chunk 水面 stash/restore 机制已随「水面按 body 存」删除 ⇒ 这里无需摘旧水
      const cfg = this.buildTerrainMeshes(cx, cz, maps, topG, wallG, bounds);
      const group = new THREE.Group();
      for (const m of cfg.meshes) group.add(m);
      group.position.set(cx * CHUNK_SIZE + CHUNK_SIZE / 2, 0, cz * CHUNK_SIZE + CHUNK_SIZE / 2);
      // 地形网格数（top/wall；装饰由补挂循环挂在其后）
      (group.userData as { terrainCount?: number }).terrainCount = cfg.meshes.length;
      // 有现存网格（破坏重建/结构重建）：replaceChunk 统一拆旧——
      // 旧地形与装饰视觉、旧 trimesh、旧 propBodies/注册表/围裙/台座全清
      this.replaceChunk(key, group, cx, cz, cfg.pv, cfg.pi, cells);
      // ★ 水面：**只取唇**；几何按 **body** 存（不再 per-chunk 建水面网格）
      this.registerWaterOwnership(cx, cz);
      if (waterG) {
        this.water.reportLip(key, waterG.level ?? 0);
        // ★ 逐块水位（body.L 按自己覆盖的块取 min ⇒ 不同水体不混 ⇒ 无「两层水」）
        this.applyBlockLevels(waterG);
      }
      this.rebuildBodiesForChunk(cx, cz);
      // ★ 全量换装把装饰整体销毁了 → 必须整块重贴地
      this.queueDecorJob(cx, cz, maps, 'full');
      return;
    }
    if (!this.voidKeys.has(key)) {
      // 首建：无现存网格 → 只挂地形 mesh + 分区地面（装饰后补）
      const cfg = this.buildTerrainMeshes(cx, cz, maps, topG, wallG, bounds);
      const group = new THREE.Group();
      for (const m of cfg.meshes) group.add(m);
      group.position.set(cx * CHUNK_SIZE + CHUNK_SIZE / 2, 0, cz * CHUNK_SIZE + CHUNK_SIZE / 2);
      (group.userData as { terrainCount?: number }).terrainCount = cfg.meshes.length;
      this.scene.add(group);
      this.meshes.set(key, group);
      this.dropCoarse(key); // ★ 细化就位 → 粗块退场
      this.createChunkGround(key, cx, cz, cfg.pv, cfg.pi, cells);
      this.attachCaveRoof(cx,cz,group);
      // ★ 水面：**只取唇**（per-chunk 解保留作唇候选来源），几何按 **body** 存
      //   ⇒ 同一 body 内所有水面高度一致（body.L = min(各成员唇)）。
      this.registerWaterOwnership(cx, cz);
      if (waterG) {
        this.water.reportLip(key, waterG.level ?? 0);
        // ★ 逐块水位（body.L 按自己覆盖的块取 min ⇒ 不同水体不混 ⇒ 无「两层水」）
        this.applyBlockLevels(waterG);
      }
      this.rebuildBodiesForChunk(cx, cz);
      this.queueDecorJob(cx, cz, maps, 'full');
    }
  }

  /**
   * ★ 原地更新（挖坑增量核心，2026-09-09）：不再新建 BufferGeometry/材质/整 chunk trimesh——
   *   ① 视觉：top/wall 原地写（Tier A：布局一致 → attr.array.set 零分配；
   *      Tier B：布局漂移 → 整体换 geometry，Mesh/材质保留）；
   *   ② 物理：只原位换受影响分区 collider（grid×grid；O(受影响分区) 提前返回）；
   *   ③ 水：小网格拓扑可变（干块摘除/拆池）→ 整体换 mesh（廉价）；
   *   ④ 装饰：按脏区模式处理——none=保留旧装饰（最省）/ props=只拆道具层 /
   *      full=拆整层；重贴地由 pendingDecorJobs 预算化补挂（§17.11）。
   *   任一失败 → 返回 false，调用方回退全量换装（分区全量重建）。
   */
  private applyTerrainPatchInPlace(
    key: number,
    topG: FaceGeometry, wallG: FaceGeometry,
    waterG: WaterSurfaceRaw | null | undefined,
    cells: PatchGroundCell[],
    bounds?: { top: GeomBounds; wall: GeomBounds },
    decorMode: 'none' | 'props' | 'full' = 'full',
  ): boolean {
    const entry = this.terrainVisuals.get(key);
    const group = this.meshes.get(key) as THREE.Group | undefined;
    const bodyId = this.bodies.get(key);
    // ★ 2026-12-13：地形物理默认关闭（CHUNK_GROUND_PHYSICS=false）⇒ chunk 可能**没有刚体**。
    //   这时**只做视觉增量**（挖坑照常快），不返回 false（否则会回退整块重建 ⇒ 卡顿）。
    if (!entry || !group) return false;
    const hasPhys = bodyId !== undefined && !!this.host.updateGroundCell;
    if (hasPhys && bodyId === undefined) return false;

    // ① 视觉（先视觉后物理：失败即回退，物理不动）
    if (!this.applyGeoInPlace(entry.top,this.regularFineGeometry(topG,entry.sharedTop), bounds?.top)) return false;
    if (wallG.indices.length > 0) {
      if (!entry.wall || !this.applyGeoInPlace(entry.wall,this.regularFineGeometry(wallG,entry.sharedWall), bounds?.wall)) return false;
    } else if (entry.wall) {
      return false; // 防御：墙消失（现管线不发生）→ 回退全量
    }
    entry.sharedTop=this.reconcileSharedFine(group,entry.sharedTop,topG.sharedFine,entry.top.material as THREE.Material,bounds?.top);
    if(entry.wall)entry.sharedWall=this.reconcileSharedFine(group,entry.sharedWall,wallG.sharedFine,entry.wall.material as THREE.Material,bounds?.wall);
    // ④ 装饰：按脏区模式处理（none=保留 / props=只拆道具层 / full=拆整层）
    //   ★★ full 传 detachVisual=false（2026-11-15）：只清刚体/索引，**视觉层留在 group 里**
    //   —— 补挂（drainDecorJobs full 段）本身就是"先建新层 → 再拆旧层"的无缝替换；
    //   在这里提前拆会让整块装饰（所有植被）空档 1~N 帧 = 用户看到的"消失一下再出现"。
    if (decorMode === 'full') this.teardownDecorOnly(key, group, false);
    else if (decorMode === 'props') this.teardownPropsOnly(key);
    // ③ 水：小网格整体换（拓扑可变）—— ★ 水归 WaterStore 独立存储
    this.replaceWaterMesh(key, waterG);
    // ② 物理：受影响分区入队（帧预算排空；同 slot 最新覆盖，其余分区不动）
    //   ★ 本块若还压着"远期待补分区" → 交互已发生，立刻补齐（不再偷懒）
    //   ★ 没有刚体（地形物理关闭）⇒ 跳过物理段，只做视觉/装饰/水。
    if (hasPhys && bodyId !== undefined) {
      this.flushLazyChunk(key);
      for (const c of cells) {
        this.groundCellQueue.set(bodyId * 1024 + c.slot, {
          bodyId, slot: c.slot, vertices: c.vertices, indices: c.indices,
        });
      }
    }
    // ★ 留存更新后的分区几何（挖坑改了分区 ⇒ 封存/解封要用最新的一份）
    this.physTier.remember(key, cells);
    return true;
  }

  /** 保持原有增量协议：共享成员不变才允许按压缩后区间上传；异动只重传普通剩余网格。 */
  private regularFineGeometry(g:FaceGeometry,prev?:SharedFineMesh):FaceGeometry {
    if(TERRAIN_RAW_POSITIONS)return g;
    const data=g.sharedFine, regular=data?.regular??g;
    if(!data&&!prev)return regular;
    if(data&&prev&&prev.userData.fineS===data.fineS&&equalFineMembership(prev.userData.sharedFineIds,data.ids))return regular;
    return {...regular,updateRanges:undefined};
  }
  private reconcileSharedFine(group:THREE.Group,prev:SharedFineMesh|undefined,data:SharedFineGeometry|undefined,
    material:THREE.Material,b?:GeomBounds):SharedFineMesh|undefined {
    if(TERRAIN_RAW_POSITIONS)data=undefined;
    if(!data){
      if(prev){group.remove(prev);prev.dispose();}
      return;
    }
    if(prev&&prev.userData.fineS===data.fineS&&prev.instanceMatrix.count>=data.ids.length){
      updateSharedFineMesh(prev,data,b);return prev;
    }
    const mesh=makeSharedFineMesh(data,material,b);
    group.add(mesh);
    if(prev){group.remove(prev);prev.dispose();}
    return mesh;
  }

  /** ② 视觉原地写（两档）：
   *  Tier A 布局稳定（顶点/索引数一致）→ 逐属性 array.set（零分配）；
   *    ★ 若输出带 updateRanges（增量未漂移）→ 只拷/传受影响区间（几 KB~几十 KB），
   *      替代整块数 MB 的 CPU 拷贝 + GPU 重传（带宽优先路径）。
   *  Tier B 布局漂移（fine 区扩张 → 顶点数变化）→ 整体换 geometry（Mesh/材质保留，
   *  旧 GPU 缓冲 dispose，新缓冲渲染时惰性上传） */
  private applyGeoInPlace(
    mesh: THREE.Mesh, g: FaceGeometry, bounds?: GeomBounds,
  ): boolean {
    const geo = mesh.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
    const col = geo.getAttribute("color") as THREE.BufferAttribute | undefined;
    const idx = geo.getIndex();
    // ★ 上传用的位置缓冲（量化优先，与 toGeo 同一口径）
    const vtx = TERRAIN_RAW_POSITIONS ? g.vertices : (g.vertices16 ?? quantizePositions(g));
    // Tier A 前提：顶点/索引布局一致（其余属性长度随顶点数）
    //   ★ 位置属性类型也必须一致（量化 Uint16 normalized vs 旧 Float32）——
    //     只比长度会漏：两者都是 verts*3，误判后 set 会把 0..1 写进浮点缓冲
    const stable = !!pos && !!idx &&
      pos.array.length === vtx.length &&
      pos.normalized === !TERRAIN_RAW_POSITIONS &&
      idx.array.length === g.indices.length &&
      (!g.colors || (!!col && col.array.length === g.colors.length));
    // ★ 局部区间上传（增量未漂移时）：只动受影响顶点/索引段
    if (stable && g.updateRanges && g.updateRanges.vertex.length > 0) {
      const ur = g.updateRanges;
      const ok =
        this.copyAttrRanges(geo, "position", vtx, ur.vertex) &&
        this.copyAttrRanges(geo, "uv", g.uvs, ur.vertex) &&
        this.copyAttrRanges(geo, "color", g.colors, ur.vertex) &&
        this.copyAttrRanges(geo, "index", g.indices, ur.index, true);
      if (ok) {
        if (bounds) this.setPaddedSphere(geo, bounds);
        return true;
      }
      // 局部失败（异常属性缺失）→ 落入下方整块兜底
    }
    if (stable) {
      const setArr = (name: string, arr: Float32Array | Uint8Array | Uint16Array | undefined): boolean => {
        if (!arr) return true; // 属性可缺省（未产出不消费）
        const a = geo.getAttribute(name) as THREE.BufferAttribute | undefined;
        if (!a || a.array.length !== arr.length) return false;
        (a.array as Float32Array).set(arr);
        a.needsUpdate = true;
        return true;
      };
      if (
        setArr("position", vtx) && setArr("uv", g.uvs) && setArr("color", g.colors)
      ) {
        (idx.array as Uint16Array).set(g.indices);
        idx.needsUpdate = true;
        if (bounds) this.setPaddedSphere(geo, bounds);
        return true;
      }
      return false; // 属性缺失等意外 → 回退全量
    }
    // Tier B：整体换 geometry（Mesh/材质/物理保留；原地路径存活 → 下次仍走增量）
    const ng = new THREE.BufferGeometry();
    ng.setAttribute("position",new THREE.BufferAttribute(vtx,3,!TERRAIN_RAW_POSITIONS));
    if (g.uvs) ng.setAttribute("uv", new THREE.BufferAttribute(g.uvs, 2, true));
    // ★ 顶点色 = RGBA8（normalized）：RGB 补丁色 + A 补丁权重
    if (g.colors) ng.setAttribute("color", new THREE.BufferAttribute(g.colors, 4, true));
    ng.setIndex(new THREE.BufferAttribute(g.indices, 1));
    this.setPaddedSphere(ng, bounds);
    mesh.geometry = ng;
    geo.dispose();
    return true;
  }

  /** ★ 区间拷贝 + addUpdateRange（three 上传后自动清空区间）：
   *  ranges 单位 = 顶点/索引下标；按 attribute.itemSize 换算成元素偏移。
   *  isIndex=true 时处理索引属性（name 传 "index"）。属性缺省规则与整块路径一致。 */
  private copyAttrRanges(
    geo: THREE.BufferGeometry, name: string,
    src: Float32Array | Uint8Array | Uint16Array | Uint32Array | undefined,
    ranges: { start: number; count: number }[],
    isIndex = false,
  ): boolean {
    const a = (isIndex ? geo.getIndex() : geo.getAttribute(name)) as THREE.BufferAttribute | null | undefined;
    if (!src) return true; // 属性可缺省（未产出不消费）
    if (!a) return false;
    if (a.array.length !== src.length) return false;
    const dst = a.array as Float32Array;
    const stride = a.itemSize;
    for (const r of ranges) {
      const start = r.start * stride, count = r.count * stride;
      dst.set(src.subarray(start, start + count), start);
      a.addUpdateRange(start, count);
    }
    a.needsUpdate = true;
    return true;
  }

  /**
   * ★★ 水位协调（2026-10-27 用户定调）：
   *   · per-chunk 的求解**保留**（它是"唇候选"的来源），但**不再直接决定水位**；
   *   · 最终水位 = **body 内各 chunk 唇的最小值**（"取最body内小高度"）；
   *   · 水面几何**按 body 存**（一个 body 一个 mesh，跨 chunk，世界坐标）⇒ 高度天然一致。
   */
  private onWaterSolved(chunkKey: number, lip: number): void {
    this.water.setChunkLip(chunkKey, lip);
    const bodies = this.water.bodiesOfChunk(chunkKey);
    if (bodies.size === 0) return;
    for (const bodyId of bodies) {
      const lvl = this.water.bodyLevelOf(bodyId);
      if (lvl === undefined) continue;
      // ★ 水位的**唯一真源** = bodyLevelOf = min(各成员唇)；这里只做「变了没」判断
      const prev = this.water.bodyLevel(bodyId);
      if (Math.abs(lvl - prev) < 1e-4 && this.water.hasBodyLevel(bodyId)) continue;
      this.water.refreshBodyGeometry(bodyId);   // 粗面跟着水位走
      this.bodyRebuildPending.add(bodyId);     // 精细面按 body 重建
    }
    this.flushBodyRebuild();
  }

  /** 待重建几何的 body（合并触发） */
  private readonly bodyRebuildPending = new Set<number>();

  /** 重建受影响 body 的水面几何 */
  private flushBodyRebuild(): void {
    if (this.bodyRebuildPending.size === 0) return;
    const pending = [...this.bodyRebuildPending];
    this.bodyRebuildPending.clear();
    for (const bodyId of pending) this.rebuildBodyGeometry(bodyId);
  }

  /** 池底高度（世界 y；世界 4m 块坐标 → 该块地形高度） */
  private bedHeightAt(bx: number, bz: number): number {
    const B = BLOCKS_PER_SIDE;
    const cx = Math.floor(bx / B), cz = Math.floor(bz / B);
    const lx = bx - cx * B, lz = bz - cz * B;
    const d = this.raster.getChunkData(cx, cz);
    if (!d) return 0;
    return d.heights[(lz * 4) * CHUNK_SIZE + (lx * 4)];
  }

  /**
   * ★ 重建某水体的水面几何（**按 body 存**：一个 body 一个 mesh，跨 chunk，世界坐标）。
   *   高度 = body.L（唯一真源 = min(各成员唇)）⇒ 同一 body 内所有水面**完全一致**。
   *
   * ★ 粗/细判档（**按到玩家的距离**，2026-10-27）：body 中心距玩家 < WATER_FINE_DIST ⇒ 细网格（1m）；
   *   否则 ⇒ 粗网格（每块一张 quad）。
   *   ⚠️ 不能用「该 chunk 是否精细化过」判档：park 掉的远处 chunk 仍留在 meshes 里 ⇒ 永远判成"细"
   *   ⇒ 实测 121 个 body 全用细网格（85k 三角）就是踩了这个坑。
   */
  /**
   * ★★ 水面几何**分帧增量重建**（2026-11-09）
   *
   * 为什么：装配期一次重建几百个 body 的几何 ⇒ 单帧几百 ms ⇒ 卡爆（实测 10 FPS）。
   * 做法：重建请求进队列，**每帧只做 N 个**（按到玩家的距离由近及远）⇒ 尖峰摊平。
   * ★ 玩家附近的 body 优先 ⇒ 视觉上先见到该出现的水面。
   */
  private readonly waterRebuildQueue = new Set<number>();
  /** ★★ body 几何「构建输入签名」（2026-12-13）：块集 + 水位 + 档位。
   *  为什么需要：`applyPartition` 返回的是**全部** body（不是差分），而分区每 250ms
   *  一拍、探索期几乎一直 dirty ⇒ 每次都把所有 body 全量重建一遍（52 块的大水体走
   *  1m 细网格 ⇒ 单次十几 ms）。实测 HUD「水重建」是 82 帧**平均值 1.63ms**，
   *  折合每秒 ~130ms 纯浪费。这里把"输入没变"的 body 直接跳过。 */
  private readonly waterBodySig = new Map<number, number>();
  /** 每帧最多重建多少个 body 几何（性能预算）
   *  ★ 2026-11-15：8 → **1**。原实现"保底第一个 + 时间预算"，实际一帧能连着重建
   *  最多 8 个 body（每个可达 3~15ms）⇒ 偶发 100ms+ 的帧把鼠标吞掉。
   *  现在严格一帧一个，慢 body 之后再加冷却。 */
  private static readonly WATER_REBUILD_BUDGET = 1;
  /** ★ 水体重建冷却截止时刻（单 body 超 12ms 时按成本顺延，防连续重帧） */
  private waterCooldownUntil = 0;
  /** ★★ 水面重建单帧**时间**预算（ms，2026-11-15 用户定调「不能一帧干太多」）：
   *  单 body 重建 = 迭代剔除 ≤8 轮 × 成员块 × 池底采样，实测最贵可达 ~3ms/body
   *  ⇒ 只按"8 个"计数量会叠成 20ms+。改为**保底 1 个**、之后超预算即停（队列不丢）。 */
  private static readonly WATER_REBUILD_BUDGET_MS = MOBILE_RUNTIME ? 1.5 : 2;
  /** 分桶遍历（`bodyNearPlayer` = 遍历该 body 全部成员 chunk）的单帧上限（ms） */
  private static readonly WATER_BUCKET_BUDGET_MS = MOBILE_RUNTIME ? 0.75 : 1;

  /** ★ 请求重建某 body 的水面几何（入队 ⇒ 分帧执行） */
  private requestWaterRebuild(bodyId: number): void {
    this.waterRebuildQueue.add(bodyId);
  }

  /** ★ 分帧执行重建（每帧限量；近的优先） */
  private drainWaterRebuildQueue(): void {
    if (this.waterRebuildQueue.size === 0) return;
    if (performance.now() < this.waterCooldownUntil) return; // ★ 上一个 body 太重 → 歇几帧
    // ★ 近的优先（2026-11-14 修）：原实现在 sort 比较器里调 bodyNearPlayer ——
    //   每次比较调 4 次、每次还要遍历该 body 的全部成员 chunk（Math.hypot × N）。
    //   361 body 的队列排一轮 = 上万次遍历，且**每帧重排**。
    //   改为：先各算一次档位分两段（O(body)），再按段消费（段内保持插入序）。
    const near: number[] = [];
    const far: number[] = [];
    // ★ 分桶本身也计入预算：`bodyNearPlayer` 要遍历该 body 的全部成员 chunk，
    //   队列大时这一段就是几 ms。超 1ms 后剩下的按"远"处理（只降优先级，不丢）。
    const _tBucket = performance.now();
    let bucketCheap = true;
    for (const id of this.waterRebuildQueue) {
      if (bucketCheap && performance.now() - _tBucket > ChunkManager.WATER_BUCKET_BUDGET_MS) bucketCheap = false;
      (bucketCheap && this.bodyNearPlayer(id) ? near : far).push(id);
    }
    const _t0 = performance.now();
    let budget = ChunkManager.WATER_REBUILD_BUDGET;
    for (const id of near) {
      if (budget <= 0) return;
      // 保底 1 个（budget 已减 = 本帧必做），之后超时间预算即停
      if (budget < ChunkManager.WATER_REBUILD_BUDGET
        && performance.now() - _t0 > ChunkManager.WATER_REBUILD_BUDGET_MS) return;
      this.waterRebuildQueue.delete(id);
      const _trb = performance.now();
      this.rebuildBodyGeometry(id);
      const _rc = performance.now() - _trb;
      if (_rc > 12) this.waterCooldownUntil = performance.now() + _rc; // 重的 body → 按成本顺延
      budget--;
    }
    for (const id of far) {
      if (budget <= 0) return;
      if (budget < ChunkManager.WATER_REBUILD_BUDGET
        && performance.now() - _t0 > ChunkManager.WATER_REBUILD_BUDGET_MS) return;
      this.waterRebuildQueue.delete(id);
      const _trb = performance.now();
      this.rebuildBodyGeometry(id);
      const _rc = performance.now() - _trb;
      if (_rc > 12) this.waterCooldownUntil = performance.now() + _rc; // 重的 body → 按成本顺延
      budget--;
    }
  }

  private rebuildBodyGeometry(bodyId: number, force = false): void {
    const blocks = this.water.blocksOfBody(bodyId);
    if (!blocks || blocks.size === 0) {
      this.water.setBodyGeometry(bodyId, null);
      this.waterBodySig.delete(bodyId);
      return;
    }
    // ★ 档位：按 body 中心到玩家的距离；**大水体移动中强制粗档、静止后补精细**
    const fine = this.bodyNearPlayer(bodyId) && this.bodyFineAllowed(blocks.size);

    // ★★★ **「可以被允许的最低水位」**（2026-11-09，用户定口径）：
    //   body = 一个整体、脱离 chunk、**一个统一水位**（不要逐块水位）。
    //   算法（迭代剔除，收敛）：
    //     ① L = min(各块求解水位)
    //     ② 剔除「池底（周边地块高度）高于 L」的块 ⇒ 它在 L 处会露底 ⇒ 它不是水
    //     ③ 用剩余块重算 L ⇒ 重复直到稳定
    //   ⇒ 收敛到「所有保留块都容得下水的最低水位」⇒ body 内处处同高、无高低两层。
    const perBlock = this.water.blockLevelsOf(bodyId);
    const bedOf = (bk: number): number => {
      const bx = Math.floor(bk / 8192) - 4096;
      const bz = (bk % 8192) - 4096;
      return this.bedHeightAt(bx, bz);
    };
    let keep: number[] = [...blocks];
    let lvl = this.water.bodyLevelOf(bodyId);
    if (perBlock.size > 0 && lvl !== undefined) {
      for (let iter = 0; iter < 8; iter++) {
        const next: number[] = [];
        let nextLvl = Infinity;
        for (const bk of keep) {
          const lv = perBlock.get(bk);
          if (lv === undefined) { next.push(bk); continue; }
          // ★ 该块在此水位下会露底 ⇒ 剔除（它其实不是这个水体的一部分）
          if (lv - bedOf(bk) < -PLANE_Y_EPS) continue;
          next.push(bk);
          if (lv < nextLvl) nextLvl = lv;
        }
        if (next.length === keep.length && (nextLvl === lvl || !isFinite(nextLvl))) break;
        keep = next;
        if (!isFinite(nextLvl)) { lvl = undefined; break; }
        lvl = nextLvl;
      }
    }
    // ★★ **最终生成高度再随机下降 0.05~0.2m**（2026-11-09 用户要求）
    //   按 bodyId 哈希 ⇒ **稳定**（同一个 body 每次重建水位不跳变）
    if (lvl !== undefined) {
      const h = (Math.imul(bodyId ^ 0x9e3779b9, 0x85ebca6b) >>> 0);
      const r = ((h ^ (h >>> 15)) >>> 0) / 4294967296;
      lvl -= 0.05 + r * 0.15;
    }
    // ★★ 输入签名不变 ⇒ 几何与上次完全相同，直接跳过（否则每次分区刷新都全量重建）
    //   块集用**顺序无关**的加和哈希（Set 迭代序可能变，排序反而更贵）；
    //   水位量化到 1mm，避免浮点噪声造成"看起来变了"。
    let sig = fine ? 0x9e3779b1 : 0;
    for (const bk of keep) sig = (sig + Math.imul((bk ^ 0x9e3779b9) >>> 0, 0x85ebca6b)) >>> 0;
    sig = ((Math.imul(sig ^ Math.round((lvl ?? -9999) * 1000), 0xc2b2ae35) >>> 0) ^ keep.length) >>> 0;
    if (!force && this.waterBodySig.get(bodyId) === sig) return;
    this.waterBodySig.set(bodyId, sig);
    // ★★ 水位还没确定 ⇒ **仍然建几何**（用 0 兜底）。
    //   旧逻辑「细档 + lvl 未定 ⇒ 删掉整个 body 的几何」⇒ body 跨多个 chunk ⇒ 一起消失
    //   ⇒ 表现为「甚至整个 chunk 没水」。水位确定后会自动重建到正确高度。
    const raw = buildBodyWater({
      blocks: keep,
      level: lvl ?? 0,
      bedAt: (bx, bz) => this.bedHeightAt(bx, bz),
      isEdge: (bx, bz) => this.water.isEdgeBlock(
        chunkKeyOf(Math.floor(bx / BLOCKS_PER_SIDE), Math.floor(bz / BLOCKS_PER_SIDE)),
        worldBlockKey(bx, bz),
      ),
      // ★ **逐块**细分档（2026-11-09）：按**该块到玩家**的距离选 1m/4m
      //   ⇒ 同一个大 body 内，近处细、远处粗（不再"因为一小块近 ⇒ 整片都细"）。
      //   ★ 安全：body 一个水位 ⇒ 块边界顶点同高 ⇒ 1m 与 4m 的接缝不裂。
      step: fine ? 1 : 4,
      stepAt: (bx, bz) => {
        const wx = bx * 4 + 2, wz = bz * 4 + 2;
        const d = Math.hypot(wx - this.playerX, wz - this.playerZ);
        return d <= WATER_FINE_DIST ? 1 : 4;
      },
    });
    // ★ 远景（粗档）⇒ 进**合并大网格**（1 个 draw call）；近景（细档）⇒ 独立 mesh
    this.water.setBodyGeometry(bodyId, raw, !fine);
    this.water.setBodyTier(bodyId, fine);
  }

  /** ★ 水面档位巡检（玩家走近/走远 ⇒ 粗↔细切换；节流 250ms） */
  private waterTierCheckTimer = 0;
  /** ★ 玩家水平速度（m/s；update 里按帧位移算，用于高速移动时冻结水面换档） */
  private playerSpeed = 0;
  /** ★ 静止累计秒数（< 1m/s 连续计时；大水体静止 1.5s 后才补精细档） */
  private waterIdleSec = 0;

  /** ★ 该尺寸的 body 是否允许细档：
   *  - ≤ WATER_FINE_MAX_BLOCKS：随时可细档；
   *  - 24~72 块：**只在静止 ≥1.5s 后**补细档（移动中粗档，避免反复重建拖帧）；
   *  - > 72 块：永远粗档（单次重建成本过高）。 */
  private bodyFineAllowed(blockCount: number): boolean {
    if (blockCount <= WATER_FINE_MAX_BLOCKS) return true;
    if (blockCount > WATER_FINE_HUGE_BLOCKS) return false;
    return this.waterIdleSec >= WATER_FINE_IDLE_SEC;
  }
  private checkWaterTiers(dt: number): void {
    // ★★ 航行期水面根本不渲染 ⇒ 不换档（2026-11-15「高速移动转鼠标慢」）
    if (this.coarseOnly) return;
    // ★ 静止计时（大水体静止后才补精细档；移动中一律粗档）
    if (this.playerSpeed < 1) this.waterIdleSec += dt;
    else this.waterIdleSec = 0;
    // ★★ 高速移动（跑动/载具）时冻结换档：玩家每穿过一批 body 就触发一次
    //  3~4ms 的重建，而水面细节在 55m 外已淡出，根本看不见。
    //  速度降下来后（250ms 定时器仍在跑）再统一换。
    if (this.playerSpeed > 8) return;
    this.waterTierCheckTimer -= dt;
    if (this.waterTierCheckTimer > 0) return;
    this.waterTierCheckTimer = 0.25;
    // ★ 划分重算（**节流在此**：装配期只置标记 ⇒ 250ms 最多重算一次 ⇒ 不爆）
    this.refreshWaterPartition();
    for (const bodyId of this.water.allBodyIds()) {
      const curFine = this.water.bodyTierOf(bodyId);
      // ★ 滞回（粗→细 120m / 细→粗 150m）：边界来回抖动不再反复重建；
      //   大水体（块数超限）永远走粗档 —— 与 rebuildBodyGeometry 同一判据，防抖
      const fine = this.bodyNearPlayer(bodyId, curFine ? 150 : WATER_FINE_DIST)
        && this.bodyFineAllowed(this.water.blocksOfBody(bodyId)?.size ?? 0);
      if (curFine === fine) continue;
      this.requestWaterRebuild(bodyId);   // ★ 入队 ⇒ 分帧重建
    }
  }

  /** ★ 某水体是否在「细网格档」范围（按 body 中心到玩家的距离） */
  private bodyNearPlayer(bodyId: number, radius = WATER_FINE_DIST): boolean {
    const chunks = this.water.chunksOfBody(bodyId);
    if (chunks.size === 0) return false;
    let minD = Infinity;
    for (const ck of chunks) {
      const cx = Math.floor(ck / 8192) - 4096;
      const cz = (ck % 8192) - 4096;
      const dx = (cx + 0.5) * CHUNK_SIZE - this.playerX;
      const dz = (cz + 0.5) * CHUNK_SIZE - this.playerZ;
      const d = Math.hypot(dx, dz);
      if (d < minD) minD = d;
    }
    return minD <= radius;
  }

  /** 重建某 chunk 涉及的所有水体几何 */
  /**
   * ★ 登记块级水位 + **按水位拆分 body**（2026-11-09）
   *   ★ 逐块水位只用来算 **body 的统一水位**（见 rebuildBodyGeometry 的迭代剔除）。
   */
  private applyBlockLevels(waterG: WaterSurfaceRaw): void {
    this.water.setBlockLevels(waterG.blockLevels);
    // ★ 水位到齐 ⇒ 划分需重算（**只置标记** ⇒ 由 250ms 巡检统一执行 ⇒ 装配期不爆）
    this.markWaterPartitionDirty();
  }

  /**
   * ★★ **重算 body 划分并重建几何**（两阶段阶段 ②，2026-11-09）
   *
   * ① `water.rebuildBodyPartition()`：全量并查集重算（只连「相邻 + 水位兼容」的块）
   *    ⇒ **与加载顺序无关** ⇒ 同一片水不会被切成多个 body（= 两层水的根因）
   * ② 几何**差分重建**：只重建「新增 / 水位变了」的 body，删掉「消失」的
   *    ⇒ ★ 全量重建 400 个 body 会把装配打爆（实测 346ms/装配 ⇒ 10 FPS）
   *
   * ⚠️ **节流**：装配期每个 chunk 都会触发 ⇒ 必须合并成周期性执行
   *    （由 checkWaterTiers 的 250ms 巡检统一驱动；装配中只置 dirty 标记）。
   */
  private waterPartitionDirty = false;
  private waterPartitionTimer = 0;

  /** ★ 标记「划分需要重算」（装配/水位变化时调用；不立即执行 ⇒ 避免装配期爆炸） */
  private markWaterPartitionDirty(): void {
    this.waterPartitionDirty = true;
  }

  /** ★ 周期性执行划分重算（由 checkWaterTiers 驱动） */
  private refreshWaterPartition(): void {
    if (!this.waterPartitionDirty) return;
    this.waterPartitionDirty = false;
    // ★★ **并查集划分全部在 worker**（主线程零阻塞）
    this.water.requestPartitionAsync((bodies) => {
      const before = new Set(this.water.bodyIds());
      const after = this.water.applyPartition(bodies);
      // ★ 差分：只重建新增/变化的，删掉消失的（重建本身也入队 ⇒ 分帧执行）
      const afterSet = new Set(after);
      for (const id of before) {
        if (!afterSet.has(id)) {
          this.water.setBodyGeometry(id, null);
          this.waterBodySig.delete(id); // 几何已删 ⇒ 签名一起作废（同 id 复用时要重建）
        }
      }
      for (const id of after) this.requestWaterRebuild(id);
    });
  }

  private rebuildBodiesForChunk(cx: number, cz: number): void {
    for (const bodyId of this.water.bodiesOfChunk(chunkKeyOf(cx, cz))) {
      // ★ 地形被挖/改 ⇒ 池底与接边都变了：签名不一定变（块集/水位可能没动），必须强制重建
      this.rebuildBodyGeometry(bodyId, true);
    }
  }

  /**
   * ★ 水体水位链路诊断（给 HUD 看）。
   * 定位「各降各的」用：玩家所在 chunk 的 body、成员 chunk 数、body.L、
   * 以及每个成员 chunk 各自的唇全列出来。
   */
  waterDiag(chunkKey: number): string {
    const bodies = this.water.bodiesOfChunk(chunkKey);
    if (bodies.size === 0) return '（该 chunk 无水）';
    const parts: string[] = [];
    for (const bodyId of bodies) {
      const members = [...this.water.chunksOfBody(bodyId)];
      const lips = members.map((ck) => {
        const l = this.water.lipOfChunk(ck);
        return `${Math.floor(ck / 8192) - 4096},${ck % 8192 - 4096}=${l === undefined ? '未解' : l.toFixed(2)}`;
      });
      // ★ 诊断：成员 chunk 数 vs **实际水块数**（两者不等 ⇒ 登记不全 ⇒ 该 body 有块缺水面）
      const bBlocks = this.water.blocksOfBody(bodyId)?.size ?? 0;
      parts.push(
        `体${bodyId} 成员${members.length} 水块${bBlocks} L=${this.water.bodyLevel(bodyId).toFixed(2)}`
        + ` 不齐${this.water.misalignedCount(bodyId)} [${lips.join(' ')}]`,
      );
    }
    return parts.join(' | ');
  }

  /** ★ 水面网格数 / 粗面 mesh 数 / 体数（诊断用） */
  get waterMeshStats(): string {
    return `近${this.water.bodyMeshCount} 远${this.water.hasFarMesh ? 1 : 0} 组内${this.water.waterMeshInGroup} 体数${this.water.bodyCount}`
      + ` 面顶点${(this.water.waterVertCount / 1000).toFixed(1)}k 三角${(this.water.waterTriCount / 1000).toFixed(1)}k`;
  }

  /**
   * ★ 登记该 chunk 的水块归属（2026-10-27 架构收敛 P1-2a）——
   *   把本 chunk 的水块并进**世界级**水体分组（union-by-min ⇒ 跨 chunk 合并成一片海）。
   *   ★ 依据是 chunk 的 blockTypes（挖坑只改 levels，不改 blockTypes ⇒ 归属稳定）。
   */
  private registerWaterOwnership(cx: number, cz: number): void {
    const d = this.raster.getChunkData(cx, cz);
    if (!d) return;
    const B = BLOCKS_PER_SIDE;
    const keys: number[] = [];
    for (let bz = 0; bz < B; bz++) {
      for (let bx = 0; bx < B; bx++) {
        if (tileById(d.blockTypes[bz * B + bx]).genRole !== 'liquid') continue;
        keys.push(worldBlockKey(cx * B + bx, cz * B + bz));
      }
    }
    if (keys.length === 0) return;
    this.water.registerChunkWater(chunkKeyOf(cx, cz), keys);
    // ★ 两阶段阶段 ②：标记完 ⇒ 置 dirty（由 250ms 巡检统一重算 ⇒ 装配期不爆）
    this.markWaterPartitionDirty();
  }

  /** ③ 水面结果落地（per-chunk 解只**报告唇**；几何按 body 重建）
   *  ★ 三态（2026-09-16 破坏/水体解耦）：
   *    undefined = 【不更新】保持旧水面
   *    null / 0-quad = 空水面 → 拆掉旧网格
   *    有 quad    = 有解 ⇒ 上报唇 + 重建 body 几何
   *  ★ 2026-10-27：**per-chunk 的解不再直接决定水位**（用户定）——
   *    它只提供「唇候选」，最终水位 = body 内各成员唇的 min。 */
  private replaceWaterMesh(
    key: number,
    waterG: WaterSurfaceRaw | null | undefined,
  ): void {
    if (waterG === undefined) return;
    const cx = Math.floor(key / 8192) - 4096;
    const cz = (key % 8192) - 4096;
    this.registerWaterOwnership(cx, cz);            // 重算岸高（挖坑后岸变了）
    if (waterG && waterG.indices.length > 0) {
      this.water.reportLip(key, waterG.level ?? 0);   // ★ 只报告唇（chunk 级；兼容/兜底）
      // ★ 逐块水位（body.L 按自己覆盖的块取 min ⇒ 不同水体不混 ⇒ 无「两层水」）
      this.applyBlockLevels(waterG);
      // ★★ 登记**逐块水位**（2026-11-08）：body.L 改用它 ⇒ 不同水体不混 ⇒ 消除「两层水」
      this.applyBlockLevels(waterG);
    }
    this.rebuildBodiesForChunk(cx, cz);            // ★ 几何按 body 重建（高度 = body.L）
  }

  /**
   * ★ 异步水面落地（WaterSolve 慢算完成 → 只换水网格，不动地形/物理/装饰）。
   *  水允许迟到：期间坑洞早已按 waterMode:'none' 装配完毕并可见。
   *  @returns 是否落地成功（false = chunk 已卸载/未建/数据换代，结果丢弃）
   */
  private applyWaterResult(cx: number, cz: number, water: WaterSurfaceRaw): boolean {
    const key = chunkKeyOf(cx, cz);
    if (!this.meshes.has(key) && !this.voidKeys.has(key)) return false;
    this.replaceWaterMesh(key, water);
    return true;
  }

  /** ④ 装饰销毁（tag 版：不依赖 children 次序，水网格先/后挂都安全）：
   *  userData.decorKind==='decor' 的子树逐个 dispose；装饰碰撞体/围裙/台座
   *  刚体与注册表清除——重贴地重造由 pendingDecorJobs 预算化补挂
   *
   *  ★★ 2026-11-15「打植被整 chunk 植被消失一下再出现」修正：`detachVisual` 默认 true
   *    （整块重贴/卸载路径照旧拆视觉），但**挖坑原地更新（full）传 false**：
   *    那条路径拆完视觉到 `drainDecorJobs` 补挂之间隔着「DECOR_PER_FRAME=1 +
   *    耗时冷却 + assembleQueue 非空时整帧不补挂」三重节流 ⇒ 整块装饰（全部植被）
   *    空档 1~N 帧 ⇒ 用户看到"消失一下又出现"。
   *    false = 只清**物理刚体与查询索引**（挖坑后旧体必须换），视觉留给补挂环节
   *    `removeDecorLayers` 做"先建新层 → 再拆旧层"（同帧无缝，与 resnapProps 同款）。 */
  private teardownDecorOnly(key: number, group: THREE.Group, detachVisual = true): void {
    const ccx = Math.floor(key / 8192) - 4096;
    const ccz = (key % 8192) - 4096;
    if (detachVisual) {
      for (let i = group.children.length - 1; i >= 0; i--) {
        const c = group.children[i];
        if ((c.userData as { decorKind?: string }).decorKind !== 'decor') continue;
        group.remove(c);
        this.disposeVisual(c);
      }
      // 视觉已拆 → 引用同步作废（补挂时 buildDecorLayer 会重设）
      this.propLayers.delete(key);
    }
    unregisterPlantGustChunk(ccx, ccz); // ★ 子弹扫掠扭曲条目随道具层拆除（防残留引用）
    const oldProps = this.propBodies.get(key);
    if (oldProps) {
      for (const id of oldProps) this.host.destroyGround(id);
      this.propBodies.delete(key);
    }
    this.propRegistry.delete(key);
    const oldApron = this.apronBodies.get(key);
    if (oldApron !== undefined) {
      this.host.destroyGround(oldApron);
      this.apronBodies.delete(key);
    }
    const oldPlinth = this.plinthBodies.get(key);
    if (oldPlinth !== undefined) {
      this.host.destroyGround(oldPlinth);
      this.plinthBodies.delete(key);
    }
    // 洞顶属于地形结构，装饰重挂不能清除其网格或物理体。
  }

  /**
   * ★ 移除 chunk group 内所有装饰层（userData.decorKind === 'decor'）。
   *  2026-11-14 修「落地 → 再起飞 → 再落地后装饰物混乱」：
   *  drainDecorJobs 整块重贴地时只 `group.add(newLayer)`、从不拆旧层，
   *  同一 group 二次补挂就出现两份围裙/台座/道具（位置与外观错乱）。
   *  结构刚体由 createStructuralGround 负责旧体销毁，这里只管视觉。
   */
  private removeDecorLayers(group: THREE.Object3D, except?: THREE.Object3D | null): void {
    for (let i = group.children.length - 1; i >= 0; i--) {
      const c = group.children[i]!;
      if (c === except) continue;
      if ((c.userData as { decorKind?: string }).decorKind === 'decor') {
        group.remove(c);
        this.disposeVisual(c);
      }
    }
  }

  /**
   * ★ 装饰实例包围球膨胀（2026-11-14 用户定调「预防性增大不被剔除的范围」）：
   *   实例化装饰（植被/岩石/台座/围裙/洞顶）的包围球贴着实例边界，
   *   屏幕下缘（近处俯视）时球先出视锥 → 整组提前消失。
   *   统一补 DECOR_CULL_PAD 米余量；只动 InstancedMesh 自己的 boundingSphere，
   *   不碰共享几何的球（那是所有 chunk 共用的，改了会全局失效）。
   */
  private inflateDecorCull(root: THREE.Object3D): void {
    root.traverse((o) => {
      const im = o as THREE.InstancedMesh;
      if ((im as unknown as { isInstancedMesh?: boolean }).isInstancedMesh === true) {
        if (!im.boundingSphere) im.computeBoundingSphere();
        if (im.boundingSphere) im.boundingSphere.radius += ChunkManager.DECOR_CULL_PAD;
        return;
      }
      // ★ 普通 Mesh（洞顶岩板 / 石围裙）：几何是每 chunk 独立的，可安全膨胀；
      //   共享几何（decorShared）跳过——那份球是所有 chunk 共用的，改了会全局叠加。
      const m = o as THREE.Mesh;
      if ((m as unknown as { isMesh?: boolean }).isMesh !== true) return;
      const geo = m.geometry;
      if (!geo || (geo.userData as { decorShared?: boolean }).decorShared === true) return;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      if (geo.boundingSphere) geo.boundingSphere.radius += ChunkManager.DECOR_CULL_PAD;
    });
  }

  /** ★ 只拆道具层的**索引与碰撞**（围裙/台座/地形/水不动 —— §17.11）
   *  ★★ 2026-11-15「植被被打后整 chunk 闪」修正：**不再在这里摘除/释放道具层视觉**。
   *    本函数原先把 `propLayers` 里的旧层 `remove + disposeVisual`，
   *    而紧跟着的 `resnapProps` 走的是"先摘旧层（**不 dispose**）→ 建新层 → 再释放旧视觉"
   *    的无缝路径（见其 2026-11-14 修复注释）——旧层被这里提前释放后，那条路径拿不到
   *    `oldWrap`，等于退化成"先销毁材质/纹理再重建"⇒ 植被/贴图闪一下（打一株抖一次）。
   *    ⇒ 视觉层的拆除/释放统一交给 `resnapProps`；这里只清**索引与碰撞体**。 */
  private teardownPropsOnly(key: number): void {
    const ccx = Math.floor(key / 8192) - 4096;
    const ccz = (key % 8192) - 4096;
    unregisterPlantGustChunk(ccx, ccz); // ★ 子弹扫掠扭曲条目随道具层拆除（防残留引用）
    const oldProps = this.propBodies.get(key);
    if (oldProps) {
      for (const id of oldProps) this.host.destroyGround(id);
      this.propBodies.delete(key);
    }
    this.propRegistry.delete(key);
  }

  /** 晶体剩余几何与尖端查询使用相同的累计采集进度，不缩放原件。 */
  private crystalRemovedOf(cx: number, cz: number): (planIndex: number,variant?:number) => number {
    const params=mapDecorByKey('depleted_crystal')?.geometry?.params??{};
    return (i,v=0) => crystalRemovedCount(v,this.raster.crystalCollectedAt(cx,cz,i),this.crystalYieldOf(cx,cz,i),params);
  }

  /**
   * ★ 该装饰序号是否应从渲染/查询索引中移除：已采（植被） **或** 晶体已采空。
   * ★ 晶体采空按「当日累计采集量 ≥ 该颗总量」判定，不走 harvestedStore
   *   （那是植被的每日重建状态；晶体靠 RasterMap.beginDay 每天清采集量复活）。
   */
  private isPropGone(cx: number, cz: number, index: number): boolean {
    if (this.raster.isPropHarvested(cx, cz, index)) return true;
    const got = this.raster.crystalCollectedAt(cx, cz, index);
    return got > 0 && got >= this.crystalYieldOf(cx, cz, index);
  }

  /** ★ 局部重贴地（§17.11）：道具 y 按新表面重算（sink 不变），重挂道具层 + 碰撞体。
   *  位置/存在性沿用原计划——presence 哈希与 blockTypes 均未变，与整块重排等价；
   *  坡度门槛跨过时挖坑只会变陡，保留道具由 sink 吸收落位（不删除、不浮空）。 */
  private resnapProps(cx: number, cz: number, group: THREE.Object3D): void {
    const key = chunkKeyOf(cx, cz);
    const cached = this.decorCache.get(key);
    if (!cached) return;
    const props = cached.props.map((p) => ({
      ...p,
      y: this.raster.surfaceHeightAt(cx * CHUNK_SIZE + p.x, cz * CHUNK_SIZE + p.z) - (p.sink ?? 0),
    }));
    // ★ 已采采集物 / 已采空晶体不重挂（序号过滤；resnap 保留原数组顺序 → 下标仍对得上）
    const needFilter = this.raster.hasHarvestedAt(cx, cz) || this.raster.hasCrystalCollectedAt(cx, cz);
    const visibleProps = needFilter
      ? props.filter((_, i) => !this.isPropGone(cx, cz, i))
      : props;
    // ★ 子弹扫掠：把"渲染实例 → 计划序号"对齐信息随层给渲染器（propRegistry 索引驱动）
    const planIdx: number[] = [];
    for (let i = 0; i < props.length; i++) {
      if (this.isPropGone(cx, cz, i)) continue;
      planIdx.push(i);
    }
    // ★ 2026-11-14 修「打一下整个 chunk 的装饰/植被都闪」：
    //   本函数原来只 `group.add(新道具层)`、从不摘旧的（teardownPropsOnly 无调用点），
    //   于是每挖一次就在同一 group 里叠一层 → 整块装饰/植被重叠闪烁。
    //   改为：先摘旧层（不 dispose）→ 建新层并就位 → 再释放旧视觉，同帧无缝、无空档。
    const oldWrap = this.propLayers.get(key) ?? null;
    if (oldWrap) oldWrap.parent?.remove(oldWrap);
    unregisterPlantGustChunk(cx, cz);   // 必须在 buildPropLayer 之前（build 内会重新注册）
    if (visibleProps.length > 0) {
      const propLayer = buildPropLayer(visibleProps, {
        cx, cz, originX: cx * CHUNK_SIZE, originZ: cz * CHUNK_SIZE,
        planIdx, removedOf: this.crystalRemovedOf(cx, cz),
      });
      if (propLayer) {
        this.inflateDecorCull(propLayer); // ★ 预防性放大剔除范围（同首建口径）
        const wrap = new THREE.Group();
        wrap.position.set(-CHUNK_SIZE / 2, 0, -CHUNK_SIZE / 2);
        (wrap.userData as { decorKind?: string }).decorKind = 'decor';
        wrap.add(propLayer);
        group.add(wrap);
        this.propLayers.set(key, wrap);
      }
    }
    // ★ 旧层释放：若这次没建新层（全采完 / buildPropLayer 返回 null），
    //   `propLayers` 必须一起清掉 —— 否则它会指向已 dispose 的对象，
    //   下次 resnap / teardown 对已释放对象操作（二次 dispose / parent 已 null）。
    if (oldWrap) {
      this.disposeVisual(oldWrap);
      if (this.propLayers.get(key) === oldWrap) this.propLayers.delete(key);
    }
    this.createDecorColliders(cx, cz, { ...cached, props });
    cached.props = props;
  }

  /** ★ 装饰计划入缓存（**完整**：props 供重贴地/重挂，decals/propVolumes 供接缝重建
   *  重新烘焙复用）。2026-11-14：原先只留 props（省内存），但会让 planDecor 每次都
   *  重跑逐道具采样 → 单块数 ms、每帧被 processQueue 吃满。完整计划每块几 KB，值得。 */
  private cacheDecorPlan(key: number, decor: DecorPlan): void {
    this.decorCache.set(key, decor);
  }

  /** ★ 装饰任务入队（full > props 合并：同 chunk 更强者优先） */
  private queueDecorJob(cx: number, cz: number, maps: ChunkMaps, mode: 'full' | 'props'): void {
    const key = chunkKeyOf(cx, cz);
    const prev = this.pendingDecorJobs.get(key);
    const final: 'full' | 'props' = prev?.mode === 'full' || mode === 'full' ? 'full' : 'props';
    this.pendingDecorJobs.set(key, { cx, cz, maps, mode: final });
  }

  /** ★ 挖坑装饰影响判定：none=无影响（不拆不建）/ props=仅道具 / full=整块（结构件/未知） */
  private decideDecorMode(
    cx: number, cz: number,
    dd: { cells: Set<number>; full: boolean; props: boolean } | undefined,
  ): 'none' | 'props' | 'full' {
    const key = chunkKeyOf(cx, cz);
    const plan = this.decorCache.get(key);
    if (!plan) return 'full';           // 无计划（首建等）：走整块
    if (!dd) return 'full';             // 非挖动触发（其它）：保守整块
    if (dd.full) return 'full';         // 含 platform 地块的邻块联动：保守整块
    // 邻块联动已降级（整块无 platform）：脏区带精确登记过 → 只重贴一次道具
    if (dd.cells.size === 0) return dd.props ? 'props' : 'none';
    if (this.dirtyTouchesPlatform(cx, cz, dd.cells)) return 'full'; // 围裙/台座可能受影响
    // 道具足迹 ±6m 与脏区相交 → 仅重贴道具（余量覆盖层过渡 W=0.5m/层 × 深挖）
    for (const p of plan.props) {
      const x0 = Math.max(0, Math.floor(p.x) - 6);
      const x1 = Math.min(CHUNK_SIZE - 1, Math.floor(p.x) + 6);
      const z0 = Math.max(0, Math.floor(p.z) - 6);
      const z1 = Math.min(CHUNK_SIZE - 1, Math.floor(p.z) + 6);
      for (let lz = z0; lz <= z1; lz++) {
        for (let lx = x0; lx <= x1; lx++) {
          if (dd.cells.has(lz * CHUNK_SIZE + lx)) return 'props';
        }
      }
    }
    // ★ 邻块联动（cells 是映射的影响带、未必压到道具足迹）→ 至少重贴一次道具 y，
    //   防「seam 侧道具被挖动下沉后仍浮空」。resnapProps 廉价（只拆/建道具层）。
    if (dd.props) return 'props';
    return 'none';
  }

  /** 脏区是否靠近 platform 地块（±2 个 4m 块）——围裙/台座结构件的保守触发 */
  private dirtyTouchesPlatform(cx: number, cz: number, cells: Set<number>): boolean {
    const d = this.raster.getChunkData(cx, cz);
    if (!d) return true;
    const B = BLOCKS_PER_SIDE;
    for (const idx of cells) {
      const lx = idx % CHUNK_SIZE;
      const lz = (idx / CHUNK_SIZE) | 0;
      const b0x = Math.max(0, (lx >> 2) - 2), b1x = Math.min(B - 1, (lx >> 2) + 2);
      const b0z = Math.max(0, (lz >> 2) - 2), b1z = Math.min(B - 1, (lz >> 2) + 2);
      for (let bz = b0z; bz <= b1z; bz++) {
        for (let bx = b0x; bx <= b1x; bx++) {
          if (tileById(d.blockTypes[bz * B + bx]).genRole === 'platform') return true;
        }
      }
    }
    return false;
  }

  /** 用几何字节构建地形 top/wall 网格 + 合并 trimesh（供非破坏装配与增量重建共用）
   *  ★ 同时登记 terrainVisuals（原地更新用）+ 包围球：Worker 传 y 范围 → 解析构造
   *  （免主线程 O(n) 扫描）+6m 下沉余量（挖坑只降不高，原地更新免重算、视锥不误裁）
   *  ★ 2026-10-27：**不再建水面网格**（水面归 WaterStore 独立存储，见 water.set）。 */
  private buildTerrainMeshes(
    cx: number, cz: number, maps: ChunkMaps,
    topG: FaceGeometry, wallG: FaceGeometry,
    bounds?: { top: GeomBounds; wall: GeomBounds },
  ): { meshes: THREE.Object3D[]; pv: Float32Array; pi: Uint32Array } {
    const _tb = performance.now();
    const toGeo = (g: FaceGeometry, b?: GeomBounds): THREE.BufferGeometry => {
      const geo = new THREE.BufferGeometry();
      // ★ 位置优先走 16 位量化（normalized；着色器 decPos 还原 chunk 局部坐标）
      const positions=TERRAIN_RAW_POSITIONS?g.vertices:(g.vertices16??quantizePositions(g));
      geo.setAttribute("position",new THREE.BufferAttribute(positions,3,!TERRAIN_RAW_POSITIONS));
      if (g.uvs) geo.setAttribute("uv", new THREE.BufferAttribute(g.uvs, 2, true));
      // ★ 顶点色 = RGBA8（normalized 读取）：RGB 补丁色 + A 补丁权重（原 color+apw 两属性已合并）
      if (g.colors) geo.setAttribute("color", new THREE.BufferAttribute(g.colors, 4, true));
      // ★ 无 normal 属性：法线由片元着色器 cross(dFdx, dFdy) 重建
      geo.setIndex(new THREE.BufferAttribute(g.indices, 1));
      this.setPaddedSphere(geo, b);
      return geo;
    };
    const palette = this.chunkPalette(cx, cz);
    const chunkDataForMat = this.raster.getChunkData(cx, cz);
    const matCfg = chunkDataForMat ? buildTileRenderConfig(chunkDataForMat, palette) : undefined;
    const mat = new TerrainMaterial(maps.albedo, maps.lightmap, maps.matLow, matCfg, true);
    (mat as unknown as { userData: { lightMap?: THREE.Texture; tileIds?: THREE.Texture; cached?: boolean } }).userData =
      { lightMap: maps.lightmap, tileIds: matCfg?.tileIds, cached: true };
    const topMesh = new THREE.Mesh(toGeo(TERRAIN_RAW_POSITIONS?topG:(topG.sharedFine?.regular??topG), bounds?.top), mat);
    const meshes: THREE.Object3D[] = [topMesh];
    const sharedTop=!TERRAIN_RAW_POSITIONS&&topG.sharedFine?makeSharedFineMesh(topG.sharedFine,mat,bounds?.top):undefined;
    if(sharedTop)meshes.push(sharedTop);
    let sharedWall:SharedFineMesh|undefined;
    let wallMesh: THREE.Mesh | null = null;
    if (wallG.indices.length > 0) {
      wallMesh = new THREE.Mesh(toGeo(TERRAIN_RAW_POSITIONS?wallG:(wallG.sharedFine?.regular??wallG), bounds?.wall), new WallMaterial(maps.albedo, maps.lightmap, matCfg, true));
      meshes.push(wallMesh);
      if(!TERRAIN_RAW_POSITIONS&&wallG.sharedFine){sharedWall=makeSharedFineMesh(wallG.sharedFine,wallMesh.material as THREE.Material,bounds?.wall);meshes.push(sharedWall);}
    }
    // ★ 2026-10-27：水面网格**不再**由这里建、也不再挂 chunk group ——
    //   改由 WaterStore 独立持有（见 assembleTableChunk / rebuildTerrainOnly 的 water.set）。
    // ★ 原地更新登记（key → mesh 引用；破坏重建走 attr 原地写，不重建 Mesh/材质）
    this.terrainVisuals.set(chunkKeyOf(cx, cz), { top: topMesh, wall: wallMesh, sharedTop,sharedWall, fineS: this.chunkFineS.get(chunkKeyOf(cx, cz)) ?? FINE_S_NEAR });

    const nVT = topG.vertices.length / 3;
    const pv = new Float32Array(topG.vertices.length + wallG.vertices.length);
    pv.set(topG.vertices, 0);
    pv.set(wallG.vertices, topG.vertices.length);
    const pi = new Uint32Array(topG.indices.length + wallG.indices.length);
    pi.set(topG.indices, 0);
    for (let i = 0; i < wallG.indices.length; i++) pi[topG.indices.length + i] = wallG.indices[i] + nVT;
    digPerf.terrainMesh += performance.now() - _tb;
    return { meshes, pv, pi };
  }

  /** ★ 包围球解析构造：center=(0, yMid, 0)、r=√((S/2)²×2+dy²)+6m 挖深余量
   *  （mesh 原点=chunk 中心，全部顶点 |x|,|z| ≤ S/2、y∈[minY,maxY] → 精确覆盖）；
   *  bounds 缺失时用完整解码窗口，不能用归一化顶点直接计算包围球。 */
  private setPaddedSphere(geo: THREE.BufferGeometry, b?: GeomBounds): void {
    const half = CHUNK_SIZE / 2;
    if (b && Number.isFinite(b.minY) && Number.isFinite(b.maxY) && b.minY <= b.maxY) {
      const mid = (b.minY + b.maxY) * 0.5;
      const dy = (b.maxY - b.minY) * 0.5;
      geo.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(0, mid, 0),
        Math.sqrt(half * half * 2 + dy * dy) + 6,
      );
    } else {
      // ★ bounds 缺失（旧数据兜底）不能用 computeBoundingSphere：position 可能是
      //   16 位量化数据（0..1 域）→ 算出来的球只有 ~1m，会整块被视锥裁掉。
      //   这里取保守球（水平 ±30 + 垂直量化窗口半幅 + 6m 余量）。
      geo.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(0, POS_Y_OFF + POS_Y_SPAN * .5, 0),
        Math.sqrt(half * half * 2 + POS_Y_SPAN * POS_Y_SPAN * 0.25) + 6,
      );
    }
  }

  /** ★ chunk 地面刚体创建：分区优先（宿主不支持 → 整 chunk 合并 trimesh 兜底）。
   *  ★ 物理 cooking 摊帧（2026-09-11）：玩家脚下热点 chunk 同步全建（防掉坑），
   *    其余 chunk 只建首分区 → 余下分区进 groundCellQueue 帧预算化 cooking，
   *    避免单块装配出现 ~100ms 尖峰（初始入图 25 块连建尤其明显）。 */
  private createChunkGround(
    key: number, cx: number, cz: number,
    pv: Float32Array, pi: Uint32Array, cells?: PatchGroundCell[],
  ): void {
    const _tg = performance.now();
    // ★★ 是否为 chunk 建**地形物理**（Rapier trimesh 分区）
    //   2026-12-13 用户定：**进游戏不自动建**（"chunk 的物理不要进入游戏后自动创建了，
    //   物理没那么重要"）。
    //   ★ 代价（已知且接受）：
    //     · 子弹不再撞地形 ⇒ 不落地、无"击中地面"特效、不反弹、射程由寿命决定；
    //     · 远处掉落的动态物不再落地（直接消失）；
    //     · 挖坑时不再原位换地面 collider（视觉照常变）。
    //   ★ 不受影响（本来就不依赖物理）：角色/敌人高度与移动（raster 高度场）、
    //     子弹命中敌人/装饰物/掩体（逻辑判定 + 掩体等 fixed cuboid）、索敌遮挡（墙/掩体）。
    //   ★ 要开回来：把这里改回 true（物理档的摘除/重建逻辑仍在，见 physTier）。
    if (ChunkManager.CHUNK_GROUND_PHYSICS
      && cells && cells.length > 0 && this.host.createGroundCells) {
      // ★ 留存分区几何（封存时摘 collider ⇒ 回程要能重建）
      this.physTier.remember(key, cells);
      const hot = key === this.hotChunkKey;
      // ★ 2026-09-15 修「按 F 停靠单帧 150ms」最大的一笔：
      //   热点 chunk 原先 `first = cells`（全 9 个分区）→ WorldMode.createGroundCells
      //   内部 for 循环逐个 `setTileCollider`（实测 4.6~6.5ms/个，Rapier 同步建 trimesh
      //   QBVH）→ 停靠装配那一帧白吃 ~40ms。
      //   现在只同步建「玩家脚下那个分区」（保证站得住/掉得下去），其余 8 个分区改走
      //   groundCellQueue 帧预算化 cooking（约 8 帧 ≈ 0.13s 铺完；脚下分区从不延迟）。
      let sync: PatchGroundCell[] = [cells[0]];
      let queued: PatchGroundCell[] = cells.slice(1);
      if (hot) {
        const focus = this.hotFocusSlot(cx, cz);
        const fi = focus === null ? -1 : cells.findIndex((c) => c.slot === focus);
        if (fi >= 0) {
          sync = [cells[fi]];
          queued = cells.filter((_, i) => i !== fi);
        } else {
          sync = cells; // 找不到脚下分区（坐标异常）→ 保守全同步，防掉坑
          queued = [];
        }
      }
      const id = this.host.createGroundCells(cx, cz, sync);
      if (id !== null && id !== undefined) {
        this.bodies.set(key, id);
        // ★ 远期 chunk：8 个分区不进队列，改为"玩家靠近才补建"（见 LAZY_GROUND_RADIUS 注释）
        const dist = Math.max(Math.abs(cx - this.hotPcx), Math.abs(cz - this.hotPcz));
        if (dist <= ChunkManager.LAZY_GROUND_RADIUS) {
          for (const c of queued) {
            this.groundCellQueue.set(id * 1024 + c.slot, {
              bodyId: id,
              slot: c.slot,
              vertices: c.vertices,
              indices: c.indices,
            });
          }
        } else if (queued.length > 0) {
          this.lazyGround.set(key, { cx, cz, bodyId: id, cells: queued });
        }
        digPerf.chunkGround += performance.now() - _tg;
        return;
      }
    }
    // ★★ 整块合并 trimesh 同样**不建**（2026-12-13 用户定："chunk 的物理不要进入游戏后
    //   自动创建了"）—— 这条比 9 个小分区更肥：整块几十万顶点 ⇒ Rapier 侧 QBVH 单块就能
    //   吃掉几十 MB（WASM 实测涨到 644MB 的真凶）。开关同 CHUNK_GROUND_PHYSICS。
    if (ChunkManager.CHUNK_GROUND_PHYSICS) {
      this.bodies.set(key, this.host.createGround(cx, cz, pv, pi));
    }
    digPerf.chunkGround += performance.now() - _tg;
  }

  // ============================================================
  // ★ 地形补丁（§14.10 剔除+打补丁：子弹撞地 → 区域统一补丁材质）
  // ============================================================

  /**
   * 某世界坐标 (x,z) 是否已是补丁 cell（只读查询；供判定/验收用）
   */
  isPatchedAt(px: number, pz: number): boolean {
    if (this.boss4D) return false; // 四维空间不扣地形
    return this.raster.isLevelPatched(px, pz);
  }

  /**
   * ★ 世界点 (x,z) 半径 r 内是否存在指定 key 的装饰实体（不含四维空间）。
   * 装饰计划按 seed/chunk 确定性复算（纯查询，不建网格），对命中点所在 chunk
   * 及其邻环逐一重算 → 世界坐标 = cx*60 + 本地（chunk 群中心+30 / 装饰层 −30 抵消）。
   * 物品掉落管线用：耗尽原石晶体（depleted_crystal，探测定界 ~3m）→ 异铁。
   */
  /**
   * ★ 装饰实体查询：命中点附近（水平距离 ≤ r）的可碰撞装饰物，取最近的那个。
   * 权威索引 = propRegistry（实际存在物；随 createDecorColliders / chunk 销毁同步）。
   * 含本 chunk + 8 邻环（跨片边界处的实体仍会被探到）。
   * ★ 可选 key：只取指定类型（祖宗挖矿索敌"耗尽原石晶体"）。
   */
  queryPropsNear(x: number, z: number, r: number, key?: string): ImpactProp | null {
    if (this.boss4D || this.propRegistry.size === 0) return null;
    const baseCx = Math.floor(x / CHUNK_SIZE);
    const baseCz = Math.floor(z / CHUNK_SIZE);
    const r2 = r * r;
    let best: ImpactProp | null = null;
    let bestD2 = Infinity;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.propRegistry.get(chunkKeyOf(baseCx + dx, baseCz + dz));
        if (!list) continue;
        for (const p of list) {
          if (key && p.key !== key) continue; // ★ 指定类型过滤（挖矿索敌用）
          const ddx = p.x - x;
          const ddz = p.z - z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 <= r2 && d2 < bestD2) {
            bestD2 = d2;
            best = {
              key: p.key, x: p.x, y: p.y, z: p.z, r: p.r, h: p.h,
              cx: p.cx, cz: p.cz, index: p.index,
            };
          }
        }
      }
    }
    return best;
  }

  /** Falling character vs actual surviving crystal tips; reads only loaded prop data.
   *  Segment is the player's feet before and after THIS simulation frame. */
  queryCrystalFallTip(from:{x:number;y:number;z:number},to:{x:number;y:number;z:number},footRadius:number,peakY:number,minDrop:number):{x:number;y:number;z:number}|null{
    if(this.boss4D||this.propRegistry.size===0||from.y<=to.y)return null;
    // Crystal needles lean outside the nominal cuboid. Conservative broad phase,
    // then the exact authored transformed point against the swept foot disk.
    const margin=5+footRadius;
    const minX=Math.min(from.x,to.x)-margin,maxX=Math.max(from.x,to.x)+margin;
    const minZ=Math.min(from.z,to.z)-margin,maxZ=Math.max(from.z,to.z)+margin;
    let best:{x:number;y:number;z:number}|null=null,bestT=Infinity;
    for(let cz=Math.floor(minZ/CHUNK_SIZE);cz<=Math.floor(maxZ/CHUNK_SIZE);cz++){
      for(let cx=Math.floor(minX/CHUNK_SIZE);cx<=Math.floor(maxX/CHUNK_SIZE);cx++){
        const key=chunkKeyOf(cx,cz),list=this.propRegistry.get(key),plan=this.decorCache.get(key);
        if(!list||!plan)continue;
        for(const p of list){
          if(p.key!=='depleted_crystal'||p.x<minX||p.x>maxX||p.z<minZ||p.z>maxZ||this.isPropGone(cx,cz,p.index))continue;
          const authored=plan.props[p.index];if(!authored||authored.propKey!==p.key)continue;
          const removed=this.crystalRemovedOf(cx,cz)(p.index,authored.variant%4);
          forEachCrystalWorldTip(authored,p.x,p.z,removed,(x,y,z)=>{
            if(y>=from.y||y<to.y||peakY-y<minDrop)return;
            const t=(from.y-y)/(from.y-to.y);if(t>=bestT)return;
            const dx=from.x+(to.x-from.x)*t-x,dz=from.z+(to.z-from.z)*t-z;
            if(dx*dx+dz*dz>footRadius*footRadius)return;
            // A buried tip does not hurt through the intervening terrain.
            if(y<=this.raster.surfaceHeightAtFor(x,z,y)+.02)return;
            best={x,y,z};bestT=t;
          });
        }
      }
    }
    return best;
  }

  /** 附近（r 内）是否存在某类装饰性实体（授权实现 = propRegistry，无重放代价） */
  hasPropTypeNear(x: number, z: number, propKey: string, r: number): boolean {
    return this.queryPropsNear(x, z, r, propKey) !== null;
  }

  /** ★ 命中解析层：一次调用产出权威 ImpactReport（地形修改 / 掉落 / 表现三端共用） */
  resolveImpact(x: number, y: number, z: number): ImpactReport {
    const bx = Math.floor(x / BLOCK_SIZE);
    const bz = Math.floor(z / BLOCK_SIZE);
    const cx = Math.floor(bx / BLOCKS_PER_SIDE);
    const cz = Math.floor(bz / BLOCKS_PER_SIDE);
    let id = 0;
    let role = '';
    let h = 0;
    const cd = this.raster.getChunkData(cx, cz);
    if (cd) {
      const lbx = bx - cx * BLOCKS_PER_SIDE;
      const lbz = bz - cz * BLOCKS_PER_SIDE;
      id = cd.blockTypes[lbz * BLOCKS_PER_SIDE + lbx];
      role = tileById(id).genRole;
      const gx = Math.min(CHUNK_SIZE - 1, Math.max(0, Math.floor(x - cx * CHUNK_SIZE)));
      const gz = Math.min(CHUNK_SIZE - 1, Math.max(0, Math.floor(z - cz * CHUNK_SIZE)));
      h = cd.heights[gz * CHUNK_SIZE + gx];
    }
    // ★ 浮空洞顶命中判定：点在岩板厚度带内（含上下 0.6 余量）
    let capHit = false;
    if (cd?.caveCap) {
      const lbx = bx - cx * BLOCKS_PER_SIDE;
      const lbz = bz - cz * BLOCKS_PER_SIDE;
      const cap = cd.caveCap[lbz * BLOCKS_PER_SIDE + lbx];
      const ceiling=cd.caveCeil?.[lbz*BLOCKS_PER_SIDE+lbx];
      if (Number.isFinite(cap) && y >= caveUndersideY(cap,x,z,this.raster.worldSeed,ceiling)-.6 && y <= cap + .6) capHit = true;
    }
    let water: ImpactReport['water'] = capHit ? 'none' : role === 'liquid' ? 'hit' : 'none';
    if (water === 'none') {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (this.isLiquidBlock(bx + dx, bz + dz)) {
          water = 'edge';
          break;
        }
      }
    }
    return {
      x, y, z,
      tile: { cx, cz, bx, bz, id, role, h },
      water,
      prop: this.queryPropsNear(x, z, PROP_PROBE_R),
      capHit,
    };
  }

  /** 世界 4m 块 → 生成长相 role（无数据 = ''，视为不可挖） */
  private blockRole(bx: number, bz: number): string {
    const cd = this.raster.getChunkData(Math.floor(bx / BLOCKS_PER_SIDE), Math.floor(bz / BLOCKS_PER_SIDE));
    if (!cd) return '';
    const lbx = bx - Math.floor(bx / BLOCKS_PER_SIDE) * BLOCKS_PER_SIDE;
    const lbz = bz - Math.floor(bz / BLOCKS_PER_SIDE) * BLOCKS_PER_SIDE;
    if (lbx < 0 || lbx >= BLOCKS_PER_SIDE || lbz < 0 || lbz >= BLOCKS_PER_SIDE) return '';
    return tileById(cd.blockTypes[lbz * BLOCKS_PER_SIDE + lbx]).genRole;
  }

  private isLiquidBlock(bx: number, bz: number): boolean {
    return this.blockRole(bx, bz) === 'liquid';
  }

  /**
   * ★ 子弹撞地 → 补丁层数 +1（§14.11 R=0.6/D=0.2/层）：
   *   1) 水平圆与 coarse cell AABB 判交 → digCells 逐格 +1（不封顶；同点连打持续加深，
   *      视觉饱和由包络场几何吸收 → digCells 返回 false 跳过重建）
   *   2) 有可见变化才重建受影响 chunk —— 几何生成走 terrainPatch Worker；
   *      Worker 不可用 → 主线程同步同函数；纹理缓存缺失 → 既有标准烘焙管线兜底
   *   3) chunk 未建成（未达构建半径）只登记（levels 随数据落库）→ 将来烘焙自然带补丁
   */
  /** 非帧驱动调用保留同步提交语义（编辑器/专项检查等）；游戏入口使用 queueBulletImpact。 */
  playBulletImpact(r: ImpactReport): void {
    this.queueBulletImpact(r);
    this.flushBulletImpactBatch();
  }

  /** 普通地形编辑只记录坐标；不同实体共用同一个 ChunkManager 队列。命中反馈仍由调用层即时处理。 */
  queueBulletImpact(r: ImpactReport, interactive=false): void {
    if (this.boss4D) return;
    // 洞顶是独立浮空结构，不属于普通高度层编辑；保持其原有即时处理。
    if (r.capHit) {
      this.digCaveCap(r.tile.cx, r.tile.cz, r.tile.bx, r.tile.bz);
      return;
    }
    digPerf.hits++;
    const point={x:r.x,z:r.z};
    if(interactive){
      // 玩家独立即时通道：直接提交当前编辑，不等待其他实体的帧末批次。
      this.commitGroundImpacts([point],true);
      this.flushPatchRebuilds(true);
    }else this.pendingGroundImpacts.push(point);
  }

  /** 在整帧所有物理接触及地形扫掠之后一次提交。相同 1m 格累加层数而非丢弃重复。 */
  flushBulletImpactBatch(): void {
    if (!this.pendingGroundImpacts.length) return;
    const points=this.pendingGroundImpacts;
    this.pendingGroundImpacts=[];
    this.commitGroundImpacts(points,false);
  }

  /** 两通道共享一套层数合并、局部脏区和网格更新实现。 */
  private commitGroundImpacts(points:readonly {x:number;z:number}[],interactive:boolean):void {
    const start=performance.now();
    const grouped=new Map<number,{cx:number;cz:number;levels:Map<number,number>;dirty:Set<number>}>();
    const areas=new Map<string,TerrainDigArea>();
    const R=0.49; // 原有游戏地形修改范围不变
    for(const r of points){
      this.dugFocusKey=chunkKeyOf(Math.floor(r.x/CHUNK_SIZE),Math.floor(r.z/CHUNK_SIZE));
      let minX=Infinity,minZ=Infinity,maxX=-Infinity,maxZ=-Infinity;
      for(const c of circleCells(r.x,r.z,R,CHUNK_SIZE)){
        const key=chunkKeyOf(c.cx,c.cz);
        let rec=grouped.get(key);
        if(!rec){rec={cx:c.cx,cz:c.cz,levels:new Map(),dirty:new Set()};grouped.set(key,rec);}
        const index=c.lz*CHUNK_SIZE+c.lx;
        rec.levels.set(index,Math.min(255,(rec.levels.get(index)??0)+1));
        rec.dirty.add(worldBlockKey(c.cx*BLOCKS_PER_SIDE+(c.lx>>2),c.cz*BLOCKS_PER_SIDE+(c.lz>>2)));
        const wx=c.cx*CHUNK_SIZE+c.lx,wz=c.cz*CHUNK_SIZE+c.lz;
        minX=Math.min(minX,wx);maxX=Math.max(maxX,wx);minZ=Math.min(minZ,wz);maxZ=Math.max(maxZ,wz);
      }
      if(Number.isFinite(minX)){
        const x=(minX+maxX)/2,z=(minZ+maxZ)/2,radius=Math.max(1,Math.ceil((Math.max(maxX-minX,maxZ-minZ)+1)/2));
        areas.set(x+':'+z+':'+radius,{x,z,r:radius});
      }
    }
    if(!grouped.size)return;
    const byChunk=new Map<number,{cx:number;cz:number;cells:{lx:number;lz:number;layers:number}[];dirty:Set<number>}>();
    for(const [key,rec] of grouped){
      const cells=[...rec.levels].map(([idx,layers])=>({lx:idx%CHUNK_SIZE,lz:Math.floor(idx/CHUNK_SIZE),layers}));
      byChunk.set(key,{cx:rec.cx,cz:rec.cz,cells,dirty:rec.dirty});
      digPerf.impactCells+=cells.length;
    }
    digPerf.impactBatches++;
    digPerf.impactChunks+=byChunk.size;
    this.applyDigGroups(byChunk,[...areas.values()],interactive);
    digPerf.impactBatchMs+=performance.now()-start;
  }

  /** ★ 统一挖坑落地：逐 chunk digCells → 帧间合并重建 + 跨块联动（playBulletImpact / digRect 共用） */
  private applyDigGroups(byChunk: Map<number, {
    cx: number; cz: number;
    cells: { lx: number; lz: number; layers?: number }[];
    dirty: Set<number>;
  }>, areas?: readonly TerrainDigArea[], interactive=false): void {
    // ★ 挖坑有实质变化 → 通知上层；普通批次保留原始局部窗口。
    let minWX = Infinity, minWZ = Infinity, maxWX = -Infinity, maxWZ = -Infinity;
    for (const [, rec] of byChunk) {
      for (const c of rec.cells) {
        const wx = rec.cx * CHUNK_SIZE + c.lx, wz = rec.cz * CHUNK_SIZE + c.lz;
        if (wx < minWX) minWX = wx;
        if (wz < minWZ) minWZ = wz;
        if (wx > maxWX) maxWX = wx;
        if (wz > maxWZ) maxWZ = wz;
      }
    }
    let dugSomething = false;
    for (const [, rec] of byChunk) {
      const _t0 = performance.now();
      const changed = this.raster.digCells(rec.cx, rec.cz, rec.cells);
      digPerf.digCells += performance.now() - _t0;
      if (changed) { dugSomething = true;
        // ★ 帧间合并：不立即重建——digCells 已同步落库（数据即时正确），
        //   视觉重建攒进 pendingPatches，flushPatchRebuilds 每帧开头合并为一次
        const key = chunkKeyOf(rec.cx, rec.cz);
        if (this.meshes.has(key) || this.voidKeys.has(key)) {
          let p = this.pendingPatches.get(key);
          if (!p) {
            p = { cx: rec.cx, cz: rec.cz, dirty: new Set() };
            this.pendingPatches.set(key, p);
          }
          if(interactive)this.prioritizePlayerPatch(p,key);
          for (const d of rec.dirty) p.dirty.add(d);
          // ★ 装饰脏区（局部 1m cell）：flushPatchRebuilds 据此判定局部重贴地
          let dd = this.decorDirty.get(key);
          if (!dd) { dd = { cells: new Set(), full: false, props: false }; this.decorDirty.set(key, dd); }
          for (const c of rec.cells) dd.cells.add(c.lz * CHUNK_SIZE + c.lx);
        }
      }
    }
    // 整批层数全部提交后再看邻块的边界层数，不重复扫描同一块的每次接触。
    for (const rec of byChunk.values()) {
      const _tn = performance.now();
      this.markNeighborsForDug(rec,interactive);
      digPerf.neighbors += performance.now() - _tn;
    }
    // ★ 有实质挖动 → 通知上层（L1 战壕层）：统一"所有地形破坏 → 战壕"
    if (dugSomething && areas?.length) {
      if(this.onTerrainDigBatch)this.onTerrainDigBatch(areas);
      else for(const a of areas)this.onTerrainDig(a.x,a.z,a.r);
    } else if (dugSomething && Number.isFinite(minWX)) {
      const cx = (minWX + maxWX) / 2, cz = (minWZ + maxWZ) / 2;
      const r = Math.max(1, Math.ceil((Math.max(maxWX - minWX, maxWZ - minWZ) + 1) / 2));
      this.onTerrainDig(cx, cz, r);
    }
  }

  /** Fictional ship touchdown scar: one graded circular batch through the existing
   * terrain data/mesh/physics and persistence pipeline, not a gameplay damage event. */
  digLandingCrater(x:number,z:number,emergency:boolean): boolean {
    return this.digCrater(x,z,emergency?23:16,emergency?8:4,false);
  }

  /** One edit per strike, including off-camera strikes. The coarse renderer never owns terrain state. */
  digMeteorCrater(x:number,z:number,radius:number): boolean {
    if(!Number.isFinite(x+z+radius)||radius<1||radius>24)return false;
    return this.digCrater(x,z,radius,Math.round(radius*1.6),true);
  }

  private digCrater(x:number,z:number,radius:number,maxLayers:number,meteor:boolean): boolean {
    if(this.boss4D)return false;
    const {byChunk,breached}=stageCrater(this.raster,x,z,radius,maxLayers,meteor);
    if(!byChunk.size)return false;
    if(!meteor)this.dugFocusKey=chunkKeyOf(Math.floor(x/CHUNK_SIZE),Math.floor(z/CHUNK_SIZE));
    this.applyDigGroups(byChunk);
    for(const key of byChunk.keys()){
      const coarse=this.coarseMeshes.get(key);
      if(coarse)syncCoarseDepth(coarse,this.raster,key);
    }
    for(const key of breached){
      const group=this.meshes.get(key),rec=byChunk.get(key)!;
      if(group)this.attachCaveRoof(rec.cx,rec.cz,group);
    }
    return true;
  }

  /** ★ 敌人工程兵挖战壕（2026-09-19）：矩形区域（halfW × halfL，1m 格）逐格 +1 层（慢挖，一次一层） */
  digRect(x: number, z: number, halfW: number, halfL: number): boolean {
    if (this.boss4D) return false;
    return this.digRectBatch([{ x, z }], halfW, halfL);
  }

  /**
   * ★★ 批量挖战壕（2026-11-08）：多个矩形区域**合并成一次**落地。
   *   ★ 为什么需要：工兵一次 tick 可能连挖 5 遍（MAX_DIGS）——逐遍 digRect 就是
   *     5 次 applyDigGroups = 5 次【1m 深度场窗扫】（每扇扫 r+12 米窗口 ≈ 50×50 格，
   *     每格一次包络场求值）⇒ 主线程尖峰。合并成一次后：1 次落库 + 1 次窗扫。
   *   ★ 结果等价：applyDigGroups 的落库/窗扫/重建都是幂等的（逐遍做 == 合并做）。
   *   ★ 同块重复格会累加层数（与逐遍挖同点一致 —— 战壕本就是同一处逐层下挖）。
   */
  digRectBatch(points: { x: number; z: number }[], halfW: number, halfL: number): boolean {
    if (this.boss4D) return false;
    const byChunk = new Map<number, {
      cx: number; cz: number;
      cells: { lx: number; lz: number }[];
      dirty: Set<number>;
    }>();
    for (const p of points) {
      const x0 = Math.floor(p.x - halfW), x1 = Math.floor(p.x + halfW);
      const z0 = Math.floor(p.z - halfL), z1 = Math.floor(p.z + halfL);
      for (let wx = x0; wx <= x1; wx++) {
        for (let wz = z0; wz <= z1; wz++) {
          const cx = Math.floor(wx / CHUNK_SIZE), cz = Math.floor(wz / CHUNK_SIZE);
          const lx = wx - cx * CHUNK_SIZE, lz = wz - cz * CHUNK_SIZE;
          const key = chunkKeyOf(cx, cz);
          let rec = byChunk.get(key);
          if (!rec) {
            rec = { cx, cz, cells: [], dirty: new Set() };
            byChunk.set(key, rec);
          }
          rec.cells.push({ lx, lz });
          rec.dirty.add(worldBlockKey(cx * BLOCKS_PER_SIDE + (lx >> 2), cz * BLOCKS_PER_SIDE + (lz >> 2)));
        }
      }
    }
    if (byChunk.size === 0) return false;
    this.applyDigGroups(byChunk);
    digPerf.hits += points.length;
    return true;
  }



  /**
   * ★ 跨 chunk 破坏联动（2026-09-10）：本 chunk 的挖动会改变邻 chunk 的包络场
   * （射线穿 seam 经 levelAt 读本块层数）与共享边补丁判定 → 需一并重建。
   * 影响半径 = 邻块「面向本块那条边界线」的最大层数 × 层过渡宽度 W（m/层）：
   *   我们的挖动 cell 到该边界的距离 ≤ reach 时才可能改变邻块包络场（安全超集）。
   * 邻块无补丁（边界层数 0）→ reach<0 跳过（其几何不依赖本块）。数据已同步落库；
   * 未建成的 chunk 由后续标准构建自然读到新层数。
   *
   * ★ 2026-09-15 精度/性能修正（打坑卡顿主因之一）：
   *   ① 只扫「面向本块」的那一条边界线（60 格），而不是原来四条边 240 格取最大
   *      —— 包络场的 4 条卡氏射线全是轴对齐直线，只有朝向本块的那条能穿出 seam，
   *      另三条永远留在邻块/第三方块内 → 四边取最大是纯粹的过度保守，会凭空把
   *      「邻块远处另有深坑」误判成「邻块边界有补丁」，从而对每一枪都触发邻块
   *      全量重建 + full 重贴地。收窄后仍为安全超集，只是不再无谓放大。
   *   ② 同一次调用内按 (邻块, 朝向) 缓存边界层数 → 多 cell 命中不再重复扫描。
   */
  private markNeighborsForDug(rec: { cx: number; cz: number; cells: { lx: number; lz: number }[] },interactive=false): void {
    const N = CHUNK_SIZE;
    // 本帧本次调用的边界层数缓存（4 邻 × 朝向 ≤ 4 次 60 格扫描）
    const edgeCache = new Map<number, number>();
    for (const c of rec.cells) {
      // [距本侧边界格距, 邻块 cx, 邻块 cz, 邻块面向本块的边, 邻块内正交坐标]
      //   边约定与 RasterMap 一致：0=西(lx=0) 1=东(lx=N-1) 2=南(lz=0) 3=北(lz=N-1)
      const dirs: [number, number, number, 0 | 1 | 2 | 3, number][] = [
        [c.lx, rec.cx - 1, rec.cz, 1, c.lz],           // 西邻：其东边面朝本块，正交=z
        [N - 1 - c.lx, rec.cx + 1, rec.cz, 0, c.lz],   // 东邻：其西边
        [c.lz, rec.cx, rec.cz - 1, 3, c.lx],           // 南邻：其北边，正交=x
        [N - 1 - c.lz, rec.cx, rec.cz + 1, 2, c.lx],   // 北邻：其南边
      ];
      for (const [dist, ncx, ncz, side, ortho] of dirs) {
        const ck = chunkKeyOf(ncx, ncz) * 4 + side;
        let lv = edgeCache.get(ck);
        if (lv === undefined) {
          lv = this.neighborEdgeMaxLevel(ncx, ncz, side);
          edgeCache.set(ck, lv);
        }
        if (lv <= 0) continue; // 邻块该边界线无补丁 → 不受本块影响
        if (dist > lv * PATCH_LEVEL_WIDTH) continue;
        this.enqueuePatch(ncx, ncz, side, dist, ortho, lv,interactive);
      }
      // A shared corner has four owners. The diagonal incident cell now
      // participates in the common corner depth; refresh only its opposite
      // corner chunk when an actual corner cell was modified.
      if ((c.lx === 0 || c.lx === N - 1) && (c.lz === 0 || c.lz === N - 1)) {
        const sx = c.lx === 0 ? -1 : 1, sz = c.lz === 0 ? -1 : 1;
        const ncx = rec.cx + sx, ncz = rec.cz + sz;
        const d = this.raster.getChunkData(ncx, ncz);
        const lx = sx < 0 ? N - 1 : 0, lz = sz < 0 ? N - 1 : 0;
        const lv = d?.levels?.[lz * N + lx] ?? 0;
        if (lv > 0) this.enqueuePatch(ncx, ncz, sx < 0 ? 1 : 0, 0, lz, lv, interactive);
      }
    }
  }

  /** 邻 chunk「面向本块那一侧」边界线的最大层数（0 = 无补丁/未加载）
   *  side：0=西(lx=0) 1=东(lx=N-1) 2=南(lz=0) 3=北(lz=N-1) */
  private neighborEdgeMaxLevel(ncx: number, ncz: number, side: 0 | 1 | 2 | 3): number {
    const d = this.raster.getChunkData(ncx, ncz);
    if (!d?.levels) return 0;
    const lv = d.levels, N = CHUNK_SIZE;
    let max = 0;
    if (side === 0) {
      for (let i = 0; i < N; i++) { const v = lv[i * N]; if (v > max) max = v; }
    } else if (side === 1) {
      for (let i = 0; i < N; i++) { const v = lv[i * N + N - 1]; if (v > max) max = v; }
    } else if (side === 2) {
      for (let i = 0; i < N; i++) { const v = lv[i]; if (v > max) max = v; }
    } else {
      for (let i = 0; i < N; i++) { const v = lv[(N - 1) * N + i]; if (v > max) max = v; }
    }
    return max;
  }

  /**
   * ★ 把邻 chunk 加入破坏重建缓冲（未建成则跳过：数据落库，后续构建自然带新层数）。
   *  2026-09-15 装饰降级：邻块联动原先一律 `dd.full = true` → 每枪都可能给最多 4 个
   *  邻块排「整块重贴地」（planDecor + buildDecorLayer + colliders + 围裙/台座刚体
   *  重建，10~40ms/块），是连续打坑时最重的主线程方阵。改成：
   *    · 该 chunk 整块含 platform 地块 → 仍 full（围裙/台座高度随挖动变，必须整块重造）；
   *    · 否则 → 只标 props（重贴一次道具 y，resnapProps 廉价）——与 decideDecorMode
   *      的精确判定等价（dirtyTouchesPlatform 恒 false 时不可能需要 full）。
   *  并把「本块挖动 cell 映射到邻块贴 seam 的影响带」写进装饰脏区，供精确判定消费。
   */
  private enqueuePatch(
    cx: number, cz: number, side: 0 | 1 | 2 | 3, dist: number, ortho: number, edgeLevel: number,interactive=false,
  ): void {
    const key = chunkKeyOf(cx, cz);
    if (!this.meshes.has(key) && !this.voidKeys.has(key)) return;
    let p = this.pendingPatches.get(key);
    if (!p) {
      p = { cx, cz, dirty: new Set() };
      this.pendingPatches.set(key, p);
    }
    if(interactive)this.prioritizePlayerPatch(p,key);
    digPerf.neighborEnq++;
    const dd = this.decorDirtyAt(key);
    if (this.chunkHasPlatform(cx, cz)) {
      dd.full = true;
      digPerf.decorFull++;
    } else {
      dd.props = true;
      digPerf.decorLocal++;
    }
    this.markNeighborCells(key, side, dist, ortho, edgeLevel);
  }

  /** 把「本块挖动 cell 对邻块局部 cell 的影响带」写进装饰脏区（供 decideDecorMode 精确判定）：
   *  邻块内受影响 = 贴 seam 的同正交坐标 ±2 格、向内 depth 格的一条窄带
   *  （depth 由邻块该边界线层数决定的包络影响深度 + 余量）。 */
  private markNeighborCells(
    key: number, side: 0 | 1 | 2 | 3, dist: number, ortho: number, edgeLevel: number,
  ): void {
    const dd = this.decorDirtyAt(key);
    const N = CHUNK_SIZE;
    const depth = Math.min(N - 1, Math.max(1, Math.ceil(edgeLevel * PATCH_LEVEL_WIDTH) + Math.ceil(dist) + 2));
    for (let t = 0; t < depth; t++) {
      for (let du = -2; du <= 2; du++) {
        const uu = ortho + du;
        if (uu < 0 || uu >= N) continue;
        let lx: number, lz: number;
        if (side === 1) { lx = N - 1 - t; lz = uu; }      // 西邻：贴着其东边向内
        else if (side === 0) { lx = t; lz = uu; }         // 东邻：其西边向内
        else if (side === 3) { lx = uu; lz = N - 1 - t; } // 南邻：其北边向内
        else { lx = uu; lz = t; }                         // 北邻：其南边向内
        dd.cells.add(lz * N + lx);
      }
    }
  }

  /** 装饰脏区取用（惰性创建；props/full 双标记） */
  private decorDirtyAt(key: number): { cells: Set<number>; full: boolean; props: boolean } {
    let dd = this.decorDirty.get(key);
    if (!dd) { dd = { cells: new Set(), full: false, props: false }; this.decorDirty.set(key, dd); }
    return dd;
  }

  /** 本 chunk 是否含 platform（水泥台座/围裙）地块——整块判定，结果缓存 */
  private platformFlagCache = new Map<number, boolean>();

  private chunkHasPlatform(cx: number, cz: number): boolean {
    const key = chunkKeyOf(cx, cz);
    const hit = this.platformFlagCache.get(key);
    if (hit !== undefined) return hit;
    const d = this.raster.getChunkData(cx, cz);
    let has = true; // 数据缺省 → 保守按「有」处理（走 full）
    if (d) {
      has = false;
      const B = BLOCKS_PER_SIDE;
      for (let i = 0; i < B * B; i++) {
        if (tileById(d.blockTypes[i]).genRole === 'platform') { has = true; break; }
      }
    }
    if (this.platformFlagCache.size > 96) this.platformFlagCache.clear();
    this.platformFlagCache.set(key, has);
    return has;
  }

  // ============================================================
  // ★ 破坏 / 水体解耦（2026-09-16 用户定调）
  // ============================================================
  // 原架构：buildWaterSurface 与坑洞几何【串行在同一个 terrainPatch worker 调用内】
  //   → 打「有水 chunk」时，水体求解（initSolve/updateSolve + 5cm 边界探针点阵采样）
  //     这一跳把整个几何返回拖慢 → 坑洞更新肉眼可见地卡；无水 chunk 也白走一遍。
  // 新架构：
  //   · 坑洞涉及区域【没有水】→ waterMode:'none'：完全不碰水体（不求解也不建状态）
  //   · 坑洞涉及区域【有水】  → 先出坑洞（waterMode:'none'），水面交给
  //     WaterSolve 专用 worker 慢慢算，算完只换水网格（applyWaterResult）
  //   → 坑洞几何（top/wall/物理分区）永远不再被水体拖住。
  // ============================================================

  /** 本 chunk 4m 块水体位图（1 = 液体地块；blockTypes 是静态地形 → 可安全缓存） */
  private waterMaskCache = new Map<number, Uint8Array | null>();

  /** 水体位图取用（惰性扫描 + 缓存；数据缺省 → 返回 null = 「未知，按有水处理」） */
  private chunkWaterMask(cx: number, cz: number): Uint8Array | null {
    const key = chunkKeyOf(cx, cz);
    if (this.waterMaskCache.has(key)) return this.waterMaskCache.get(key)!;
    const d = this.raster.getChunkData(cx, cz);
    let mask: Uint8Array | null = null;
    if (d) {
      const B = BLOCKS_PER_SIDE;
      let any = false;
      const m = new Uint8Array(B * B);
      for (let i = 0; i < B * B; i++) {
        if (tileById(d.blockTypes[i]).genRole === 'liquid') { m[i] = 1; any = true; }
      }
      mask = any ? m : null; // 整块无液体 → null（快速路径：直接 skip）
    }
    if (this.waterMaskCache.size > 96) this.waterMaskCache.clear();
    this.waterMaskCache.set(key, mask);
    return mask;
  }

  /** 判定：本次 dirty（世界 4m 块 key 列表）是否落在水体的影响半径内
   *  R 单位 = 4m 块；阈值取自水体包络的最大影响范围（挖穿湖底/岸边削坡都在此内） */
  private static readonly WATER_NEAR_BLOCKS = 4;

  private dirtyNearWater(cx: number, cz: number, dirty: number[] | null): boolean {
    const mask = this.chunkWaterMask(cx, cz);
    if (!mask) return false; // 整块无液体 → 必定不影响水
    if (!dirty || dirty.length === 0) return true; // 无增量信息 → 保守按"涉及水"（走异步全量）
    const B = BLOCKS_PER_SIDE;
    const R = ChunkManager.WATER_NEAR_BLOCKS;
    for (const k of dirty) {
      const bx = Math.floor(k / 8192) - 4096; // worldBlockKey 解码（WaterSurface 同式）
      const bz = (k % 8192) - 4096;
      const lbx = bx - cx * B;
      const lbz = bz - cz * B;
      for (let dz = -R; dz <= R; dz++) {
        const z = lbz + dz;
        if (z < 0 || z >= B) continue;
        for (let dx = -R; dx <= R; dx++) {
          const x = lbx + dx;
          if (x < 0 || x >= B) continue;
          if (mask[z * B + x]) return true;
        }
      }
    }
    return false;
  }

  /**
   * ★ 水模式决策（破坏重建专用）：
   *   'none'  = 坑洞涉及区无水 → 完全跳过水体求解（本次不带水面，保持旧水面）
   *   'defer' = 涉及水 → 坑洞先出，水面转 WaterSolve 异步慢算
   *  ★ 注意：水面【不参与】坑洞的关键路径，两种情况几何侧都传 waterMode:'none'。
   */
  private decideWaterMode(cx: number, cz: number, dirty: number[] | null): 'none' | 'defer' {
    return this.dirtyNearWater(cx, cz, dirty) ? 'defer' : 'none';
  }


  /** 同一 chunk 破坏重建的最短间隔（ms）：连射/多跳弹 → 视觉分批下陷，
   *  不再每帧一次全量重建+装配（worker 与主线程都不再被持续射击打满）。 */
  private static readonly PATCH_REBUILD_MIN_MS = 120;

  /** ★ 热点 chunk（玩家当前所在）重建最短间隔：比常规更短 → 连射当前坑更跟手 */
  private static readonly PATCH_REBUILD_MIN_MS_HOT = 40;

  /** 各 chunk 上次破坏重建发起时刻（performance.now） */
  private lastPatchStart = new Map<number, number>();

  /** ★ 热点 chunk = 玩家当前所在：重建节流间隔更短（40ms vs 120ms）。 */
  private hotChunkKey = -1;
  /** 玩家浮点世界坐标（热点分区判定用；markHotChunk 写入） */
  private hotPx = 0;
  private hotPz = 0;

  /** ★ 本帧刚被打中的 chunk（准星落点）：与热点同享 40ms 短节流
   *  —— 远距离射击时坑在别的 chunk，原先吃 120ms 节流 → 「打了半天没反应」。 */
  private dugFocusKey = -1;

  private markHotChunk(px: number, pz: number): void {
    const cx = Math.floor(px / CHUNK_SIZE);
    const cz = Math.floor(pz / CHUNK_SIZE);
    this.hotChunkKey = chunkKeyOf(cx, cz);
    this.hotPcx = cx;
    this.hotPcz = cz;
    // ★ 浮点玩家坐标：热点 chunk 只同步建「脚下那个分区」的判定依据（见 hotFocusSlot）
    this.hotPx = px;
    this.hotPz = pz;
    // ★ 脚下封存块立即解封（不等 sweep 预算/排序）：回程或落地瞬间细化视觉即刻恢复
    if (this.parkedKeys.has(this.hotChunkKey)) this.unparkChunk(this.hotChunkKey);
  }

  /**
   * ★ 热点 chunk 内「玩家脚下那个物理分区」的 slot（只同步建它）。
   *  推导与 IncrementalGeometry.partitionGroundCells 完全同构：
   *    4m 块下标 bx = lx>>2 → 分区 pcx = floor(bx * PHYS_GRID / BLOCKS_PER_SIDE)
   *    slot = pcz * PHYS_GRID + pcx
   *  返回 null = 玩家不在该 chunk 内（或坐标异常）→ 调用方回落到"全部同步建"。
   */
  private hotFocusSlot(cx: number, cz: number): number | null {
    if (this.hotChunkKey !== chunkKeyOf(cx, cz)) return null;
    const lx = Math.floor(this.hotPx) - cx * CHUNK_SIZE;
    const lz = Math.floor(this.hotPz) - cz * CHUNK_SIZE;
    if (!(lx >= 0 && lz >= 0 && lx < CHUNK_SIZE && lz < CHUNK_SIZE)) return null;
    const g = PHYS_GRID;
    const pcx = Math.min(g - 1, Math.max(0, Math.floor(((lx >> 2) * g) / BLOCKS_PER_SIDE)));
    const pcz = Math.min(g - 1, Math.max(0, Math.floor(((lz >> 2) * g) / BLOCKS_PER_SIDE)));
    return pcz * g + pcx;
  }

  /** ★ 破坏重建帧间合并 + 节流（每帧开头调用）：把本帧攒下的挖坑请求按 chunk 合并后
   *   一次性投递。digCells 已同步落库（数据即时正确），此处只补视觉重建——
   *   同 chunk 同帧 N 挖 → 1 次重建（dirty 取并集，worker 收敛终态）；
   *   跨帧连续挖 → 按节流间隔分批，未到期/在途的继续攒缓冲。
   *   ★ 热点 chunk（玩家当前 / 本帧命中点）节流 40ms；其他 chunk 120ms。 */
  private flushPatchRebuilds(interactiveOnly=false): void {
    if (this.pendingPatches.size === 0) return;
    const now = performance.now();
    const items = [...this.pendingPatches.values()].sort((a,b)=>Number(!!b.interactive)-Number(!!a.interactive));
    for (const p of items) {
      if(interactiveOnly&&!p.interactive)continue;
      const key = chunkKeyOf(p.cx, p.cz);
      const hot = key === this.hotChunkKey || key === this.dugFocusKey;
      // 玩家独立通道不受40/120ms节流；同一区块最多一个在途快照，避免重复并发重建。
      const minMs = p.interactive?0:hot?ChunkManager.PATCH_REBUILD_MIN_MS_HOT:ChunkManager.PATCH_REBUILD_MIN_MS;
      const last = this.lastPatchStart.get(key) ?? -Infinity;
      if (now - last < minMs || this.patchRebuilds.has(key)) continue;
      this.pendingPatches.delete(key);
      this.lastPatchStart.set(key, now);
      // ★ 装饰脏区快照 + 模式判定（与本次几何的 levels 快照同时消费；期间新挖的
      //   会留在 decorDirty 里随下一次重建处理，不丢）
      const dd = this.decorDirty.get(key);
      this.decorDirty.delete(key);
      const mode = this.decideDecorMode(p.cx, p.cz, dd);
      digPerf.rebuilds++;
      this.patchRebuildChunk(p.cx, p.cz, p.dirty.size > 0 ? [...p.dirty] : null, mode,!!p.interactive);
    }
  }

  /** 同 chunk 破坏重建在途串行化（终态收敛；key → Promise） */
  private patchRebuilds = new Map<number, Promise<void>>();

  /** ★ 破坏重建帧间合并缓冲：本帧内多发射击/多跳弹对同一 chunk 的挖坑
   *   先攒在这，flushPatchRebuilds 每帧开头合并为一次重建（≈同帧 N 挖 → 1 重建）。 */
  private pendingPatches = new Map<number, { cx: number; cz: number; dirty: Set<number>; interactive?:boolean }>();

  private prioritizePlayerPatch(p:{cx:number;cz:number;dirty:Set<number>;interactive?:boolean},key:number):void{
    p.interactive=true;
    // 同块较早的结果按顺序装配，以免旧网格随后覆盖新坑。已有任务提优先级而非另建第二份网格。
    for(const a of this.assembleQueue)if(a.key===key&&a.decor===null)a.interactive=true;
    terrainPatch.promote(this.raster.worldSeed,p.cx,p.cz);
  }

  /**
   * ★ 破坏重建（异步）：几何字节来自 terrainPatch（Worker 优先 / 主线程同函数回退），
   * 装配与同步路径共用 assembleTableChunk。纹理缓存缺失 → requestStandardBake 兜底
   * （其完成装配的几何在主线程内联生成，与无 Worker 回退同一函数，字节一致）。
   */
  private patchRebuildChunk(cx: number, cz: number, dirty?: number[] | null, decorMode: 'none' | 'props' | 'full' = 'full',interactive=false): void {
    const key = chunkKeyOf(cx, cz);
    const gen=this.bakeGen;
    // ★ 并发合并：同 chunk 在途 → 等其完成后再重算一次（掩码只增，第二次即终态）
    const prev = this.patchRebuilds.get(key);
    const run = async (): Promise<void> => {
      if (prev) await prev.catch(() => {});
      if (!this.meshes.has(key) && !this.voidKeys.has(key)) return;
      const maps = getCachedChunkMaps(this.raster.worldSeed, cx, cz);
      if (!maps) {
        // 纹理缓存缺失（罕见：清缓存/换风格后）：整 chunk 走既有标准烘焙（几何主线程同源）
        this.requestStandardBake(cx, cz);
        return;
      }
      const levelsArr = this.raster.levelsOf(cx, cz);
      // ★ 层数表必须传拷贝：postMessage(transfer) 会转移所有权，本体在 chunk 数据
      const levels = new Uint8Array(levelsArr);
      // ★ 破坏/水体解耦：坑洞几何恒走 waterMode:'none'（水面不进关键路径）。
      //   涉及水的 chunk → 转 WaterSolve 专用 worker 异步慢算（见下方 applyWaterResult）。
      const waterMode = this.decideWaterMode(cx, cz, dirty ?? null);
      if (waterMode === 'none') digPerf.waterSkip++;
      else digPerf.waterDefer++;
      try {
        // ★ 同步段计时：terrainPatch.compute 在返回 Promise 前会在主线程完成
        //   「受影响掩码预计算 + 3×3 邻域 9 份数组拷贝 + postMessage」。这段是每枪
        //   必付的主线程成本（Worker 算得再快也躲不掉）→ 单独计量。
        const _tSync = performance.now();
        const geomP = terrainPatch.compute(
          {
            seed: this.raster.worldSeed, cx, cz, levels, dirty,
            fineS: this.chunkFineS.get(key) ?? FINE_S_NEAR,
            waterMode: 'none', // ★ 水面永远不阻塞坑洞
            interactive,
          },
          (ccx, ccz) => this.raster.getChunkData(ccx, ccz),
        );
        // ★ 水面异步慢算（专属 worker；不占几何 worker、不阻塞本次重建）
        if (waterMode === 'defer') {
          const wLevels = new Uint8Array(levelsArr); // 独立拷贝：上面那份已被 transfer
          void waterSolve.compute(
            { seed: this.raster.worldSeed, cx, cz, levels: wLevels, dirty },
            (ccx, ccz) => this.raster.getChunkData(ccx, ccz),
          ).then((w) => {
            if (!w) return; // 求解失败/被更新的请求覆盖 → 保持旧水面，下次重建再试
            if (this.applyWaterResult(cx, cz, w)) digPerf.waterApplied++;
          });
        }
        const _tDispatched = performance.now();
        digPerf.dispatch += _tDispatched - _tSync;
        const geom = await geomP;
        digPerf.workerWait += performance.now() - _tDispatched; // 异步等待（非帧内成本）
        if(this.bakeGen!==gen||(!this.meshes.has(key)&&!this.voidKeys.has(key)))return;
        if (!geom) { this.requestStandardBake(cx, cz); return; } // Worker 失败 → 兜底
        if (!this.meshes.has(key) && !this.voidKeys.has(key)) return;
        const maps2 = getCachedChunkMaps(this.raster.worldSeed, cx, cz);
        if (!maps2) return; // 期间缓存被清：后续 bake/重建自然覆盖
        // ★ 增量重建（2026-09-08）：只替换地形 top/wall/water 与 trimesh；
        //  装饰（props 贴地）由 pendingDecorJobs 在地形重建后重贴地补挂。
        //  仍走 assembleQueue 预算化装配（每帧 ≤ ASSEMBLE_PER_FRAME）
        //  2026-09-09 原地更新：视觉 attr 原地写 + 受影响物理分区原位换，失败回退全量
        this.assembleQueue.push({
          key, cx, cz, maps: maps2, decor: null, decorMode,
          interactive:interactive||!!this.pendingPatches.get(key)?.interactive,
          // ★ geom.water 为 null（waterMode:'none'）→ 传 undefined = 保持旧水面，
          //   由 WaterSolve 异步结果（applyWaterResult）覆盖；绝不能传 null（会拆旧水面）
          top: geom.top, wall: geom.wall, water: geom.water ?? undefined,
          cells: geom.cells,
          bounds: { top: geom.topBounds, wall: geom.wallBounds },
        });
      } catch (e) {
        if(this.bakeGen!==gen||(!this.meshes.has(key)&&!this.voidKeys.has(key)))return;
        console.error(`[ChunkManager] chunk(${cx},${cz}) 破坏重建失败，回退标准烘焙`, e);
        this.requestStandardBake(cx, cz);
      }
    };
    const p = run().finally(() => {
      if (this.patchRebuilds.get(key) === p) {
        this.patchRebuilds.delete(key);
        if(this.bakeGen===gen&&this.pendingPatches.get(key)?.interactive)this.flushPatchRebuilds(true);
      }
    });
    this.patchRebuilds.set(key, p);
  }


  // ============================================================
  // ★ 装饰装配辅助（标准 / Boss4D 两风格共用）
  // ============================================================

  /**
   * 装饰物网格层（含调试标记）+ 石围裙/水泥台座物理 trimesh。
   * 返回 null = 无装饰物或渲染器未注册。
   * 调用方挂进 chunk group 后必须调用 createDecorColliders 与
   * createStructuralGround（都在 replaceChunk 之后）。
   */
  private buildDecorLayer(
    cx: number, cz: number, decor: DecorPlan,
  ): { layer: THREE.Object3D; apronPhysics: ApronPhysics | null; plinthPhysics: CementPlinthPhysics | null } | null {
    const parts: THREE.Object3D[] = [];
    let apronPhysics: ApronPhysics | null = null;
    let plinthPhysics: CementPlinthPhysics | null = null;
    let propLayer: THREE.Object3D | null = null;
    // ★ 已采采集物 / 已采空晶体不渲染（序号过滤；无记录时零开销零分配）
    const needFilter = this.raster.hasHarvestedAt(cx, cz) || this.raster.hasCrystalCollectedAt(cx, cz);
    const visibleProps = needFilter
      ? decor.props.filter((_, i) => !this.isPropGone(cx, cz, i))
      : decor.props;
    // ★ 子弹扫掠：把"渲染实例 → 计划序号"对齐信息随层给渲染器（propRegistry 索引驱动）
    const planIdx: number[] = [];
    for (let i = 0; i < decor.props.length; i++) {
      if (this.isPropGone(cx, cz, i)) continue;
      planIdx.push(i);
    }
    if (visibleProps.length > 0) {
      propLayer = buildPropLayer(visibleProps, {
        cx, cz, originX: cx * CHUNK_SIZE, originZ: cz * CHUNK_SIZE,
        planIdx, removedOf: this.crystalRemovedOf(cx, cz),
      });
      if (propLayer) parts.push(propLayer);
      else console.warn(`[ChunkManager][装饰] chunk(${cx},${cz}) 有 ${visibleProps.length} 个装饰物但 buildPropLayer 返回 null（渲染器未注册？）`);
    }
    // ★ 水泥台座（cement_platform 专属结构件，35% 高台块）：4×4 整格正置、
    //   顶面进 surfaceHeightAt 叠加层（站得上去）；采样用 base 防自反馈。
    const cd = this.raster.getChunkData(cx, cz);
    const plinth = buildCementPlinths(
      cx, cz, this.raster.worldSeed,
      cd?.blockTypes,
      (x, z) => this.raster.baseSurfaceHeightAt(x, z),
      cd?.levels,
    );
    if (plinth) {
      parts.push(plinth.mesh);
      plinthPhysics = plinth.physics;    // 调用方在 replaceChunk 后经 createPlinthGround 建体
    }
    // ★ 石围裙（沙土高台专属）：周界压边 + 侧壁下裙（platform_sand 暴露边）；
    //   blockKeyAt 用世界块坐标跨 chunk 查地块 key（防叠环判定需要邻 chunk 数据）；
    //   ★ 两个采样器（2026-11-28 用户："墙裙别再一打就消失 / 但要能正常凹陷"）：
    //     groundNow  = baseSurfaceHeightAt（含挖坑）→ 压边顶/内阶/下裙随坑正常凹陷；
    //     groundBase = undugSurfaceHeightAt（不含挖坑）→ 计划/坡面拒绝稳定，不整圈弃环。
    //   两者都不含围裙自身叠加层（否则会采样到自己的带顶自反馈抬升）。
    const apron = buildPlatformAprons(
      cx, cz, this.raster.worldSeed,
      cd?.blockTypes,
      (x, z) => this.raster.baseSurfaceHeightAt(x, z),
      (x, z) => this.raster.undugSurfaceHeightAt(x, z),
      (wx, wz) => {
        const ccx = Math.floor(wx / BLOCKS_PER_SIDE), ccz = Math.floor(wz / BLOCKS_PER_SIDE);
        const d = this.raster.getChunkData(ccx, ccz);
        if (!d) return null;
        return tileById(d.blockTypes[(wz - ccz * BLOCKS_PER_SIDE) * BLOCKS_PER_SIDE + (wx - ccx * BLOCKS_PER_SIDE)]).key;
      },
    );
    if (apron) {
      parts.push(apron.mesh);
      apronPhysics = apron.physics;   // 调用方在 replaceChunk 后经 createApronGround 建体
    }
    if (parts.length === 0 && !apronPhysics && !plinthPhysics) return null;
    const layer = new THREE.Group();
    (layer.userData as { decorKind?: string }).decorKind = 'decor'; // ★ 拆除识别（不依赖 children 次序）
    for (const p of parts) layer.add(p);
    // ★ 对齐 chunk 角：装饰 x/z 是 chunk 角落坐标(0~60)，而 chunk
    //   group 原点在 chunk 中心——不偏移会整体错位半块（30m），
    //   影子/碰撞体与可见网格三者错位（踩过的坑）
    layer.position.set(-CHUNK_SIZE / 2, 0, -CHUNK_SIZE / 2);
    this.inflateDecorCull(layer); // ★ 预防性放大剔除范围（屏幕下缘不再整组提前消失）
    // ★ 道具层引用：脏区局部重贴地只拆它（围裙/台座不动 —— §17.11）
    if (propLayer) this.propLayers.set(chunkKeyOf(cx, cz), propLayer);
    return { layer, apronPhysics, plinthPhysics };
  }

  /**
   * 装饰物碰撞体 + 查询索引：必须在 replaceChunk 之后创建（replaceChunk 会销毁
   * propBodies[key] 的"旧"碰撞体——若先创建，刚建的会被当旧体立刻销毁，
   * 物理实体永不存在。踩过的坑）。创建走基类统一实现。
   * ★ 2026-09-14：propRegistry 改为**全量登记**（含无碰撞采集物）——
   *   采集物没有 physics，但 E 键采集/掉落查询都要能看见它；
   *   已采序号在此过滤（不渲染由 buildDecorLayer/resnapProps 侧过滤）。
   */
  private createDecorColliders(cx: number, cz: number, decor: DecorPlan): void {
    const key = chunkKeyOf(cx, cz);
    const ids: number[] = [];
    const instances: DecorPropInstance[] = [];
    const props = decor.props;
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      if (this.isPropGone(cx, cz, i)) continue; // ★ 已采 / 晶体已采空：不登记（不可再采/不可命中）
      const def = mapDecorByKey(p.propKey);
      if (!def) continue;
      if (def.physics && this.host.createPropBody) {
        const r = def.physics.radius * p.scale;
        const h = def.physics.height * p.scale;
        const id = this.host.createPropBody(cx * CHUNK_SIZE + p.x, p.y + h / 2, cz * CHUNK_SIZE + p.z, r, h);
        if (id !== null && id !== undefined) ids.push(id);
      }
      // ★ 全量登记（无碰撞用名义半径/高度；查询只看水平距离）
      const r = def.physics ? def.physics.radius * p.scale : 0.6;
      const h = def.physics ? def.physics.height * p.scale : 1.0;
      instances.push({
        key: p.propKey, cx, cz,
        x: cx * CHUNK_SIZE + p.x,
        y: p.y,
        z: cz * CHUNK_SIZE + p.z,
        r, h, index: i,
      });
    }
    if (ids.length > 0) this.propBodies.set(key, ids);
    if (instances.length > 0) this.propRegistry.set(key, instances);
  }

  /** ★ 采集物就近查询（含 chunk/序号；E 键采集判定用）——只认采集物 key，
   *  过滤已采；权威索引 = propRegistry（本 chunk + 8 邻环）。 */
  queryCollectibleNear(x: number, z: number, r: number): DecorPropInstance | null {
    if (this.boss4D || this.propRegistry.size === 0) return null;
    const baseCx = Math.floor(x / CHUNK_SIZE);
    const baseCz = Math.floor(z / CHUNK_SIZE);
    const r2 = r * r;
    let best: DecorPropInstance | null = null;
    let bestD2 = Infinity;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.propRegistry.get(chunkKeyOf(baseCx + dx, baseCz + dz));
        if (!list) continue;
        for (const p of list) {
          if (!isCollectibleKey(p.key)) continue;
          const ddx = p.x - x;
          const ddz = p.z - z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 <= r2 && d2 < bestD2) {
            bestD2 = d2;
            best = p;
          }
        }
      }
    }
    return best;
  }

  /** ★ 采集物扫掠回调（子弹 gust 用）：r 内全部采集物逐个回调（不含四维空间）。
   *  权威索引 = propRegistry（与 queryCollectibleNear 同一套，本 chunk + 8 邻环）；
   *  供 WorldMode 角色子弹扫掠触发植被顶部扭曲，不另建检测体系。 */
  forEachCollectibleNear(x: number, z: number, r: number, cb: (p: DecorPropInstance) => void): void {
    if (this.boss4D || this.propRegistry.size === 0) return;
    const baseCx = Math.floor(x / CHUNK_SIZE);
    const baseCz = Math.floor(z / CHUNK_SIZE);
    const r2 = r * r;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.propRegistry.get(chunkKeyOf(baseCx + dx, baseCz + dz));
        if (!list) continue;
        for (const p of list) {
          if (!isCollectibleKey(p.key)) continue; // ★ 与采集同目录（含 key 过滤）
          const ddx = p.x - x;
          const ddz = p.z - z;
          if (ddx * ddx + ddz * ddz <= r2) cb(p);
        }
      }
    }
  }

  /** ★ 挖浮空洞顶（2026-09-14）：命中岩板的 4m 块 → 数据置空 + 重建该 chunk 岩板
   *  （mesh + 固定 trimesh）；洞口/天窗即由"少一块" + 自动裙边生成，地形不动。 */
  digCaveCap(cx: number, cz: number, bx: number, bz: number): boolean {
    const cd = this.raster.getChunkData(cx, cz);
    if (!cd?.caveCap) return false;
    const lbx = bx - cx * BLOCKS_PER_SIDE;
    const lbz = bz - cz * BLOCKS_PER_SIDE;
    if (lbx < 0 || lbx >= BLOCKS_PER_SIDE || lbz < 0 || lbz >= BLOCKS_PER_SIDE) return false;
    const bi = lbz * BLOCKS_PER_SIDE + lbx;
    if (!Number.isFinite(cd.caveCap[bi])) return false;
    cd.caveCap[bi] = NaN;
    const key = chunkKeyOf(cx, cz);
    const group=this.meshes.get(key);
    if(group)this.attachCaveRoof(cx,cz,group);
    return true;
  }

  /** 洞顶是必需的地形上层，不是延迟加载的装饰。
   * 与细块同帧装配，替换/挖洞顶时共用同一入口；装饰队列完全不拥有它。 */
  private attachCaveRoof(cx:number,cz:number,group:THREE.Object3D):void {
    const key=chunkKeyOf(cx,cz),cd=this.raster.getChunkData(cx,cz);
    const old=this.caveMeshes.get(key);
    if(old){old.parent?.remove(old);this.disposeVisual(old);this.caveMeshes.delete(key);}
    const body=this.caveBodies.get(key);
    if(body!==undefined){this.host.destroyGround(body);this.caveBodies.delete(key);}
    if(!cd?.caveCap)return;
    const mat=this.terrainVisuals.get(key)?.top.material;
    const roof=buildCaveCaps(cx,cz,this.raster.worldSeed,cd.caveCap,Array.isArray(mat)?mat[0]:mat,cd.caveCeil);
    if(!roof)return;
    // 岩顶顶点为 chunk 角坐标，直接挂在 chunk 根下时保持原来的 -30m 对齐。
    roof.mesh.position.set(-CHUNK_SIZE/2,0,-CHUNK_SIZE/2);
    roof.mesh.userData.decorKind='terrainStructure';
    this.inflateDecorCull(roof.mesh);
    group.add(roof.mesh);
    this.caveMeshes.set(key,roof.mesh as THREE.Mesh);
    const id=this.host.createGround(cx,cz,roof.physics.vertices,roof.physics.indices);
    this.caveBodies.set(key,id);
    if(this.parkedKeys.has(key))this.host.setBodyEnabled?.(id,false);
  }

  /** ★ 采集落地：标记已采 + 只刷新该 chunk 道具层（围裙/台座/地形不动）。
   *  采集后已采株从渲染与查询索引中一起移除（先拆旧层/旧碰撞体，再重贴）。 */
  harvestProp(cx: number, cz: number, index: number): void {
    this.raster.markPropHarvested(cx, cz, index);
    const key = chunkKeyOf(cx, cz);
    const group = this.meshes.get(key);
    if (!group) return; // chunk 未建（远处）：下次建时按已采过滤，天然不渲染
    this.teardownPropsOnly(key);
    this.resnapProps(cx, cz, group);
  }

  /** ★ 采集次数 +1（E 键/子弹共享，2026-09-14 采集上限）：次数已由调用层门控
   *  （株级冷却），此方法幂等累加；达到 cap → 标记已采 + 重贴（株消失）。
   *  返回 true = 该株已到上限消失（下一次查询不会再见到它）。 */
  advanceCollectible(cx: number, cz: number, index: number, cap: number): boolean {
    this.raster.recordPropHarvest(cx, cz, index);
    if (this.raster.propHarvestCountAt(cx, cz, index) >= cap) {
      this.harvestProp(cx, cz, index);
      return true;
    }
    return false;
  }

  /** ★ 晶体开采（2026-11-28 用户）：按「累计已采量」产出异铁，不再缩体/染色。
   *  单颗晶体总量 60~100（seed/chunk/序号确定性 → 同一天内卸载重载不变）；
   *  按实际采集进度剥离小片晶体断面；每次命中都有可见缺口和碎片；
   *  采满 → 整颗消失。★ 状态存 RasterMap.crystalCollected（每天重置 → 晶体可再生）。
   *  返回本发产出：iron = 异铁数量；shard = 是否触发掉块；gone = 是否采空。 */
  mineCrystalProp(
    cx: number, cz: number, index: number,
    wx: number, wy: number, wz: number,
  ): { iron: number; shard: boolean; gone: boolean } {
    const budget = this.crystalYieldOf(cx, cz, index);
    const before = this.raster.crystalCollectedAt(cx, cz, index);
    if (before >= budget) return { iron: 0, shard: false, gone: true };
    const want = 3 + Math.floor(Math.random() * 4);          // 每发 3~6 个
    const iron = Math.min(want, budget - before);
    const after = this.raster.addCrystalCollected(cx, cz, index, iron);
    const variant=(this.decorCache.get(chunkKeyOf(cx,cz))?.props[index]?.variant??0)%4;
    const params=mapDecorByKey('depleted_crystal')?.geometry?.params??{};
    const removedBefore=crystalRemovedCount(variant,before,budget,params);
    const removedAfter=crystalRemovedCount(variant,after,budget,params);
    const shard=removedAfter>removedBefore;
    const gone=after>=budget;
    // 每发剥离一到数小片，均从材质/位置完全相同的真实切面分离。
    for(let r=removedBefore+1;r<=removedAfter;r++)this.spawnCrystalPiece(cx,cz,index,r,wx,wy,wz);
    // 仅采空才重建装饰碰撞索引；每次受击只换目标晶体共享几何，避免整区植被重建。
    if(gone)this.refreshPropLayer(cx,cz);
    else if(shard)this.refreshCrystalGeometry(cx,cz,index,variant,removedAfter,params);
    return { iron, shard, gone };
  }

  /** ★ 单颗晶体的异铁总量（60~100，按 seed/chunk/序号确定性哈希） */
  private crystalYieldOf(cx: number, cz: number, index: number): number {
    let h = Math.imul(cx, 374761393) ^ Math.imul(cz, 668265263)
      ^ Math.imul(index + 1, 2246822519) ^ this.raster.worldSeed;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return CRYSTAL_YIELD_MIN + ((h >>> 0) % (CRYSTAL_YIELD_MAX - CRYSTAL_YIELD_MIN + 1));
  }

  private refreshCrystalGeometry(cx:number,cz:number,index:number,variant:number,removed:number,params:Record<string,number>):void{
    const layer=this.propLayers.get(chunkKeyOf(cx,cz));
    if(!layer)return; // 未装配的区块下次由累计进度直接恢复。
    const geo=crystalGeometryFor(variant,removed,params);
    layer.traverse(node=>{
      if(node.userData.crystalPlanIndex!==index||!(node as THREE.Mesh).isMesh)return;
      const mesh=node as THREE.Mesh;
      if(geo)mesh.geometry=geo;else mesh.visible=false;
    });
  }

  /** ★ 重贴本 chunk 道具层（晶体完全采空后去掉碰撞；其它结构不动） */
  private refreshPropLayer(cx: number, cz: number): void {
    const key = chunkKeyOf(cx, cz);
    const group = this.meshes.get(key);
    if (!group) return;
    this.teardownPropsOnly(key);
    this.resnapProps(cx, cz, group);
  }

  /**
   * ★ 从晶体原位置放下一块碎片（2026-11-28 用户："碎块要从晶体上真实掉下来"）：
   * 几何 = 母体上同一块（crystalBreakPiece，质心为原点），变换 = 该晶体实例的
   * 位置/朝向/缩放 → 起点与母体刚出现的缺口严丝合缝，之后受重力自转下落。
   */
  private spawnCrystalPiece(
    cx: number, cz: number, index: number, removedCount: number,
    fx: number, fy: number, fz: number,
  ): void {
    const def = mapDecorByKey('depleted_crystal');
    const params = def?.geometry?.params ?? {};
    const plan = this.decorCache.get(chunkKeyOf(cx, cz))?.props[index];
    const variant = plan ? plan.variant % 4 : 0;
    const piece = crystalBreakPiece(variant, removedCount, params);
    if (!piece) return;
    // 碎片实例池：上限后复用最早的视觉碎片，母体缺口/采集量不受影响。
    if(this.shards.length>=ChunkManager.CRYSTAL_SHARD_LIMIT){
      const old=this.shards.shift()!;this.scene.remove(old.mesh);this.crystalShardPool.push(old.mesh);
    }
    const mat=crystalMaterial(params);
    const mesh=this.crystalShardPool.pop()??new THREE.Mesh(piece.geo,mat);
    mesh.geometry=piece.geo;mesh.material=mat;
    const rotY = plan ? plan.rotY : 0;
    const scl = plan ? plan.scale : 1;
    const yScale = 0.85 + 0.15 * (variant / 4);
    const sx = scl, sy = scl * yScale, sz = scl;
    const cos = Math.cos(rotY), sin = Math.sin(rotY);
    const c = piece.center;
    const bx = plan ? cx * 60 + plan.x : fx;
    const by = plan ? plan.y : fy;
    const bz = plan ? cz * 60 + plan.z : fz;
    mesh.position.set(
      bx + (c[0] * sx * cos + c[2] * sz * sin),
      by + c[1] * sy,
      bz + (-c[0] * sx * sin + c[2] * sz * cos),
    );
    mesh.rotation.set(0, rotY, 0);
    mesh.scale.set(sx, sy, sz);
    mesh.name = 'crystal:piece';
    this.scene.add(mesh);
    this.shards.push({
      mesh,
      vx: (mesh.position.x-bx)*.7+(Math.random()-.5)*1.8,
      vy: .55+Math.random()*1.1,
      vz: (mesh.position.z-bz)*.7+(Math.random()-.5)*1.8,
      rx: (Math.random() - 0.5) * 2.4,
      ry: (Math.random() - 0.5) * 2.4,
      rz: (Math.random() - 0.5) * 2.4,
      life: 2.4,
    });
  }

  /** ★ 碎块动画驱动（重力 + 自转；落地停一会儿或寿命到 → 从场景移除，共享几何/材质不释放） */
  private tickCrystalShards(dt: number): void {
    if (this.shards.length === 0) return;
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i];
      const p = s.mesh.position;
      if (!s.landed) {
        s.vy -= 22 * dt;
        p.x += s.vx * dt; p.y += s.vy * dt; p.z += s.vz * dt;
        s.mesh.rotation.x += s.rx * dt;
        s.mesh.rotation.y += s.ry * dt;
        s.mesh.rotation.z += s.rz * dt;
        const gy = this.raster.surfaceHeightAt(p.x, p.z);
        if (s.vy < 0 && p.y <= gy + 0.08) {
          // 落地：贴住地面、停转，留 1.2s 再消失（看起来是"掉在地上"而不是凭空没了）
          s.landed = true;
          p.y = gy + 0.08;
          s.vx = s.vy = s.vz = 0;
          s.rx = s.ry = s.rz = 0;
          s.life = Math.min(s.life, 1.2);
        }
      }
      s.life -= dt;
      if (s.life <= 0) {
        this.scene.remove(s.mesh);
        this.crystalShardPool.push(s.mesh);
        this.shards.splice(i, 1);
      }
    }
  }

  /**
   * ★ 石围裙 + 水泥台座地面刚体：结构件属于高台的一部分，与地形同一逻辑——
   *   trimesh 经宿主 createGround 建独立地面刚体（kind 同地形），角色/子弹
   *   行为与 cliff 完全一致，无 cuboid 挤压去穿透问题。必须在 replaceChunk
   *   之后调用（旧体销毁 → 新体创建，同装饰物碰撞时序）。
   *   apronPhysics/plinthPhysics 由 buildDecorLayer 随视觉层产出。
   */
  private createStructuralGround(cx: number, cz: number, apronPhysics: ApronPhysics | null, plinthPhysics: CementPlinthPhysics | null): void {
    if (apronPhysics) {
      const key = chunkKeyOf(cx, cz);
      const id = this.host.createGround(cx, cz, apronPhysics.vertices, apronPhysics.indices);
      this.apronBodies.set(key, id);
    }
    if (plinthPhysics) {
      const key = chunkKeyOf(cx, cz);
      // ★ 2026-11-07：台座 = **结构件**（'structure'）—— 子弹命中反弹，**不挖地形**
      //   （水泥台座被挖出坑不合理；用户定 2026-11-07）。
      //   围裙/洞顶仍是 'ground'（石围裙可挖、洞顶走 capHit 专门路径）。
      const id = this.host.createGround(cx, cz, plinthPhysics.vertices, plinthPhysics.indices, 'structure');
      this.plinthBodies.set(key, id);
    }
  }

  /**
   * Boss4D 风格 chunk 同步构建（标准风格走 requestStandardBake 异步管线）。
   * ★ 虚空地块（isBoss4DVoidChunk 命中）：只建物理不建视觉——
   *   复刻"chunk 有碰撞无纹理"的历史 bug，主题化为四维空间的一部分。
   *   （虚空地块不放置装饰——不可见障碍对玩家不公平）
   */
  private buildChunkMesh(cx: number, cz: number): void {
    const key = chunkKeyOf(cx, cz);
    if (this.boss4D && isBoss4DVoidChunk(this.raster.worldSeed, cx, cz)) {
      const b = buildBoss4DChunkPhysics(this.raster, cx, cz);
      this.replaceChunk(key, null, cx, cz, b.trimeshVertices, b.trimeshIndices);
      return;
    }
    // ★ 装饰先行（与标准风格同管线）：贴图印进外观纹理、装饰物挂网格+碰撞
    const decor = this.planDecor(cx, cz);
    this.cacheDecorPlan(key, decor);
    const b = buildBoss4DChunk(this.raster, cx, cz, decor.decals);
    const decorLayer = this.buildDecorLayer(cx, cz, decor);
    if (decorLayer) b.group.add(decorLayer.layer);
    this.replaceChunk(key, b.group, cx, cz, b.trimeshVertices, b.trimeshIndices);
    // ★ 装饰物碰撞体独立阶段（地形后补，不依赖视觉层）——同上解耦逻辑
    this.createDecorColliders(cx, cz, decor);
    this.createStructuralGround(cx, cz, decorLayer?.apronPhysics ?? null, decorLayer?.plinthPhysics ?? null);
  }

  /** 拆旧视觉+旧物理 → 装新视觉 → 建配套新物理体（风格切换/流式构建共用） */
  private replaceChunk(
    key: number,
    visual: THREE.Object3D | null,
    cx: number,
    cz: number,
    trimeshVertices: Float32Array,
    trimeshIndices: Uint32Array,
    cells?: PatchGroundCell[],
  ): void {
    const old = this.meshes.get(key);
    if (old) {
      this.scene.remove(old);
      this.disposeVisual(old);
    }
    this.meshes.delete(key);
    this.voidKeys.delete(key);
    const oldBody = this.bodies.get(key);
    if (oldBody !== undefined) {
      this.host.destroyGround(oldBody);
      this.bodies.delete(key);
    }
    // 装饰物碰撞体随 chunk 视觉替换一并销毁
    const oldProps = this.propBodies.get(key);
    if (oldProps) {
      for (const id of oldProps) this.host.destroyGround(id);
      this.propBodies.delete(key);
    }
    this.propRegistry.delete(key);
    // ★ 2026-12-13 合批：这里**不能**再 unregisterPlantGustChunk —— 新装饰层往往
    //   在 replaceChunk 之前就已建好并注册了段（assembleTableChunk 顺序），而旧段
    //   已由上面 disposeVisual 的 decorDispose 钩子逐个回收；在这里整表清空会把
    //   **新**登记一起删掉 ⇒ 整块重建后植被不再响应子弹扫掠、E 键采收也失效。
    // ★ 石围裙地面刚体同生命周期销毁（trimesh，与地形同管线）
    const oldApron = this.apronBodies.get(key);
    if (oldApron !== undefined) {
      this.host.destroyGround(oldApron);
      this.apronBodies.delete(key);
    }
    // 水泥台座地面刚体同生命周期销毁（同墙裙管线）
    const oldPlinth = this.plinthBodies.get(key);
    if (oldPlinth !== undefined) {
      this.host.destroyGround(oldPlinth);
      this.plinthBodies.delete(key);
    }
    const oldCave = this.caveBodies.get(key);
    if (oldCave !== undefined) {
      this.host.destroyGround(oldCave);
      this.caveBodies.delete(key);
    }
    this.caveMeshes.delete(key);
    if (visual) {
      this.scene.add(visual);
      this.meshes.set(key, visual);
      this.dropCoarse(key); // ★ 细化就位 → 粗块退场
    } else {
      this.voidKeys.add(key);
    }
    // ★ 地面刚体：分块优先（tiles 就绪且宿主支持）；分块失败 → 合并兜底
    this.createChunkGround(key, cx, cz, trimeshVertices, trimeshIndices, cells);
    if(visual)this.attachCaveRoof(cx,cz,visual);

    // ★ 激活回调（每个 chunk 只触发一次；特殊事件/监听预留接口位）
    if (!this.activated.has(key)) {
      this.activated.add(key);
      this.onChunkActivated?.(cx, cz, key);
    }
  }

  /** 释放 chunk 视觉资源（兼容 Mesh 与 Group 两种形态） */
  private disposeVisual(obj: THREE.Object3D): void {
    obj.traverse((o) => {
      // ★ 植被合批（2026-12-13）：零几何标记对象携带"释放批段"回调。
      //   批 mesh 不在 chunk group 里（全局批池），只能靠这个钩子把该 chunk 的段
      //   清零 + 回收 —— 漏掉就会留下"已卸载 chunk 的植被原地不动"。
      const rel = (o.userData as { decorDispose?: () => void }).decorDispose;
      if (typeof rel === 'function') {
        delete (o.userData as { decorDispose?: () => void }).decorDispose;
        rel();
      }
      const m = o as THREE.Mesh;
      if (!m.geometry) return;
      const mm = m.material as THREE.MeshStandardMaterial | undefined;
      // ★ 共享标记按资源分别判定（几何与材质可各自共享）：
      //   装饰物晶体两者皆共享；洞顶岩板 = 材质共享 + 几何每 chunk 私有（须释放）
      const geoShared = (m.geometry.userData as { decorShared?: boolean } | undefined)?.decorShared === true;
      const matShared = (mm?.userData as { decorShared?: boolean } | undefined)?.decorShared === true;
      // ★ 借用材质（如洞顶借地形顶面材质）：只释放自己的几何，材质归原主
      const borrowed = (o.userData as { borrowedMaterial?: boolean } | undefined)?.borrowedMaterial === true;
      if(m.userData.sharedFine===true && m instanceof THREE.InstancedMesh)m.dispose();
      if (!geoShared) m.geometry.dispose();
      if (!mm) return;
      // ★ 借用/共享材质：材质与其纹理都不归本网格所有 → 直接返回（几何已在上面处理）。
      //   （曾把借来的地形材质 tileIds/lightMap 一起 dispose → 整块地形闪一下）
      if (borrowed || matShared) return;
      // ★ 双纹理方案：lightmap 挂在材质 userData 上；cached = 纹理归烘焙
      //   缓存所有（接缝重建/风格切换要复用），跳过纹理释放，材质照常销毁
      const extra = (mm as unknown as { userData?: { lightMap?: THREE.Texture; tileIds?: THREE.Texture; cached?: boolean } }).userData;
      // ★ 块 id 微纹理是本 chunk 私有（每次构建新建），随材质释放
      extra?.tileIds?.dispose();
      if (!extra?.cached) {
        // ★ 2026-11-14 修「再落地后植被闪一下 → 整块植被消失」：
        //   植物材质每 chunk 新建（可释放），但它的 map 是全局共享图集
        //   （MapEntityDecorBase 里 tex.userData.decorShared = true）。
        //   原实现无差别 mm.map.dispose() → 共享图集被释放 → 全图植被消失。
        //   纹理也要按 decorShared 单独判定，不能只看材质。
        const mapShared = (mm.map?.userData as { decorShared?: boolean } | undefined)?.decorShared === true;
        const lmShared = (extra?.lightMap?.userData as { decorShared?: boolean } | undefined)?.decorShared === true;
        if (!mapShared) mm.map?.dispose();
        if (!lmShared) extra?.lightMap?.dispose();
      }
      mm.dispose();
    });
  }
}

// ============================================================
// 材质渲染配置（模块级；阶段二：块 id 微纹理 + 参数数组打包）
// ============================================================

/**
 * 构建每 chunk 的材质渲染配置：
 * 块 id 微纹理（15×15 R8，Nearest）+ 材质参数数组（按 tileId 索引打包）。
 * 有材质的地块 → 基色/表面/图案参数；无材质 → 默认值（叠加层提供颜色）。
 */
function buildTileRenderConfig(chunkData: { blockTypes: Uint8Array }, palette?: GroupPalette): TileRenderConfig {
  const base = new Float32Array(MATERIAL_SLOTS * 4);
  const jitter = new Float32Array(MATERIAL_SLOTS * 4);
  const surface = new Float32Array(MATERIAL_SLOTS * 4);
  const emissive = new Float32Array(MATERIAL_SLOTS * 4);
  const params = new Float32Array(MATERIAL_SLOTS * 16);
  const lodEmissive = new Float32Array(MATERIAL_SLOTS);

   for (let id = 0; id < MATERIAL_SLOTS; id++) {
     const td = tileById(id);
     const look = resolveTileLook(td); // ★ 两级解析：一级底色（基底）+ 二级细节材质
     const mat = look.mat;
      // ★ 无材质地块：基色由 albedo 纹理承载，uMatBaseLCH 必须置白（OKLab 白 = L1,C0,H0），
      //   否则 base=LCH 解码 × alb(已含完整基色) 会把颜色平方 → 坑/水/冰发黑
      // ★ 有材质地块：uMatBaseLCH = 组调色板(融合原 RegionTheme)调制后的材质一级底色，
      //   着色器 oklchShade = LCH + 二级细节逐像素偏移 + 每地块抖动
      //   （2026-08-31：旧实现直接喂 sRGB 值到 linear 管线 = srgb/linear bug；现整链路 OKLab）
      const tintHsl = mat
        ? applyGroupTintHsl(look.baseHsl, palette)
        : look.baseHsl;
      const lch = mat
        ? srgbHslToOklch(tintHsl.h, tintHsl.s, tintHsl.l)
        : { L: 1, C: 0, H: 0 };   // OKLab 白
     base[id * 4] = lch.L;
     base[id * 4 + 1] = lch.C;
     base[id * 4 + 2] = lch.H;
    base[id * 4 + 3] = mat?.detail.surface.roughness ?? 0.9;
    // ★ 逐地块抖动幅度：GPU 化（原 albedo 侧 CPU 抖动移除）→ uMatJitter[id].xyz
    const j = td.visual.jitter ?? { h: 0, s: 0, l: 0 };
    const jlch = td.visual.material
      ? srgbHslJitterAmp(tintHsl.h, tintHsl.s, tintHsl.l, j.h, j.s, j.l)
      : { L: 0, C: 0, H: 0 };
    jitter[id * 4] = jlch.L;
    jitter[id * 4 + 1] = jlch.C;
    jitter[id * 4 + 2] = jlch.H;
    const s = mat?.detail.surface;
    surface[id * 4] = s?.specular ?? 0;
    surface[id * 4 + 1] = s?.fresnel ?? 0;
    surface[id * 4 + 2] = s?.emissive ? s.emissive.strength : 0;
    // ★ 地块边界黑色描边强度（borderLine=false 的水面无描边）；
    //   0.85 ≈ 全黑细线（2026-08-29 二调：0.16→0.6→0.85，配 band 0.035）
    surface[id * 4 + 3] = td.visual.borderLine === false ? 0 : 0.85;
    emissive[id * 4] = s?.emissive?.r ?? 0;
    emissive[id * 4 + 1] = s?.emissive?.g ?? 0;
    emissive[id * 4 + 2] = s?.emissive?.b ?? 0;
    // 材质图案参数：模板声明顺序打包（GLSL 端按同序索引读取）
    if (mat) {
      const merged = { ...mat.detail.params, ...(td.visual.material?.params ?? {}) };
      let i = 0;
      for (const k of Object.keys(mat.detail.params)) {
        params[id * 16 + i++] = merged[k] ?? mat.detail.params[k];
      }
      // ★ 通用装饰槽（slot 15）：条带装饰强度——全材质统一索引（模板无需声明），
      //   地块 material.params 加 { stripes: 0.6 } 即启用，0/缺省 = 关
      params[id * 16 + 15] = merged.stripes ?? 0;
      // ★ 通用装饰槽（slot 14）：警示贴画强度——沙土地块专属（黑黄警示方框），
      //   地块 material.params 加 { hazard: 0.85 } 即启用，0/缺省 = 关
      params[id * 16 + 14] = merged.hazard ?? 0;
    }
  }

  const tileIds = new THREE.DataTexture(
    Uint8Array.from(chunkData.blockTypes), 15, 15,
    THREE.RedFormat, THREE.UnsignedByteType,
  );
  tileIds.magFilter = THREE.NearestFilter;
  tileIds.minFilter = THREE.NearestFilter;
  tileIds.flipY = false;
  tileIds.needsUpdate = true;

  // ★ 每 tile id 的材质函数索引（数据驱动分发，见 TerrainMaterial.MAT_FN_INDEX）
  const fn = new Int32Array(MATERIAL_SLOTS);
  for (let id = 0; id < MATERIAL_SLOTS; id++) {
    const td = tileById(id);
    fn[id] = td.visual.material ? materialFnIndex(td.visual.material.fnId) : -1;
    // ★ LOD 高台发光强度（材质二级声明；无材质机构地块 = 0）
    lodEmissive[id] = resolveTileLook(td).mat?.detail.lodEmissive ?? 0;
  }

  return { tileIds, base, jitter, surface, emissive, params, lodEmissive, fn };
}
