// ============================================================
// PassTable —— 可行性表（**敌人消费收敛层**；《RTS架构.md》§6.0）
// ============================================================
// ★ 表管线（真相源 → 消费层；用户定 2026-09-25）：
//   地形生成（Tiles 地块类型 + ChunkGenerator 高度场）
//     → Refinements.finalRuling（边裁决唯一出口：weld=坡 / cliff=硬边；水全向/30%产坡/围裙）
//     → **本表 = 敌人消费收敛**：每格 高度 + 四向有向边（can/drop/climb）+ 水 + 坑墙
//     → 寻路（LocalStep/Route 只读本表）/ 移动内核（CharacterCore 经 TerrainProbe）
//   · 地形语义表（TerrainSemantics）是**另一条消费线**（战术偏好；不决定能不能走）。
//   · 动态破坏（HoleMask/HoleTable：挖掘/战壕）**不是地块类型**，与本表的坑（pit）无关。
// ★ 消费语义（不是改地形裁决）：
//   · weld（坡）  → 双向可行；净升 > 阈值 → 每边 `climb` 位（执行层必须走程序化爬坡）
//   · cliff（硬边）→ |净落差| ≤ EDGE_CLIFF_BAND(0.6) 可走（小落差无视）；> 0.6 **只下不上**
//   · 坑（地块类型 pit）→ **墙**（目标口径；现状：致死坑双向禁，非致死坑待实施）
// ★ 纪律：只经 `finalRuling` 读取（不自行改判）；E/S 计算 + W/N 镜像 → 两侧对应边对称。
// ============================================================
// 地形高度的**纯函数**；每格记满**五个值**（用户定）：
//   ① 自身高度 h
//   ②③④⑤ 四向边（E/W/S/N）各记：可走 0/1 + 净落差（米，带符号）
//
// ★ 边型 = **地形表裁决**（用户定 2026-09-24；《地形与渲染管线架构.md》weld/cliff）：
//   · 坡面（weld：水/坑无条件焊 + 30% 大落差产坡 + smoothDirs）→ **普通可行边**（双向，不特殊处理）
//   · 硬边（cliff）特殊处理：
//       - 坑（**地块类型 pit**；≠战壕）→ 绝对墙（双向禁；weld 也当墙——用户定 2026-09-25）
//       - |落差| ≤ EDGE_CLIFF_BAND  → 可走（平地地块间也都是硬边，零落差必须能走）
//       - 落差 > 豁免 → **上不可行（墙）、下可行**
//   裁决源 = 渲染同源（RasterMap.chunkSource 的 refined BlockSource → finalRuling），4m 块 = 4m 格对齐。
//
// 预计算：chunk 生成/落地时顺产，一次构建；工事/挖掘不重建。
// 运行时不采样，只读边值（O(1)）。
// ============================================================

import { DANGER } from '../SwarmDanger';
import { samplerFor } from '../../../services/map/TerrainSampler';
import { RasterMap } from '../../../services/map/RasterMap';
import { finalRuling, EDGE_CLIFF_BAND, type EdgeRuling } from '../../../services/map/Refinements';
/** ★ 上坡点余量（米；用户定 2026-09-26）：上坡点标在**坡面前**此距离（低侧法线上） */
const CLIMB_MARGIN = 2;
/** ★ 落点余量（米；用户定 2026-09-26）：落点在坡面**过去**此距离（顶侧法线上） */
const CLIMB_LAND = 1.5;   // ★ 用户定：上坡点在坡面前 **2m**（再靠后 1m）
/** ★ 爬坡位判定阈值（米，净升）：坡面（weld）净升超过此值 → 标"必须程序化爬坡" */
const CLIMB_MARK_RISE = EDGE_CLIFF_BAND;
import { BLOCK_SIZE, BLOCKS_PER_SIDE } from '../../../services/map/ChunkGenerator';
import { REGION_CHUNKS,landformForChunk } from '../../../services/map/WorldLandforms';

const CELL = 4;
/** 格↔块换算（CELL = BLOCK_SIZE = 4 → 1:1 对齐） */
const BLOCKS_PER_CELL = BLOCK_SIZE / CELL;
/** 方向索引：E/W/S/N */
const DIR_E = 0, DIR_W = 1, DIR_S = 2, DIR_N = 3;
/** 方向向量（与索引同序） */
const DVX = [1, -1, 0, 0] as const;
const DVZ = [0, 0, 1, -1] as const;

export class PassTable {
  /** 格原点（世界坐标；cell(ix,iz) 中心 = ox + ix*CELL + CELL/2） */
  private ox = 0;
  private oz = 0;
  private side = 0;
  /** ① 自身高度（格心；浮点） */
  private h = new Float32Array(0);
  /** ②-⑤ 四向边可走（n*4：E/W/S/N） */
  private can = new Uint8Array(0);
  /** ②-⑤ 四向边净落差（n*4；米，带符号：正 = 该向升高） */
  private drop = new Float32Array(0);
  /** 水域格（可走；寻路加价用） */
  private water = new Uint8Array(0);
  // 只记录地图自带的致死深坑。可挖战壕、掩体、水面不改变静态连通性。
  private lethal = new Uint8Array(0);
  // 双向边收为连通片，剩下的单向落差保留方向。所有查询共用本代地形。
  private region = new Int32Array(0);
  private readonly drops: number[] = [];
  private readonly exits = new Map<number, Set<number>>();
  private readonly reached = new Set<number>();
  private reachStart = -1;

  /** ★ 爬坡位（用户定 2026-09-24）：weld（坡面）且该向净升 > CLIMB_MARK_RISE → 必须"程序化爬坡" */
  private climb = new Uint8Array(0);
  /** ★ 坡边显式标注（B1，用户定 2026-09-25）：该向边 = weld（坡）→ 1；cliff（硬边）→ 0。
   *  E/S 计算、W/N 镜像（两侧对应边同值）——寻路/移动不再靠坡度/落差猜。 */
  private weld = new Uint8Array(0);
  /** ★★ 上坡位置预处理（用户定 2026-09-26）：每条可爬边的**连续段**（按坡宽）→
   *  段中心、坡面前 CLIMB_MARGIN 米（低侧法线）标"上坡点"。寻路上高台**只能经这些点**。 */
  /** ★ 上坡点表（构建期预处理；寻路/执行/可视化读） */
  climbRuns: { x: number; z: number; ux: number; uz: number; width: number; rise: number; lx: number; lz: number }[] = [];
  private climbRun = new Int16Array(0);   // per(cell*4+dir) → climbRuns 下标；-1 = 非上坡点
  ready = false;
  /** ★ 表代次（每次 beginBuild 自增）：外部批量缓存（如可达域 BFS）据此失效 */
  gen = 0;
  /** 建表统计（探针） */
  readonly stats = { cells: 0, edges: 0, abs: 0, oneWay: 0, open: 0, ms: 0 };

  /** ★ 分片构建状态（触地期按帧预算预构建；-1 空闲） */
  private bPhase = -1;   // 0=①行 1=②-⑤行 2=收尾
  private bIz = 0;
  private bT0 = 0;
  private bRaster: RasterMap | null = null;
  // 舰船在洞山上方着陆时，仅该区域的主战场取岩顶。洞内事件仍用独立的洞底表。
  private roofZone?: { x:number; z:number; span:number };
  private roofs = new Uint8Array(0);
  private stairs=new Uint8Array(0);
  private sourceRaster:RasterMap|null=null;
  private roofOverride?:{x:number;z:number;span:number;minY:number};
  private readonly upperViews=new Map<string,{table:PassTable;portal:{x:number;y:number;z:number};below:{x:number;z:number};stamp:number}|null>();
  /** Sparse secondary view only for a real authored keep. Ordinary maps still use the existing single grid. */
  private upperViewFor(x:number,z:number){
    const r=this.sourceRaster;
    if(this.roofOverride||!r||r.terrainVersion!==2)return null;
    const size=BLOCK_SIZE*BLOCKS_PER_SIDE,cx=Math.floor(x/size),cz=Math.floor(z/size);
    const cd=r.getChunkData(cx,cz);
    if(!cd?.landform||cd.presetKey!=='ruins')return null;
    const rx=Math.floor(cx/REGION_CHUNKS),rz=Math.floor(cz/REGION_CHUNKS),key=rx+','+rz;
    let view=this.upperViews.get(key);
    if(view===undefined){
      const plan=landformForChunk(r.worldSeed,cx,cz,BLOCKS_PER_SIDE);
      let portal:{x:number;y:number;z:number}|undefined,below:{x:number;z:number}|undefined;
      if(plan?.kind==='ruins')for(let bz=rz*60;bz<rz*60+60;bz++)for(let bx=rx*60;bx<rx*60+60;bx++){
        const c=plan.sample(bx,bz);
        if(c.stair===9)portal={x:bx*4+2,y:c.height,z:bz*4+2};
        if(c.stair===8)below={x:bx*4+2,z:bz*4+2};
      }
      if(portal&&below){
        const table=new PassTable();
        table.roofOverride={x:portal.x-20,z:portal.z-20,span:40,minY:portal.y-.6};
        table.build(r,portal.x,portal.z,20);
        view={table,portal,below,stamp:-1};
      }else view=null;
      this.upperViews.set(key,view);
    }
    if(!view)return null;
    const p=view.portal;
    let stamp=0;
    for(let cx=Math.floor((p.x-20)/size);cx<=Math.floor((p.x+20)/size);cx++)
      for(let cz=Math.floor((p.z-20)/size);cz<=Math.floor((p.z+20)/size);cz++)stamp+=r.roofBreachCount(cx,cz);
    if(view.stamp!==stamp){if(view.stamp>=0)view.table.build(r,p.x,p.z,20);view.stamp=stamp;}
    return view;
  }
  upperAt(x:number,z:number,y:number|undefined){
    if(y===undefined||y<14.4)return null;
    const view=this.upperViewFor(x,z),r=this.sourceRaster;if(!view||!r)return null;
    const h=view.table.heightAt(x,z);
    // Check live support too: breached roofs are never navigable even if a static plan is cached.
    const live=r.surfaceHeightAtFor(x,z,y);
    return view.table.canStand(x,z)&&h>=view.portal.y-.6&&y>=h-.6&&Math.abs(live-h)<1.5?view:null;
  }
  layerAt(x:number,z:number,y?:number):PassTable{return this.upperAt(x,z,y)?.table??this;}
  /** The only layer exchange is the physical top stair. */
  layerForLeg(x:number,z:number,y:number|undefined,tx:number,tz:number,layer?:'floor'|'roof'):PassTable{
    if(layer==='floor')return this;
    const upper=this.upperAt(x,z,y)??(layer==='roof'?this.upperViewFor(tx,tz):null);
    if(!upper)return this;
    const p=upper.portal,b=upper.below;
    if(layer!=='roof'&&Math.floor(x/4)===Math.floor(p.x/4)&&Math.floor(z/4)===Math.floor(p.z/4)&&
      Math.floor(tx/4)===Math.floor(b.x/4)&&Math.floor(tz/4)===Math.floor(b.z/4))return this;
    return upper.table;
  }
  reachableLayer(sx:number,sz:number,sy:number|undefined,gx:number,gz:number,gy:number|undefined):boolean{
    const a=this.upperAt(sx,sz,sy),b=this.upperAt(gx,gz,gy);
    if(gy!==undefined&&gy>=14.4&&!b&&Math.abs(this.heightAt(gx,gz)-gy)>1.5&&this.upperViewFor(gx,gz))return false;
    if(a&&a===b)return a.table.reachable(sx,sz,gx,gz);
    if(a&&!a.table.reachable(sx,sz,a.portal.x,a.portal.z))return false;
    if(b&&!b.table.reachable(b.portal.x,b.portal.z,gx,gz))return false;
    return this.reachable(a?.portal.x??sx,a?.portal.z??sz,b?.portal.x??gx,b?.portal.z??gz);
  }

  /** 建表（同步一次跑完；切工事/挖掘不重建） */
  build(raster: RasterMap, cx: number, cz: number, r: number, docked = false): void {
    this.beginBuild(raster, cx, cz, r, docked);
    while (!this.stepBuild(1e9)) { /* 同步跑完 */ }
  }

  /** ★ 分片：开始（分配/复位；随后 stepBuild 逐行推进） */
  beginBuild(raster: RasterMap, cx: number, cz: number, r: number, docked = false): void {
    this.bT0 = performance.now();
    this.sourceRaster=raster;this.upperViews.clear();
    this.gen++;
    this.exits.clear(); this.drops.length = 0; this.reached.clear(); this.reachStart = -1;
    // ★ 格对齐块格（4m=块）：格心即块心 → 高度/角色/裁决与地形表 1:1（用户定 2026-09-24）
    this.ox = Math.floor((cx - r) / CELL) * CELL;
    this.oz = Math.floor((cz - r) / CELL) * CELL;
    this.side = Math.floor((r * 2) / CELL) + 1;
    const n = this.side * this.side;
    const size=BLOCK_SIZE*BLOCKS_PER_SIDE, span=size*REGION_CHUNKS;
    const dock = docked && raster.getChunkData(Math.floor(cx/size),Math.floor(cz/size));
    this.roofZone = this.roofOverride??(dock && dock.landform && dock.presetKey==='cave'
      && raster.surfaceHeightAtFor(cx,cz,Infinity)>0
      ? {x: Math.floor(cx/span)*span,z: Math.floor(cz/span)*span,span} : undefined);
    this.roofs = new Uint8Array(this.roofZone ? n : 0);
    this.stairs=new Uint8Array(n);
    if (this.can.length !== n * 4) {
      this.can = new Uint8Array(n * 4);
      this.drop = new Float32Array(n * 4);
      this.h = new Float32Array(n);
      this.water = new Uint8Array(n);
      this.lethal = new Uint8Array(n);
      this.region = new Int32Array(n);
      this.climb = new Uint8Array(n * 4);
      this.weld = new Uint8Array(n * 4);
    } else {
      this.can.fill(0);
      this.drop.fill(0);
      this.h.fill(0);
      this.water.fill(0);
      this.climb.fill(0);
      this.weld.fill(0);
    }
    const st = this.stats;
    st.cells = n; st.edges = 0; st.abs = 0; st.oneWay = 0; st.open = 0;
    this.ready = false;
    this.bRaster = raster;
    this.bPhase = 0;
    this.bIz = 0;
  }

  /** ★ 分片：推进（rowBudget 行/次）；返回是否完成 */
  stepBuild(rowBudget: number): boolean {
    const raster = this.bRaster;
    if (this.bPhase === 0) {
      if (!raster) return true;
      const sampler = samplerFor(raster);
      const end = Math.min(this.side, this.bIz + Math.max(1, rowBudget));
      for (; this.bIz < end; this.bIz++) {
        const iz = this.bIz;
        for (let ix = 0; ix < this.side; ix++) {
          const i = iz * this.side + ix;
          const wx = this.ox + ix * CELL + CELL / 2;
          const wz = this.oz + iz * CELL + CELL / 2;
          let hh = sampler.heightAt(raster, wx, wz);
          const cx=Math.floor(wx/(BLOCK_SIZE*BLOCKS_PER_SIDE)),cz=Math.floor(wz/(BLOCK_SIZE*BLOCKS_PER_SIDE));
          const cd=raster.getChunkData(cx,cz);
          if(cd?.stairOrder)
            this.stairs[i]=cd.stairOrder[(Math.floor(wz/BLOCK_SIZE)-cz*BLOCKS_PER_SIDE)*BLOCKS_PER_SIDE+Math.floor(wx/BLOCK_SIZE)-cx*BLOCKS_PER_SIDE];
          const roof=this.roofZone;
          if (roof && wx>=roof.x && wz>=roof.z && wx<roof.x+roof.span && wz<roof.z+roof.span) {
            const top=raster.surfaceHeightAtFor(wx,wz,Infinity);
            if (top>hh && (!this.roofOverride||top>=this.roofOverride.minY)) { this.roofs[i]=1; hh=top; }
          }
          this.h[i] = hh;
          this.region[i] = i;
          const role = sampler.roleAt(raster, wx, wz);
          this.lethal[i] = (role === 'pit' && hh < DANGER.PIT_H)||(this.roofOverride&&hh<this.roofOverride.minY) ? 1 : 0;
          if (role === 'liquid') this.water[i] = 1;
        }
      }
      if (this.bIz < this.side) return false;
      this.bPhase = 1; this.bIz = 0;
    }
    if (this.bPhase === 1) {
      if (!raster) return true;
      const end = Math.min(this.side, this.bIz + Math.max(1, rowBudget));
      for (; this.bIz < end; this.bIz++) {
        const iz = this.bIz;
        for (let ix = 0; ix < this.side; ix++) {
          const i = iz * this.side + ix;
          if (ix + 1 < this.side) {
            const j = i + 1;
            const [fwd, rev, dropQ, kind, cf, cr, wf] = this.edge(raster, ix, iz, i, j, this.h[i], this.h[j], DIR_E);
            this.connect(i, j, fwd, rev);
            this.setDir(i, DIR_E, fwd, dropQ);
            this.setDir(j, DIR_W, rev, -dropQ);
            this.climb[i * 4 + DIR_E] = cf ? 1 : 0;
            this.climb[j * 4 + DIR_W] = cr ? 1 : 0;
            this.weld[i * 4 + DIR_E] = wf ? 1 : 0;
            this.weld[j * 4 + DIR_W] = wf ? 1 : 0;   // ★ 两侧对应边同值（B1）
            this.count(kind);
          }
          if (iz + 1 < this.side) {
            const k = i + this.side;
            const [fwd, rev, dropQ, kind, cf, cr, wf] = this.edge(raster, ix, iz, i, k, this.h[i], this.h[k], DIR_S);
            this.connect(i, k, fwd, rev);
            this.setDir(i, DIR_S, fwd, dropQ);
            this.setDir(k, DIR_N, rev, -dropQ);
            this.climb[i * 4 + DIR_S] = cf ? 1 : 0;
            this.climb[k * 4 + DIR_N] = cr ? 1 : 0;
            this.weld[i * 4 + DIR_S] = wf ? 1 : 0;
            this.weld[k * 4 + DIR_N] = wf ? 1 : 0;   // ★ 两侧对应边同值（B1）
            this.count(kind);
          }
        }
      }
      if (this.bIz < this.side) return false;
      this.bPhase = 2;
    }
    if (this.bPhase === 2) {
      this.buildClimbRuns();
      for (let k = 0; k < this.drops.length; k += 2) {
        const a = this.root(this.drops[k]), b = this.root(this.drops[k + 1]);
        if (a === b) continue;
        let set = this.exits.get(a);
        if (!set) this.exits.set(a, set = new Set());
        set.add(b);
      }
      this.drops.length = 0;   // ★ 上坡位置预处理（坡宽 + 段中心 + 前 CLIMB_MARGIN）
      this.ready = true;
      this.stats.ms = +(performance.now() - this.bT0).toFixed(1);
      this.bPhase = -1;
      this.bRaster = null;
      return true;
    }
    return this.bPhase === -1;
  }

  /** 一条边（i→j）：返回 [正向可走, 反向可走, 净落差(米), 分类(0 开放/1 绝对/2 单向),
   *  正向爬坡位, 反向爬坡位, **坡(weld)边**]（爬坡位 = weld 且净升 > CLIMB_MARK_RISE）
   *  ★ 裁决 = 地形表（weld=坡 → 普通可行；cliff=硬边 → 特殊处理）。 */
  private edge(
    raster: RasterMap, ix: number, iz: number,
    i: number, j: number, hA: number, hB: number, dir: 0 | 1 | 2 | 3,
  ): [boolean, boolean, number, number, boolean, boolean, boolean] {
    const net = hB - hA;
    if (this.lethal[i] || this.lethal[j]) return [false, false, net, 1, false, false, false];
    // 顶板与山脊齐平，可从外坡走上去。忽略下层洞道的焊边，禁止从洞口穿顶。
    if (this.roofs[i] || this.roofs[j]) {
      if (Math.abs(net)<=EDGE_CLIFF_BAND) return [true,true,net,0,false,false,false];
      return [false,false,net,1,false,false,false];
    }
    // Stair side walls are not navigation portals. In the lower layer only
    // consecutive authored landings connect, with the first step joined to its hall.
    const sa=this.stairs[i],sb=this.stairs[j];
    if(!this.roofOverride&&(sa>1||sb>1)&&!(sa&&sb&&Math.abs(sa-sb)===1))
      return [false,false,net,1,false,false,false];
    // ★ 地形表裁决（与渲染同源）：4m 格 = 4m 块，直接问该块边
    const bx = Math.floor(this.ox / BLOCK_SIZE) + ix * BLOCKS_PER_CELL;
    const bz = Math.floor(this.oz / BLOCK_SIZE) + iz * BLOCKS_PER_CELL;
    const ruling: EdgeRuling = finalRuling(
      raster.chunkSource(Math.floor(bx / BLOCKS_PER_SIDE), Math.floor(bz / BLOCKS_PER_SIDE)),
      bx, bz, dir,
    );
    // 坡面（weld）= 普通可行边（用户定：不特殊处理，双向可走）——净升 > 阈值 = 爬坡位
    if (ruling === 'weld') {
      return [true, true, net, 0, net > CLIMB_MARK_RISE, -net > CLIMB_MARK_RISE, true];
    }

    // 台座、围裙会使格心高差小于墙边高差。只在可能享受台阶豁免的非平硬边
    // 补采边中点两侧，避开按格心缓存的 sampler；运行时仍然只查表。
    let rise = net;
    if (net !== 0 && Math.abs(net) <= EDGE_CLIFF_BAND + 1e-6) {
      const dx = DVX[dir], dz = DVZ[dir];
      const x = this.ox + (ix + 0.5 + dx * 0.5) * CELL;
      const z = this.oz + (iz + 0.5 + dz * 0.5) * CELL;
      const edgeRise = raster.surfaceHeightAt(x + dx * 0.05, z + dz * 0.05)
        - raster.surfaceHeightAt(x - dx * 0.05, z - dz * 0.05);
      if (Math.abs(edgeRise) > Math.abs(net)) rise = edgeRise;
    }
    if (Math.abs(rise) <= EDGE_CLIFF_BAND + 1e-6) return [true, true, net, 0, false, false, false];
    return [rise < 0, rise > 0, net, 2, false, false, false];
  }

  private root(i: number): number {
    const r = this.region;
    while (i !== r[i]) { r[i] = r[r[i]]; i = r[i]; }
    return i;
  }

  private connect(i: number, j: number, forward: boolean, reverse: boolean): void {
    if (forward && reverse) {
      const a = this.root(i), b = this.root(j);
      if (a !== b) this.region[Math.max(a, b)] = Math.min(a, b);
    } else if (forward) this.drops.push(i, j);
    else if (reverse) this.drops.push(j, i);
  }

  /** 与寻路共用有向边。合法斜步必须也能拆成正交两步，所以不改变连通片。 */
  reachable(sx: number, sz: number, gx: number, gz: number): boolean {
    const a = this.cellAt(sx, sz), b = this.cellAt(gx, gz);
    if (a < 0 || b < 0 || this.lethal[a] || this.lethal[b]) return false;
    const from = this.root(a), to = this.root(b);
    if (from === to) return true;
    if (this.reachStart !== from) {
      this.reachStart = from;
      this.reached.clear(); this.reached.add(from);
      for (const r of this.reached) {
        const adj = this.exits.get(r);
        if (adj) for (const next of adj) this.reached.add(next);
      }
    }
    return this.reached.has(to);
  }

  /** 双向连通分区只在本次建表内稳定，表外和静态禁区无分区。 */
  regionAt(x: number, z: number): number {
    const i = this.cellAt(x, z);
    return i < 0 || this.lethal[i] ? -1 : this.root(i);
  }

  canStand(x: number, z: number): boolean {
    const i = this.cellAt(x, z);
    return i >= 0 && !this.lethal[i];
  }

  private setDir(i: number, d: number, ok: boolean, dropM: number): void {
    this.can[i * 4 + d] = ok ? 1 : 0;
    this.drop[i * 4 + d] = dropM;
  }

  private count(kind: number): void {
    this.stats.edges++;
    if (kind === 1) this.stats.abs++;
    else if (kind === 2) this.stats.oneWay++;
    else this.stats.open++;
  }

  /** ★★ 上坡位置预处理（用户定 2026-09-26）：**按连续坡的宽度**取上坡点——
   *  对每条**可爬坡边**，沿其**切向**找连续段（同朝向的整条坡 = 一段，宽度=段内格数），
   *  取**段中心**，在**坡面前 CLIMB_MARGIN 米**（低侧法线）标上坡点；不同朝向各自成段。
   *  寻路上高台只能经这些上坡点（`climbRunAt`）。 */
  private buildClimbRuns(): void {
    const n = this.side * this.side;
    this.climbRun = new Int16Array(n * 4).fill(-1);
    this.climbRuns = [];
    for (let iz = 0; iz < this.side; iz++) {
      for (let ix = 0; ix < this.side; ix++) {
        const i = iz * this.side + ix;
        for (let d = 0; d < 4; d++) {
          if (this.climb[i * 4 + d] !== 1 || this.climbRun[i * 4 + d] !== -1) continue;
          // 切向（垂直于法线）：E/W → z 轴；S/N → x 轴
          const tax = d >= 2 ? 1 : 0, taz = d < 2 ? 1 : 0;
          // 回退到段首
          let x0 = ix, z0 = iz;
          for (;;) {
            const px2 = x0 - tax, pz2 = z0 - taz;
            if (px2 < 0 || pz2 < 0 || px2 >= this.side || pz2 >= this.side) break;
            const pi = pz2 * this.side + px2;
            if (this.climb[pi * 4 + d] !== 1 || this.climbRun[pi * 4 + d] !== -1) break;
            x0 = px2; z0 = pz2;
          }
          // 前探段长（占位标记）
          const idx = this.climbRuns.length;
          const cells: number[] = [];
          let x = x0, z = z0;
          while (x >= 0 && z >= 0 && x < this.side && z < this.side) {
            const ci = z * this.side + x;
            if (this.climb[ci * 4 + d] !== 1 || this.climbRun[ci * 4 + d] !== -1) break;
            this.climbRun[ci * 4 + d] = idx;
            cells.push(ci);
            x += tax; z += taz;
          }
          const mid = cells[Math.floor(cells.length / 2)] as number;
          const mix = mid % this.side, miz = (mid - mix) / this.side;
          const ccx = this.ox + mix * CELL + CELL / 2;
          const ccz = this.oz + miz * CELL + CELL / 2;
          const ux = DVX[d], uz = DVZ[d];
          this.climbRuns.push({
            x: ccx + ux * (CELL / 2 - CLIMB_MARGIN), z: ccz + uz * (CELL / 2 - CLIMB_MARGIN),
            ux, uz, width: cells.length,
            rise: Math.max(...cells.map((ci) => this.drop[ci * 4 + d])),
            lx: ccx + ux * (CELL / 2 + CLIMB_LAND), lz: ccz + uz * (CELL / 2 + CLIMB_LAND),
          });
        }
      }
    }
  }

  /** ★ 上坡点查询（该格所属**连续坡**的上坡点：段中心、坡面前 CLIMB_MARGIN；无 → null） */
  climbRunAt(x: number, z: number, dx: number, dz: number): { x: number; z: number; ux: number; uz: number; width: number; rise: number; lx: number; lz: number } | null {
    if (!this.ready) return null;
    const c = this.cellAt(x, z);
    if (c < 0) return null;
    // ★ 斜向口径：任一分量轴上查到 climb 位即认（不得只看主轴——否则斜向步漏坡点）
    const pick = (d: number): number => (this.climb[c * 4 + d] === 1 ? this.climbRun[c * 4 + d] : -1);
    let k = -1;
    if (dx > 0) k = pick(DIR_E);
    if (k < 0 && dx < 0) k = pick(DIR_W);
    if (k < 0 && dz > 0) k = pick(DIR_S);
    if (k < 0 && dz < 0) k = pick(DIR_N);
    return k < 0 ? null : (this.climbRuns[k] ?? null);
  }

  /** 窗口界（格坐标；可行性寻路 BFS 用） */
  bounds(): { ox: number; oz: number; side: number } {
    return { ox: Math.floor(this.ox / CELL), oz: Math.floor(this.oz / CELL), side: this.side };
  }

  private cellAt(x: number, z: number): number {
    if (!this.ready || !Number.isFinite(x) || !Number.isFinite(z)) return -1;
    const ix = Math.floor((x - this.ox) / CELL);
    const iz = Math.floor((z - this.oz) / CELL);
    if (ix < 0 || iz < 0 || ix >= this.side || iz >= this.side) return -1;
    return iz * this.side + ix;
  }

  /** 可走判定（世界坐标；dx,dz ∈ {-1,0,1}，斜向需两条正交分量均可走）。
   *  表外、未就绪和天然深坑均不放行。 */
  canStep(x: number, z: number, dx: number, dz: number): boolean {
    const i = this.cellAt(x, z);
    if (i < 0 || this.lethal[i]) return false;
    const b = i * 4;
    if (dx > 0 && this.can[b + DIR_E] === 0) return false;
    if (dx < 0 && this.can[b + DIR_W] === 0) return false;
    if (dz > 0 && this.can[b + DIR_S] === 0) return false;
    if (dz < 0 && this.can[b + DIR_N] === 0) return false;
    if (dx && dz) {
      const ix = i + Math.sign(dx), iz = i + Math.sign(dz) * this.side;
      if (!this.can[ix * 4 + (dz > 0 ? DIR_S : DIR_N)] ||
          !this.can[iz * 4 + (dx > 0 ? DIR_E : DIR_W)] ||
          this.h[ix + iz - i] > this.h[i]) return false;
    }
    return true;
  }

  /** ★ 坡边（B1，用户定 2026-09-25）：该向边是否 weld（坡）——两侧对应边同值；只读 */
  weldAt(x: number, z: number, dx: number, dz: number): boolean {
    const i = this.cellAt(x, z);
    if (i < 0) return false;
    const b = i * 4;
    if (dx > 0 && this.weld[b + DIR_E] === 1) return true;
    if (dx < 0 && this.weld[b + DIR_W] === 1) return true;
    if (dz > 0 && this.weld[b + DIR_S] === 1) return true;
    if (dz < 0 && this.weld[b + DIR_N] === 1) return true;
    return false;
  }

  /** ★ 爬坡位（用户定 2026-09-24）：该向是否"必须程序化爬坡"（坡面且净升 > 阈值） */
  climbAt(x: number, z: number, dx: number, dz: number): boolean {
    const i = this.cellAt(x, z);
    if (i < 0) return false;
    const b = i * 4;
    if (dx > 0 && this.climb[b + DIR_E] === 1) return true;
    if (dx < 0 && this.climb[b + DIR_W] === 1) return true;
    if (dz > 0 && this.climb[b + DIR_S] === 1) return true;
    if (dz < 0 && this.climb[b + DIR_N] === 1) return true;
    return false;
  }

  /** 净落差（米；dx,dz 为方向）——供代价/减速读；表外/未就绪 → 0
   *  ★ 斜向：取两轴中更陡的一轴（原来只读 E/W → 上坡惩罚漏算，斜向上坡被低估） */
  dropAt(x: number, z: number, dx: number, dz: number): number {
    const i = this.cellAt(x, z);
    if (i < 0) return 0;
    const b = i * 4;
    if (dx !== 0 && dz !== 0) {
      const a = dx > 0 ? this.drop[b + DIR_E] : this.drop[b + DIR_W];
      const c = dz > 0 ? this.drop[b + DIR_S] : this.drop[b + DIR_N];
      return Math.abs(a) >= Math.abs(c) ? a : c;
    }
    if (dx > 0) return this.drop[b + DIR_E];
    if (dx < 0) return this.drop[b + DIR_W];
    if (dz > 0) return this.drop[b + DIR_S];
    if (dz < 0) return this.drop[b + DIR_N];
    return 0;
  }

  /** 自身高度（格心；表外 → NaN） */
  heightAt(x: number, z: number): number {
    const i = this.cellAt(x, z);
    return i < 0 ? NaN : this.h[i];
  }

  /** 水域格（可走；寻路加价） */
  waterAt(x: number, z: number): boolean {
    const i = this.cellAt(x, z);
    return i >= 0 && this.water[i] === 1;
  }

  clear(): void {
    this.roofZone=undefined;this.sourceRaster=null;this.upperViews.clear();
    this.roofs=new Uint8Array(0);this.stairs=new Uint8Array(0);
    this.ready = false;
    this.side = 0;
    this.region = new Int32Array(0); this.lethal = new Uint8Array(0);
    this.exits.clear(); this.reached.clear(); this.drops.length = 0; this.reachStart = -1;
    this.can = new Uint8Array(0);
    this.drop = new Float32Array(0);
    this.h = new Float32Array(0);
    this.water = new Uint8Array(0);
    this.climb = new Uint8Array(0);
    this.climbRun = new Int16Array(0);
    this.climbRuns = [];
    this.weld = new Uint8Array(0);
  }
}
