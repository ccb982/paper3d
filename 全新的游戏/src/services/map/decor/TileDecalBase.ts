// ============================================================
// TileDecalBase —— 装饰性纹理贴图基类（库：声明/规划/烘焙印章）
// ============================================================
// 架构（2026-08-27 基类化整理）：
//   ┌─ 基类 TileDecalBase：一张贴图的全部声明——
//   │    组归属 / 放置规则 / 图案函数与参数
//   │    ★ 烘焙：stampInto 基类统一实现——按 pattern.fnId 查图案注册表执行
//   ├─ 图案注册表：registerDecalPattern(fnId, 印章函数) —— 加新图案 = 注册函数
//   ├─ 库（注册表）：registerDecal(实例) —— 加新贴图 = 注册实例
//   ├─ 规划：planChunkDecals（确定性散布，纯函数，零 three）
//   └─ 烘焙：applyDecalStamps → 各实例 stampInto → 图案函数印进 albedo
//       （顺序绑定：贴图全部放置完 → 触发预渲染 → 本函数消费）
// ============================================================

import { hash2 } from '../TerrainNoise';
import { tileById } from '../Tiles';
import { FRACTURE } from '../TerrainSurfaceCatalog';

/** 贴图可生长的地块角色（装饰贴图只贴可走表面） */
export type DecalHostRole = 'ground' | 'platform';

export interface DecalPlacement {
  /** 可生长的地块 key（空 = 不限，但受 hostRole 约束） */
  tiles?: string[];
  /** 可生长角色 */
  hostRole: DecalHostRole[];
  /** 期望密度（3m 单位格出现比例；规划时换算为真实4m地块概率） */
  density: number;
  /** 尺度范围（米） */
  scaleRange: [number, number];
}

export interface TileDecalConfig {
  key: string;
  label: string;
  /** 所属风格组（多对多；空 = 任意组均可用） */
  groups: string[];
  placement: DecalPlacement;
  /** shader/烘焙图案函数标识 + 参数（fnId 在图案注册表登记） */
  pattern: { fnId: string; params: Record<string, number> };
}

/**
 * ★ 装饰性纹理贴图基类。
 * 实例 = 声明（配置数据），基类 = 行为（印章调度的统一实现）。
 */
export class TileDecalBase {
  readonly key: string;
  readonly label: string;
  readonly groups: string[];
  readonly placement: DecalPlacement;
  readonly pattern: { fnId: string; params: Record<string, number> };

  constructor(cfg: TileDecalConfig) {
    this.key = cfg.key;
    this.label = cfg.label;
    this.groups = cfg.groups;
    this.placement = cfg.placement;
    this.pattern = cfg.pattern;
  }

  /**
   * ★ 烘焙印章（基类统一实现）：按 pattern.fnId 查图案注册表执行。
   * 图案函数只写自己的 bbox；纯函数（Uint8ClampedArray 直写），Worker 可用。
   */
  stampInto(
    out: Uint8ClampedArray, S: number,
    originX: number, originZ: number,
    decal: PlannedDecal, seed: number, encodeCracks=false,
  ): void {
    const fn = PATTERNS.get(this.pattern.fnId);
    fn?.(out, S, originX, originZ, decal, seed, this.pattern.params, encodeCracks);
  }
}

// ============================================================
// 图案注册表（加新图案 = 注册一个函数；同 fnId 未来可接 shader 图案库）
// ============================================================

/** 图案印章函数签名（out 为 albedo RGBA 缓冲，S=分辨率） */
export type DecalStampFn = (
  out: Uint8ClampedArray, S: number,
  originX: number, originZ: number,
  decal: PlannedDecal, seed: number, params: Record<string, number>,
  encodeCracks: boolean,
) => void;

const PATTERNS = new Map<string, DecalStampFn>();

/** ★ 扩展点：注册图案函数（'speckle'/'blotch' 内置；自定义图案走这里） */
export function registerDecalPattern(fnId: string, fn: DecalStampFn): void {
  if (PATTERNS.has(fnId)) throw new Error(`[TileDecal] 图案 fnId 已存在: ${fnId}`);
  PATTERNS.set(fnId, fn);
}

// ============================================================
// 库（注册表）
// ============================================================

const REGISTRY = new Map<string, TileDecalBase>();

/** ★ 扩展点：注册贴图（加内容 = 注册一个基类实例） */
export function registerDecal(decal: TileDecalBase): void {
  if (REGISTRY.has(decal.key)) throw new Error(`[TileDecal] 贴图 key 已存在: ${decal.key}`);
  REGISTRY.set(decal.key, decal);
}

export function decalByKey(key: string): TileDecalBase | undefined {
  return REGISTRY.get(key);
}



/** 按组取可用贴图（组面板消费；空组声明 = 通用；foundation = 兜底通用） */
export function decalsForGroup(groupKey: string): TileDecalBase[] {
  return [...REGISTRY.values()].filter(
    (d) => d.groups.length === 0 || d.groups.includes(groupKey) || d.groups.includes(FOUNDATION_DECAL_GROUP),
  );
}

/** 基石兜底组 key（基石组的贴图 = 任何 chunk 都可出现，与地块回退链同哲学） */
export const FOUNDATION_DECAL_GROUP = 'foundation';

// ============================================================
// 内置图案
// ============================================================

/** 碎屑斑点：bbox 内确定性撒 ~5+2v 个暗点（乘性变暗；淡到几乎无感的占位） */
registerDecalPattern('speckle', (out, S, _ox, _oz, d, seed, _params) => {
  const step = 60 / S;
  const pcx = Math.floor((d.cellX * DECAL_CELL + d.ox * DECAL_CELL) / step);
  const pcz = Math.floor((d.cellY * DECAL_CELL + d.oy * DECAL_CELL) / step);
  const pr = Math.ceil(d.scale / step) + 1;
  const count = 5 + d.variant * 2;
  const dotR = Math.max(1, Math.floor(d.scale / 60 * S * 0.10));
  const darken = 0.86 + d.variant * 0.02;
  // ★ 点排列哈希掺入每实例随机偏移 ox/oy（2026-09-07）：ox/oy 已按世界格
  //   随机 → 同 variant 的印章在不同位置不再逐点一致（配合 planChunkDecals
  //   世界坐标修复，地面斑点整体去"重复感"）
  const hx = Math.floor(d.ox * 65536), hy = Math.floor(d.oy * 65536);
  for (let k = 0; k < count; k++) {
    const dx = (hash2(k * 31 + hx, d.variant + hy, seed + 9701) - 0.5) * 2 * pr;
    const dy = (hash2(k * 17 + hy, d.variant + hx, seed + 9702) - 0.5) * 2 * pr;
    // ★ 点中心必须取整到像素坐标（小数索引写入 Uint8ClampedArray 会静默落空）
    const ix = Math.floor(pcx + dx), iy = Math.floor(pcz + dy);
    for (let j = Math.max(0, iy - dotR); j <= Math.min(S - 1, iy + dotR); j++) {
      for (let i = Math.max(0, ix - dotR); i <= Math.min(S - 1, ix + dotR); i++) {
        const rr = (i - ix) * (i - ix) + (j - iy) * (j - iy);
        if (rr > dotR * dotR) continue;
        const o = (j * S + i) * 4;
        out[o] = Math.min(255, out[o] * darken);
        out[o + 1] = Math.min(255, out[o + 1] * darken);
        out[o + 2] = Math.min(255, out[o + 2] * darken);
      }
    }
  }
});

/** 污渍：bbox 内径向衰减的暗色软斑 */
registerDecalPattern('blotch', (out, S, _ox, _oz, d, seed, _params) => {
  const step = 60 / S;
  const pcx = Math.floor((d.cellX * DECAL_CELL + d.ox * DECAL_CELL) / step);
  const pcz = Math.floor((d.cellY * DECAL_CELL + d.oy * DECAL_CELL) / step);
  const pr = Math.ceil(d.scale / step) + 1;
  const rr = pr * pr;
  for (let j = Math.max(0, pcz - pr); j <= Math.min(S - 1, pcz + pr); j++) {
    for (let i = Math.max(0, pcx - pr); i <= Math.min(S - 1, pcx + pr); i++) {
      const dx = i - pcx, dy = j - pcz;
      const dist2 = dx * dx + dy * dy;
      if (dist2 > rr) continue;
      const f = Math.sqrt(dist2) / pr;
      const w = (1 - f) * (1 - f) * (0.72 + hash2(i, j, seed + 9703) * 0.06);
      const o = (j * S + i) * 4;
      out[o] = Math.min(255, out[o] * (1 - w * 0.22));
      out[o + 1] = Math.min(255, out[o + 1] * (1 - w * 0.24));
      out[o + 2] = Math.min(255, out[o + 2] * (1 - w * 0.28));
    }
  }
});

// ============================================================
// 占位内容（基石组；2026-09-02 曾按"1-7 写实风"移除，2026-09-05 应用户要求
// 重建——接通装饰性纹理贴图管线验证链路。印章印进烘焙 albedo（放置先于烘焙，
// 位置消费精修层后处理后的最终面；同 chunk 补丁重建时 planDecor 重算）。
// 后续装饰 = 在此注册实例即可）
// ============================================================

// Keep the old stamp readable for already-planned legacy data, but retire its
// ubiquitous density. New marks communicate construction instead of adding noise.
registerDecal(new TileDecalBase({
  key:'foundation_speckle',label:'旧版碎屑斑点（停用）',groups:[FOUNDATION_DECAL_GROUP],
  placement:{hostRole:['ground','platform'],density:0,scaleRange:[1.2,2.6]},
  pattern:{fnId:'speckle',params:{depth:.14}},
}));

const smooth=(x:number)=>{const t=Math.max(0,Math.min(1,x));return t*t*(3-2*t);};
const lineDistance=(x:number,y:number,ax:number,ay:number,bx:number,by:number)=>{
  const dx=bx-ax,dy=by-ay,q=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy)));
  return Math.hypot(x-ax-q*dx,y-ay-q*dy);
};
// 从实际板边起裂。沿长轴推进，截面始终只有一条中心线，缩图不会混入反向的距离。
function edgeFracture(rand:(index:number)=>number, size:number) {
  const offsets:number[]=[];
  const drift=(rand(0)-.5)*1.36, span=(1.56+rand(1)*1.32)*size;
  offsets.push((rand(2)<.5?-1:1)*(.52+.69*rand(14))-drift*.36);
  const n=Math.max(3,Math.round(span/.36));
  for(let k=1;k<=n;k++)
    offsets.push(Math.max(-1.72,Math.min(1.72,offsets[k-1]+drift/n+(rand(k+3)-.5)*.48)));
  return {offsets,n,span};
}

// 像素覆盖率控制细线，低分辨率时不会变成高反差点。
registerDecalPattern('scene_mark', (out,S,ox,oz,d,seed,params,encodeCracks)=>{
  const step=60/S,cx=(d.cellX+d.ox)*DECAL_CELL,cz=(d.cellY+d.oy)*DECAL_CELL;
  const size=d.scale,aa=step*.68,range=2;
  const gx=Math.floor((ox+cx)/4),gz=Math.floor((oz+cz)/4);
  const random=(i:number)=>hash2(gx,gz,seed+653+i);
  const fracture=params.style===2?edgeFracture(random,size):null;
  const a=Math.floor(d.variant/2)*Math.PI/2,c=Math.cos(a),sn=Math.sin(a);
  for(let j=Math.max(0,Math.floor((cz-range)/step));j<=Math.min(S-1,Math.ceil((cz+range)/step));j++)
  for(let i=Math.max(0,Math.floor((cx-range)/step));i<=Math.min(S-1,Math.ceil((cx+range)/step));i++){
    const dx=(i+.5)*step-cx,dz=(j+.5)*step-cz;
    if(Math.max(Math.abs(dx),Math.abs(dz))>2)continue;
    const x=dx*c+dz*sn,y=-dx*sn+dz*c;
    const o=(j*S+i)*4;
    if(fracture){
      const {offsets,n,span}=fracture, t=(x+2)/span;
      if(t<0||t>=1)continue;
      const k=Math.floor(t*n);
      const sd=y-offsets[k]-(offsets[k+1]-offsets[k])*(t*n-k);
      const dist=Math.abs(sd), taper=(1-.56*t)*(1-smooth((t-.73)/.27));
      if(dist>=.39)continue;
      // 双纹理路径的底图为纯白。RGB 存浅色积尘，A 存同权重的有符号距离。
      // 缩图或双线性过滤后仍能还原中心线。旧的单纹理路径继续只印颜色。
      if(encodeCracks&&out[o]===255&&out[o+1]===255&&out[o+2]===255){
        const weight=taper*(1-smooth((dist-.12)/.27));
        const shade=255-Math.round(FRACTURE.srgbDrop*weight);
        out[o]=out[o+1]=out[o+2]=shade;
        const mask=(1-Math.pow((shade/255+.055)/1.055,2.4))/FRACTURE.linearDrop;
        out[o+3]=255*(1-mask*(FRACTURE.bias+FRACTURE.perMeter*sd));
      }else{
        const width=.081*taper;
        const cover=(1-smooth((dist-width+aa)/(2*aa)))*Math.min(1,width*2/step);
        const gain=1-.24*cover;
        out[o]*=gain;out[o+1]*=gain;out[o+2]*=gain;
      }
      continue;
    }
    const px=Math.abs(x),py=Math.abs(y);
    let dist=Infinity;
    if(params.style===0){
      dist=Math.min(lineDistance(px/size,py/size,.52,.88,.88,.88),lineDistance(px/size,py/size,.88,.52,.88,.88))*size;
    }else{
      // 两段沿板边的褪色标线，留空通行中心。
      dist=Math.min(lineDistance(x,y,-1.72,1.64,-.07,1.64),lineDistance(x,y,.27,1.64,1.61,1.64));
    }
    const width=.088*size;
    const cover=(1-smooth((dist-width+aa)/(2*aa)))*Math.min(1,width*2/step);
    if(cover<.001)continue;
    const paint=params.style===0?[177,158,111]:[190,192,185];
    const alpha=(.28+.35*hash2(i,j,seed+gz*13+gx))*cover;
    for(let k=0;k<3;k++)out[o+k]=out[o+k]*(1-alpha)+paint[k]*alpha;
  }
});
for(const [key,label,tiles,density,style,scale] of [
  ['scene_inspection','检修区域角标',['brick','cement_platform'],.018,0,[.85,1.15]],
  ['scene_guide','磨损导向标线',['brick','cement_platform'],.009,1,[.88,1.12]],
  ['scene_fracture','稀疏结构裂痕',['rock_platform','platform_sand','cement_platform','brick'],.022,2,[.82,1.12]],
] as const){
  registerDecal(new TileDecalBase({key,label,groups:[],placement:{tiles:[...tiles],
    hostRole:['ground','platform'],density,scaleRange:[...scale]},pattern:{fnId:'scene_mark',params:{style}}}));
}

// ============================================================
// 规划（地形生成完成后、预渲染前调用；纯函数零 three）
// ============================================================

/** 贴图散布网格：20×20 cell × 3m（与渲染契约的 decal 网格纹理一致） */
export const DECAL_GRID = 20;
export const DECAL_CELL = 3;

/** 单 chunk 贴图上限（预算闸门：超限丢弃，保帧不保密度） */
export const DECAL_BUDGET = 64;

export interface PlannedDecal {
  /** 贴图实例 key */
  decalKey: string;
  /** 所在 cell（网格坐标 0~19） */
  cellX: number;
  cellY: number;
  /** cell 内局部偏移（0~1） */
  ox: number;
  oy: number;
  /** 尺度（米） */
  scale: number;
  /** 变体（同种贴图不同形态；图案函数消费） */
  variant: number;
}

/** 规划上下文（保持纯函数可测） */
export interface DecalPlanContext {
  reserved?: Uint8Array;
  seed: number;
  cx: number;
  cz: number;
  /** 本 chunk 生效组（ChunkData.groupKey） */
  groupKey: string;
  /** 15×15 地块 id */
  blockTypes: Uint8Array;
}

/**
 * ★ 地形生成后散布贴图：逐 cell 判定 → 组/地块/角色过滤 → 加权抽贴图。
 * 确定性：所有随机来自 hash2(cell, salt)，同 seed 同 chunk 必复现。
 */
export function planChunkDecals(ctx: DecalPlanContext): PlannedDecal[] {
  const out: PlannedDecal[] = [];
  const defs=decalsForGroup(ctx.groupKey).filter(d=>d.placement.density>0);
  if(!defs.length)return out;
  // Use real tile coordinates. No decals straddling unrelated materials or tile edges.
  for(let z=0;z<15&&out.length<DECAL_BUDGET;z++)for(let x=0;x<15&&out.length<DECAL_BUDGET;x++){
    if(ctx.reserved?.[z*15+x])continue;
    const tile=tileById(ctx.blockTypes[z*15+x]);
    const eligible=defs.filter(d=>(!d.placement.tiles?.length||d.placement.tiles.includes(tile.key))&&d.placement.hostRole.includes(tile.genRole as DecalHostRole));
    const gx=ctx.cx*15+x,gz=ctx.cz*15+z;
    let r=hash2(gx,gz,ctx.seed+9502);
    let pick:TileDecalBase|undefined;
    for(const d of eligible){r-=d.placement.density*16/9;if(r<0){pick=d;break;}}
    if(!pick)continue;
    const lx=x*4+2,lz=z*4+2,cellX=Math.floor(lx/DECAL_CELL),cellY=Math.floor(lz/DECAL_CELL);
    // 同一段路面留出完整的板材，避免相邻两格同时出现平行裂痕。
    if(pick.key==='scene_fracture'&&out.some(d=>d.decalKey===pick.key&&
      Math.abs(lx-(d.cellX+d.ox)*DECAL_CELL)+Math.abs(lz-(d.cellY+d.oy)*DECAL_CELL)<4.01))continue;
    const [lo,hi]=pick.placement.scaleRange;
    let variant=Math.floor(hash2(gx,gz,ctx.seed+9507)*8);
    // 错缝铺石每隔一排会跨过地块左右边界。沿上下通缝起裂，避开半块砖的中线。
    let scale=lo+(hi-lo)*hash2(gx,gz,ctx.seed+9506);
    if(tile.key==='brick'&&pick.key==='scene_fracture'){
      variant|=2;
      scale*=.60; // 最长 1.94 米，在下一排灰缝前收住。
    }
    out.push({decalKey:pick.key,cellX,cellY,ox:lx/DECAL_CELL-cellX,oy:lz/DECAL_CELL-cellY,
      scale,variant});
  }
  return out;
}

// ============================================================
// 烘焙侧印章入口（预渲染时把贴图印进 albedo；Worker 可用）
// ============================================================

/** 把一批贴图印进 albedo 缓冲（各实例经基类 stampInto 调度到图案函数） */
export function applyDecalStamps(
  out: Uint8ClampedArray,
  S: number,
  originX: number, originZ: number,
  decals: PlannedDecal[],
  seed: number,
  encodeCracks=false,
): void {
  if (decals.length === 0) return;
  for (const d of decals) {
    const decal = decalByKey(d.decalKey);
    if (!decal) continue;
    decal.stampInto(out, S, originX, originZ, d, seed, encodeCracks);
  }
}
