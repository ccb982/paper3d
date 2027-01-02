// ============================================================
// RasterMap —— 光栅化地图（统一空间层，架构 3.10 / 3.8）
// ============================================================
// ★ 无限扩张地图（chunk 流式，块状地形）：
//   - chunk 60×60 米，初始 3×3，玩家移动驱动扩张（updateChunks）
//   - 地形：chunk → ChunkData（heights/blockTypes/blockHeight/walkable）
//   - 实体索引：cellKey 全局编码（无限）→ 查询跨 chunk 无界
//   - 回收：数据环外 + UNLOAD_MARGIN 距离卸载（evictFarChunks，防长距离跑图内存无界）；
//     被挖过的 levels 入持久层（回程恢复、坑不愈合）；clearAll() 天结束统一回收
// 消费方：Minimap（地形/黑雾数据）、EntityManager（实体索引/梯形剔除）、
//         WorldMode（玩家驱动加载 + 地面刚体/视觉网格）
// ★ 结构上满足 ChunkAppearance.TerrainBakeSource 烘焙契约
//   （heightAt/surfaceHeightAt/tileDefAt/worldSeed）——外观烘焙经
//   该窄接口消费本类，依赖倒置，勿在烘焙器内反向耦合本类。

import type { EntityBase } from "../../entity/EntityBase";
import * as THREE from "three";
import { tileById, type TileDef } from "./Tiles";
import { generateChunk, type ChunkData, CHUNK_SIZE, BLOCK_SIZE, BLOCKS_PER_SIDE } from "./ChunkGenerator";
import { connectedLandform } from "./LandformAccess";
import { caveRoofHitBudget } from "./CaveDurability";
import { PlantDamage } from "./decor/PlantDamage";
// ★ CPU 内存探针（HUD「CPU」行）：地形数据 + 各类缓存的自计字节
import { deepBytes, registerMemProbe } from "./MemProbe";
import {
  EDGE_CLIFF_BAND, makeChunkSource,
  refineChunkSource,
  cornerCell,
  interpolateCorners,
  type BlockSource,
} from "./Refinements";
import { envelopeLevelAt, PATCH_DEPTH } from "./FaceBuild";
import {SnowField} from './SnowField';
import {physicalSurfaceTopAt,slabCeilingAt} from "../physics/StaticObstacleRegistry";
import { planPlatformAprons, apronBandHeightAt, type ApronEdge } from "./decor/PlatformApron";
import { planCementPlinths, cementPlinthHeightAt, type CementPlinthTile } from "./decor/CementPlinth";

/** chunkKey（负数安全偏移编码） */
export function chunkKeyOf(cx: number, cz: number): number {
  return (cx + 4096) * 8192 + (cz + 4096);
}

/** 全局 cellKey（1m cell，世界坐标无限；±1e7 范围）——Minimap 黑雾等外部复用 */
export function cellKeyOf(x: number, z: number): number {
  return (x + 1e7) * 2e7 + (z + 1e7);
}

/** ★ 格键 → 世界格坐标（cellKeyOf 的唯一逆运算；持久化稀疏格还原必须用它） */
export function cellKeyToXZ(k: number): { x: number; z: number } {
  const z = (k % 2e7) - 1e7;
  const x = Math.floor(k / 2e7) - 1e7;
  return { x, z };
}

export class RasterMap {
  /** 地形 chunk：chunkKey → ChunkData（块状地形：平地/高台/坑洞） */
  private chunks = new Map<number, ChunkData>();
  /** 实体索引：cellKey（全局）→ 实体集合 */
  private cells = new Map<number, Set<EntityBase>>();
  /** 实体当前 cell（移块判定） */
  private cellOf = new Map<EntityBase, number>();
  /** 玩家所在 chunk（扩张判定缓存） */
  private lastPcx = 0;
  private lastPcz = 0;
  /** ★ per-chunk 精修源缓存（chunkKey → BlockSource）：planRefinements 现
   *   非空（30% 大落差产坡）→ 每 chunk 只算一次意图，surfaceHeightAt 高频
   *   采样（角色脚底/影子/烘焙逐顶点）不再逐点重跑 O(225×4) 计划。 */
  private chunkSourceCache = new Map<number, BlockSource>();
  /** ★ 围裙周界边计划缓存（chunkKey → ApronEdge[]/null；弹坑挖掘会改基面
   *   高度影响坡面拒绝判定 → digCells 时对本 chunk+4 邻失效重算） */
  private apronEdgeCache = new Map<number, ApronEdge[] | null>();
  /** ★ 水泥台座块计划缓存（chunkKey → CementPlinthTile[]/null；纯块类型+哈希
   *   决定存在性；承托高度随地形挖掘失效重算） */
  private plinthTileCache = new Map<number, CementPlinthTile[] | null>();
  /** ★ 视觉面角点缓存（chunkKey → 块级 5×5 角点网格）：贴地采样的热点加速。
   *   ★ 为什么可缓存：角点值 = cornerCell(块数据 + 该块所属 chunk 的精修意图)，
   *     运行期两者都不变（破坏只写 levels 覆盖层，那是 levelDepthAt 单独算的一项）
   *     ⇒ 缓存与 chunk 同生命周期，卸载即清。
   *   ★ 收益：baseSurfaceHeightAt 原先每次采样走 4 角点 × 4 边插值 × 邻块查询
   *     ≈ 80 次块查询（实测 3.4μs）→ 改查表后 ≈ 4 次数组读（实测 ~0.1μs）。
   *     全游戏贴地判定（角色/影子/AI/子弹扫掠）同享这份加速。 */
  private surfaceCornerCache = new Map<number, {
    src: BlockSource;
    blocks: ({ v: Float64Array; m: Uint8Array } | undefined)[];
  }>();
  /** ★ 挖坑层数持久层（2026-09-12）：chunk 数据按距离卸载后，被运行时挖过的
   *  层数在此保留（3.6KB/chunk，仅脏块入表）；回程再加载时原样恢复（坑不愈合）。 */
  private levelsStore = new Map<number, Uint8Array>();
  /** Kept under the old persisted key for compatibility; all complete roof breaches share it. */
  private readonly meteorBreaches = new Map<number,Set<number>>();
  private readonly roofDamage = new Map<number,Map<number,number>>();

  /** Bullet impact advances progress without changing geometry/physics until penetration. */
  damageRoof(cx:number,cz:number,index:number):boolean {
    const key=chunkKeyOf(cx,cz),chunk=this.chunks.get(key);
    const cap=chunk?.caveCap?.[index];
    if(cap===undefined||!Number.isFinite(cap))return false;
    let damage=this.roofDamage.get(key);
    if(!damage){damage=new Map();this.roofDamage.set(key,damage);}
    const hits=(damage.get(index)??0)+1;
    if(hits>=caveRoofHitBudget(cap,chunk?.caveCeil?.[index]))return this.breachRoof(cx,cz,index);
    damage.set(index,hits);
    return false;
  }

  /** Local monotone stamp from the existing persisted roof breach ledger. */
  roofBreachCount(cx:number,cz:number):number{return this.meteorBreaches.get(chunkKeyOf(cx,cz))?.size??0;}

  /** Meteor holes in the upper surface survive streaming, just like ground craters. */
  breachRoof(cx:number,cz:number,index:number):boolean {
    const key=chunkKeyOf(cx,cz);
    const cap=this.chunks.get(key)?.caveCap;
    if(!cap || !Number.isFinite(cap[index]))return false;
    cap[index]=NaN;
    let holes=this.meteorBreaches.get(key);
    if(!holes){holes=new Set();this.meteorBreaches.set(key,holes);}
    holes.add(index);
    const damage=this.roofDamage.get(key);
    damage?.delete(index);
    if(!damage?.size)this.roofDamage.delete(key);
    return true;
  }
  /** ★ 地形记录表（小地图/大地图用）：已生成 chunk 的 blockTypes 快照（225B/块）。
   *  chunk 视觉/物理/烘焙照常卸载，此表不卸载 → 地图可回放；
   *  颜色由 tileById 派生（与地形同源）→ 地图永远和生成数据一致。 */
  private mapRecords = new Map<number, Uint8Array>();
  /** 每块缓存一次地形晕渲，卸载后自动释放。探索遮罩仍由地图 UI 控制。 */
  private readonly reliefColors = new WeakMap<ChunkData, Uint32Array>();
  /** 被运行时挖过的 chunk（evict 时把 levels 移入 levelsStore） */
  private dirtyLevelKeys = new Set<number>();
  /** ★ 采集物已采状态（2026-09-14）：chunkKey → 已采装饰序号集合。
   *  生存期 = 本次出击（RasterMap 实例）；跨 chunk 卸载保留（回程不复活），
   *  clearAll（换天/世界重建）清空。序号 = planChunkProps 输出数组下标
   *  （确定性重算 → 卸载重载后同一株仍是同一下标）。 */
  private harvestedStore = new Map<number, Set<number>>();
  /** 仅供当日地块卸载、重建时回读，永不进入地图存档。 */
  readonly plantDamage=new PlantDamage();
  /** ★ 采集次数（2026-09-14 采集上限）：chunkKey → 装饰序号 → 已采收次数。
   *  与 harvestedStore 同生命周期；次数达株 cap 时由 ChunkManager 标记已采消失。 */
  private propHarvestCounts = new Map<number, Map<number, number>>();
  /** ★ 晶体已采量（2026-11-28）：chunkKey → 装饰序号 → 累计数量。
   *  ★ 与采集状态同生命周期：本次出击内跨 chunk 卸载保留，**每天重置**（换天钩子 beginDay）；
   *  累计达到该颗晶体的总量（60~100，见 ChunkManager.mineCrystalProp）时视为采空不渲染。 */
  private crystalCollected = new Map<number, Map<number, number>>();

  /**
   * ★ CPU 内存探针：本对象的驻留字节（近似口径，deepBytes 遍历）。
   *   地形数据是主线程唯一「随跑图无界增长」的东西（chunks / levels / mapRecords
   *   都按被加载过的块累积），HUD 上要能单独看见它，否则无法判断"该丢谁"。
   */
  memBytes(): number {
    return deepBytes(this.chunks) + deepBytes(this.chunkSourceCache)
      + deepBytes(this.levelsStore) + deepBytes(this.mapRecords)
      + deepBytes(this.apronEdgeCache) + deepBytes(this.plinthTileCache)
      + deepBytes(this.surfaceCornerCache) + deepBytes(this.harvestedStore)
      + deepBytes(this.propHarvestCounts) + deepBytes(this.crystalCollected)
      + deepBytes(this.meteorBreaches) + deepBytes(this.roofDamage) + this.snow.bytes;
  }

  /** 注册探针（类定义期执行一次；闭包内取当前实例，构造函数/换代都不影响） */
  static {
    registerMemProbe("地形数据", () => RasterMap.current?.memBytes() ?? 0);
  }
  /** 上次 beginDay 的天数（同一天重复进入不重置晶体；换天才清） */
  private dayStamp = -1;
  /** Transient snow is intentionally absent from exportPersistState and the terrain worker. */
  readonly snow = new SnowField(this);
  /** ★ 距离卸载外扩边距：数据环 radius + 此值之外的 chunk 释放（回程确定性重生成） */
  private static readonly UNLOAD_MARGIN = 2;
  /** ★ 数据加载预算：跨 chunk 一步最多同步生成 N 块（余量下帧继续，防生成尖峰）
   *  ★ 2026-11-14：6 → **3**。数据环 ±9（粗块半径+1）跨一格会缺 ~19 块，
   *    单块 generateChunk 1~3ms ⇒ 6 块/帧就是 6~18ms 的「区块」尖峰
   *    （HUD 实测区块更新 14ms）。降到 3 把尖峰压在 ~9ms 内，加载只慢 1~2 帧。 */
  private static readonly DATA_LOAD_PER_FRAME = 3;
  /** ★ 数据加载前向加权（归一化投影；前向最多提前 ~1.5 环，环距仍是第一序） */
  private static readonly DATA_FORWARD_BONUS = 1.5;
  /** 待加载清单（跨 chunk 时重建；逐帧预算消化） */
  private pendingLoads: { cx: number; cz: number }[] = [];
  /** 上次排序所用移动方向（中途掉头时对剩余清单重排） */
  private loadSortX = 0;
  private loadSortZ = 0;
  /** 首次调用标记（★ 构造不预生成 chunk——初始 3×3 由首次 updateChunks 统一生成，
   *   否则预生成的数据不会进入"新增列表"，对应刚体/网格永不创建） */
  private initialized = false;

  static current: RasterMap | null = null;
  constructor(private seed = 12345, readonly terrainVersion: 1 | 2 = 2) {
    RasterMap.current = this;
    // 初始不预生成：首次 updateChunks（syncChunks）统一生成 3×3（加载半径 2）
  }

  /** 世界种子（外观 canvas 烘焙的噪声用；同 seed 同地形 → 装饰/噪声也一致） */
  get worldSeed(): number {
    return this.seed;
  }

  /** 新地貌的生成期连通性约束。运行时寻路仍用实际通行表。 */
  canApproach(x: number, z: number, walkOnly=false): boolean {
    const data = this.getChunkData(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
    return !data?.landform || connectedLandform(this.seed,
      Math.floor(x / BLOCK_SIZE), Math.floor(z / BLOCK_SIZE), BLOCKS_PER_SIDE, walkOnly);
  }

  // ============ chunk 加载（玩家驱动扩张） ============

  /** 确保单个 chunk 存在（块状地形生成，确定性；挖过的层数从持久层恢复） */
  private ensureChunk(cx: number, cz: number): void {
    const key = chunkKeyOf(cx, cz);
    if (this.chunks.has(key)) return;
    const cd = generateChunk(this.seed, cx, cz, this.terrainVersion);
    const lv = this.levelsStore.get(key);
    if (lv) cd.levels = lv; // ★ 回程恢复挖坑层数（坑不愈合）
    if(cd.caveCap)for(const i of this.meteorBreaches.get(key)??[])cd.caveCap[i]=NaN;
    this.chunks.set(key, cd);
  }

  /** ★ 距离卸载：数据环外（radius + UNLOAD_MARGIN）释放 chunk 数据，防长距离跑图内存无界增长；
   *  被挖过的 chunk 先把 levels 移入持久层（回程原样恢复），纯生成块直接丢弃（确定性重生成）。 */
  private evictFarChunks(
    pcx: number, pcz: number, keepRadius: number,
    fwdRadius = 0, nx = 0, nz = 0,
  ): void {
    for (const [key, cd] of this.chunks) {
      const cz = (key % 8192) - 4096;
      const cx = Math.floor(key / 8192) - 4096;
      // ★ 前向延伸：锥内数据保留（航行期前方看更远）
      if (RasterMap.inLoadRing(cx - pcx, cz - pcz, keepRadius, fwdRadius, nx, nz)) continue;
      if (this.dirtyLevelKeys.has(key)) {
        this.levelsStore.set(key, cd.levels);
        this.dirtyLevelKeys.delete(key);
      }
      this.mapRecords.set(key, cd.blockTypes); // ★ 留地形记录（地图回放用）
      this.chunks.delete(key);
      this.chunkSourceCache.delete(key);
      this.apronEdgeCache.delete(key);
      this.plinthTileCache.delete(key);
      // ★ 角点缓存与块数据同生命周期：chunk 卸载 → 块数据重生成（纯函数，同 seed
      //   同值，但意图 refine 需重算）→ 角点缓存一并清（防陈旧）
      this.surfaceCornerCache.delete(key);
    }
  }

  /** ★ 玩家驱动加载：跨 chunk 时按加载半径扩张，返回本次新增 chunk 列表
   *   （调用方据此建地面刚体/视觉网格）。加载半径 = 可视(1) + 预加载(1)
   *  dirX/dirZ = 当前移动方向（可选）：方向上的块优先加载（前向加权） */
  updateChunks(
    px: number,
    pz: number,
    loadRadius = 2,
    dirX = 0,
    dirZ = 0,
    /** ★ 前向延伸半径（航行期前方看更远；0 = 各向同环） */
    fwdRadius = 0,
  ): { cx: number; cz: number }[] {
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    // 方向单位化（前向锥判定用）
    const dl = Math.hypot(dirX, dirZ);
    const nx = dl > 0.05 ? dirX / dl : 0;
    const nz = dl > 0.05 ? dirZ / dl : 0;
    const moved = !this.initialized || pcx !== this.lastPcx || pcz !== this.lastPcz;
    if (moved) {
      this.initialized = true; // ★ 首次强制加载（数据已就绪，同步刚体/网格）
      this.lastPcx = pcx;
      this.lastPcz = pcz;
      // ★ 重建待加载清单（跨 chunk 一步可能缺 ~15 块 → 逐帧预算生成，防生成尖峰）
      //   航行前向延伸：包围盒取 max(loadRadius, fwdRadius)，用锥形范围过滤
      const R = Math.max(loadRadius, fwdRadius);
      this.pendingLoads.length = 0;
      for (let cx = pcx - R; cx <= pcx + R; cx++) {
        for (let cz = pcz - R; cz <= pcz + R; cz++) {
          if (!this.chunks.has(chunkKeyOf(cx, cz)) && RasterMap.inLoadRing(cx - pcx, cz - pcz, loadRadius, fwdRadius, nx, nz)) {
            this.pendingLoads.push({ cx, cz });
          }
        }
      }
      // ★ 距离卸载：环外数据释放（挖过的层数入持久层）——防长距离跑图内存无界增长
      this.evictFarChunks(pcx, pcz, loadRadius + RasterMap.UNLOAD_MARGIN, fwdRadius, nx, nz);
    }
    // ★ 移动方向优先（用户定调）：环距为第一序（近处永远先于远处）、
    //   归一化前向投影为第二序（同环内方向上的块提前、背面最后）；原地不偏。
    //   ⚠️ 勿用原始投影加权（|投影| 可到 ±7）——会把"远前方"排到"近处"前面。
    //   跨区重建时排；中途掉头（方向差 >0.3）对剩余清单重排；站立 → 回到纯环距序。
    const turned = Math.abs(nx - this.loadSortX) + Math.abs(nz - this.loadSortZ) > 0.3;
    if ((moved || turned) && this.pendingLoads.length > 1) {
      this.loadSortX = nx;
      this.loadSortZ = nz;
      this.pendingLoads.sort((a, c) => RasterMap.loadScore(
        a.cx - pcx, a.cz - pcz, nx, nz,
      ) - RasterMap.loadScore(
        c.cx - pcx, c.cz - pcz, nx, nz,
      ));
    }
    if (this.pendingLoads.length === 0) return [];
    // ★ 预算化消费待加载清单（返回本次真正新增，调用方据此接缝重建/构建）
    const added: { cx: number; cz: number }[] = [];
    let n = RasterMap.DATA_LOAD_PER_FRAME;
    while (n-- > 0 && this.pendingLoads.length > 0) {
      const c = this.pendingLoads.shift()!;
      if (this.chunks.has(chunkKeyOf(c.cx, c.cz))) continue;
      this.ensureChunk(c.cx, c.cz);
      added.push(c);
    }
    return added;
  }

  /** ★ 加载环判定（各向异性）：基准方环 ±loadRadius；fwdRadius>0 时前方锥形延伸 */
  private static inLoadRing(dx: number, dz: number, loadRadius: number, fwdRadius: number, nx: number, nz: number): boolean {
    if (Math.max(Math.abs(dx), Math.abs(dz)) <= loadRadius) return true;
    if (fwdRadius <= loadRadius) return false;
    const fwd = dx * nx + dz * nz;
    const lat = Math.abs(-dx * nz + dz * nx);
    return fwd > 0 && fwd <= fwdRadius && lat <= loadRadius;
  }

  /** 数据加载评分（越小越先）：角色所在块绝对第一；否则环距 − 归一化前向投影 × 加权 */
  private static loadScore(dx: number, dz: number, nx: number, nz: number): number {
    if (dx === 0 && dz === 0) return -1e6;
    const d = Math.max(Math.abs(dx), Math.abs(dz));
    return d - ((dx * nx + dz * nz) / d) * RasterMap.DATA_FORWARD_BONUS;
  }

  /** ★ 天结束统一回收（世界重建；seed 确定性保证每天地形一致） */
  clearAll(): void {
    this.snow.reset();
    this.chunks.clear();
    this.cells.clear();
    this.cellOf.clear();
    this.chunkSourceCache.clear();
    this.apronEdgeCache.clear();
    this.plinthTileCache.clear();
    this.surfaceCornerCache.clear(); // ★ 角点缓存随世界重建清空（与块数据同生命周期）
    this.levelsStore.clear();      // ★ 挖坑层数随世界重建清空（与旧语义一致）
    this.dirtyLevelKeys.clear();
    this.meteorBreaches.clear();
    this.roofDamage.clear();
    this.mapRecords.clear();       // ★ 地形记录随世界重建清空
    this.harvestedStore.clear();   // ★ 采集物已采状态随世界重建清空
    this.plantDamage.clear();
    this.propHarvestCounts.clear();// ★ 采集次数随世界重建清空（与已采标识同生命周期）
    this.crystalCollected.clear(); // ★ 晶体已采量随世界重建清空（每天重置 → 晶体可再生）
    this.pendingLoads.length = 0;
    this.initialized = false; // 重置强制标记（下次 updateChunks 重建全部）
  }

  // ============ ★ 世界状态持久化（2026-09-19） ============

  /** ★ 导出世界持久化面（挖坑层数 + 地形记录）——供 WorldStateCache 持久化。
   *  ★ 晶体已采量**不导出**：晶体每天重置（2026-11-28 用户定调）。
   *  ★ 2026-09-19 重构：地形记录也存（大地图回放/已探索区域底图，不依赖 chunk 重载）。 */
  exportPersistState(): {
    levels: [number, Uint8Array][];
    meteorBreaches: [number,number[]][];
    roofDamage: [number,[number,number][]][];
    mapRecords: [number, Uint8Array][];
  } {
    const levels = new Map<number, Uint8Array>();
    for (const [k, lv] of this.levelsStore) levels.set(k, lv);
    for (const k of this.dirtyLevelKeys) {
      const cd = this.chunks.get(k);
      if (cd) levels.set(k, cd.levels);
    }
    // 地形记录：已卸载留档 + 当前在载 chunk 的 blockTypes（合并，键唯一）
    const records = new Map<number, Uint8Array>();
    for (const [k, bt] of this.mapRecords) records.set(k, bt);
    for (const [k, cd] of this.chunks) records.set(k, cd.blockTypes);
    return { levels: [...levels], mapRecords: [...records],
      meteorBreaches:Array.from(this.meteorBreaches,([key,holes])=>[key,[...holes]]),
      roofDamage:Array.from(this.roofDamage,([key,hits])=>[key,[...hits]]) };
  }

  /** ★ 导入持久化状态（进入世界、chunk 生成前调用）：挖过的坑不愈合 + 地形记录回放；
   *  ★ 植被/晶体不导入（每天重建 → 资源可恢复，2026-09-19 / 2026-11-28 用户定调） */
  importPersistState(st: {
    levels: [number, Uint8Array][];
    meteorBreaches?: [number,number[]][];
    roofDamage?: [number,[number,number][]][];
    mapRecords?: [number, Uint8Array][];
    harvested?: [number, number[]][];
    harvestCounts?: [number, [number, number][]][];
  }): void {
    for(const [key,indices] of st.meteorBreaches??[]){
      this.meteorBreaches.set(key,new Set(indices));
      const cap=this.chunks.get(key)?.caveCap;
      if(cap)for(const i of indices)cap[i]=NaN;
    }
    for(const [key,hits] of st.roofDamage??[]){
      const holes=this.meteorBreaches.get(key),valid=new Map<number,number>();
      for(const [i,n] of hits)if(Number.isInteger(i)&&i>=0&&i<BLOCKS_PER_SIDE*BLOCKS_PER_SIDE&&Number.isSafeInteger(n)&&n>0&&!holes?.has(i))valid.set(i,n);
      if(valid.size)this.roofDamage.set(key,valid);
    }
    for (const [k, lv] of st.levels) {
      const copy = new Uint8Array(lv);
      this.levelsStore.set(k, copy);
      const cd = this.chunks.get(k);
      if (cd) cd.levels = copy;   // 已加载块同步（正常在生成前调用，此处兜底）
    }
    if (st.mapRecords) for (const [k, bt] of st.mapRecords) this.mapRecords.set(k, new Uint8Array(bt)); // ★ 地形记录回放（2026-09-19 修复：原实现漏恢复 → 已探索区全画 flat 棕）
    if (st.harvested) for (const [k, arr] of st.harvested) this.harvestedStore.set(k, new Set(arr));
    if (st.harvestCounts) for (const [k, m] of st.harvestCounts) this.propHarvestCounts.set(k, new Map(m));
  }

  // ============ ★ 采集物已采状态（2026-09-14） ============

  /** 该 chunk 是否有已采记录（快路径：无记录直接跳过过滤） */
  hasHarvestedAt(cx: number, cz: number): boolean {
    return this.harvestedStore.has(chunkKeyOf(cx, cz));
  }

  /** 该 chunk 第 index 个装饰是否已被采集 */
  isPropHarvested(cx: number, cz: number, index: number): boolean {
    return this.harvestedStore.get(chunkKeyOf(cx, cz))?.has(index) ?? false;
  }

  /** 标记采集（序号 = planChunkProps 输出下标） */
  markPropHarvested(cx: number, cz: number, index: number): void {
    const key = chunkKeyOf(cx, cz);
    let set = this.harvestedStore.get(key);
    if (!set) {
      set = new Set<number>();
      this.harvestedStore.set(key, set);
    }
    set.add(index);
  }

  // ============ ★ 采集次数（2026-09-14 · 采集上限） ============

  /** 该株已被采收的次数（0 = 未采过） */
  propHarvestCountAt(cx: number, cz: number, index: number): number {
    return this.propHarvestCounts.get(chunkKeyOf(cx, cz))?.get(index) ?? 0;
  }

  /** 采收次数 +1（株在已采前可多次采收；幂等：重复调用安全累加） */
  recordPropHarvest(cx: number, cz: number, index: number): void {
    const key = chunkKeyOf(cx, cz);
    let counts = this.propHarvestCounts.get(key);
    if (!counts) {
      counts = new Map<number, number>();
      this.propHarvestCounts.set(key, counts);
    }
    counts.set(index, (counts.get(index) ?? 0) + 1);
  }

  // ============ ★ 晶体开采量（2026-11-28 · 每天重置） ============

  /** 该 chunk 是否有晶体采集记录（快路径：无记录 → 跳过采空过滤） */
  hasCrystalCollectedAt(cx: number, cz: number): boolean {
    return this.crystalCollected.has(chunkKeyOf(cx, cz));
  }

  /** 该晶体已采出的异铁量（0 = 未采过） */
  crystalCollectedAt(cx: number, cz: number, index: number): number {
    return this.crystalCollected.get(chunkKeyOf(cx, cz))?.get(index) ?? 0;
  }

  /** 累计已采量 +n；返回累计值 */
  addCrystalCollected(cx: number, cz: number, index: number, n: number): number {
    const key = chunkKeyOf(cx, cz);
    let m = this.crystalCollected.get(key);
    if (!m) {
      m = new Map<number, number>();
      this.crystalCollected.set(key, m);
    }
    const next = (m.get(index) ?? 0) + n;
    m.set(index, next);
    return next;
  }

  /**
   * ★ 换天钩子（2026-11-28 用户定调：晶体每天重置）：
   *   整局地图数据层跨天复用（同一 RasterMap 实例）⇒ 晶体已采量必须在这里清，
   *   否则同一次启动内第二天晶体不会复活。采集物植被的每日重建语义不动。
   */
  beginDay(day: number): void {
    if (day === this.dayStamp) return;
    this.plantDamage.clear();
    this.dayStamp = day;
    this.snow.beginDay(day);
    this.crystalCollected.clear();
  }

  // ============ 静态地形（无界采样） ============

  /** 取 chunk 数据（视觉/物理生成用） */
  getChunkData(cx: number, cz: number): ChunkData | undefined {
    return this.chunks.get(chunkKeyOf(cx, cz));
  }

  /** ★ 确保地形数据存在（纯生成，不建视觉/物理；烘焙快照用）。
   *  生成是确定性纯函数（~亚毫秒）——烘焙前把快照覆盖区数据补齐，
   *  保证射线永不见"未加载=0"的假邻域 → 烘焙输出与加载顺序无关，
   *  接缝重建不再需要重烘焙（只重建几何）。 */
  ensureData(cx: number, cz: number): void {
    this.ensureChunk(cx, cz);
  }

  /** 世界高度（格值，无 chunk = 0 占位） */
  heightAt(x: number, z: number): number {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const chunk = this.chunks.get(chunkKeyOf(cx, cz));
    if (!chunk) return 0;
    const lx = Math.floor(x - cx * CHUNK_SIZE);
    const lz = Math.floor(z - cz * CHUNK_SIZE);
    return chunk.heights[lz * CHUNK_SIZE + lx] ?? 0;
  }

  /**
   * ★ 视觉面一致采样（角色脚底/影子贴地）—— Refinements 唯一真源薄封装。
   *   语义（2026-08-29 定稿，《地形与渲染管线架构.md》§3）：
   *   查询点所在米格的四角按【块归属】取高（weld 角点 = 2×2 max 与旧公式
   *   逐位一致；cliff 硬角点 = 本块自持高度）后三角形插值——与网格渲染
   *   逐位一致。对角线 (lx,lz+1)-(lx+1,lz)，fx+fz≤1 取 T1；不能用双线性
   *   （非平面格偏差可达米级 → 角色悬浮/影子切入地形，2026-08-26 实测）。
   *   ★ 不含石围裙贡献（围裙叠加层见 surfaceHeightAt；围裙几何构建/
   *   规划必须用本函数防自反馈）。
   */
  baseSurfaceHeightAt(x: number, z: number): number {
    // ★ per-chunk 意图（§8 第四步）：渲染与查询同源 —— 采样按所在 chunk
    //   应用同意图（chunkSource）；当前 planRefinements 恒空 → 透传。
    const ccx = Math.floor(x / CHUNK_SIZE);
    const ccz = Math.floor(z / CHUNK_SIZE);
    // ★ §14.11 三端同源：渲染几何 / rapier trimesh / 玩法高度采样共读同一张
    //   levels 覆盖层（包络场 u×D；角色脚底/贴地/clamp 落入坑内）
    return this.surfaceHeightIn(ccx, ccz, x, z) - this.levelDepthAt(x, z);
  }

  /**
   * ★ 视觉面采样（块级角点记忆化）——baseSurfaceHeightAt 的算面部分。
   *
   *   ★ 为什么能缓存：sampleSurface 的四角高 = cornerCell（块视角），
   *     只依赖【块数据 heights/blockTypes + 该块所属 chunk 的精修意图（planRefinements）】，
   *     运行期两者都不变 —— 破坏只写 levels 覆盖层，那是 levelDepthAt 单独算的
   *     一项（§14.11 三端同源），不参与角点。
   *     ⇒ 角点是纯函数，可按块长期缓存，chunk 卸载即清（与数据同生命周期）。
   *
   *   ★ 缓存结构：每块 5×5 角点格（4×4 米格 + 外圈边界环）——
   *     块内 4×4=16 个米格共用这 25 个角点（角点值与「用哪块视角」绑定，
   *     故按【视角块】存，与 sampleSurface 的块归属语义一致）。
   *
   *   ★ 收益：单次采样从 4×cornerCell（每次走 4 条边插值 + 邻块查询
   *     ≈ 80 次块查询，实测 3.4μs）降到查表 + 4 次乘加（实测 ~0.1μs）。
   *     全游戏贴地判定（角色脚底 / 影子 / AI 寻路 / 子弹扫掠）同享此加速。
   */
  private surfaceHeightIn(ccx: number, ccz: number, x: number, z: number): number {
    const gx = Math.floor(x);
    const gz = Math.floor(z);
    const fx = x - gx;
    const fz = z - gz;
    // 视角块：米格所属块（与 sampleSurface 同语义：块归属）
    const bx = Math.floor(gx / BLOCK_SIZE);
    const bz = Math.floor(gz / BLOCK_SIZE);
    // 块在 chunk 内的局部号（块号 - chunk 原点块号）
    const lbx = bx - ccx * BLOCKS_PER_SIDE;
    const lbz = bz - ccz * BLOCKS_PER_SIDE;
    const key = chunkKeyOf(ccx, ccz);
    let chunkRec = this.surfaceCornerCache.get(key);
    if (!chunkRec) {
      chunkRec = { src: this.chunkSource(ccx, ccz), blocks: new Array(BLOCKS_PER_SIDE * BLOCKS_PER_SIDE) };
      this.surfaceCornerCache.set(key, chunkRec);
    }
    const bkey = lbz * BLOCKS_PER_SIDE + lbx;
    let rec = chunkRec.blocks[bkey];
    if (!rec) {
      rec = { v: new Float64Array(25), m: new Uint8Array(25) };
      chunkRec.blocks[bkey] = rec;
    }
    // 米格在块内的局部坐标 → 角点格下标（4 角 + 外圈）
    const gx0 = bx * BLOCK_SIZE;
    const gz0 = bz * BLOCK_SIZE;
    const i = gx - gx0;
    const j = gz - gz0;
    const src = chunkRec.src; // 随 chunk 缓存（四角共用，无需重复查表）
    const h00 = this.surfaceCorner(rec, src, bx, bz, gx0, gz0, i, j);
    const h10 = this.surfaceCorner(rec, src, bx, bz, gx0, gz0, i + 1, j);
    const h01 = this.surfaceCorner(rec, src, bx, bz, gx0, gz0, i, j + 1);
    const h11 = this.surfaceCorner(rec, src, bx, bz, gx0, gz0, i + 1, j + 1);
    return interpolateCorners(h00, h10, h01, h11, fx, fz);
  }

  /**
   * ★ 单个角点取值（懒算 + 记忆化）——角点格内 (ci,cj) ∈ 0..4。
   *   ★ 按角点懒算而非整块 25 个一次算完：首次触达一个块只需 4 个角点
   *     （米格自己的四角）——整块预算是它的 6 倍（外圈 21 个角点本次用不到）。
   *   ★ m[] 单独记已算标记：角点值可能合法为 NaN（生成器给无效格留 NaN），
   *     不能用 NaN 当"未算"哨兵。
   */
  private surfaceCorner(
    rec: { v: Float64Array; m: Uint8Array },
    src: BlockSource,
    bx: number, bz: number,
    gx0: number, gz0: number,
    ci: number, cj: number,
  ): number {
    const idx = cj * 5 + ci;
    if (rec.m[idx] === 0) {
      rec.v[idx] = cornerCell(src, bx, bz, gx0 + ci, gz0 + cj);
      rec.m[idx] = 1;
    }
    return rec.v[idx];
  }
  /**
   * ★ 游戏贴地总入口 = 基面 + 结构件叠加层（石围裙带顶 + 水泥台座带顶，
   *   用户 2026-09-06：结构件的参数也交给高度解析——墙裙/台座属于高台本身）。
   * 角色贴地/台阶/clamp、影子、弹坑挖掘差分等全部经本函数；
   * 围裙带顶 = 基面 + 0.35，台座带顶 = 基面 + 0.6（槽内 +0.4）
   * → 角色可走上墙裙、站上台座（EDGE_CLIFF_BAND 压线判定由 CharacterBase 处理）。
   */
  surfaceHeightAt(x: number, z: number): number {
    const base = this.baseSurfaceHeightAt(x, z);
    const apron = this.apronHeightAt(x, z);
    if (apron !== null) return apron;
    const plinth = this.plinthHeightAt(x, z);
    return plinth===null?base:Math.max(base,plinth);
  }

  /** Foot support combines authoritative terrain and physically registered surfaces.
   * Terrain generation/meshing/excavation deliberately continue to use terrain-only height. */
  standingHeightAt(x:number,z:number,footY:number,stepRise=EDGE_CLIFF_BAND,excludeEntityId?:number):number{
    const terrain=this.surfaceHeightAtFor(x,z,footY),physical=physicalSurfaceTopAt(x,z,footY,stepRise,1.6,excludeEntityId);
    const ground=terrain+this.snow.depthAt(x,z,terrain);
    return physical===null?ground:Math.max(ground,physical);
  }

  /** Permanent placement uses the same terrain and physical support index,
   * with a layer reference and the explicit exclusion of moving ship decks. */
  placementHeightAt(x:number,z:number,referenceY:number,excludeEntityId?:number):number{
    const terrain=this.surfaceHeightAtFor(x,z,referenceY);
    const physical=physicalSurfaceTopAt(x,z,referenceY,.6,.6,excludeEntityId,true);
    return physical===null?terrain:Math.max(terrain,physical);
  }

  /** ★ 带"第二层"的贴地采样（2026-09-14 浮空洞顶 / "坑洞 + 顶板封顶"）：
   *  格子上方有浮空岩板（caveCap）且实体当前高度接近/高于板顶 → 返回板顶；
   *  否则返回地表（洞底）。角色/敌人贴地与危险探针用本函数——
   *  在山上走不会掉进洞里；走到入口下坡（y 低于板顶 0.6 以上）后自然切回洞底。 */
  surfaceHeightAtFor(x: number, z: number, y: number): number {
    let base = this.surfaceHeightAt(x, z);
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    if(this.iceLevel && this.tileDefAt(x,z).genRole==='liquid'){
      // Dry cells in a drained lake have no water mesh and cannot support ice.
      const plane=this.iceLevel(Math.floor(x/BLOCK_SIZE),Math.floor(z/BLOCK_SIZE));
      if(plane!==undefined)base=Math.max(base,plane);
    }
    const caps = this.chunks.get(chunkKeyOf(cx, cz))?.caveCap;
    if (!caps) return base;
    const bx = Math.max(0, Math.min(BLOCKS_PER_SIDE - 1, Math.floor((x - cx * CHUNK_SIZE) / BLOCK_SIZE)));
    const bz = Math.max(0, Math.min(BLOCKS_PER_SIDE - 1, Math.floor((z - cz * CHUNK_SIZE) / BLOCK_SIZE)));
    const cap = caps[bz * BLOCKS_PER_SIDE + bx];
    if (Number.isFinite(cap) && y >= cap - 0.6) return Math.max(base, cap);
    return base;
  }

  /**
   * ★ 原始基面高度（**不含 levels 挖坑覆盖层**）——石围裙**计划**专用。
   * 用户 2026-11-28：墙裙要能正常凹陷，但**不能一打就消失**。
   * ⇒ 存在性/布局（锚点、周界、坡面拒绝）按原始基面求值（静态结构，不因坑弃环）；
   *   压边顶高度仍走含坑的 baseSurfaceHeightAt → 正常下凹。
   * 与 baseSurfaceHeightAt 共用同一份算面（surfaceHeightIn），仅少减 levelDepth。
   */
  undugSurfaceHeightAt(x: number, z: number): number {
    return this.surfaceHeightIn(
      Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE), x, z,
    );
  }

  /** 水泥台座叠加层：查询点落在某棵台座的 4×4 块带内 → 带顶高度；否则 null */
  private plinthHeightAt(x: number, z: number): number | null {
    const ccx = Math.floor(x / CHUNK_SIZE);
    const ccz = Math.floor(z / CHUNK_SIZE);
    const tiles = this.cementPlinthTilesOf(ccx, ccz);
    if (!tiles) return null;
    return cementPlinthHeightAt(tiles, x - ccx * CHUNK_SIZE, z - ccz * CHUNK_SIZE);
  }

  /** Invalidate only the support-height plan after local or seam terrain edits. */
  invalidateCementPlinthSupport(cx:number,cz:number):void{
    this.plinthTileCache.delete(chunkKeyOf(cx,cz));
  }

  /** 本 chunk 台座块计划（惰性规划 + 缓存；无台座缓存 null 负缓存） */
  cementPlinthTilesOf(cx: number, cz: number): CementPlinthTile[] | null {
    const key = chunkKeyOf(cx, cz);
    const hit = this.plinthTileCache.get(key);
    if (hit !== undefined) return hit;
    const data = this.chunks.get(key);
    const tiles = data
      ? planCementPlinths(cx, cz, this.seed, data.blockTypes,
          (lx, lz) => this.baseSurfaceHeightAt(cx * CHUNK_SIZE + lx, cz * CHUNK_SIZE + lz),
          (lx,lz)=>this.undugSurfaceHeightAt(cx*CHUNK_SIZE+lx,cz*CHUNK_SIZE+lz))
      : null;
    this.plinthTileCache.set(key, tiles);
    return tiles;
  }

  /** 石围裙叠加层：查询点落在围裙石框带内 → 带顶高度；否则 null */
  private apronHeightAt(x: number, z: number): number | null {
    const ccx = Math.floor(x / CHUNK_SIZE);
    const ccz = Math.floor(z / CHUNK_SIZE);
    const edges = this.apronEdgesOf(ccx, ccz);
    if (!edges) return null;
    return apronBandHeightAt(
      edges, x - ccx * CHUNK_SIZE, z - ccz * CHUNK_SIZE,
      // ★ 2026-11-28：与 buildPlatformAprons 的压边顶同源 = **含挖坑的当前基面**
      //   （墙裙要能正常凹陷；用原始基面会让"看得见"与"站得上"错开）
      (lx, lz) => this.baseSurfaceHeightAt(ccx * CHUNK_SIZE + lx, ccz * CHUNK_SIZE + lz),
    );
  }

  /** 本 chunk 围裙周界边计划（惰性规划 + 缓存；无围裙缓存 null 负缓存） */
  private apronEdgesOf(cx: number, cz: number): ApronEdge[] | null {
    const key = chunkKeyOf(cx, cz);
    const hit = this.apronEdgeCache.get(key);
    if (hit !== undefined) return hit;
    const data = this.chunks.get(key);
    const edges = data
      // ★ 2026-11-28：计划只看**原始基面**（不含 levels）——挖坑不再让墙裙整圈消失
      ? planPlatformAprons(cx, cz, this.seed, data.blockTypes, this.blockKeyAtWorld,
          (lx, lz) => this.undugSurfaceHeightAt(cx * CHUNK_SIZE + lx, cz * CHUNK_SIZE + lz))
      : null;
    this.apronEdgeCache.set(key, edges);
    return edges;
  }

  /** 世界块坐标 → 地块 key（null = 邻 chunk 未加载；围裙跨 chunk 判定用） */
  private blockKeyAtWorld = (wx: number, wz: number): string | null => {
    const cx = Math.floor(wx / 15);
    const cz = Math.floor(wz / 15);
    const data = this.chunks.get(chunkKeyOf(cx, cz));
    if (!data) return null;
    return tileById(data.blockTypes[(wz - cz * 15) * 15 + (wx - cx * 15)]).key;
  };

  // ============ ★ §14.11 补丁层数覆盖层（运行时唯一写者 = 子弹命中） ============

  /** chunk 层数表（惰性确保存在；生成器恒 0） */
  levelsOf(cx: number, cz: number): Uint8Array {
    this.ensureChunk(cx, cz);
    return this.chunks.get(chunkKeyOf(cx, cz))!.levels;
  }

  /** ★ 跨 chunk 层数查询（世界 1m cell 下标；未加载 = 0）——包络场/深度场跨 seam 连续 */
  readonly levelAtWorld = (wx: number, wz: number): number => {
    const ccx = Math.floor(wx / CHUNK_SIZE);
    const ccz = Math.floor(wz / CHUNK_SIZE);
    const key = chunkKeyOf(ccx, ccz);
    // The persisted field is authoritative even before the neighbour's
    // render chunk has been rebuilt. Never mistake a saved pit for layer 0.
    const levels = this.chunks.get(key)?.levels ?? this.levelsStore.get(key);
    if (!levels) return 0;
    const lx = wx - ccx * CHUNK_SIZE;
    const lz = wz - ccz * CHUNK_SIZE;
    return levels[lz * CHUNK_SIZE + lx] ?? 0;
  };

  /** 世界点补丁深度（m）：包络场 u × PATCH_DEPTH（坑内=N×D，坑缘 0.5m/层过渡；
   *  ★ 2026-09-10 跨 chunk：射线入邻块继续读层数 → 角色脚底/碰撞与几何同源连续） */
  levelDepthAt(x: number, z: number): number {
    const ccx = Math.floor(x / CHUNK_SIZE);
    const ccz = Math.floor(z / CHUNK_SIZE);
    const key = chunkKeyOf(ccx, ccz);
    const levels = this.chunks.get(key)?.levels ?? this.levelsStore.get(key);
    if (!levels) return 0;
    return envelopeLevelAt(levels, CHUNK_SIZE, ccx, ccz, x, z, undefined, this.levelAtWorld) * PATCH_DEPTH;
  }

  hasExcavation(key:number):boolean {
    return this.dirtyLevelKeys.has(key)||this.levelsStore.has(key);
  }

  /** Temporary ice follows the per-block water level. The bed and the save data stay unchanged. */
  iceLevel?: (bx:number,bz:number)=>number|undefined;

  underRoof(x:number,y:number,z:number):boolean {
    if(Number.isFinite(slabCeilingAt(x,z,y+.01)))return true;
    const cx=Math.floor(x/CHUNK_SIZE),cz=Math.floor(z/CHUNK_SIZE);
    const cap=this.getChunkData(cx,cz)?.caveCap;
    if(!cap)return false;
    const index=Math.floor((z-cz*CHUNK_SIZE)/BLOCK_SIZE)*BLOCKS_PER_SIDE+Math.floor((x-cx*CHUNK_SIZE)/BLOCK_SIZE);
    return Number.isFinite(cap[index])&&cap[index]>y+.6;
  }

  /** 世界坐标所在 1m cell 是否已有补丁层（>0） */
  isLevelPatched(x: number, z: number): boolean {
    const ccx = Math.floor(x / CHUNK_SIZE);
    const ccz = Math.floor(z / CHUNK_SIZE);
    const chunk = this.chunks.get(chunkKeyOf(ccx, ccz));
    if (!chunk) return false;
    const lx = Math.floor(x - ccx * CHUNK_SIZE);
    const lz = Math.floor(z - ccz * CHUNK_SIZE);
    if (lx < 0 || lz < 0 || lx >= CHUNK_SIZE || lz >= CHUNK_SIZE) return false;
    return chunk.levels[lz * CHUNK_SIZE + lx] > 0;
  }

  /**
   * ★ 命中一枪：footprint 内每个 cell 层数 +1（§14.11 逐格计数，不封顶）。
   * 返回"是否有可见变化"（决定是否重建）：用包络场在 footprint cell 中心
   * 的前后差分判定 —— 层数再涨但被几何饱和吸收（无内墙窄坑的硬上限）→ 跳过。
   */
  digCells(cx: number, cz: number, cells: { lx: number; lz: number; layers?: number }[]): boolean {
    const levels = this.levelsOf(cx, cz);
    if (cells.length === 0) return false;
    const before = new Uint8Array(levels); // 3.6KB 拷贝，用于差分
    let changed = false;
    // ★ 先落层数（+1/格；255 = 已饱和，不再加）
    for (const c of cells) {
      const i = c.lz * CHUNK_SIZE + c.lx;
      if (levels[i] < 255) levels[i] = Math.min(255, levels[i] + (c.layers ?? 1));
    }
    // ★★ 差分判定（changed = 本次挖掘是否改变了「可见地表」）：
    //   语义 = 对 footprint 内每格，比较【挖前/挖后】的包络场 u（envelopeLevelAt），
    //   任一格 u 变大 → changed=true ⇒ 触发视觉重建 + 深度场窗扫 + 工事表更新。
    //   ⚠ 判错的后果很重（坑挖了不显示 + AI 认不出战壕）⇒ 判定范围**不可裁剪**：
    //     footprint 内的格即使自身未被 bump（层数已 255 饱和），其包络场 u 仍可能
    //     因【邻居被挖】而变大（射线会扫到邻居的层数）⇒ 漏判就会丢重建。
    //   ★ 曾试过「只判被 bump 的格」/「只判 own=0 的格」——穷举验证（300 随机场景
    //     + 饱和格专项）显示：前者会漏判，后者剪枝率 0%（footprint 内格全被挖）
    //     ⇒ 两者都无收益，已回退为全量判定（逐位一致，零语义风险）。
    for (const c of cells) {
      const wx = cx * CHUNK_SIZE + c.lx + 0.5;
      const wz = cz * CHUNK_SIZE + c.lz + 0.5;
      const u0 = envelopeLevelAt(before, CHUNK_SIZE, cx, cz, wx, wz, undefined, this.levelAtWorld);
      const u1 = envelopeLevelAt(levels, CHUNK_SIZE, cx, cz, wx, wz, undefined, this.levelAtWorld);
      if (u1 - u0 > 1e-9) { changed = true; break; }
    }
    // ★ 标记脏块：距离卸载时把 levels 移入持久层（回程恢复，坑不愈合）
    this.dirtyLevelKeys.add(chunkKeyOf(cx, cz));
    // ★ 围裙计划**不失效**（2026-11-28）：planPlatformAprons 只吃原始基面
    //   （undugSurfaceHeightAt）+ blockTypes —— 挖坑不再改变墙裙的存在/布局，
    //   所以无需随每次挖动清 5 份缓存。
    // 台座存在性不依赖损伤。仅高度随承托面重算；局部包络场跨区块，
    // 邻块的队列重建亦会通知失效，避免视觉/碰撞/查询分别读不同计划。
    this.invalidateCementPlinthSupport(cx,cz);
    if(changed&&this.snow.onExcavate)for(const c of cells)
      this.snow.onExcavate(cx*CHUNK_SIZE+c.lx,cz*CHUNK_SIZE+c.lz);
    return changed;
  }

  /** ★ per-chunk 构建源（§8 第四步意图分置）：surfaceBlocks 原始源经本 chunk
   *   的意图 refine。顶面装配（ChunkSurface）、贴地采样（上）共用同一实例
   *   （渲染=查询同源）。空精修恒透传。 */
  chunkSource(cx: number, cz: number): BlockSource {
    const key = chunkKeyOf(cx, cz);
    let cached = this.chunkSourceCache.get(key);
    if (!cached) {
      cached = refineChunkSource(this.surfaceBlocks, this.seed, cx, cz);
      this.chunkSourceCache.set(key, cached);
    }
    return cached;
  }

  /** 世界阻挡高度（高台立面；射击 rayMarch 用） */
  blockHeightAt(x: number, z: number): number {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const chunk = this.chunks.get(chunkKeyOf(cx, cz));
    if (!chunk) return 0;
    const lx = Math.floor(x - cx * CHUNK_SIZE);
    const lz = Math.floor(z - cz * CHUNK_SIZE);
    return chunk.blockHeight[lz * CHUNK_SIZE + lx] ?? 0;
  }

  /** 世界可通行（坑洞 = false；AI 寻路/移动判定用） */
  isWalkable(x: number, z: number): boolean {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const chunk = this.chunks.get(chunkKeyOf(cx, cz));
    if (!chunk) return true; // 未加载区默认可走（防止边界卡死）
    const lx = Math.floor(x - cx * CHUNK_SIZE);
    const lz = Math.floor(z - cz * CHUNK_SIZE);
    return (chunk.walkable[lz * CHUNK_SIZE + lx] ?? 1) === 1;
  }

  /**
   * ★ L6 精修层统一建源（《重构设计》§6：三份 BlockSource 收敛成一份）。
   * 本类是 chunk 数据的主机持有者 → 建源闭包唯一真源；ChunkSurface / ChunkWalls
   * 复用同一实例（勿另建源、勿复刻换算）。缺块先 ensureChunk（确定性纯生成，
   * 亚毫秒）——贴地/烘焙射线永不見"未加载=0"的假邻域（与 ensureData 同一哲学；
   * 生成的 chunk 本来就在加载环扩张路径上，只是提前生成）。
   * ★ 意图分置（2026-08-31 §8 第四步）：本源为【原始源】（不做 refine）——
   * 无界共享源不绑定单一 chunk；per-chunk 意图由 surfaceHeightAt / ChunkSurface /
   * ChunkWalls 在各自知道 (cx,cz) 的地方经 refineChunkSource 应用。当前
   * planRefinements 恒空 → 应用即透传，无感知差异。 */
  readonly surfaceBlocks: BlockSource = makeChunkSource((ccx, ccz) => {
    this.ensureChunk(ccx, ccz);
    return this.chunks.get(chunkKeyOf(ccx, ccz));
  });

  /** 地形颜色（按模板 + 块类型分区着色：高台暖黄/平地冷灰/坑洞深红/斜坡过渡） */
  /** ★ 地块定义查询（外观 Canvas 烘焙/装饰散布用；未加载回退平地） */
  tileDefAt(x: number, z: number): TileDef {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const chunk = this.chunks.get(chunkKeyOf(cx, cz));
    if (!chunk) return tileById(0);
    const bx = Math.floor((x - cx * CHUNK_SIZE) / 4);
    const bz = Math.floor((z - cz * CHUNK_SIZE) / 4);
    return tileById(chunk.blockTypes[bz * 15 + bx]);
  }

  /** 地表类型 id（未加载返回 BLOCK_FLAT） */
  terrainTypeAt(x: number, z: number): number {
    return this.tileDefAt(x, z).id;
  }

  /** 基准色 RGB（纯净无抖动；小地图消费） */
  terrainColorAt(x: number, z: number): [number, number, number] {
    return this.tileDefAt(x, z).baseRgb;
  }

  /** ★ 小地图/大地图采样：已加载 chunk 读实时数据，已卸载回放地形记录，从未生成 → flat。
   *  与 tileDefAt 的区别：后者对未加载 chunk 直接返 flat（会被误画）；本方法读记录表。 */
  mapTileAt(x: number, z: number): TileDef {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const key = chunkKeyOf(cx, cz);
    const bx = Math.floor((x - cx * CHUNK_SIZE) / 4);
    const bz = Math.floor((z - cz * CHUNK_SIZE) / 4);
    const idx = bz * 15 + bx;
    const chunk = this.chunks.get(key);
    if (chunk) return tileById(chunk.blockTypes[idx]);
    const rec = this.mapRecords.get(key);
    if (rec) return tileById(rec[idx]);
    return tileById(0);
  }

  /** ★ 地图色（mapTileAt 的颜色出口；0xRRGGBB 打包便于逐像素写图）
   *  2026-09-15：走 TileDef.packedRgb（地块级惰性缓存）——原实现每像素都要重跑
   *  resolveTileLook + hsl2rgb（含分配），是小地图/大地图整幅重绘的主要成本。 */
  mapColorAt(x: number, z: number): number {
    const cx = Math.floor(x / CHUNK_SIZE), cz = Math.floor(z / CHUNK_SIZE);
    const chunk = this.getChunkData(cx, cz);
    if (!chunk?.landform) return this.mapTileAt(x, z).packedRgb;
    let colors = this.reliefColors.get(chunk);
    if (!colors) {
      colors = new Uint32Array(chunk.blockTypes.length);
      for (let i = 0; i < colors.length; i++) {
        const wx = cx * CHUNK_SIZE + i % BLOCKS_PER_SIDE * BLOCK_SIZE;
        const wz = cz * CHUNK_SIZE + Math.floor(i / BLOCKS_PER_SIDE) * BLOCK_SIZE;
        const h = this.heightAt(wx, wz);
        const slope = this.heightAt(wx + BLOCK_SIZE, wz) - this.heightAt(wx - BLOCK_SIZE, wz)
          + this.heightAt(wx, wz + BLOCK_SIZE) - this.heightAt(wx, wz - BLOCK_SIZE);
        const k = .88 + Math.min(.31, h * .012) + .32 * Math.tanh(slope / 4);
        const rgb = tileById(chunk.blockTypes[i]).packedRgb;
        const shade = (n: number) => Math.min(255, Math.round((n & 255) * k));
        colors[i] = (shade(rgb >> 16) << 16) | (shade(rgb >> 8) << 8) | shade(rgb);
      }
      this.reliefColors.set(chunk, colors);
    }
    return colors[Math.floor((z - cz * CHUNK_SIZE) / BLOCK_SIZE) * BLOCKS_PER_SIDE
      + Math.floor((x - cx * CHUNK_SIZE) / BLOCK_SIZE)];
  }

  // ============ 实体索引（全局 cell，无限） ============

  /** 注册（EntityManager.register 调用） */
  insert(e: EntityBase): void {
    const key = cellKeyOf(Math.floor(e.position.x), Math.floor(e.position.z));
    let set = this.cells.get(key);
    if (!set) {
      set = new Set();
      this.cells.set(key, set);
    }
    set.add(e);
    this.cellOf.set(e, key);
  }

  /** 注销（EntityManager.unregister 调用） */
  remove(e: EntityBase): void {
    const key = this.cellOf.get(e);
    if (key === undefined) return;
    this.cells.get(key)?.delete(e);
    this.cellOf.delete(e);
  }

  /** ★ 集中刷新（EntityBase.update 末尾）：哈希比较，变化才移块 */
  move(e: EntityBase): void {
    const newKey = cellKeyOf(
      Math.floor(e.position.x),
      Math.floor(e.position.z),
    );
    const oldKey = this.cellOf.get(e);
    if (newKey === oldKey) return;
    if (oldKey !== undefined) this.cells.get(oldKey)?.delete(e);
    let set = this.cells.get(newKey);
    if (!set) {
      set = new Set();
      this.cells.set(newKey, set);
    }
    set.add(e);
    this.cellOf.set(e, newKey);
  }

  clear(): void {
    this.cells.clear();
    this.cellOf.clear();
  }

  // ============ 查询（无界，跨 chunk） ============

  /** 范围查询：圆覆盖 cell → 实体距离过滤 */
  querySphere(x: number, z: number, r: number): EntityBase[] {
    const out: EntityBase[] = [];
    const r2 = r * r;
    const x0 = Math.floor(x - r);
    const x1 = Math.floor(x + r);
    const z0 = Math.floor(z - r);
    const z1 = Math.floor(z + r);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const set = this.cells.get(cellKeyOf(cx, cz));
        if (!set) continue;
        for (const e of set) {
          const dx = e.position.x - x;
          const dz = e.position.z - z;
          if (dx * dx + dz * dz <= r2) out.push(e);
        }
      }
    }
    return out;
  }

  /** 射线路径查询（DDA 网格采样，瞄准候选集） */
  queryRay(
    origin: { x: number; z: number },
    dir: { x: number; z: number },
    maxDist: number,
  ): EntityBase[] {
    const out: EntityBase[] = [];
    const seen = new Set<EntityBase>();
    const x0 = origin.x,
      z0 = origin.z;
    const dx = dir.x,
      dz = dir.z;
    let tMaxX: number;
    let tMaxZ: number;
    if (dx > 0) tMaxX = (Math.floor(x0) + 1 - x0) / dx;
    else if (dx < 0) tMaxX = (Math.floor(x0) - x0) / dx;
    else tMaxX = Infinity;
    if (dz > 0) tMaxZ = (Math.floor(z0) + 1 - z0) / dz;
    else if (dz < 0) tMaxZ = (Math.floor(z0) - z0) / dz;
    else tMaxZ = Infinity;
    const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    let x = x0,
      z = z0,
      t = 0;
    const maxSteps = Math.ceil(maxDist) + 2;
    for (let i = 0; i < maxSteps; i++) {
      if (t > maxDist) break;
      const set = this.cells.get(cellKeyOf(Math.floor(x), Math.floor(z)));
      if (set) {
        for (const e of set) {
          if (!seen.has(e)) {
            seen.add(e);
            out.push(e);
          }
        }
      }
      if (tMaxX < tMaxZ) {
        t = tMaxX;
        tMaxX += tDeltaX;
        x += dx > 0 ? 1 : -1;
      } else {
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        z += dz > 0 ? 1 : -1;
      }
    }
    return out;
  }

  /** ★★ 视锥裁剪的归属（2026-11-07 架构重构）
   *
   *   **本类不再承担视锥裁剪**。
   *
   *   ★ 原因（旧实现的两个致命问题）：
   *     ① 判据是「相机视锥投到 y=0 的 2D 地面梯形」—— 实测（历史离线视锥测试，
   *        真实 TPS 相机）：**pitch ±20° 内误杀 1835~2378 个屏幕内地面采样点（约 46%）**，
   *        梯形的斜边把左右两侧大片区域切掉。
   *        ⇒ 那些位置上的敌人「在屏幕上看得见、却被判出视锥」→ 贴片停在旧位置（鬼影）
   *        ⇒ 用户看到的「近处几米敌人纹理冻住、真身不知道在哪」。
   *     ② 它与「升格判据」（NDC 投影 + 220m）、「降格判据」（距离 > 125m）、
   *        「代理渲染」（完全不裁）四套判据互相矛盾 ⇒ 敌人反复升降 ⇒ 闪烁。
   *
   *   ★ 现在的归属：
   *     · 裁剪判据唯一源 = `services/visibility.ts` 的 Visibility（真 3D 视锥，含 y）
   *     · 实体裁剪   = EntityManager.cull()（线性遍历 bases，实体数有界 ≈ 200）
   *     · 代理裁剪   = SwarmBatch.sync()（同一份判据）
   *     · 升格/降格  = Visibility.shouldBeEntity()（同源 + 滞回半径）
   *     · 本类保留  = **玩法查询**（querySphere / queryRay）的空间索引
   */
}
