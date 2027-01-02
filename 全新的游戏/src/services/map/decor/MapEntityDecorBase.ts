// ============================================================
// MapEntityDecorBase —— 地图装饰实体基类（库：声明/规划/物理/阴影/渲染）
// ============================================================
// 架构（2026-08-27 基类化整理）：
//   ┌─ 基类 MapEntityDecorBase：一张装饰实体的全部声明——
//   │    组归属 / 放置规则 / 渲染方式 / 阴影方式 / 物理碰撞体 / 程序化几何
//   │    ★ 物理：createColliders 基类统一生成 fixed cuboid
//   │      （碰撞与阴影共用同一体积：radius/height 单一数据源）
//   │    ★ 阴影：toShadowVolumes 基类统一算烘焙体积
//   │      （装饰物高度参与预渲染结构——先放置后烘焙，见 4.5 节）
//   ├─ 库（注册表）：registerMapDecor(实例) —— 加新装饰 = 注册一个实例
//   ├─ 规划：planChunkProps（确定性散布，纯函数，零 three）
//   ├─ 渲染：PropRenderer 注册表 + 内置 instanced（程序化几何）
//   └─ 宿主：ChunkGroundHost 接口（模式层用 EntityManager 适配，本层不碰 entity）
// ============================================================

import { simNow, simNowMs } from '../../SimClock';
import * as THREE from 'three';
import { buildSceneryGeometry, SLAB_VARIANTS, disposeScenerySlabPieces } from './SceneryGeometry';
import type { PropShadowVolume } from './PropShadows';
export type { PropShadowVolume } from './PropShadows';
import {plantShock} from '../../render/MeteorLighting';
import {PLANT_STRESS_FRAGMENT,PLANT_STRESS_VERTEX} from '../../render/PlantWeather';
import {PLANT_RELIEF_GLSL,plantReliefLight,softenPlantAlbedo} from '../../render/PlantRelief';
import {plantMotionProfile} from '../../render/PlantMotion';
import {PlantFracturePool,PLANT_FRACTURE_MASK_GLSL} from '../../render/PlantFracture';
import {poisonAtmosphere,poisonFogRange,poisonFogColor} from '../../render/PoisonAtmosphere';
import { frostSurface, winter, winterRange, winterSky, squall } from '../../render/BlizzardWeather';
import { crystalSolid, fractureColumn, crystalSurfaceGeometry, crystalTexture, disposeCrystalTexture, type CrystalColumn, type CrystalSolid } from './CrystalFracture';
import { hash2 } from '../TerrainNoise';
import { PLANT_CELL } from './PlantDamage';
import { tileById, type TileDef } from '../Tiles';
import { LOD_RANGES } from '../../visibility';
import { compositeFrameToCanvas } from '../../../ui/shared/ftxFrameToCanvas';
import type { FtxAsset } from '../../../vendor/player/FtxAsset';

/** 装饰物可生长的地块角色 */
export type PropHostRole = 'ground' | 'platform';

/** One physical policy per decoration: explicit resource box, geometry-derived
 * fixed step, or nearby real fragments. Missing policy means no collider. */
export type DecorCollider=
  | {type:'cuboid';radius:number;height:number}
  | {type:'bounds'}
  | {type:'slabFragments'};

export interface PropPlacement {
  /** 可生长的地块 key（空 = 不限，但受 hostRole 约束） */
  tiles?: string[];
  /** 可生长角色 */
  hostRole: PropHostRole[];
  /** 抖动网格 cell 出现概率（3m cell；400 网格每 chunk） */
  perCellProb: number;
  /** 缩放范围（乘数） */
  scaleRange: [number, number];
  /** 下沉量（米，防悬浮；0=贴面） */
  sinkIntoGround?: number;
  /** Set dressing; append without collectible/gameplay indices. Fixed physics by default, slabs use local dynamics. */
  scenery?: boolean;
  /** 下沉量随机范围（米；存在则覆盖 sinkIntoGround，每实例独立抽取） */
  sinkRange?: [number, number];
  /** 出生保护区（世界坐标 + 半径；规划期排除） */
  keepClear?: { x: number; z: number; r: number }[];
}

export interface MapEntityDecorConfig {
  key: string;
  label: string;
  /** 所属风格组（多对多；空 = 任意组均可用） */
  groups: string[];
  placement: PropPlacement;
  /** 渲染方式：instanced=程序化几何；plant=纹理卡（交叉面片 + 风摆 UV 扭曲）；billboard 预留 */
  render: 'instanced' | 'billboard' | 'plant';
  /** 阴影方式：collidable 共享 physics 体积；低矮纯装饰可声明轻量烘焙阴影。 */
  shadow: 'disc' | 'none';
  /** 物理碰撞体（存在 = 可碰撞；碰撞与阴影共用同一体积） */
  physics?: DecorCollider;
  /** 程序化几何参数（three 依赖只允许出现在渲染适配层，规划层纯函数） */
  geometry?: { type: string; params: Record<string, number> };
  /** ★ 几何变体数（缺省 4）：高频小物件（花草）可收窄以减少 InstancedMesh 桶数/draw call */
  variantCount?: number;
  /** ★ 距离 LOD（'plant' 渲染器实现）：单网格顶点几何 morph（75→105m 侧面片收拢）
   *  + 末端雾隐/剔除；ChunkManager 另对超远 chunk 整组隐藏（PROP_HIDE_DIST） */
  lod?: boolean;
}

/**
 * ★ 地图装饰实体基类。
 * 实例 = 声明（配置数据），基类 = 行为（物理/阴影/渲染的统一实现）。
 */
export class MapEntityDecorBase {
  readonly key: string;
  readonly label: string;
  readonly groups: string[];
  readonly placement: PropPlacement;
  readonly render: 'instanced' | 'billboard' | 'plant';
  readonly shadow: 'disc' | 'none';
  readonly physics?: DecorCollider;
  readonly geometry?: { type: string; params: Record<string, number> };
  /** ★ 几何变体数（缺省 INST_VARIANT_COUNT=4；1~2 高频小物件用） */
  readonly variantCount?: number;
  /** ★ 距离 LOD 开关（见 MapEntityDecorConfig.lod；当前 'plant' 渲染器实现：几何 morph） */
  readonly lod?: boolean;

  constructor(cfg: MapEntityDecorConfig) {
    this.key = cfg.key;
    this.label = cfg.label;
    this.groups = cfg.groups;
    this.placement = cfg.placement;
    this.render = cfg.render;
    this.shadow = cfg.shadow;
    this.physics = cfg.physics;
    this.geometry = cfg.geometry;
    this.variantCount = cfg.variantCount;
    this.lod = cfg.lod;
  }

  // ============================================================
  // ★ 物理（基类统一实现）
  // ============================================================

  get isCollidable(): boolean {
    return this.physics !== undefined;
  }

  private instanceBounds(p:PlannedProp){
    const type=this.geometry?.type,vc=Math.max(1,this.variantCount??INST_VARIANT_COUNT);
    const variant=p.variant%vc,params=this.geometry?.params??{};
    const {geo}=getSharedRock(this.key+'|'+type,type,params,variant);
    const box=geo.boundingBox??(geo.computeBoundingBox(),geo.boundingBox!);
    const scale=new THREE.Vector3(p.scale,p.scale*(.85+.15*variant/vc),p.scale);
    const center=box.getCenter(new THREE.Vector3()).multiply(scale).applyAxisAngle(new THREE.Vector3(0,1,0),p.rotY);
    return {center,size:box.getSize(new THREE.Vector3()).multiply(scale)};
  }

  /** Fixed set dressing uses the same shared geometry bounds and instance transform as rendering.
   * Loose slabs are owned exclusively by SceneryPhysics, never get a second fixed body. */
  createCollider(host:ChunkGroundHost,p:PlannedProp,cx:number,cz:number):number|null|undefined {
    if(!this.physics||this.physics.type==='slabFragments')return null;
    if(this.physics.type==='bounds'){
      const {center,size}=this.instanceBounds(p);
      return host.createPropBody?.(cx*60+p.x+center.x,p.y+center.y,cz*60+p.z+center.z,
        size.x/2,size.y,{hz:size.z/2,yaw:p.rotY});
    }
    const r=this.physics.radius*p.scale,h=this.physics.height*p.scale;
    return host.createPropBody?.(cx*60+p.x,p.y+h/2,cz*60+p.z,r,h);
  }

  // ============================================================
  // ★ 阴影（基类统一实现；烘焙域消费）
  // ============================================================

  /**
   * 烘焙阴影体积（世界坐标；供 bakeCompute.stampPropShadows 投影软影）。
   * 数据源 = physics（碰撞与阴影同一体积——声明一处，两处行为一致）。
   */
  toShadowVolumes(plans: PlannedProp[], cx: number, cz: number): PropShadowVolume[] {
    if(this.physics?.type==='bounds'&&this.shadow!=='none'){
      return plans.map(p=>{
        const {center,size}=this.instanceBounds(p);
        // appendScenery 只将固定设备旋转 90° 的整数倍。
        const swap=Math.abs(Math.sin(p.rotY))>.5;
        return {x:cx*60+p.x+center.x,z:cz*60+p.z+center.z,y:p.y,
          r:(swap?size.z:size.x)*.5,halfDepth:(swap?size.x:size.z)*.5,h:size.y};
      });
    }
    const ph = this.physics?.type==='cuboid'?this.physics:(this.placement.scenery&&this.shadow==='disc'
      ? {radius:this.geometry?.params.shadowRadius??.25,height:this.geometry?.params.shadowHeight??.15}:undefined);
    if (!ph) return [];
    return plans.map((p) => ({
      x: p.x + cx * 60,
      z: p.z + cz * 60,
      y: p.y,
      r: ph.radius * p.scale,
      h: ph.height * p.scale,
    }));
  }
}

// ============================================================
// 库（注册表）
// ============================================================

const REGISTRY = new Map<string, MapEntityDecorBase>();

/** ★ 扩展点：注册装饰实体（加内容 = 注册一个基类实例） */
export function registerMapDecor(decor: MapEntityDecorBase): void {
  if (REGISTRY.has(decor.key)) throw new Error(`[MapEntityDecor] 装饰实体 key 已存在: ${decor.key}`);
  REGISTRY.set(decor.key, decor);
}

export function mapDecorByKey(key: string): MapEntityDecorBase | undefined {
  return REGISTRY.get(key);
}



/** 按组取可用装饰实体（组面板消费；空组声明 = 通用；foundation = 兜底通用） */
export function propsForGroup(groupKey: string): MapEntityDecorBase[] {
  return [...REGISTRY.values()].filter(
    (p) => p.groups.length === 0 || p.groups.includes(groupKey) || p.groups.includes(FOUNDATION_PROP_GROUP),
  );
}

/** 基石兜底组 key（基石组的装饰实体 = 任何 chunk 都可出现） */
export const FOUNDATION_PROP_GROUP = 'foundation';

// ============================================================
// 占位内容（基石组；2026-09-02 曾按"1-7 写实风"移除，2026-09-05 应用户要求
// 重建——接通装饰实体管线验证链路。放置时机 = 精修层后处理（补丁层数覆盖）
// 之后的最终视觉面：planChunkProps 贴地采样走 raster.surfaceHeightAt
//（已减 levelDepthAt，装饰落在坑口沿外的原面/坑底新面）。
// 后续装饰 = 在此注册实例即可）
// ============================================================

// ★ 占位·碎石（foundation_pebble）已停用（2026-09-06 用户要求）：
//   与晶簇同为"石头感"装饰，默认地图里反而稀释了耗尽原石晶体的观感。
//   geometry 'rock' 保留，需要时可重新注册。

// ★ 能量耗尽原石晶体（2026-09-06 用户新增；09-07 重做几何）：
//   4 变体 × 每簇 = 主峰 + 环状外张中晶 + 大倾角细针 + 地面碎屑；
//   晶柱截面 5/6/8 边混排、腰肩两段收尖、尖端偏斜（off-axis）、
//   逐柱 random spin + 朝外倾斜（splay）→ 每簇形状/朝向都不同
//   （详见 buildCrystalCluster；变体由规划 variant 选取 → 共享几何缓存分桶）；
//   ★ 地面为主、总体 ~0.5%（用户定稿）：ground+platform 双角色都长，
//     地面方格多于高台 → 晶簇多数落在地面平地；perCellProb 0.005。
//   ★ 2026-11-28 击打开采：每命中一次按「累计采集量」产出异铁（ChunkManager.mineCrystalProp），
//     每次按采集进度剥落预计算的小晶片，累计到 CRYSTAL_YIELD_* 区间
//     的随机总量后整颗采空消失。★ 状态**每天重置**（不跨天缓存）。
registerMapDecor(new MapEntityDecorBase({
  key: 'depleted_crystal', label: '耗尽原石晶体', groups: [FOUNDATION_PROP_GROUP],
  placement: {
    hostRole: ['ground', 'platform'], perCellProb: 0.005,
    scaleRange: [0.7, 1.5], sinkRange: [0.10, 0.26],
  },
  render: 'instanced', shadow: 'disc',
  physics: { type: 'cuboid', radius: 1.15, height: 2.8 },
  geometry: { type: 'crystal', params: { color: 0x6f6f6a, noise: 0.12 } },
}));

// Low, grouped, sparse set dressing with individual construction details.
const SCENERY_TILES=['brick','cement_platform'];
for(const [key,label,tiles,prob,scale] of [
  ['scenery_vent','检修格栅',SCENERY_TILES,.12,[.95,1.20]],
  ['scenery_conduit','废弃管路',SCENERY_TILES,.09,[.95,1.20]],
  ['scenery_service','设备检修盖',SCENERY_TILES,.08,[.95,1.15]],
  ['scenery_slab','破损石板组',['rock_platform','platform_sand','cave_platform','ash_field'],.035,[.70,1.25]],
] as const){
 registerMapDecor(new MapEntityDecorBase({
  key,label,groups:[],placement:{tiles:[...tiles],hostRole:['ground','platform'],perCellProb:prob,
    scaleRange:[...scale],scenery:true,sinkIntoGround:.025},
  render:'instanced',shadow:'disc',variantCount:key==='scenery_slab'?SLAB_VARIANTS:1,
  physics:{type:key==='scenery_slab'?'slabFragments':'bounds'},
  geometry:{type:key,params:{color:0xffffff,vertexColors:1,roughness:key==='scenery_slab'?.88:.68,metalness:key==='scenery_slab'?0:.24}},
 }));
}

/** ★ 单颗晶体可采出的异铁总量范围（用户 2026-11-28：保证 60~100 个） */
export const CRYSTAL_YIELD_MIN = 60;
export const CRYSTAL_YIELD_MAX = 100;

// ★ 水泥台座不在本库（独立结构模块 decor/CementPlinth.ts）：
//   4×4 整格正置铺满高台、顶面进 RasterMap.surfaceHeightAt 叠加层
//   （角色可站），几何复用下方 buildTrapezoidPlinth。

// ============================================================
// 规划（地形生成完成后、渲染前调用；纯函数零 three）
// ============================================================

/** 散布网格：20×20 cell × 3m */
export const PROP_GRID = 20;
export const PROP_CELL = PLANT_CELL;

/** 单 chunk 装饰实体上限（预算闸门） */
export const PROP_BUDGET = 150;

/** 坡度过滤：cell 四点高度极差超过此值不放（装饰物必须能站稳） */
export const PROP_MAX_SLOPE = 0.8;

export interface PlannedProp {
  propKey: string;
  /**
   * chunk 本地坐标（0~60，相对 chunk 角）——渲染层直接挂进 chunk group
   * （group.position 已是世界偏移，子对象必须本地坐标，否则整体错位）。
   * y 为贴地高度（世界高度，group.position.y=0 故本地=世界）。
   */
  x: number;
  z: number;
  y: number;
  scale: number;
  rotY: number;
  variant: number;
  /** ★ 下沉深度（米）：挖坑局部重贴地时 newY = surfaceHeightAt - sink（免重排） */
  sink?: number;
}

export interface PropPlanContext {
  reserved?: Uint8Array;
  seed: number;
  cx: number;
  cz: number;
  /** 本 chunk 生效组（ChunkData.groupKey） */
  groupKey: string;
  /** 15×15 地块 id */
  blockTypes: Uint8Array;
  /** 贴地高度采样（RasterMap.surfaceHeightAt；规划层只认接口） */
  surfaceHeightAt(x: number, z: number): number;
}

/** cell 中心落在哪个地块 */
function tileAtCell(ctx: PropPlanContext, cellX: number, cellY: number): TileDef {
  const wx = ctx.cx * 60 + cellX * PROP_CELL + PROP_CELL / 2;
  const wz = ctx.cz * 60 + cellY * PROP_CELL + PROP_CELL / 2;
  const bx = Math.floor((wx - ctx.cx * 60) / 4);
  const bz = Math.floor((wz - ctx.cz * 60) / 4);
  return tileById(ctx.blockTypes[Math.max(0, Math.min(14, bz)) * 15 + Math.max(0, Math.min(14, bx))]);
}

/** 四点高度极差（坡度判定；角点按 cell 中心 ±1m） */
function slopeOf(ctx: PropPlanContext, x: number, z: number): number {
  const h00 = ctx.surfaceHeightAt(x - 1, z - 1);
  const h10 = ctx.surfaceHeightAt(x + 1, z - 1);
  const h01 = ctx.surfaceHeightAt(x - 1, z + 1);
  const h11 = ctx.surfaceHeightAt(x + 1, z + 1);
  return Math.max(h00, h10, h01, h11) - Math.min(h00, h10, h01, h11);
}

/**
 * ★ 地形生成后散布装饰实体：逐 cell 判定 → 组/地块/角色/坡度过滤 →
 * 加权抽装饰物 → 贴地 + 下沉。确定性：同 seed 同 chunk 必复现。
 */
export function planChunkProps(ctx: PropPlanContext): PlannedProp[] {
  const out: PlannedProp[] = [];
  const allDefs = propsForGroup(ctx.groupKey);
  const defs = allDefs.filter(d=>!d.placement.scenery);
  if (defs.length === 0) return out;

  // 加权池（主打加成：出现率只看可用池 perCellProb 之和，主打只影响"抽谁"）
  const FEATURED_BOOST = 3;
  const featuredKey = defs[Math.floor(hash2(ctx.cx, ctx.cz, ctx.seed + 9601) * defs.length)].key;
  const weights = new Map<string, number>();
  for (const p of defs) {
    weights.set(p.key, p.placement.perCellProb * (p.key === featuredKey ? FEATURED_BOOST : 1));
  }

  for (let cy = 0; cy < PROP_GRID && out.length < PROP_BUDGET; cy++) {
    for (let cx = 0; cx < PROP_GRID && out.length < PROP_BUDGET; cx++) {
      // ★ 世界格坐标（2026-09-07 用户：晶体分布一点也不随机）——此前全用
      //   chunk 局部格坐标 (cx,cy) 做 hash2 参数，每个 chunk 内部同格序的
      //   判定处处相同 → 全图同一 20 格×3m 排列无限重复。掺入 chunk 世界
      //   坐标后每 chunk 布局独立（同 seed 同 chunk 仍确定性复现）。
      const gxc = ctx.cx * PROP_GRID + cx;
      const gyc = ctx.cz * PROP_GRID + cy;
      const r = hash2(gxc * 7 + 1, gyc * 7 + 2, ctx.seed + 9602);

      // ★ 先按地块角色筛"本格可用池"，再以【可用池】perCellProb 之和做出现判定
      //   （2026-09-14 修正：此前用全量 defs 求和 → 高台格只有晶簇可用时，
      //    出现率被花草的 perCellProb 一起抬高（晶簇高台出现率 ~20 倍）；
      //    逐格可用池后各物出现率 = 各自声明值，回到原比例）
      const tile = tileAtCell(ctx, cx, cy);
      const eligible = defs.filter((p) => {
        if (p.placement.tiles && p.placement.tiles.length > 0 && !p.placement.tiles.includes(tile.key)) return false;
        if (!p.placement.hostRole.includes(tile.genRole as PropHostRole)) return false;
        return true;
      });
      if (eligible.length === 0) continue;
      let presenceProb = 0;
      for (const d of eligible) presenceProb += d.placement.perCellProb;
      if (r >= Math.min(1, presenceProb)) continue;

      const wx = ctx.cx * 60 + (cx + 0.5) * PROP_CELL;
      const wz = ctx.cz * 60 + (cy + 0.5) * PROP_CELL;
      const jx = wx + (hash2(gxc, gyc, ctx.seed + 9603) - 0.5) * PROP_CELL * 0.6;
      const jz = wz + (hash2(gxc, gyc, ctx.seed + 9604) - 0.5) * PROP_CELL * 0.6;

      // 抖动后可能从相邻地块跨进室内，按最终落点排除，阴影和采集索引也不创建。
      if (ctx.reserved?.[Math.floor((jz-ctx.cz*60)/4)*15+Math.floor((jx-ctx.cx*60)/4)]) continue;
      if (slopeOf(ctx, jx, jz) > PROP_MAX_SLOPE) continue;

       let etotal = 0;
       for (const d of eligible) etotal += weights.get(d.key)!;
       let rr = hash2(gxc, gyc, ctx.seed + 9605) * etotal;
       let pick = eligible[0];
       for (const d of eligible) {
         rr -= weights.get(d.key)!;
         if (rr <= 0) { pick = d; break; }
       }

       const safe = pick.placement.keepClear ?? [];
       let blocked = false;
       for (const z of safe) {
         const dx = jx - z.x, dz = jz - z.z;
         if (dx * dx + dz * dz <= z.r * z.r) { blocked = true; break; }
       }
       if (blocked) continue;

       const [sMin, sMax] = pick.placement.scaleRange;
       // ★ 下沉深度（米）：sinkRange 随机抽取（以中值为基准波动）；否则固定 sinkIntoGround
const sink = pick.placement.sinkRange
          ? pick.placement.sinkRange[0] +
            hash2(gxc, gyc, ctx.seed + 9609) * (pick.placement.sinkRange[1] - pick.placement.sinkRange[0])
          : pick.placement.sinkIntoGround ?? 0;
        out.push({
          propKey: pick.key,
          // ★ 输出转 chunk 本地坐标（渲染层直接挂 chunk group；过滤/坡度/贴地均用世界坐标）
          x: jx - ctx.cx * 60,
          z: jz - ctx.cz * 60,
          y: ctx.surfaceHeightAt(jx, jz) - sink,
         scale: sMin + hash2(gxc, gyc, ctx.seed + 9606) * (sMax - sMin),
         rotY: hash2(gxc, gyc, ctx.seed + 9607) * Math.PI * 2,
         variant: Math.floor(hash2(gxc, gyc, ctx.seed + 9608) * 4),
         sink,
       });
    }
  }
  // Append cosmetic props after the original plan; existing resource indices
  // and RNG remain stable. No new physics/collision/placement pipeline.
  appendScenery(ctx,allDefs.filter(d=>d.placement.scenery),out);
  return out;
}

function appendScenery(ctx:PropPlanContext,defs:MapEntityDecorBase[],out:PlannedProp[]):void{
  const candidates:{score:number;prop:PlannedProp}[]=[];
  for(let z=0;z<15;z++)for(let x=0;x<15;x++){
    if(ctx.reserved?.[z*15+x])continue;
    const tile=tileById(ctx.blockTypes[z*15+x]);
    const eligible=defs.filter(d=>d.placement.tiles?.includes(tile.key)&&d.placement.hostRole.includes(tile.genRole as PropHostRole));
    if(!eligible.length)continue;
    const gx=ctx.cx*15+x,gz=ctx.cz*15+z;
    let chance=hash2(gx,gz,ctx.seed+9811);
    let pick:MapEntityDecorBase|undefined;
    for(const d of eligible){chance-=d.placement.perCellProb;if(chance<0){pick=d;break;}}
    if(!pick)continue;
    const sx=x*4+2+(hash2(gx,gz,ctx.seed+9812)<.5?-.78:.78);
    const sz=z*4+2+(hash2(gx,gz,ctx.seed+9813)<.5?-.78:.78);
    const wx=ctx.cx*60+sx,wz=ctx.cz*60+sz;
    if(slopeOf(ctx,wx,wz)>.24)continue;
    const [lo,hi]=pick.placement.scaleRange;
    const scale=lo+(hi-lo)*hash2(gx,gz,ctx.seed+9814);
    const sink=pick.placement.sinkIntoGround??0;
    candidates.push({score:hash2(gx,gz,ctx.seed+9816),prop:{
      propKey:pick.key,x:sx,z:sz,y:ctx.surfaceHeightAt(wx,wz)-sink,sink,scale,
      rotY:pick.physics?.type==='slabFragments'?hash2(gx,gz,ctx.seed+9815)*Math.PI*2:Math.floor(hash2(gx,gz,ctx.seed+9815)*4)*Math.PI/2,
      variant:Math.floor(hash2(gx,gz,ctx.seed+9817)*(pick.variantCount??1))
    }});
  }
  candidates.sort((a,b)=>a.score-b.score);
  let count=0;
  for(const {prop} of candidates){
    if(count>=7||out.length>=PROP_BUDGET)break;
    if(out.some(p=>Math.hypot(p.x-prop.x,p.z-prop.z)<(p.propKey.startsWith('scenery_')?4.2:1.9)))continue;
    out.push(prop);count++;
  }
}

/**
 * ★ 烘焙阴影体积汇总（预渲染前调用）：按装饰物分组 → 各实例基类统一换算。
 */
export function computePropVolumes(props: PlannedProp[], cx: number, cz: number): PropShadowVolume[] {
  const out: PropShadowVolume[] = [];
  const byDef = groupPropsByKey(props);
  for (const [key, list] of byDef) {
    const def = mapDecorByKey(key);
    if (!def) continue;
    out.push(...def.toShadowVolumes(list, cx, cz));
  }
  return out;
}

/** 按装饰物 key 分组（规划/渲染/物理共用） */
export function groupPropsByKey(props: PlannedProp[]): Map<string, PlannedProp[]> {
  const byDef = new Map<string, PlannedProp[]>();
  for (const p of props) {
    const arr = byDef.get(p.propKey);
    if (arr) arr.push(p);
    else byDef.set(p.propKey, [p]);
  }
  return byDef;
}

// ============================================================
// 渲染适配层（基类实例经渲染器注册表出网格；three 只允许出现在本层）
// ============================================================

export interface PropRenderContext {
  /** 本 chunk 世界坐标（渲染器算世界位置/注册运行时索引用） */
  cx: number;
  cz: number;
  /** ★ 本 chunk 的世界原点（cx*CHUNK_SIZE / cz*CHUNK_SIZE）：合批后的全局 mesh
   *  挂在场景原点，实例必须写世界坐标（p.x 是 chunk 内 0~60 的本地坐标） */
  originX: number;
  originZ: number;
  /** ★ 实例 → 装饰计划序号（planChunkProps 输出下标；与 ChunkManager propRegistry.index 对齐） */
  planIdx?: number[];
  /** ★ 该计划序号的已掉块数（晶体真实掉块用；缺省 0 = 完整） */
  removedOf?: (planIndex: number, variant?:number) => number;
  plantLight?: (x:number,y:number,z:number)=>readonly[number,number];
}

export interface PropRenderer {
  /** 构建实例组；无内容时返回 null（调用方跳过） */
  build(def: MapEntityDecorBase, instances: PlannedProp[], ctx?: PropRenderContext): THREE.Object3D | null;
  /** 共享资源回收（geometry/material 的 module 级缓存） */
  dispose?(): void;
}

const RENDERERS = new Map<string, PropRenderer>();

/** ★ 扩展点：注册某渲染方式（'instanced' 等）的实现 */
export function registerPropRenderer(type: string, renderer: PropRenderer): void {
  RENDERERS.set(type, renderer);
}

/**
 * ★ 渲染入口（ChunkManager.finishStandardChunk 调用）：
 * 按实例分组 → 交给对应渲染器 → 挂进 chunk group。
 */
export function buildPropLayer(instances: PlannedProp[], ctx?: PropRenderContext): THREE.Object3D | null {
  if (instances.length === 0) return null;
  const group = new THREE.Group();
  // ★ ctx.planIdx 与传入的 instances 数组同位对齐 → 每个子列表要重新对齐一次
  const indexOfInst = ctx?.planIdx ? new Map<PlannedProp, number>() : null;
  if (indexOfInst) for (let i = 0; i < instances.length; i++) indexOfInst.set(instances[i], i);
  for (const [key, list] of groupPropsByKey(instances)) {
    const def = mapDecorByKey(key);
    if (!def) continue;
    const renderer = RENDERERS.get(def.render);
    if (renderer) {
      const subCtx = indexOfInst
        ? { ...ctx!, planIdx: list.map((p) => ctx!.planIdx![indexOfInst.get(p)!]) }
        : ctx;
      const obj = renderer.build(def, list, subCtx);
      if (obj) group.add(obj);
    }
  }
  return group.children.length > 0 ? group : null;
}

// ============================================================
// 内置 'instanced' 渲染器（占位实现：程序化岩石）
// ============================================================
// 共享几何/材质（module 级缓存，chunk 销毁只丢实例矩阵）；
// 阴影不在此画——装饰物影子已在烘焙时印进光照图（勿重复压暗）。

const SHARED_GEO = new Map<string, THREE.BufferGeometry>();
const SHARED_MAT = new Map<string, THREE.MeshStandardMaterial>();

/** 确定性顶点噪声位移（同参数恒同几何——跨 chunk 共享才安全） */
function rockVertexNoise(i: number): number {
  let h = (Math.imul(i, 374761393) + 1274126177) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** ★ 晶簇每变体确定性 RNG 流（mulberry32；变体种子不同 → 簇形/朝向各异，
 *   同变体同种子 → chunk 重建几何完全一致，可缓存共享） */
function crystalRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 多边形棱环（cornerR[k] = 逐角半径；spin 绕 +Y 旋）→ [x,y,z]×sides */
function ringPoints(sides: number, y: number, cornerR: number[], spin: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2 + spin;
    out.push(Math.cos(a) * cornerR[k], y, Math.sin(a) * cornerR[k]);
  }
  return out;
}

/**
 * 梯形台座几何（平截四棱台 + 顶面下沉槽）。
 * 底 = baseHalf 正方形，顶 = topHalf 正方形（侧视梯形）；顶面中间挖一块
 * 矩形下沉槽（slotDepth 深度，槽沿保留梯形顶面外沿 → 下沉后仍保持平面）。
 * 顶点/索引手工构造（无噪声，轮廓硬朗）。
 */
export function buildTrapezoidPlinth(params: Record<string, number>): THREE.BufferGeometry {
  const baseHalf = params.baseHalf ?? 1.0;
  const topHalf = params.topHalf ?? 0.62;
  const height = params.height ?? 0.55;
  const slotDepth = params.slotDepth ?? 0.16;
  const slotHalf = params.slotHalf ?? 0.28; // 下沉槽半宽（占顶面中线）

  const b0 = [-baseHalf, 0, -baseHalf];
  const b1 = [baseHalf, 0, -baseHalf];
  const b2 = [baseHalf, 0, baseHalf];
  const b3 = [-baseHalf, 0, baseHalf];
  const t0 = [-topHalf, height, -topHalf];
  const t1 = [topHalf, height, -topHalf];
  const t2 = [topHalf, height, topHalf];
  const t3 = [-topHalf, height, topHalf];
  const s0 = [-slotHalf, height, -slotHalf];
  const s1 = [slotHalf, height, -slotHalf];
  const s2 = [slotHalf, height, slotHalf];
  const s3 = [-slotHalf, height, slotHalf];
  const d0 = [-slotHalf, height - slotDepth, -slotHalf];
  const d1 = [slotHalf, height - slotDepth, -slotHalf];
  const d2 = [slotHalf, height - slotDepth, slotHalf];
  const d3 = [-slotHalf, height - slotDepth, slotHalf];

  const V: number[] = [];
  const push = (p: number[]) => V.push(p[0], p[1], p[2]);
  const I: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => I.push(a, b, c, a, c, d);

  const vi = [b0, b1, b2, b3, t0, t1, t2, t3, s0, s1, s2, s3, d0, d1, d2, d3];
  for (const p of vi) push(p);

  quad(0, 1, 2, 3);       // 底面（法线 -Y：b0→b2→b3 从下看逆时针）
  quad(4, 5, 1, 0);       // 前斜面（法线 -Z）
  quad(6, 7, 3, 2);       // 后斜面（法线 +Z）
  quad(5, 6, 2, 1);       // 右斜面（法线 +X）
  quad(7, 4, 0, 3);       // 左斜面（法线 -X）
  quad(8, 9, 5, 4);       // 顶前沿（法线 +Y，俯视可见封顶）
  quad(9, 10, 6, 5);      // 顶右沿（法线 +Y）
  quad(10, 11, 7, 6);     // 顶后沿（法线 +Y）
  quad(11, 8, 4, 7);      // 顶左沿（法线 +Y）
  quad(13, 12, 15, 14);   // 槽底（法线 +Y）
  quad(12, 13, 9, 8);      // 槽前壁（法线 +Z 朝槽内：d0,d1,s1,s0）
  quad(13, 14, 10, 9);     // 槽右壁（法线 -X 朝槽内：d1,d2,s2,s1）
  quad(14, 15, 11, 10);    // 槽后壁（法线 -Z 朝槽内：d2,d3,s3,s2）
  quad(15, 12, 8, 11);     // 槽左壁（法线 +X 朝槽内：d3,d0,s0,s3）

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(V, 3));
  geo.setIndex(I);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 能量耗尽原石晶体簇几何（向上水晶柱群 + 低矮底座盘）。
 * 簇内高矮混排：中央高塔（~3.6m）+ 环状中柱（2~3m）+ 矮柱（0.5~1.5m）
 * + 地面碎晶（~0.2m）——"很多向上的柱体，有的很高，有的很矮"。
 * 每柱 = 六棱锥（六槽底环 → 单尖顶，晶面色/棱半径带指针噪声 → 天然晶体歪尖）；
 * 底座 = 六边低矮扁盘（顶面扇 + 侧壁）接地，柱从盘顶生长。
 * 非索引三角形（每面独立顶点 → computeVertexNormals 逐面平整 + flatShading 硬棱）。
 */
/**
 * ★ 能量耗尽原石晶体簇（多变体程序化生成，2026-09-06 用户要求重做：
 *   "都是竖直向上、形状相同"→ 要更复杂的几何 + 朝向变化）。
 * 方案（综合业内程序化晶簇做法——hexagonal prism + tapered shaft +
 * off-axis 尖端、imaginu 式"中心主晶 + 环状外张倾斜晶"）：
 *   · 4 个变体（variant 0~3）各自确定性地生成不同簇形；
 *   · 每簇 = 主峰 + 环状中晶 + 细针 + 地面碎屑；截面 5/6/8 边混排；
 *   · 每根晶柱：底座环 → (可选)腰肩环 → 顶肩环 → 尖端，两段收尖；
 *     尖端沿晶柱朝向方向偏斜（off-axis termination）+ 抬升（歪尖手感）；
 *   · 朝向变化：每根晶柱绕 Y 随机 spin + 沿自身方位朝外倾斜（splay）——
 *     中晶/细针明显外张、主峰轻微；底座环埋进底盘 + 底端封盖（密封倾斜
 *     柱的底口，且环先旋 spin 再倾斜再平移，棱边全程直线）。
 * 非索引三角形（每面独立顶点 → computeVertexNormals 逐面平整 + flatShading 硬棱）。
 */
export function buildCrystalCluster(params: Record<string, number>, variant: number): THREE.BufferGeometry {
  const parts = buildCrystalClusterParts(params, variant);
  return crystalSurfaceGeometry(parts.map(crystalSolid))!;
}

/**
 * ★ 晶体簇分块构建（2026-11-28 用户："碎块要从晶体上真实掉下来"）：
 * 返回各块的非索引三角形坐标 —— parts[0] = 底座（永不脱落），
 * 其余依次为主峰 / 环晶 / 细针 / 地面碎屑（每根晶柱一块）。
 * ★ 几何与原合并版**逐顶点一致**（同一 rng 序列，只是把顶点按块收集），
 *   拆块只为让"掉一块"能真的从母体上消失。
 */
function buildCrystalClusterParts(params: Record<string, number>, variant: number): number[][] {
  const noise = params.noise ?? 0.12;
  const rng = crystalRng(variant * 97 + 0x9e3779b9);
  const BR = 1.15;              // 底座半径
  const BRH = 0.12;             // 底座高（晶柱底基准面，坐盘顶）
  const BRING = 6;              // 底座边数
  const parts: number[][] = [];
  let V: number[] = [];
  const emit = (a: number, b: number, c: number) => V.push(a, b, c);
  const beginPart = () => { V = []; };
  const endPart = () => { if (V.length > 0) parts.push(V); V = []; };

  // ---- 变换工具：spin(y) → lean(朝 out 方向倾斜) → 平移 (px, BRH, pz) ----
  const _v = new THREE.Vector3();
  const _up = new THREE.Vector3(0, 1, 0);
  const _out = new THREE.Vector3();
  const _axis = new THREE.Vector3();
  const _off = new THREE.Vector3();
  const _rot = new THREE.Quaternion();
  const _qy = new THREE.Quaternion();
  const _ql = new THREE.Quaternion();
  const tr = (x: number, y: number, z: number): void => {
    _v.set(x, y, z).applyQuaternion(_rot).add(_off);
    emit(_v.x, _v.y, _v.z);
  };

  /**
   * 建一根晶柱（局部坐标构建后整体旋/倾/移）。
   * @param crad 逐角半径（棱边噪声；同 k 各环同值 → 棱直）
   * @param h 肩高；topFrac 肩环半径比例；waist 腰高份数（null=无腰）
   * @param apexOff 尖端偏斜量（×r，向 tiltDir 方向）；apexFrac 尖端高出肩的比例
   */
  const column = (
    sides: number, px: number, pz: number,
    tiltDir: number, lean: number, spin: number,
    crad: number[], h: number, topFrac: number,
    waist: number | null, apexOff: number, apexFrac: number,
  ): void => {
    _qy.setFromAxisAngle(_up, spin);
    _out.set(Math.cos(tiltDir), 0, Math.sin(tiltDir));
    _axis.crossVectors(_up, _out).normalize();
    _ql.setFromAxisAngle(_axis, lean);          // 向 +out 倾斜
    _rot.multiplyQuaternions(_ql, _qy);
    _off.set(px, BRH, pz);

    const rnf = (f: number) => crad.map((r) => r * f);
    const R0 = ringPoints(sides, 0, crad, 0);                       // 底座环
    const R2 = ringPoints(sides, h, rnf(topFrac), 0);               // 顶肩环
    // 腰肩环（topFrac 与 1 之间偏收腰 → 两段收尖）
    const R1 = waist ? ringPoints(sides, h * waist, rnf(topFrac + (1 - topFrac) * 0.45), 0) : null;
    const yA = h * (1 + apexFrac);
    const ax = Math.cos(tiltDir) * apexOff, az = Math.sin(tiltDir) * apexOff;

    // 底端封盖（中心尖略微下沉；密封倾斜柱底口）
    const yF = -0.03;
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides;
      tr(0, yF, 0);
      // 底盖向外（-Y）；保持顶点位置不变，分裂后闭合碎片绕向一致。
      tr(R0[k * 3], R0[k * 3 + 1], R0[k * 3 + 2]);
      tr(R0[k1 * 3], R0[k1 * 3 + 1], R0[k1 * 3 + 2]);
    }
    // 侧壁（下环→上环 的四边形；绕向沿用台座已验证朝外序）
    const lateral = (A: number[], B: number[]): void => {
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides;
        tr(A[k * 3], A[k * 3 + 1], A[k * 3 + 2]);
        tr(B[k * 3], B[k * 3 + 1], B[k * 3 + 2]);
        tr(B[k1 * 3], B[k1 * 3 + 1], B[k1 * 3 + 2]);
        tr(A[k * 3], A[k * 3 + 1], A[k * 3 + 2]);
        tr(B[k1 * 3], B[k1 * 3 + 1], B[k1 * 3 + 2]);
        tr(A[k1 * 3], A[k1 * 3 + 1], A[k1 * 3 + 2]);
      }
    };
    if (R1) { lateral(R0, R1); lateral(R1, R2); } else { lateral(R0, R2); }
    // 尖端（R2[k1] R2[k] A → 朝外；沿用原晶柱已验证序）
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides;
      tr(R2[k1 * 3], R2[k1 * 3 + 1], R2[k1 * 3 + 2]);
      tr(R2[k * 3], R2[k * 3 + 1], R2[k * 3 + 2]);
      tr(ax, yA, az);
    }
  };

  // ---- 底座（6 边扁盘：顶面扇 + 侧壁；角半径微抖保持变体差异） ----
  beginPart();
  const topR: number[] = [];
  const botR: number[] = [];
  for (let k = 0; k < BRING; k++) {
    const a = (k / BRING) * Math.PI * 2;
    const rr = BR * (1 + (rng() - 0.5) * noise);
    topR.push(Math.cos(a) * rr, BRH, Math.sin(a) * rr);
    botR.push(Math.cos(a) * rr * 0.98, -0.03, Math.sin(a) * rr * 0.98);
  }
  for (let k = 0; k < BRING; k++) {
    const k1 = (k + 1) % BRING;
    emit(0, BRH, 0);
    emit(topR[k1 * 3], topR[k1 * 3 + 1], topR[k1 * 3 + 2]);
    emit(topR[k * 3], topR[k * 3 + 1], topR[k * 3 + 2]);
    emit(botR[k * 3], botR[k * 3 + 1], botR[k * 3 + 2]);
    emit(topR[k * 3], topR[k * 3 + 1], topR[k * 3 + 2]);
    emit(topR[k1 * 3], topR[k1 * 3 + 1], topR[k1 * 3 + 2]);
    emit(botR[k * 3], botR[k * 3 + 1], botR[k * 3 + 2]);
    emit(topR[k1 * 3], topR[k1 * 3 + 1], topR[k1 * 3 + 2]);
    emit(botR[k1 * 3], botR[k1 * 3 + 1], botR[k1 * 3 + 2]);
  }
  endPart();

  // ---- 晶簇体（主峰 + 环晶 + 细针 + 碎屑；全部确定性随机） ----
  const jit = (r: number, _k: number) => r * (1 + (rng() - 0.5) * noise * 1.6);

  // 主峰（1~2 根：中央高塔 + 偶发第二峰）
  const nBig = 1 + (rng() < 0.45 ? 1 : 0);
  for (let i = 0; i < nBig; i++) {
    const big = i === 0;
    const sides = big ? 6 : (rng() < 0.5 ? 6 : 8);
    const r = BR * (0.16 + rng() * 0.035) * (big ? 1 : 0.8);
    const h = (big ? 3.1 : 2.2) + rng() * 0.7;
    const crad: number[] = [];
    for (let k = 0; k < sides; k++) crad.push(jit(r, k));
    beginPart();
    column(
      sides,
      big ? (rng() - 0.5) * 0.16 : (rng() - 0.5) * 0.6,
      big ? (rng() - 0.5) * 0.16 : (rng() - 0.5) * 0.6,
      rng() * Math.PI * 2,           // 微倾方位
      big ? 0.05 + rng() * 0.09 : 0.10 + rng() * 0.14,   // 主峰近直立、第二峰微倾
      rng() * Math.PI * 2,
      crad, h, 0.18 + rng() * 0.12,
      0.5 + rng() * 0.3, r * (0.15 + rng() * 0.5), 0.12 + rng() * 0.12,
    );
    endPart();
  }

  // 环状中晶（4~7 根；沿方位外张倾斜——"朝向有变化"主来源）
  const nRing = 4 + Math.floor(rng() * 4);
  for (let i = 0; i < nRing; i++) {
    const a = (i / nRing) * Math.PI * 2 + rng() * 0.5;
    const rad = 0.45 + rng() * 0.5;                       // 离中心距离
    const r = 0.09 + rng() * 0.06;
    const sides = rng() < 0.5 ? 6 : (rng() < 0.5 ? 5 : 8);
    const h = 0.9 + rng() * 1.5;
    const crad: number[] = [];
    for (let k = 0; k < sides; k++) crad.push(jit(r, k));
    beginPart();
    column(
      sides, Math.cos(a) * rad, Math.sin(a) * rad,
      a + (rng() - 0.5) * 0.5,       // 朝外倾斜方位（≈自身方位）
      0.12 + rng() * 0.28,           // 外张 7°~23°
      rng() * Math.PI * 2,
      crad, h, 0.2 + rng() * 0.2,
      rng() < 0.25 ? null : 0.5 + rng() * 0.35,
      r * (0.1 + rng() * 0.5), 0.1 + rng() * 0.14,
    );
    endPart();
  }

  // 细长针晶（3~6 根；大倾角斜插）
  const nNeedle = 3 + Math.floor(rng() * 4);
  for (let i = 0; i < nNeedle; i++) {
    const a = rng() * Math.PI * 2;
    const rad = 0.5 + rng() * 0.45;
    const r = 0.04 + rng() * 0.035;
    const sides = rng() < 0.5 ? 5 : 6;
    const h = 1.2 + rng() * 1.1;
    const crad: number[] = [];
    for (let k = 0; k < sides; k++) crad.push(jit(r, k));
    beginPart();
    column(
      sides, Math.cos(a) * rad, Math.sin(a) * rad,
      a + (rng() - 0.5) * 0.4,
      0.35 + rng() * 0.4,            // 20°~43° 大倾角
      rng() * Math.PI * 2,
      crad, h, 0.15 + rng() * 0.15,
      null, r * (0.05 + rng() * 0.35), 0.08 + rng() * 0.1,
    );
    endPart();
  }

  // 地面碎屑（4~6 片矮小歪晶）
  const nChip = 4 + Math.floor(rng() * 3);
  for (let i = 0; i < nChip; i++) {
    const a = rng() * Math.PI * 2;
    const rad = rng() * 0.95;
    const r = 0.05 + rng() * 0.05;
    const sides = 5 + (rng() < 0.5 ? 0 : 1);
    const h = 0.15 + rng() * 0.25;
    const crad: number[] = [];
    for (let k = 0; k < sides; k++) crad.push(jit(r, k));
    beginPart();
    column(
      sides, Math.cos(a) * rad, Math.sin(a) * rad,
      a + (rng() - 0.5) * 0.6,
      0.05 + rng() * 0.18,
      rng() * Math.PI * 2,
      crad, h, 0.45 + rng() * 0.3,
      null, r * (0.05 + rng() * 0.3), 0.08 + rng() * 0.1,
    );
    endPart();
  }

  return parts;
}

// ---- ★ 晶体分块缓存（真实掉块的母体/碎片几何；按 variant+noise 共享，模式退出前常驻） ----
interface CrystalPartsInfo {
  base: CrystalSolid;
  columns: CrystalColumn[];
  order: {column:number;step:number}[];
}
const CRYSTAL_PARTS_CACHE = new Map<string, CrystalPartsInfo>();
const CRYSTAL_SURVIVOR_GEO = new Map<string, THREE.BufferGeometry | null>();
const CRYSTAL_PIECE_CACHE = new Map<string,{geo:THREE.BufferGeometry;center:[number,number,number]}|null>();

function crystalPartsInfo(variant:number,params:Record<string,number>):CrystalPartsInfo{
  const key='v'+variant+'|n'+(params.noise??.12);
  const hit=CRYSTAL_PARTS_CACHE.get(key);if(hit)return hit;
  const raw=buildCrystalClusterParts(params,variant);
  const columns=raw.slice(1).map((part,i)=>fractureColumn(part,variant,i));
  const ranked=columns.map((c,i)=>({c,i})).sort((a,b)=>b.c.maxY-a.c.maxY);
  // Keep the highest central silhouette during the first rounds. Successive chips
  // jump between different crystalline facets instead of shrinking the whole mass.
  const primary=ranked.filter((x,i)=>i===0||x.c.maxY>2.8).map(x=>x.i);
  const outer=ranked.filter(x=>!primary.includes(x.i)).sort((a,b)=>{
    const ha=a.c.maxY-a.c.minY,hb=b.c.maxY-b.c.minY;
    return (hb>.6?1:0)-(ha>.6?1:0)||a.i-b.i;
  }).map(x=>x.i);
  const order:{column:number;step:number}[]=[];
  const push=(ids:number[],step:number)=>{for(const column of ids)if(step<columns[column].pieces.length)order.push({column,step});};
  push(outer,0);push(outer,1);push(primary,0);push(outer,2);push(primary,1);push(outer,3);push(primary,2);push(primary,3);
  const info={base:crystalSolid(raw[0]),columns,order};
  CRYSTAL_PARTS_CACHE.set(key,info);return info;
}

/** A hit collects 3~6 units. Convert progress to real visible fragments proportional
 * to this crystal's own yield, so every hit (including the last) has an actual loss. */
export function crystalRemovedCount(variant:number,collected:number,budget:number,params:Record<string,number>):number{
  if(collected<=0||budget<=0)return 0;
  const n=crystalPartsInfo(variant,params).order.length;
  return Math.min(n,Math.max(1,Math.floor(collected*n/budget)));
}
function crystalStage(info:CrystalPartsInfo,removed:number):number[]{
  const stages=info.columns.map(()=>0);
  for(let i=0;i<Math.min(Math.max(0,Math.floor(removed)),info.order.length);i++){
    const order=info.order[i];stages[order.column]=order.step+1;
  }
  return stages;
}

export function crystalGeometryFor(variant:number,removedCount:number,params:Record<string,number>):THREE.BufferGeometry|null{
  const info=crystalPartsInfo(variant,params);
  const r=Math.max(0,Math.min(Math.floor(removedCount),info.order.length));
  const key='v'+variant+'|n'+(params.noise??.12)+'|r'+r;
  if(CRYSTAL_SURVIVOR_GEO.has(key))return CRYSTAL_SURVIVOR_GEO.get(key)!;
  const stage=crystalStage(info,r);
  const geo=crystalSurfaceGeometry([info.base,...info.columns.map((c,i)=>c.remainder[stage[i]])]);
  if(geo)geo.userData.decorShared=true;
  CRYSTAL_SURVIVOR_GEO.set(key,geo);return geo;
}

/** Only authored sharp tips still present in the remaining geometry. Fracture
 * caps are blunt; removing a peak also removes its previous fall contact tip. */
export function forEachCrystalWorldTip(p:PlannedProp,worldX:number,worldZ:number,removed:number,cb:(x:number,y:number,z:number)=>void):void{
  const def=mapDecorByKey(p.propKey);if(def?.geometry?.type!=='crystal')return;
  const vc=Math.max(1,def.variantCount??INST_VARIANT_COUNT),v=p.variant%vc;
  const info=crystalPartsInfo(v,def.geometry.params??{}),stage=crystalStage(info,removed),c=Math.cos(p.rotY),s=Math.sin(p.rotY);
  const sy=p.scale*(.85+.15*(v/vc));
  for(let i=0;i<info.columns.length;i++){
    const col=info.columns[i],a=col.remainder[stage[i]].pos,tip=col.apex;
    let exists=false;
    for(let j=0;j<a.length;j+=3)if(Math.abs(a[j]-tip.x)+Math.abs(a[j+1]-tip.y)+Math.abs(a[j+2]-tip.z)<1e-6){exists=true;break;}
    if(!exists)continue;
    const x=tip.x*p.scale,y=tip.y*sy,z=tip.z*p.scale;
    cb(worldX+c*x+s*z,p.y+y,worldZ-s*x+c*z);
  }
}

export function crystalBreakPiece(variant:number,removedCount:number,params:Record<string,number>):{geo:THREE.BufferGeometry;center:[number,number,number]}|null{
  const info=crystalPartsInfo(variant,params);
  const key='v'+variant+'|n'+(params.noise??.12)+'|b'+removedCount;
  if(CRYSTAL_PIECE_CACHE.has(key))return CRYSTAL_PIECE_CACHE.get(key)!;
  const order=info.order[removedCount-1];
  if(!order)return null;
  const solid=info.columns[order.column].pieces[order.step];
  const box=new THREE.Box3().setFromArray(solid.pos),center=box.getCenter(new THREE.Vector3()).toArray() as [number,number,number];
  const geo=crystalSurfaceGeometry([solid],center);
  const out=geo?{geo,center}:null;
  if(geo)geo.userData.decorShared=true;
  CRYSTAL_PIECE_CACHE.set(key,out);return out;
}

export function crystalMaterial(params:Record<string,number>):THREE.Material{
  return getSharedRockMat('depleted_crystal|crystal',params);
}

// ============================================================
// ★ 采集物纹理卡（'plant'，2026-09-14）：不用模型——FTX 图集贴图直接上屏
//   · 每 key 一包图集（4 帧，每帧一张植被）；每实例按 variant 抽一帧
//   · 交叉面片（两个正交竖直面）：任意朝向都有面片正对视角（薄片不"消失"）
//   · 风摆 UV 扭曲：权重 w = 1 - v（v=0 底边）→ 底边两点固定（根部不漂移），梢部摆
//   · 几何/材质/纹理按 (key, frame) 共享缓存；实例矩阵与 instanced 同口径
// ============================================================

/** 装饰 key → 纹理图集（boot 加载后注入；'plant' 渲染器消费） */
const PROP_ATLAS = new Map<string, FtxAsset>();

/** ★ 注入某装饰 key 的纹理图集（缺省 = 该 key 不生成：失败自动降级为空） */
export function setPropAtlas(key: string, asset: FtxAsset): void {
  PROP_ATLAS.set(key, asset);
}

// ============================================================
// ★★ 全局批池（2026-12-13，用户方案第①步「合批」）
// ============================================================
// 旧结构 = **每 chunk 每植被 key 一个 InstancedMesh** ⇒ draw call ≈ chunk 数 × key 数
//          （±3 环最多 49×4 ≈ 200），且每次进 chunk 都要新建 mesh + 包围球 + 实例桶。
// 新结构 = **每 key 一个全局 InstancedMesh**，chunk 只占其中一段连续槽位：
//   · 进 chunk：分配段（空闲表 O(1)）+ 增量写该段矩阵（count×16 float）
//   · 出 chunk：该段矩阵清零（零缩放 → 退化三角形，不产生片元）+ 槽位回收
//   · 封存/解封（>PARK_RADIUS）：只清矩阵 / 按留存数据重写，不分配不回收
//   ⇒ 植被绘制调用恒 = key 数（4），与加载多少 chunk 无关。
//
// ★ 视锥剔除：全局 mesh 的包围球必然覆盖整个加载环（环本来就围着玩家），
//   chunk 级剔除对它失去了意义 ⇒ frustumCulled=false；逐实例的远距剔除仍由
//   顶点着色器按 140m（uHideFar）做，与旧实现完全同一视觉口径。
// ============================================================

/** 批根节点（挂进场景；所有 key 的全局 InstancedMesh 都是它的子节点） */
const PLANT_BATCH_ROOT = new THREE.Group();
PLANT_BATCH_ROOT.name = 'plantBatch';
const PLANT_FRACTURES=new PlantFracturePool();
export function tickPlantFractures(){PLANT_FRACTURES.step();}
export function resetPlantFractures(){PLANT_FRACTURES.clear();}

/** 把批根挂进场景（ChunkManager 构造时调用；重复调用安全） */
export function attachPlantBatchRoot(scene: THREE.Scene): void {
  if (PLANT_BATCH_ROOT.parent !== scene) scene.add(PLANT_BATCH_ROOT);
}

/** 某 chunk 在某 key 批里占的一段连续槽位 */
interface PlantSeg {
  cx: number;
  cz: number;
  originX:number;originZ:number;
  batch: PlantBatch;
  /** 段首槽位（全局实例下标） */
  start: number;
  /** 段内实例数 */
  count: number;
  /** 每实例 → 装饰计划序号（decor.props 下标；与 propRegistry.index 对齐） */
  planIdx: Int32Array;
  /** 每实例 6 float：世界 x / y / z / rotY / 缩放 / 帧号
   *  （封存隐藏后按它重写矩阵；也供卸载后残余槽位核对） */
  data: Float32Array;
  /** true = 该段已被封存隐藏（矩阵已清零） */
  hidden: boolean;
}

/** 一个植物 key 的全局批 */
interface PlantBatch {
  key: string;
  geo: THREE.BufferGeometry;
  mat: THREE.ShaderMaterial;
  mesh: THREE.InstancedMesh;
  /** 当前 buffer 容量（槽数） */
  cap: number;
  /** 已用槽数（bump 指针；= mesh.count） */
  used: number;
  /** 空闲槽段（按 start 升序；回收后合并相邻段防碎片） */
  free: { start: number; count: number }[];
  /** 本批现存段 */
  segs: Set<PlantSeg>;
  /** ★ 扭曲状态改为**按 key 全局数组 + 槽位索引**（原先是每 chunk mesh 一份）：
   *  强度 / 随机方向相位 / 最近触发时间 / 最近采收时间，全部按槽位下标寻址 */
  gust: Float32Array;
  dir: Float32Array;
  last: Float32Array;
  lastDrop: Float32Array;
  /** 本帧有衰减更新的槽位（只写这些 = 不再整批上传） */
  dirty: Set<number>;
}

// Byte 0: 0 shelter, 1 exposed, 2..255 growing ice. Byte 1: combustion, 255 gone.
export function setPlantCondition(cx:number,cz:number,index:number,ice:number,burn:number){
  const segs=PLANT_CHUNK_SEGS.get(cx+'|'+cz);
  if(!segs)return;
  for(const seg of segs){
    const i=seg.planIdx.indexOf(index);
    if(i<0)continue;
    const attr=seg.batch.mesh.geometry.getAttribute('aCondition') as THREE.InstancedBufferAttribute;
    const slot=seg.start+i;
    attr.setXY(slot,ice<0?0:(1+254*ice)/255,burn>=1?1:Math.min(254/255,burn));
    attr.needsUpdate=true;
    return;
  }
}
// Snapshot the actual visible atlas frame/matrix before the gameplay removal.
// The temporary texture fragments don't participate in harvest/physics/save.
export function startPlantFracture(cx:number,cz:number,index:number,origin?:{x:number;z:number},force=1):boolean{
  const segs=PLANT_CHUNK_SEGS.get(cx+'|'+cz);if(!segs)return false;
  for(const seg of segs){
    const i=seg.planIdx.indexOf(index);
    if(i<0||seg.hidden)continue;
    const {batch:b,data}=seg,off=i*6,slot=seg.start+i;
    const x=data[off],z=data[off+2],seed=Math.floor(hash2(x,z,811)*1000000);
    const direction=origin?Math.atan2(z-origin.z,x-origin.x):hash2(x,z,427)*Math.PI*2;
    const condition=b.mesh.geometry.getAttribute('aCondition');
    const light=b.mesh.geometry.getAttribute('aPlantLight');
    return PLANT_FRACTURES.spawn({key:b.key,id:cx+'|'+cz+'|'+index,x,y:data[off+1],z,rotation:data[off+3],scale:data[off+4],
      frame:data[off+5],light:[light.getX(slot),light.getY(slot)],ice:Math.max(0,(condition.getX(slot)*255-1)/254),groundSink:mapDecorByKey(b.key)?.geometry?.params.groundSink??.15,direction,force,seed},b.mat,PLANT_BATCH_ROOT);
  }
  return false;
}
export function plantHeight(def:MapEntityDecorBase,p:PlannedProp){
  return p.scale*(def.geometry?.params.size??1)*(.8+.4*hash2(p.x*13.7,p.z*7.3,4242));
}

const PLANT_BATCHES = new Map<string, PlantBatch>();
/** chunkKey"{cx}|{cz}" → 该 chunk 在本批池里登记的全部段（一 key 一段） */
const PLANT_CHUNK_SEGS = new Map<string, Set<PlantSeg>>();
/** Refresh shade when a roof changes, without rebuilding the vegetation. */
export function refreshPlantChunkLighting(cx:number,cz:number,sample:(x:number,y:number,z:number)=>readonly[number,number]):void {
  const segs=PLANT_CHUNK_SEGS.get(cx+'|'+cz);if(!segs)return;
  for(const seg of segs){
    const attr=seg.batch.mesh.geometry.getAttribute('aPlantLight') as THREE.InstancedBufferAttribute;
    const ox=seg.originX,oz=seg.originZ;
    for(let i=0;i<seg.count;i++){
      const o=i*6,d=seg.data;
      attr.setXY(seg.start+i,...sample(d[o]-ox,d[o+1]+d[o+4]*.55,d[o+2]-oz));
    }
    attr.addUpdateRange(seg.start*2,seg.count*2);attr.needsUpdate=true;
  }
}
const EMPTY_F32 = new Float32Array(0);

/** 取/建某 key 的批（几何/材质仍是全局共享的那一份） */
function plantBatchOf(key: string, geo: THREE.BufferGeometry, mat: THREE.ShaderMaterial): PlantBatch {
  const cached = PLANT_BATCHES.get(key);
  if (cached) return cached;
  const b: PlantBatch = {
    key, geo, mat,
    mesh: null as unknown as THREE.InstancedMesh,
    cap: 0, used: 0, free: [], segs: new Set(),
    gust: EMPTY_F32, dir: EMPTY_F32, last: EMPTY_F32, lastDrop: EMPTY_F32,
    dirty: new Set(),
  };
  ensureBatchCapacity(b, 64);
  PLANT_BATCHES.set(key, b);
  return b;
}

/** 扩批：新建更大的 InstancedMesh 并整段拷贝旧数据（槽位下标不变 → 段无需重写） */
function ensureBatchCapacity(b: PlantBatch, need: number): void {
  if (b.mesh && b.cap >= need) return;
  let cap = b.cap > 0 ? b.cap : 64;
  while (cap < need) cap *= 2;
  // The card template is shared across species. Per-instance data belongs to
  // the batch, so growth replaces its small geometry and copies occupied slots.
  const geometry=b.geo.clone();
  const condition=new THREE.InstancedBufferAttribute(new Uint8Array(cap*2),2,true);
  condition.setUsage(THREE.DynamicDrawUsage);
  if(b.mesh)condition.array.set(b.mesh.geometry.getAttribute('aCondition').array);
  geometry.setAttribute('aCondition',condition);
  const light=new THREE.InstancedBufferAttribute(new Uint8Array(cap*2).fill(255),2,true);
  if(b.mesh)light.array.set(b.mesh.geometry.getAttribute('aPlantLight').array);
  geometry.setAttribute('aPlantLight',light);
  const mesh = new THREE.InstancedMesh(geometry, b.mat, cap);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const col = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
  col.setUsage(THREE.DynamicDrawUsage);
  // ★ 直接挂实例色属性（等价于先 setColorAt 再复用）：
  //   three 依据 `object.instanceColor !== null` 生成 USE_INSTANCING_COLOR
  mesh.instanceColor = col;
  if (b.mesh) {
    mesh.instanceMatrix.array.set(b.mesh.instanceMatrix.array as Float32Array);
    const old = b.mesh.instanceColor;
    if (old) mesh.instanceColor.array.set(old.array as Float32Array);
    PLANT_BATCH_ROOT.remove(b.mesh);
    b.mesh.geometry.dispose();
    b.mesh.dispose();
  }
  mesh.count = b.used;
  mesh.name = `plantBatch:${b.key}`;
  // ★ 全局 mesh 恒与视锥相交（环围着玩家）→ 关掉粗剔除，逐实例剔除交给顶点着色器
  mesh.frustumCulled = false;
  mesh.onBeforeRender = () => { PLANT_TIME.value = simNow(); };
  PLANT_BATCH_ROOT.add(mesh);
  b.mesh = mesh;
  b.cap = cap;
  const grow = (a: Float32Array): Float32Array => { const n = new Float32Array(cap); n.set(a); return n; };
  b.gust = grow(b.gust);
  b.dir = grow(b.dir);
  b.last = grow(b.last);
  b.lastDrop = grow(b.lastDrop);
}

/** 分配 n 个槽（优先复用空闲段，否则在末尾 bump） */
function allocSlots(b: PlantBatch, n: number): number {
  for (let i = 0; i < b.free.length; i++) {
    const f = b.free[i];
    if (f.count < n) continue;
    const start = f.start;
    f.start += n;
    f.count -= n;
    if (f.count === 0) b.free.splice(i, 1);
    return start;
  }
  const start = b.used;
  b.used += n;
  ensureBatchCapacity(b, b.used);
  b.mesh.count = b.used;
  return start;
}

/** 回收槽段（顶端回收会缩小 mesh.count；中段进空闲表并合并相邻段） */
function freeSlots(b: PlantBatch, start: number, count: number): void {
  if (count <= 0) return;
  if (start + count === b.used) {
    b.used = start;
    for (;;) {
      const i = b.free.findIndex((f) => f.start + f.count === b.used);
      if (i < 0) break;
      b.used = b.free[i].start;
      b.free.splice(i, 1);
    }
    b.mesh.count = b.used;
    return;
  }
  let i = 0;
  while (i < b.free.length && b.free[i].start < start) i++;
  b.free.splice(i, 0, { start, count });
  if (i + 1 < b.free.length && start + count === b.free[i + 1].start) {
    b.free[i].count += b.free[i + 1].count;
    b.free.splice(i + 1, 1);
  }
  if (i > 0 && b.free[i - 1].start + b.free[i - 1].count === start) {
    b.free[i - 1].count += b.free[i].count;
    b.free.splice(i, 1);
  }
}

/** 单位实例矩阵第 o 个浮点起：T(wx,wy,wz) · R_y(rotY) · S(sc) 的列主序 16 分量 */
function writeInstanceMatrix(arr: Float32Array, o: number, wx: number, wy: number, wz: number, rotY: number, sc: number): void {
  const c = Math.cos(rotY) * sc;
  const s = Math.sin(rotY) * sc;
  arr[o] = c; arr[o + 1] = 0; arr[o + 2] = -s; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = sc; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = s; arr[o + 9] = 0; arr[o + 10] = c; arr[o + 11] = 0;
  arr[o + 12] = wx; arr[o + 13] = wy; arr[o + 14] = wz; arr[o + 15] = 1;
}

/** 置死矩阵（chunk 卸载/封存）：缩放 0 → 所有顶点退化到一个点（不产生片元）。
 *  ★ 不能整块写 0：零矩阵第三列 w=0，`instanceMatrix * vec4(p,1)` 得 w=0 →
 *  除以 w 得 NaN 裁剪坐标（驱动行为未定义）；这里保留 w=1 并把点沉到地下百米。 */
function writeDeadMatrix(arr: Float32Array, o: number): void {
  for (let k = 0; k < 16; k++) arr[o + k] = 0;
  arr[o + 13] = -1e5;
  arr[o + 15] = 1;
}

/** 按留存实例数据重写整段矩阵（封存隐藏 = hide:true 写置死矩阵） */
function rewriteSeg(b: PlantBatch, seg: PlantSeg, hide: boolean): void {
  const arr = b.mesh.instanceMatrix.array as Float32Array;
  const d = seg.data;
  for (let i = 0; i < seg.count; i++) {
    const o = (seg.start + i) * 16;
    if (hide) writeDeadMatrix(arr, o);
    else writeInstanceMatrix(arr, o, d[i * 6], d[i * 6 + 1], d[i * 6 + 2], d[i * 6 + 3], d[i * 6 + 4]);
  }
  b.mesh.instanceMatrix.needsUpdate = true;
}

/** 释放一段（chunk 卸载/重贴拆层）：清零槽位 → 回收 → 清扭曲状态（幂等） */
function releasePlantSeg(seg: PlantSeg): void {
  const b = seg.batch;
  if (!b.segs.delete(seg)) return;
  const ck = `${seg.cx}|${seg.cz}`;
  const set = PLANT_CHUNK_SEGS.get(ck);
  if (set) {
    set.delete(seg);
    if (set.size === 0) PLANT_CHUNK_SEGS.delete(ck);
  }
  for (let i = 0; i < seg.count; i++) {
    const s = seg.start + i;
    b.gust[s] = 0; b.dir[s] = 0; b.last[s] = -Infinity; b.lastDrop[s] = -Infinity;
    b.dirty.delete(s);
  }
  const arr = b.mesh.instanceMatrix.array as Float32Array;
  for (let i = 0; i < seg.count; i++) writeDeadMatrix(arr, (seg.start + i) * 16);
  b.mesh.instanceMatrix.needsUpdate = true;
  freeSlots(b, seg.start, seg.count);
}

/** ★ chunk 封存/解封：隐藏 = 段内矩阵清零（不绘制），解封 = 按留存数据重写（瞬时恢复） */
export function setPlantChunkVisible(cx: number, cz: number, visible: boolean): void {
  const set = PLANT_CHUNK_SEGS.get(`${cx}|${cz}`);
  if (!set) return;
  for (const seg of set) {
    if (seg.hidden === !visible) continue;
    seg.hidden = !visible;
    rewriteSeg(seg.batch, seg, !visible);
  }
}

// ============================================================
// ★ 子弹扫掠 · 顶部扭曲状态（2026-09-14）
//   每株一个状态位（强度 0~1 + 随机方向相位），存进 instanceColor.g/b；
//   CPU 触发（赋满 + 随机相位）→ 逐帧指数衰减 → 顶点着色器读 g/b 混入摆动。
//   触发源 = ChunkManager.propRegistry（与 E 键采集同一个 LOD1 物品索引），
//   由 WorldMode 扫描每个角色子弹附近命中采集物后调用 plantGustAt()。
//   ★ 合批后状态寄存在**批的全局数组**里，用「段首 + 段内下标」= 槽位寻址。
// ============================================================

/** ★ 注销某 chunk 的全部植物登记（teardown / 重贴前调用；只摘索引不回收段——
 *  段的回收由拆层时 disposeVisual 的 decorDispose 钩子做，二者互不干扰） */
export function unregisterPlantGustChunk(cx: number, cz: number): void {
  PLANT_CHUNK_SEGS.delete(`${cx}|${cz}`);
}

/**
 * ★ 角色子弹命中采集物触发：按 propRegistry 的 (cx, cz, planIndex) 找株、赋满扭曲。
 * @returns **true = 本次真的摇动了**（冷却通过）；false = 未注册 / 该株冷却中。
 *   返回值只给「击草音效」用——WorldMode 靠它判断要不要发声，避免每帧狂响。
 */
export function plantGustAt(cx: number, cz: number, planIndex: number, now = simNowMs()): boolean {
  const set = PLANT_CHUNK_SEGS.get(`${cx}|${cz}`);
  if (!set) return false;
  for (const seg of set) {
    // planIdx 与 propRegistry 同序（build 时按同批 visibleProps 生成）→ 下标一一对应
    const i = seg.planIdx.indexOf(planIndex);
    if (i < 0) continue;
    const slot = seg.start + i;
    const b = seg.batch;
    if (now - b.last[slot] < PROP_GUST_RETRIGGER_COOLDOWN * 1000) return false;
    b.gust[slot] = 1;
    // ★ 随机方向：按槽位/计划序号 hash（确定性 → 组里各株方向各异、同株重掷也乱）
    b.dir[slot] = hash2(slot * 7, planIndex * 13, 4242 + Math.floor(now / 1000) * 31) % 1;
    b.last[slot] = now;
    b.dirty.add(slot);
    return true; // 一株只属于一个段
  }
  return false;
}

/** ★ 采收冷却门（E 键 / 子弹共享，2026-09-14）：同株两次掉落至少间隔 cooldownMs。
 *  返回 true = 本次采收成立（调用方掉落入包 + 采集次数 +1）；false = 冷却中/未注册。 */
export function plantDropTryClaim(cx: number, cz: number, planIndex: number, cooldownMs: number, now = simNowMs()): boolean {
  const set = PLANT_CHUNK_SEGS.get(`${cx}|${cz}`);
  if (!set) return false;
  for (const seg of set) {
    const i = seg.planIdx.indexOf(planIndex);
    if (i < 0) continue;
    const slot = seg.start + i;
    const b = seg.batch;
    if (now - b.lastDrop[slot] < cooldownMs) return false; // ★ 株冷却：同一株短时间内不重复给
    b.lastDrop[slot] = now;
    return true;
  }
  return false;
}

/** ★ 逐帧衰减（WorldMode explore 阶段调用）；强度过小归零 */
export function tickPlantGust(dt: number): void {
  let any = false;
  for (const b of PLANT_BATCHES.values()) if (b.dirty.size > 0) { any = true; break; }
  if (!any) return;
  const k = Math.exp(-Math.LN2 * dt / PROP_GUST_HALF_LIFE);
  for (const b of PLANT_BATCHES.values()) {
    if (b.dirty.size === 0) continue;
    const col = b.mesh.instanceColor;
    if (!col) continue;
    const arr = col.array as Float32Array;
    // ★ 只写有扭曲的槽位（旧实现每帧扫全 mesh 的所有实例）
    for (const slot of b.dirty) {
      const g = b.gust[slot] * k;
      b.gust[slot] = g < 0.001 ? 0 : g; // ★ 归零 → 恢复常规 VAT
      arr[slot * 3 + 1] = b.gust[slot];
      arr[slot * 3 + 2] = b.dir[slot];
      if (b.gust[slot] === 0) b.dirty.delete(slot);
    }
    col.needsUpdate = true;
  }
}

/** 清空全部批（模式退出 / 渲染器 dispose）：摘 mesh + 释放实例缓冲 */
function clearPlantBatches(): void {
  resetPlantFractures();
  for (const b of PLANT_BATCHES.values()) {
    PLANT_BATCH_ROOT.remove(b.mesh);
    b.mesh.geometry.dispose();
    b.mesh.dispose();
    b.dirty.clear();
  }
  PLANT_BATCHES.clear();
  PLANT_CHUNK_SEGS.clear();
}

/** ★ 模式退出/setPropAtlas 重建时全量清空（防脏条目残留引用） */
export function resetPlantGust(): void {
  clearPlantBatches();
}

/** 图集帧 → 合成画布纹理（CPU 合成，与图标管线同款数学；按 key|frame 缓存） */
type PlantTextureSet={tex:THREE.DataArrayTexture;residual:THREE.DataArrayTexture;frames:number};
const SHARED_PLANT_TEX = new Map<string, PlantTextureSet>();
/** 图集 4 帧 → 纹理数组（sampler2DArray；每帧独立图层与 mipmap）。返回 [纹理, 帧数]。 */
function getPlantTexture(key: string, asset: FtxAsset): PlantTextureSet | null {
  const cached = SHARED_PLANT_TEX.get(key);
  if (cached) return cached;
  try {
    const frames = Math.min(4, asset.frameCount);
    if (frames <= 0) return null;
    const f0 = asset.getFtxFrame(0);
    const W = Math.max(1, Math.round(f0?.bbox.w ?? f0?.width ?? 256));
    const H = Math.max(1, Math.round(f0?.bbox.h ?? f0?.height ?? 256));
    const layer = W * H * 4;
    const data = new Uint8Array(layer * frames);
    // Reuse the FTX decoder's existing B channel; one R8 plane per frame, no new packaged textures.
    const RW=Math.ceil(W/2),RH=Math.ceil(H/2);
    const relief=new Uint8Array(RW*RH*frames).fill(128);
    for (let f = 0; f < frames; f++) {
      const canvas = compositeFrameToCanvas(asset, f);
      const ctx = canvas.getContext('2d')!;
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      // ★ 帧尺寸与基准一致 → 逐行【上下翻转】拷入图层：
      //   DataArrayTexture 默认不翻转（CanvasTexture 默认 flipY），不翻会整片倒置；
      //   翻转后 v=0 = 图片底边（根部）——与几何 uv 一致。
      if (canvas.width === W && canvas.height === H) {
        const src = img.data;
        const albedo=softenPlantAlbedo(src,W,H);
        const pair=asset.getResidualTexture(f)?.image;
        const residual=pair?.width===W&&pair?.height===H?pair.data:null;
        const rowBytes = W * 4;
        const base = f * layer;
        for (let y = 0; y < H; y++) {
          const srcRow = y * rowBytes;
          const dstRow = base + (H - 1 - y) * rowBytes;
          data.set(albedo.subarray(srcRow, srcRow + rowBytes), dstRow);
        }
        // Area-average 2x2 residuals on load. Retain the alpha and albedo at full
        // resolution; this scalar only modulates the lighting, so a low-pass
        // also suppresses colour quantisation and cuts residual bandwidth.
        if(residual)for(let y=0;y<RH;y++)for(let x=0;x<RW;x++){
          let sum=0,n=0;
          for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
            const sx=x*2+dx,sy=y*2+dy;if(sx>=W||sy>=H)continue;
            const i=(sy*W+sx)*4;
            sum+=src[i+3]>=128?residual[i+2]:128;n++;
          }
          relief[f*RW*RH+(RH-1-y)*RW+x]=Math.round(sum/n);
        }
      }
    }
    const tex = new THREE.DataArrayTexture(data, W, H, frames);
    tex.format = THREE.RGBAFormat;
    tex.type = THREE.UnsignedByteType;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    tex.userData.decorShared = true;
    tex.needsUpdate = true;
    const residual=new THREE.DataArrayTexture(relief,RW,RH,frames);
    residual.name='plant-ftx-residual:'+key;residual.format=THREE.RedFormat;residual.type=THREE.UnsignedByteType;
    residual.minFilter=THREE.LinearMipmapLinearFilter;residual.magFilter=THREE.LinearFilter;
    residual.wrapS=residual.wrapT=THREE.ClampToEdgeWrapping;residual.generateMipmaps=true;residual.userData.decorShared=true;residual.needsUpdate=true;
    const set={tex,residual,frames};SHARED_PLANT_TEX.set(key,set);
    return set;
  } catch (e) {
    console.warn('[decor] 采集物纹理合成失败:', key, e);
    return null;
  }
}

/** 共享 uniform：一处更新 → 全体风摆同相推进 */
const PLANT_TIME: { value: number } = { value: 0 };

/** 交叉面片几何（单位宽高；底边 y=0 → 根部对齐地面）
 *  ★ 竖直分段（默认 8 段）：供 VAT 顶点弯折采样 —— 分段越多，"上部扭动"越平滑（直线剪切 → 弧线弯折）。
 *  ★ 附加 `aQuad` 属性：0=正面片（保留）、1=侧面片（远距在顶点着色器缓慢收拢）。
 *  1↔2 级过渡 = 同一网格内的几何 morph（单份贴图 → 无"第二份贴图突然出现"的重影）。 */
const PLANT_SEG = 8;
let PLANT_CARD: THREE.BufferGeometry | null = null;
function getPlantCard(): THREE.BufferGeometry {
  if (PLANT_CARD) return PLANT_CARD;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const quadFlag: number[] = [];
  const idx: number[] = [];
  const quad = (ax: number, az: number): void => {
    const rx = -az, rz = ax; // 面内水平右向量
    const b = pos.length / 3;
    // (PLANT_SEG+1) 行 × 2 列顶点（自下而上）
    for (let iy = 0; iy <= PLANT_SEG; iy++) {
      const v = iy / PLANT_SEG;
      for (const sx of [-0.5, 0.5]) {
        pos.push(rx * sx, v, rz * sx);
        nor.push(ax, 0, az);
        uv.push(sx + 0.5, v); // ★ v=0 底边（VAT 采样纵向坐标；根部固定）
        quadFlag.push(ax === 1 ? 0 : 1);
      }
    }
    for (let iy = 0; iy < PLANT_SEG; iy++) {
      const r0 = b + iy * 2, r1 = b + (iy + 1) * 2;
      idx.push(r0, r0 + 1, r1 + 1, r0, r1 + 1, r1);
    }
  };
  quad(1, 0); // 正面片（aQuad=0）
  quad(0, 1); // 侧面片（aQuad=1；远距收拢）
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aQuad', new THREE.Float32BufferAttribute(quadFlag, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  g.userData.decorShared = true;
  PLANT_CARD = g;
  return g;
}

/** ★ VAT（顶点动画纹理）缓存：每 key 一张（离屏预烘焙，非运行时计算）。
 *  内容 = 上部扭动的顶点偏移场：uv.x = 高度(0 根 → 1 梢)，uv.y = 循环相位；
 *  RG 两通道 = 世界 X/Z 位移（含 v² 梢强权重），采样后乘幅度加到顶点上。
 *  —— 摆动的"形状"全部来自这张预烘焙纹理，顶点着色器只做一次采样，纹理本身不变形。 */
const SHARED_PLANT_VAT = new Map<string, THREE.DataTexture>();
export const PLANT_VAT_FRAMES = 16;   // 相位帧数（循环）
export const PLANT_VAT_HEIGHT = 32;   // 高度采样行数
function getPlantVat(key: string): THREE.DataTexture {
  const cached = SHARED_PLANT_VAT.get(key);
  if (cached) return cached;
  const W = PLANT_VAT_HEIGHT, H = PLANT_VAT_FRAMES;
  const data = new Uint8Array(W * H * 4);
  for (let t = 0; t < H; t++) {
    const ph = (t / H) * Math.PI * 2;
    for (let h = 0; h < W; h++) {
      const v = h / (W - 1);
      const weight = v * v; // ★ 根固梢摆（底边权重 0）
      // 双频叠加：主摆 + 次级颤（含相位差 → 自然"扭动"）
      const sx = (Math.sin(ph + v * 1.7) * 0.65 + Math.sin(ph * 2.0 + v * 3.1 + 0.7) * 0.35) * weight;
      const sz = (Math.sin(ph + 2.1 + v * 2.3) * 0.7 + Math.sin(ph * 1.7 + v * 1.1 + 1.9) * 0.3) * weight;
      const i = (t * W + h) * 4;
      data[i] = Math.round((sx * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((sz * 0.5 + 0.5) * 255);
      data[i + 2] = 0;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping; // 相位轴循环
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.userData.decorShared = true;
  tex.needsUpdate = true;
  SHARED_PLANT_VAT.set(key, tex);
  return tex;
}

// ============================================================
// ★ 子弹扫掠 · 顶部扭曲（2026-09-14）：角色子弹经过可采集植被附近时，
//   CPU 计算一段"幅度更大、更随机"的梢部摆动，随后指数衰减回常规 VAT。
//   · 触发源 = ChunkManager.propRegistry（与 E 键采集同一个 LOD1 物品索引）
//   · 状态以 instanceColor.g = 扭曲强度、instanceColor.b = 随机方向相位 下发
//   · 扭曲幅度 = uGustAmp（比常规风摆 uSway 大数倍）；随机方向按实例位置 hash
//   · 顶点着色器把扭曲强度按顶部权重（uv.y²）混合进现有 VAT 摆动
// ============================================================

/** ★ 子弹扫掠触发半径（米）：角色子弹与采集物水平距离 ≤ 此值 → 触发扭曲 */
export const PROP_GUST_RADIUS = 1.6;
/** ★ 扭曲强度衰减半衰期（秒）：指数衰减，视觉上"先猛后缓" */
export const PROP_GUST_HALF_LIFE = 0.22;
/** ★ 扭曲幅度（米）：梢部最大额外位移（乘实例尺寸；比 uSway=0.10 大一个量级） */
export const PROP_GUST_AMP = 0.55;
/** ★ 每株扭曲重触发冷却（秒）：同一株在冷却期内不重复触发（连续弹幕不抖成筛子） */
export const PROP_GUST_RETRIGGER_COOLDOWN = 0.12;

/** ★ 植被最远绘制距离（米）：L2 单面片带终点 / 雾隐终点 / ≥此距离不绘制。
 *  可调（2026-09-14 用户定：扩大 2、3 级 LOD 范围）。 */
export const PROP_LOD_FADE_FAR = 140;
/** ★ LOD3 渐隐带宽度（米）：从 FADE_FAR-本值 开始 alpha 渐隐到 FADE_FAR 归零 */
export const PROP_LOD_FADE_TAIL = 20;
/** ★ LOD 1↔2 切换距离（米）：交叉面片 → 单面片 的过渡中心（可调；2026-09-14 由 60 增大） */
export const PROP_LOD_SWITCH_MID = 90;
/** ★ LOD 1↔2 几何过渡带宽（米）：围绕切换中心，侧面片缓慢收拢（单贴图，无重影） */
export const PROP_LOD_CROSSFADE = 30;

/** 植被材质（**每 key 一份**；帧选择走实例色 `instanceColor.r` → 纹理数组图层）
 *  ★ 全局 1 个 InstancedMesh / 植被 key（2026-12-13 合批：chunk 只占其中一段槽位，
 *    见上方「全局批池」；引入前是「每 chunk 一个 mesh」）。
 *  ★ 三级 LOD（逐实例按实例原点距离）：
 *    · <30m 满风；30–60m 风幅度渐隐（风归零后跳过 VAT 采样）；75→105m 侧面片几何收拢；
 *    · 120→140m 抖动渐隐；≥140m 顶点带剔除。
 *  ★ 上部扭动 = VAT（`getPlantVat` 预烘焙；顶点采样偏移，贴图不变形）。
 *  ★ 不透明管线：边缘 `c.a<0.5` 硬裁切（防"透明描边"），不做 alpha 混合。 */
const SHARED_PLANT_MAT = new Map<string, THREE.ShaderMaterial>();
function getPlantMaterial(key: string, tex: THREE.DataArrayTexture,residual:THREE.DataArrayTexture, frames: number, lod = true): THREE.ShaderMaterial {
  const cached = SHARED_PLANT_MAT.get(key);
  if (cached) return cached;
  const vat = getPlantVat(key),motion=plantMotionProfile(key);
  const CROSS_HALF = PROP_LOD_CROSSFADE / 2;
  const morphNear = lod ? PROP_LOD_SWITCH_MID - CROSS_HALF : -1; // 未开 lod：不收拢（恒双面片）
  const morphFar = lod ? PROP_LOD_SWITCH_MID + CROSS_HALF : 0;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: tex },
      uPlantResidual:{value:residual}, ...plantReliefLight,
      uPlantReliefStrength:{value:key==='young_tree'?.34:key==='berry_bush'?.20:.18},
      uPlantSheen:{value:key==='young_tree'?.32:key==='flower_bloom'?.38:.48},
      uFrames: { value: frames },
      uVat: { value: vat },
      uTime: PLANT_TIME,
      uWinter:winter,uWinterRange:winterRange,uWinterSky:winterSky,uSquall:squall,uPoisonAtmosphere:poisonAtmosphere,uPoisonFogRange:poisonFogRange,uPoisonFogColor:poisonFogColor,...plantShock,
      uVatPeriod: { value: motion.period },   // VAT 循环周期（秒）
      uSway: { value: motion.sway },       // 扭动幅度（米；按实例尺寸同比放大）
      uGustAmp: { value: motion.gust },
      uPlantFlex:{value:new THREE.Vector3(motion.start,motion.end,motion.storm)}, // ★ 子弹扫掠顶部扭曲幅度（比 uSway 大一个量级）
      uMorphNear: { value: morphNear },
      uMorphFar: { value: morphFar },
      uFadeNear: { value: LOD_RANGES[0] },
      uFadeFar: { value: LOD_RANGES[1] },
      uHideNear: { value: PROP_LOD_FADE_FAR - PROP_LOD_FADE_TAIL },
      uHideFar: { value: PROP_LOD_FADE_FAR },
    },
    vertexShader: /* glsl */ `
      ${PLANT_STRESS_VERTEX}
      attribute float aQuad;
      attribute vec2 aPlantLight;
      varying vec2 vPlantLight;
      uniform sampler2D uVat;
      uniform float uTime;
      uniform float uVatPeriod;
      uniform vec3 uWinter;
      uniform float uSway;
      uniform float uGustAmp;
      uniform vec3 uPlantFlex;
      uniform float uMorphNear;
      uniform float uMorphFar;
      uniform float uHideFar;
      uniform float uFadeNear;
      uniform float uFadeFar;
      varying vec2 vUv;
      varying float vFrame;
      varying float vCamDist;
      varying vec3 vPlantWorld;
      void main() {
        vUv = uv;
        // ★ 实例帧号（instanceColor.r；setColorAt 写入）
        vFrame = instanceColor.r;
        vPlantLight=aPlantLight;
        // ★ 距离用【实例原点】算（同实例顶点一致 → 不会切出半边）
        vec4 inst = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float d = length(inst.xz - cameraPosition.xz);
        vCamDist = d;
        // ★ 顶点带剔除：≥140m 整株不产生任何片元
        if (d >= uHideFar || aCondition.y>=.999 || instanceMatrix[1].y==0.) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        // ★ 风幅度随距离渐隐（近段满幅 → uFadeFar 处归零）
        float wind = 1.0 - smoothstep(uFadeNear, uFadeFar, d);
        float crown=smoothstep(uPlantFlex.x,uPlantFlex.y,uv.y);
        vec2 sway = vec2(0.0);
        float iScale = instanceMatrix[1].y;
        // ★ 2 级（远处）不用 VAT：风已归零的实例跳过采样（省顶点纹理采样 + hash）
        if (wind > 0.001 && crown > .001) {
          float phase = fract(sin(dot(inst.xz, vec2(12.9898, 78.233))) * 43758.5453);
          vec2 vat = texture2D(uVat, vec2(uv.y, fract(uTime / uVatPeriod + phase))).rg * 2.0 - 1.0;
          sway = vat * uSway * iScale * wind * crown;
          // ★ 子弹扫掠顶部扭曲（2026-09-14）：CPU 经 instanceColor.g/b 下发
          //   g=扭曲强度（指数衰减，触发后恢复常规 VAT）、b=随机方向相位。
          //   顶点混合按顶部权重 uv.y²（根部不晃、梢部最猛）——幅度 uGustAmp
          //   比常规风摆 uSway 大一个量级，方向每株不同 + 随时间再叠加随机转。
          float gust = instanceColor.g;
          if (gust > 0.001) {
            float gph = instanceColor.b * 6.28318;
            // ★ "更随机"：方向 = 触发相位 + 株 hash 相位 + 随时间旋转（防同向僵摆）
            float gT = uTime * 3.0;
            vec2 gdir = vec2(cos(gph + phase * 6.28318 + gT), sin(gph + phase * 6.28318 + gT));
            sway += gdir * uGustAmp * gust * iScale * uv.y * uv.y * wind * crown;
          }
        }
        // ★ 1↔2 级几何缓慢过渡：侧面片宽度 1→0 收拢
        float k = smoothstep(uMorphNear, uMorphFar, d);
        vec3 lp = position;
        if (aQuad > 0.5) lp.x *= (1.0 - k);
        vec4 wp = modelMatrix * (instanceMatrix * vec4(lp, 1.0));
        // ★ 上部扭动：世界 XZ 位移（根部 uv.y=0 → VAT 权重 0 → 底边两点固定）
        wp.xyz+=stormBend(inst.xyz,iScale,uv.y,wind,crown,uPlantFlex.z,sway);
        vPlantWorld=wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      ${PLANT_STRESS_FRAGMENT}
      ${PLANT_RELIEF_GLSL}
      #ifdef PLANT_FRACTURE
      varying float vFragmentFade;
      ${PLANT_FRACTURE_MASK_GLSL}
      #endif
      uniform sampler2DArray uMap;
      uniform vec3 uWinter,uWinterSky;
      uniform vec2 uWinterRange,uPoisonFogRange;
      uniform float uPoisonAtmosphere;
      uniform vec3 uPoisonFogColor;
      uniform float uFrames;
      uniform float uHideNear;
      uniform float uHideFar;
      varying vec2 vUv;
      varying float vFrame;
      varying float vCamDist;
      void main() {
        // ★ 帧号 → 纹理数组图层（四帧合并 1 个 draw call 的关键）
        float fi = clamp(floor(vFrame + 0.5), 0.0, uFrames - 1.0);
        vec4 c = texture(uMap, vec3(vUv, fi));
        vec3 litColor=plantReliefColor(c,vUv,fi,vCamDist);
        // ★ ① 硬裁切：贴图边缘的半透明过滤像素直接丢弃（防"透明描边"）
        if (c.a < 0.5) discard;
        #ifdef PLANT_FRACTURE
        if(!plantFractureInside(vUv))discard;
        #endif
        // ★ ② LOD3 雾隐：末端 120→140m 用【抖动渐隐】（屏空间 hash 阈值，不混合）
        float a = 1.0 - smoothstep(uHideNear, uHideFar, vCamDist);
        float dith = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        #ifdef PLANT_FRACTURE
        a*=vFragmentFade;
        #endif
        if (a <= dith) discard;
        c.rgb=weatherPlant(litColor,vUv,uWinter,plantIrradiance());
        if(uWinter.x>.001){
          float fog=smoothstep(uWinterRange.x,uWinterRange.y,vCamDist);
          c.rgb=mix(c.rgb,uWinterSky,fog*min(1.,uWinter.x*2.));
        }
        if(uPoisonAtmosphere>.001)c.rgb=mix(c.rgb,uPoisonFogColor,smoothstep(uPoisonFogRange.x,uPoisonFogRange.y,vCamDist));
        gl_FragColor = vec4(c.rgb, 1.0);
      }
    `,
    transparent: false, // ★ 不透明管线（末端雾隐用抖动，不混合）：省填充带宽、保早深度
    side: THREE.DoubleSide,
    depthWrite: true,
    depthTest: true,
  });
  // ★ 2026-11-14 修「再落地后植被闪一下 → 整块植被消失」：植物材质是全局共享的
  //   （SHARED_PLANT_MAT 缓存），必须标记 decorShared，否则 ChunkManager.disposeVisual
  //   拆装饰层时会 mm.dispose() 掉共享材质 → 全图植被材质失效（重编失败即永久消失）。
  mat.userData.decorShared = true;
  SHARED_PLANT_MAT.set(key, mat);
  return mat;
}

/** 'plant' 渲染器：写进**每 key 一个**的全局 InstancedMesh（交叉面片 + 图集帧贴图 + 风摆）
 *  ★ 2026-12-13 合批：build 不再新建 mesh，只在批里分配一段并增量写实例矩阵
 *   （见文件上方「全局批池」）。返回值是零几何的**标记对象**，只为两件事：
 *    ① 跟着 chunk 装饰层一起被摘除（ChunkManager.disposeVisual 调 userData.decorDispose 释放段）
 *    ② 保持 buildPropLayer / resnapProps「先建新层 → 再拆旧层」的无缝替换语义 */
registerPropRenderer('plant', {
  build(def: MapEntityDecorBase, instances: PlannedProp[], ctx?: PropRenderContext): THREE.Object3D | null {
    const atlas = PROP_ATLAS.get(def.key);
    if (!atlas || atlas.frameCount === 0) return null;
    // ★ 着地补偿：贴图底部留白按比例下沉（缺省 15% 高度；可按 key 用 params.groundSink 调）
    const groundSink = def.geometry?.params?.groundSink ?? 0.15;
    const frames = Math.min(4, atlas.frameCount);
    const built = getPlantTexture(def.key, atlas);
    if (!built) return null;
    const b = plantBatchOf(
      def.key,
      getPlantCard(),
      getPlantMaterial(def.key, built.tex,built.residual, built.frames, !!def.lod),
    );
    // ★ 实例位置：p.x/p.z 是 chunk 本地（0~60，相对 chunk 角）→ 加 chunk 世界原点
    //   写进全局批（批 mesh 挂在场景原点；旧实现靠 chunk group 的 position 偏移）
    const ox = ctx?.originX ?? 0;
    const oz = ctx?.originZ ?? 0;
    const n = instances.length;
    const start = allocSlots(b, n);
    const seg: PlantSeg = {
      cx: ctx?.cx ?? 0,
      cz: ctx?.cz ?? 0,
      originX:ox,originZ:oz,
      batch: b,
      start,
      count: n,
      planIdx: new Int32Array(n),
      data: new Float32Array(n * 6),
      hidden: false,
    };
    const mat = b.mesh.instanceMatrix.array as Float32Array;
    const carr = b.mesh.instanceColor!.array as Float32Array;
    const condition = b.mesh.geometry.getAttribute('aCondition') as THREE.InstancedBufferAttribute;
    const light=b.mesh.geometry.getAttribute('aPlantLight') as THREE.InstancedBufferAttribute;
    for(let slot=start;slot<start+n;slot++)condition.setXY(slot,1/255,0);
    condition.needsUpdate=true;
    const planIdx = ctx?.planIdx;
    for (let i = 0; i < n; i++) {
      const p = instances[i];
      const frame = p.variant % frames;
      // ★ 随机浮动：每株在基准大小上再乘 0.8~1.2（位置 hash 确定性 → 重建不跳变）
      const sc = plantHeight(def,p);
      const wx = ox + p.x;
      // ★ 着地补偿：随尺寸按比例下沉（贴图底边留白被同比例放大 → 消除"悬浮感"）
      const wy = p.y - sc * groundSink;
      const wz = oz + p.z;
      const slot = start + i;
      const d = i * 6;
      light.setXY(slot,...(ctx?.plantLight?.(p.x,wy+sc*.55,p.z)??[1,1]));
      seg.data[d] = wx; seg.data[d + 1] = wy; seg.data[d + 2] = wz;
      seg.data[d + 3] = p.rotY; seg.data[d + 4] = sc; seg.data[d + 5] = frame;
      seg.planIdx[i] = planIdx ? planIdx[i] : i;
      writeInstanceMatrix(mat, slot * 16, wx, wy, wz, p.rotY, sc);
      // ★ 帧号写入实例色 r（着色器据此选纹理数组图层）；g/b = 扭曲强度/方向（初始 0）
      carr[slot * 3] = frame;
      carr[slot * 3 + 1] = 0;
      carr[slot * 3 + 2] = 0;
      // ★ 新段不继承旧占用者的扭曲/采收冷却
      b.gust[slot] = 0; b.dir[slot] = 0; b.last[slot] = -Infinity; b.lastDrop[slot] = -Infinity;
      b.dirty.delete(slot);
    }
    light.addUpdateRange(start*2,n*2);light.needsUpdate=true;
    b.mesh.instanceMatrix.needsUpdate = true;
    b.mesh.instanceColor!.needsUpdate = true;
    b.segs.add(seg);
    const ck = `${seg.cx}|${seg.cz}`;
    let set = PLANT_CHUNK_SEGS.get(ck);
    if (!set) { set = new Set(); PLANT_CHUNK_SEGS.set(ck, set); }
    set.add(seg);
    // ★ 零几何标记：跟着装饰层一起摘除（回收段），自身不产生任何绘制
    const marker = new THREE.Group();
    marker.name = `plantBatch:${def.key}`;
    (marker.userData as { decorDispose?: () => void }).decorDispose = () => releasePlantSeg(seg);
    return marker;
  },
  dispose(): void {
    // ★ 先清批（实例 buffer 引用着共享几何/材质），再释放共享资源
    clearPlantBatches();
    PLANT_BATCH_ROOT.removeFromParent();
    for (const t of SHARED_PLANT_TEX.values()) {t.tex.dispose();t.residual.dispose();}
    SHARED_PLANT_TEX.clear();
    for (const m of SHARED_PLANT_MAT.values()) m.dispose();
    SHARED_PLANT_MAT.clear();
    for (const v of SHARED_PLANT_VAT.values()) v.dispose();
    SHARED_PLANT_VAT.clear();
    PLANT_CARD?.dispose();
    PLANT_CARD = null;
  },
});

/**
 * 共享几何工厂：按 geometry.type 分发——
 * 'rock'：细分 icosahedron + 顶点噪声 + 压扁（通用）
 * 'block'：立方体 + 顶点噪声 + 压扁（★ 极简几何风格，Boss 战四维空间用）
 * 'trapezoid'：平截四棱台（底大方、顶小方 ÷ 梯台）+ 顶面下沉槽
 * 'crystal'：能量耗尽原石晶体簇（多变体：主峰+环晶+细针+碎屑，倾斜+歪尖）
 *（《水泥高台上的装饰性实体.json》：侧面梯形 + 顶面一块向下凹且保持平面）
 */
function buildSharedGeometry(type: string | undefined, params: Record<string, number>, variant: number): THREE.BufferGeometry {
  const noise = params.noise ?? 0.35;
  if(type?.startsWith('scenery_'))return buildSceneryGeometry(type,variant);
  if (type === 'trapezoid') {
    return buildTrapezoidPlinth(params);
  }
  if (type === 'crystal') {
    return buildCrystalCluster(params, variant);
  }
  if (type === 'block') {
    const geo = new THREE.BoxGeometry(1, 1, 1, 1, 1, 1);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const n = rockVertexNoise(i * 7 + 3);
      const s = 1 + (n - 0.5) * noise * 0.6;
      pos.setXYZ(i, x * s, y * s * (0.7 + 0.3 * n), z * s);
    }
    geo.computeVertexNormals();
    return geo;
  }
  // rock（默认）
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = rockVertexNoise(i * 7 + 3);
    const squash = 0.72 + 0.15 * n;                  // 底部压扁（半球感）
    const s = 1 + (n - 0.5) * noise;
    pos.setXYZ(i, x * s, y * s * squash, z * s);
  }
  geo.computeVertexNormals();
  return geo;
}

/** instanced 装饰变体数（每变体一套确定性簇形） */
const INST_VARIANT_COUNT = 4;

function getSharedRock(key: string, type: string | undefined, params: Record<string, number>, variant: number): { geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial } {
  // ★ 变体分桶：几何按 `${type}|v${variant}`（每变体一套簇形），材质按 prop key 共享
  const geoKey = `${type ?? ''}|v${variant}`;
  let geo = SHARED_GEO.get(geoKey);
  if (!geo) {
    geo = buildSharedGeometry(type, params, variant);
    // ★ 标记共享：ChunkManager.disposeVisual 不得释放（否则每次重建 chunk 都把
    //   全地图共用的几何/材质 dispose 掉再重传，造成持续抖动与 churn）
    geo.userData.decorShared = true;
    SHARED_GEO.set(geoKey, geo);
  }
  return { geo, mat: getSharedRockMat(key, params) };
}

/** 装饰材质（按 prop key 共享；与几何解耦，晶体碎片等只要材质时可单独取） */
export const slabLocalKey=(p:{x:number;z:number})=>p.x.toFixed(3)+','+p.z.toFixed(3);
export function scenerySlabMaterial():THREE.MeshStandardMaterial{
  return getSharedRockMat('scenery_slab|scenery_slab',mapDecorByKey('scenery_slab')?.geometry?.params??{color:0xffffff,vertexColors:1});
}
function getSharedRockMat(key: string, params: Record<string, number>): THREE.MeshStandardMaterial {
  let mat = SHARED_MAT.get(key);
  if (!mat) {
    const crystal=key==='depleted_crystal|crystal';
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(crystal?0xffffff:(params.color ?? 0x8a7f74)),
      map:crystal?crystalTexture():null,
      roughness: crystal ? .66 : (params.roughness??.95), metalness: crystal ? .13 : (params.metalness??0), flatShading: true,
      // ★ 植被等程序化几何用逐顶点色；薄叶双面可见（params 显式开启）
      vertexColors: crystal||params.vertexColors === 1,
      side: params.doubleSide === 1 ? THREE.DoubleSide : THREE.FrontSide,
    });
    mat.userData.decorShared = true;
    SHARED_MAT.set(key, mat);
    frostSurface(mat);
  }
  return mat;
}

/** 注册内置 instanced 渲染器（几何按 geometry.type × variant 分发；后续几何类型在此扩展） */
registerPropRenderer('instanced', {
  build(def: MapEntityDecorBase, instances: PlannedProp[], ctx?: PropRenderContext): THREE.Object3D | null {
    const params = def.geometry?.params ?? {};
    const type = def.geometry?.type ?? '';
    const matKey = `${def.key}|${type}`;
    // ★ 按 variant 分桶成多个 InstancedMesh（每组占用自己的一套簇形几何）；
    //   变体数可由声明收窄（花草 1~2 → 减少 draw call）
    const VC = Math.max(1, def.variantCount ?? INST_VARIANT_COUNT);
    const counts = new Map<number, number>();
    for (const p of instances) {
      const v = p.variant % VC;
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const m = new THREE.Matrix4();
    const e = new THREE.Euler();
    const q = new THREE.Quaternion();
    const vp = new THREE.Vector3();
    const s = new THREE.Vector3();
    const group = new THREE.Group();
    group.name = `props:${def.key}`;
    // ★ 晶体（2026-11-28 用户："碎块要从晶体上真实掉下来"）：
    //   实例化网格无法按实例隐藏单块 → 逐实例独立 Mesh，几何按"已掉块数"取共享缓存；
    //   掉块时这块真的从母体几何里消失，碎片由 ChunkManager 从原位置下抛。
    if (type === 'crystal') {
      const removedOf = ctx?.removedOf;
      const planIdx = ctx?.planIdx;
      for (let i = 0; i < instances.length; i++) {
        const p = instances[i];
        const v = p.variant % VC;
        const removed = removedOf && planIdx ? removedOf(planIdx[i],v) : 0;
        const geo = crystalGeometryFor(v, removed, params);
        if (!geo) continue;   // 全掉光（通常已被采空过滤）
        const mesh = new THREE.Mesh(geo, getSharedRockMat(matKey, params));
        mesh.name = `${def.key}|v${v}`;
        mesh.userData.crystalPlanIndex=planIdx?.[i];
        const yScale = 0.85 + 0.15 * (v / VC);
        mesh.position.set(p.x, p.y, p.z);
        mesh.rotation.y = p.rotY;
        mesh.scale.set(p.scale, p.scale * yScale, p.scale);
        group.add(mesh);
      }
      return group;
    }
    const fill = (mesh: THREE.InstancedMesh, variant: number): void => {
      let idx = 0;
      const slabSlots=def.physics?.type==='slabFragments'?new Map<string,{slot:number;matrix:THREE.Matrix4;hidden:boolean}>():null;
      for (const p of instances) {
        if (p.variant % VC !== variant) continue;
        e.set(0, p.rotY, 0);
        q.setFromEuler(e);
        vp.set(p.x, p.y, p.z);
        const yScale = def.physics?.type==='slabFragments'?1:0.85 + 0.15 * ((p.variant % VC) / VC);
        s.set(p.scale, p.scale * yScale, p.scale);
        m.compose(vp, q, s);
        if(slabSlots)slabSlots.set(slabLocalKey(p),{slot:idx,matrix:m.clone(),hidden:false});
        mesh.setMatrixAt(idx++, m);
      }
      if(slabSlots)mesh.userData.slabSlots=slabSlots;
      mesh.instanceMatrix.needsUpdate = true;
      // ★ 实例化包围球：默认只按基几何算 → 实例远离原点会被错误视锥剔除（花草/晶体边缘消失）
      mesh.computeBoundingSphere();
    };
    for (const [variant, n] of counts) {
      const { geo, mat } = getSharedRock(matKey, type, params, variant);
      const mesh = new THREE.InstancedMesh(geo, mat, n);
      mesh.name = `${def.key}|v${variant}`;
      fill(mesh, variant);
      group.add(mesh);
    }
    return group;
  },
  dispose(): void {
    // ★ 仅此处（模式退出）释放共享几何/材质；chunk 重建不得释放
    disposeScenerySlabPieces();
    for (const geo of SHARED_GEO.values()) geo.dispose();
    for (const mat of SHARED_MAT.values()) mat.dispose();
    SHARED_GEO.clear();
    SHARED_MAT.clear();
    for(const g of CRYSTAL_SURVIVOR_GEO.values())g?.dispose();
    for(const piece of CRYSTAL_PIECE_CACHE.values())piece?.geo.dispose();
    CRYSTAL_SURVIVOR_GEO.clear();CRYSTAL_PIECE_CACHE.clear();CRYSTAL_PARTS_CACHE.clear();
    disposeCrystalTexture();
  },
});

/** 模式退出时释放所有装饰渲染器的共享资源（仅调用一次） */
export function disposePropRenderers(): void {
  for (const r of RENDERERS.values()) r.dispose?.();
}

// ============================================================
// 宿主接口（模式层适配：EntityManager → rapier；本层不碰 entity）
// ============================================================

/**
 * 地面/装饰物刚体宿主接口。
 * chunk 的碰撞体必须进实体/物理体系（碰撞分发按 userData=id 找实体），
 * 由模式层注入两个回调即可。
 */
export interface ChunkGroundHost {
  /** 为 chunk 创建 fixed trimesh 地面刚体，返回可销毁的 id
   *  ★ bodyKind（2026-11-07）：'ground' = 地形（可挖）/ 'structure' = 结构件
   *    （水泥台座 → 子弹反弹，不挖地形）。缺省 = 'ground'。 */
  createGround(cx: number, cz: number, vertices: Float32Array, indices: Uint32Array, bodyKind?: 'ground' | 'structure'): number;
  destroyGround(id: number): void;
  /** 为装饰实体创建 fixed cuboid 碰撞体（世界坐标；返回可销毁的 id，null=不支持） */
  createPropBody?(x: number, y: number, z: number, r: number, h: number, rect?: {hz:number;yaw:number}): number | null;
  /** ★ 分区地面：每 chunk 一个刚体 + grid×grid 个 trimesh 分区 collider（全部同步建） */
  createGroundCells?(cx: number, cz: number, cells: GroundCellGeom[]): number | null;
  /** ★ 挖坑增量：只原位换受影响分区的 collider（O(受影响分区)，不重建整 chunk） */
  updateGroundCell?(id: number, slot: number, vertices: Float32Array, indices: Uint32Array): void;
  /** ★ 停用/恢复刚体（远处 chunk 封存：停用 = 不参与模拟、保留句柄；回程瞬间恢复） */
  setBodyEnabled?(id: number, enabled: boolean): void;
  /** ★ 摘掉某刚体名下的**全部分区地面 collider**（2026-12-12 内存取证）：
   *   封存 chunk 时把地形 trimesh 从物理世界释放（刚体保留，回程逐分区重建）。
   *   缺省 = 不支持（则封存时只停用不摘除）。 */
  removeTileColliders?(id: number): void;
  /**
   * ★ 封存锚点（舰船所在 chunk 坐标）：**封存区锚在舰船而不是玩家**
   *   （用户定 2026-12-12）——玩家走过、且不在舰船保留区的地方直接销毁
   *   ⇒ 内存不随行走距离增长。缺省 = 没有锚点（退化成锚玩家）。
   */
  parkAnchorChunk?(): { cx: number; cz: number } | null;
}

/** ★ 地面分区 trimesh（slot = pcz*grid+pcx；每分区含若干 4m 块） */
export interface GroundCellGeom {
  slot: number;
  vertices: Float32Array;
  indices: Uint32Array;
}
