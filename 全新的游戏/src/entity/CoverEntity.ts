// ============================================================
// CoverEntity —— 城墙 / 墙（StructureEntity 子类；《敌人管线设计.md》§1.3 L2 工件）
// ============================================================
// 形态：墙高 4.5m / 宽 4m / 厚 0.8m，顶板 4m × 4m × 0.32m。城墙 = 正面竖向射击孔（宽 0.5 / 高 1.0~1.5）+ 光环；墙 = 实心。
// 碰撞：复合长方体 = 下段 + 上段 + 左右立柱 —— 只有穿过孔带才能命中后方
//       （复用 BodyOptions.extraColliders，与舰船分段同一套基建）。
// 建造：buildProgress 0→1 插值长高（渲染器消费）；施工期可被打断（玩法层控制）。
// 摧毁：走 applyDamage（StructureEntity 覆写，不发 killed / 不计击杀）。
// 来源：敌方杂兵施工（owner='enemy'）/ 玩家道具发射落地（owner='player'）。
// ★ 城墙光环（2026-09-19）：范围内墙体持续修复 + 生命上限（跟随玩家生命）+ 防御。
// ============================================================

import type { MapPlacementRecord } from '../core/MapPlacementRecord';
import type * as THREE from 'three';
import { SLAB_ICON_URL, buildSize, type CoverVariant } from '../config/coverGeometry';
import { StructureEntity, type StructureOptions } from './StructureEntity';
import type { EntityManager } from './EntityManager';
import { addStaticObstacleRect, removeStaticObstacle } from '../services/physics/StaticObstacleRegistry';
import { HealthBar, FRIENDLY_HEALTH_COLOR } from '../services/fx/HealthBar';
import { GROUP_WALL, GROUP_COVER_PLAYER, GROUP_COVER_SOLID } from '../services/physics/PhysicsWorld';
import {
  CoverRenderer,
  COVER_W, COVER_H, COVER_T, COVER_SLIT_W, COVER_SLIT_Y0, COVER_SLIT_Y1,
} from '../services/render/CoverRenderer';

/** 城墙/墙生命值（走 applyDamage 口径；可被拆） */
export const COVER_HP = 400;
/** ★ 城墙光环（2026-09-19）：范围内墙体持续修复 + 上限提升（跟随玩家生命）+ 防御加成。
 *  ★ 2026-09-19 二次定调：**多个城墙可叠加**（每座城墙各贡献一份），城墙之间/对墙一视同仁。 */
export const WALL_AURA_R = 10;
/** 每座城墙的上限提升 = 玩家最大生命 × 该比例（多座城墙相加） */
export const WALL_AURA_HP_RATIO = 0.8;
/** 每座城墙的防御加成（多座城墙相加） */
export const WALL_AURA_DEF = 6;
/** 每座城墙的持续修复速度（HP/秒；多座城墙相加） */
export const WALL_AURA_HEAL = 25;
/** ★ 玩家在城墙附近此半径内开枪 → 子弹"无视墙"（防贴墙被自己的墙挡；远距离照常命中） */
export const WALL_IGNORE_R = 4;
/** 玩家部署的默认成型时长（秒；插值长高） */
export const COVER_DEPLOY_BUILD_TIME = 0.6;

export interface CoverOptions {
  x: number; y: number; z: number;
  /** 朝向（弧度；局部 +Z = 墙厚轴/正面法线） */
  heading?: number;
  /** 归属（决定 camp / 通行掩码） */
  owner?: 'player' | 'enemy';
  /** 生命值（缺省 COVER_HP） */
  hp?: number;
  /** 成型时长（秒；0 = 立即成型） */
  buildTime?: number;
  /** ★ 变体：cover = 带射击孔掩体（默认）；wall = 实心墙「土木老姐」（无孔、可攀） */
  variant?: CoverVariant;
  /** 已对接的构件保留世界高度，避免逐帧重新吸到脚下地形。 */
  anchored?: boolean;
  /** ★ 海报（2026-09-19 用户定调：**玩家造的有海报，敌人造的没有**；缺省 true） */
  poster?: boolean;
}

/** ★ 城墙光环结算（每帧只遍历实际光环来源）：
 *  ★ **只作用于玩家墙**（敌人掩体不吃玩家城墙光环，也不提供光环）。
 *  来源 = 玩家城墙（variant 'cover'）；目标 = 玩家墙（含自身/彼此）。
 *  可叠加：范围内每座城墙各贡献一份；离开范围自动回落基础值。 */
export function updateWallAuras(playerMaxHp: number, dt: number): void {
  // 房屋可以包含大量墙和顶板，只有带光环的城墙需要作为来源遍历。
  const sources: CoverEntity[] = [];
  for (const c of _coverRegistry) if(c.owner==='player'&&c.variant==='cover')sources.push(c);
  const perHp = Math.round(playerMaxHp * WALL_AURA_HP_RATIO);
  const r2 = WALL_AURA_R * WALL_AURA_R;
  for (const w of _coverRegistry) {
    if (w.owner !== 'player') continue;   // ★ 敌人掩体不参与玩家墙光环
    let bh = 0, bd = 0, heal = 0;
    for (const src of sources) {
      const dx = src.position.x - w.position.x;
      const dz = src.position.z - w.position.z;
      if (dx * dx + dz * dz > r2) continue;
      bh += perHp;
      bd += WALL_AURA_DEF;
      heal += WALL_AURA_HEAL;
    }
    w.applyAura(bh, bd, heal, dt);
  }
}

/** ★ 世界状态持久化：导出墙记录（WorldStateCache 用）。
 *  @param owner 只导出该归属（玩家墙 / 敌人掩体**分开存档**，不混） */
export function snapshotCovers(owner?: 'player' | 'enemy'): import('../core/WorldStateCache').WallRec[] {
  const out: import('../core/WorldStateCache').WallRec[] = [];
  for (const c of _coverRegistry) {
    if (c.variant==='slab' || (owner !== undefined && c.owner !== owner)) continue;
    const p = c.position;
    out.push({
      x: p.x, y: p.y, z: p.z,
      heading: c.heading,
      variant: c.variant,
      hp: c.hp,
      owner: c.owner,
    });
  }
  return out;
}

/** ★ 线段 (ax,az)→(bx,bz) 是否被某座墙挡住（远程选位的"掩体真的挡子弹吗"校验）。
 *  实现：把线段变换到墙局部坐标，与矩形 [-W/2,W/2]×[-T/2,T/2] 做 slab 相交。 */
export function ownCoverBlocksFrom(x: number, z: number, dx: number, dz: number, owner: 'player' | 'enemy'): boolean {
  const dl = Math.hypot(dx, dz) || 1;
  const nx = dx / dl, nz = dz / dl;
  for (const c of gridRect(x, z, x + nx * dl, z + nz * dl)) {
    if (c.owner !== owner) continue;
    if (c.variant !== 'cover') continue;
    const rx = c.position.x - x, rz = c.position.z - z;
    const dist = Math.hypot(rx, rz);
    if ((rx * nx + rz * nz) / (dist || 1) < 0.5) continue;
    const fwdX = Math.sin(c.heading), fwdZ = Math.cos(c.heading);
    if (nx * fwdX + nz * fwdZ < 0) return true;
  }
  return false;
}

export interface CoverSite {
  x: number; z: number; y?: number; heading?: number; variant?: string; hp?: number;
}

/** 驻守选位用的躯干射线。与下方碰撞盒共用宽、高、厚、立柱及窗口尺寸。
 *  这里只检验指定的敌军工事，避免把中途另一面墙、墙内或射击孔当作掩护。 */
export function shieldsTorso(c: CoverSite, from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number }): boolean {
  if (c.heading === undefined || c.y === undefined || (c.hp ?? 1) <= 0) return false;
  const sx = Math.sin(c.heading), sz = Math.cos(c.heading);
  const u = (from.x - c.x) * sz - (from.z - c.z) * sx;
  const v = (from.x - c.x) * sx + (from.z - c.z) * sz;
  const endU = (to.x - c.x) * sz - (to.z - c.z) * sx;
  const endV = (to.x - c.x) * sx + (to.z - c.z) * sz;
  const half = COVER_T / 2;
  if (Math.abs(endV) < half + 0.55 || v * endV >= 0 || Math.abs(v) <= half) return false;
  let lo = 0, hi = 1;
  const clip = (a: number, delta: number, extent: number): boolean => {
    if (Math.abs(delta) < 1e-8) return Math.abs(a) <= extent;
    const l = (-extent - a) / delta, h = (extent - a) / delta;
    lo = Math.max(lo, Math.min(l,h)); hi = Math.min(hi, Math.max(l,h));
    return lo <= hi;
  };
  const du = endU - u, dy = to.y - from.y;
  if (!clip(v, endV - v, half) || !clip(u, du, COVER_W / 2) ||
      !clip(from.y - c.y - COVER_H / 2, dy, COVER_H / 2)) return false;
  if (c.variant === 'wall') return true;
  // 线段在盒内的两端都穿过同一个凸窗口时，整条线都在窗口内。
  const solid = (t: number) => {
    const h = from.y + t * dy - c.y!;
    return h <= COVER_SLIT_Y0 || h >= COVER_SLIT_Y1 || Math.abs(u + t * du) >= COVER_SLIT_W / 2;
  };
  return solid(lo) || solid(hi);
}

/** 后方站位覆盖中心和两侧立柱，按玩家来向修正斜射时的侧移。 */
export function rearPositions(c: CoverSite, threat: { x: number; z: number }, depth: number): { x: number; z: number }[] {
  const dx = threat.x - c.x, dz = threat.z - c.z;
  if (Math.hypot(dx, dz) < 0.5) return [];
  const heading = c.heading ?? Math.atan2(dx, dz);
  const sx = Math.sin(heading), sz = Math.cos(heading);
  const front = dx * sx + dz * sz, side = dx * sz - dz * sx;
  if (Math.abs(front) <= COVER_T / 2) return [];
  const back = -Math.sign(front) * depth;
  const post = (COVER_W + COVER_SLIT_W) / 4;
  const offsets = c.variant === 'wall' || c.heading === undefined ? [0, post, -post] : [post, -post, 0];
  const out: { x: number; z: number }[] = [];
  for (const u of offsets) {
    const lane = u + (side - u) * back / front;
    if (Math.abs(lane) > COVER_W / 2 + depth) continue;
    out.push({ x: c.x + back * sx + lane * sz, z: c.z + back * sz - lane * sx });
  }
  return out;
}

type GroundPoint = { x: number; z: number };

/** 4m 地形格表示不了墙厚。换边时沿实体外侧绕过墙端，过不去的两侧交还给脱困逻辑。
 *  undefined 表示直达没有横穿，null 表示两侧都被堵住。 */
export function viaCoverEnd(c: CoverSite, from: GroundPoint, to: GroundPoint,
  clear: (a: GroundPoint, b: GroundPoint) => boolean): GroundPoint | null | undefined {
  if (c.heading === undefined || (c.hp ?? 1) <= 0) return;
  const sx = Math.sin(c.heading), sz = Math.cos(c.heading);
  const u = (from.x-c.x)*sz - (from.z-c.z)*sx, v = (from.x-c.x)*sx + (from.z-c.z)*sz;
  const gu = (to.x-c.x)*sz - (to.z-c.z)*sx, gv = (to.x-c.x)*sx + (to.z-c.z)*sz;
  const w = COVER_W/2 + 0.55, h = COVER_T/2 + 0.55;
  if (Math.abs(gv) < h || v * Math.sign(gv) >= COVER_T/2) return;
  const dir = Math.sign(gv);
  const near = Math.max(0, (-h*dir - v)/(gv-v)), far = (h*dir - v)/(gv-v);
  const a = u+(gu-u)*near, b = u+(gu-u)*far;
  if (Math.min(a,b) >= w || Math.max(a,b) <= -w) return;
  const point = (p: number, q: number) => ({ x:c.x+p*sz+q*sx, z:c.z-p*sx+q*sz });
  const span = (a: GroundPoint, b: GroundPoint) => Math.hypot(b.x-a.x,b.z-a.z);
  let best: GroundPoint | null = null, distance = Infinity;
  for (const side of [1,-1]) {
    const edge = side*(w+0.6);
    const exit = point(edge,dir*(h+0.5));
    const entry = side*u >= w ? exit : point(edge,-dir*(h+0.5));
    if (Math.abs(v) < h && side*u < 0) continue;
    const len = span(from,entry) + span(entry,exit) + span(exit,to);
    if (len >= distance || !clear(from,entry) || (entry !== exit && !clear(entry,exit)) || !clear(exit,to)) continue;
    distance = len; best = entry;
  }
  return best;
}

export function coverBlocksLine(ax: number, az: number, bx: number, bz: number): boolean {
  for (const c of gridRect(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))) {
    const p = c.position;
    if (c.variant==='slab') continue;
    const fwdX = c.fwdX, fwdZ = c.fwdZ;   // 厚轴（缓存）
    const rgtX = c.rgtX, rgtZ = c.rgtZ;   // 宽轴
    const rel = (x: number, z: number): { u: number; v: number } => ({
      u: (x - p.x) * rgtX + (z - p.z) * rgtZ,   // 宽向
      v: (x - p.x) * fwdX + (z - p.z) * fwdZ,   // 厚向
    });
    const a = rel(ax, az), b = rel(bx, bz);
    const du = b.u - a.u, dv = b.v - a.v;
    const hw = COVER_W / 2, ht = COVER_T / 2;
    let t0 = 0, t1 = 1;
    const clip = (p0: number, d: number, lo: number, hi: number): boolean => {
      if (Math.abs(d) < 1e-6) return p0 >= lo && p0 <= hi;
      let tA = (lo - p0) / d, tB = (hi - p0) / d;
      if (tA > tB) { const tmp = tA; tA = tB; tB = tmp; }
      t0 = Math.max(t0, tA);
      t1 = Math.min(t1, tB);
      return t0 <= t1;
    };
    if (clip(a.u, du, -hw, hw) && clip(a.v, dv, -ht, ht)) return true;
  }
  return false;
}

/** ★ 玩家附近是否有**玩家墙**（开枪时判定"无视自家墙"；敌人墙不享受该便利） */
export function wallNear(x: number, z: number, r = WALL_IGNORE_R): boolean {
  const r2 = r * r;
  for (const c of gridRect(x - r, z - r, x + r, z + r)) {
    if (c.owner !== 'player') continue;
    const dx = c.position.x - x;
    const dz = c.position.z - z;
    if (dx * dx + dz * dz <= r2) return true;
  }
  return false;
}

/** ★ 掩体注册表（存档/光环等低频全量遍历用） */
const _coverRegistry = new Set<CoverEntity>();

/** ★ 掩体数量（性能面板用） */
export function coverCount(): number {
  return _coverRegistry.size;
}

/** ★ 遍历存活掩体（只读，零分配）：工兵「每区掩体上限」统计用 */
export function forEachCover(cb: (c: CoverEntity) => void): void {
  for (const c of _coverRegistry) cb(c);
}

// ============================================================
// ★ 掩体空间网格（2026-09-30 性能优化）：8m 格；点/线/半径查询只扫邻格——
//   原先每次查询线性扫全表且现算 sin/cos（coverTopAt 每角色每帧被调 → 卡顿）
// ============================================================
const GRID_CELL = 8;
/** 足迹保守半径（旋转矩形外接圆 + 余量） */
const COVER_R_FOOT = Math.hypot(COVER_W / 2, COVER_W / 2) + 0.25;
const _coverGrid = new Map<number, CoverEntity[]>();
const _scratchCovers = new Set<CoverEntity>();
const gkey = (gx: number, gz: number): number => gx * 65537 + gz;
function gridSpan(c: CoverEntity, fn: (gx: number, gz: number) => void): void {
  const p = c.entity.position;
  const gx0 = Math.floor((p.x - COVER_R_FOOT) / GRID_CELL), gx1 = Math.floor((p.x + COVER_R_FOOT) / GRID_CELL);
  const gz0 = Math.floor((p.z - COVER_R_FOOT) / GRID_CELL), gz1 = Math.floor((p.z + COVER_R_FOOT) / GRID_CELL);
  for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) fn(gx, gz);
}
function gridInsert(c: CoverEntity): void {
  gridSpan(c, (gx, gz) => {
    const k = gkey(gx, gz);
    const arr = _coverGrid.get(k);
    if (arr) arr.push(c); else _coverGrid.set(k, [c]);
  });
}
function gridRemove(c: CoverEntity): void {
  gridSpan(c, (gx, gz) => {
    const k = gkey(gx, gz);
    const arr = _coverGrid.get(k);
    if (!arr) return;
    const i = arr.indexOf(c);
    if (i >= 0) arr.splice(i, 1);
    if (arr.length === 0) _coverGrid.delete(k);
  });
}
/** 矩形范围去重收集（线段/半径查询用；scratch 单线程复用） */
function gridRect(x0: number, z0: number, x1: number, z1: number): Set<CoverEntity> {
  _scratchCovers.clear();
  const gx0 = Math.floor((x0 - COVER_R_FOOT) / GRID_CELL), gx1 = Math.floor((x1 + COVER_R_FOOT) / GRID_CELL);
  const gz0 = Math.floor((z0 - COVER_R_FOOT) / GRID_CELL), gz1 = Math.floor((z1 + COVER_R_FOOT) / GRID_CELL);
  for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
    const arr = _coverGrid.get(gkey(gx, gz));
    if (arr) for (const c of arr) _scratchCovers.add(c);
  }
  return _scratchCovers;
}

/** 投送和拆除只查射线附近的格子，不遍历全图工事。 */
export function nearbyCovers(x0:number,z0:number,x1:number,z1:number,out:CoverEntity[]):void {
  out.length=0;
  for(const c of gridRect(Math.min(x0,x1),Math.min(z0,z1),Math.max(x0,x1),Math.max(z0,z1))){
    if(c.lifeState==='active'&&c.hp>0)out.push(c);
  }
}

export class CoverEntity extends StructureEntity {
  override get mapPlacementType():string|null{return 'wall';}
  protected override mapPlacementDetails():Record<string,unknown>|null{return this.owner==='player'?{variant:this.variant,heading:this.heading,baseMaxHp:this.baseMaxHp,relicHpBonus:this.relicHp,...(this.anchored?{anchored:true}:{})}:null;}
  readonly owner: 'player' | 'enemy';
  /** ★ 变体（城墙 = 带射击孔+光环；墙 = 实心） */
  readonly variant: CoverVariant;
  private readonly anchored: boolean;
  /** 是否带射击孔（wall = false：整面实心） */
  private readonly hasSlit: boolean;
  private readonly buildTime: number;
  private buildElapsed = 0;
  /** ★ 角色阻挡索引 id（JS 静态障碍：掩体挡人走，不挡弹——弹走物理复合体） */
  private readonly blockId: number;
  /** 墙朝向（碰撞体/阻挡索引/渲染共用） */
  readonly heading: number;
  /** ★ 朝向缓存（2026-09-30 性能）：掩体查询不再每格现算 sin/cos */
  readonly fwdX: number;
  readonly fwdZ: number;
  readonly rgtX: number;
  readonly rgtZ: number;
  /** ★ 光环前的基础值（城墙光环动态改 maxHp/defense，离开范围要能回落） */
  private readonly baseMaxHp: number;
  private readonly baseDefense: number;
  private relicHp=0;
  private relicDef=0;
  private auraHp=0;
  private auraDef=0;
  setRelicGrowth(hp:number,def:number):void{
    if(this.owner!=='player'||this.variant!=='cover'||this.relicHp===hp&&this.relicDef===def)return;
    const ratio=this.maxHp>0?Math.max(0,Math.min(1,this.hp/this.maxHp)):1;
    this.relicHp=hp;this.relicDef=def;
    this.maxHp=this.baseMaxHp+hp+this.auraHp;
    this.defense=this.baseDefense+def+this.auraDef;
    this.hp=this.maxHp*ratio;
  }
  override restoreMapPlacement(record:MapPlacementRecord):void{
    super.restoreMapPlacement(record);
    if(this.owner==='player'&&this.variant==='cover'){
      const savedMax=record.maxHp??this.baseMaxHp;
      const savedBonus=typeof record.data.relicHpBonus==='number'&&Number.isFinite(record.data.relicHpBonus)?Math.max(0,record.data.relicHpBonus):0;
      const ratio=Math.max(0,Math.min(1,record.hp/Math.max(1,savedMax)));
      // Restore the former aura's HP separately. The next aura tick recalculates it.
      // This keeps repeated save/load from reducing the health fraction or stacking relic HP.
      this.auraHp=Math.max(0,savedMax-this.baseMaxHp-savedBonus);
      this.maxHp=this.baseMaxHp+this.relicHp+this.auraHp;
      this.defense=this.baseDefense+this.relicDef;
      this.hp=this.maxHp*ratio;
    }
  }
  /** ★ 海报开关（玩家造 = true；敌人造 = false） */
  private readonly poster: boolean;

  constructor(em: EntityManager, scene: THREE.Scene, opts: CoverOptions) {
    const slab=opts.variant==='slab';
    const wallVar=opts.variant==='wall'||slab;
    const size=slab?buildSize.slab:buildSize.wall;
    // ★ 三个道具（用户定 2026-09-29）：
    //   ① 玩家城墙（cover,player）：实心（视觉开孔）——挡子弹（含背面）；
    //   ② 玩家墙（wall,player）：实心——始终挡子弹；
    //   ③ 敌人掩体（cover,enemy）：内部空心（真孔，正面可打）——**敌弹始终豁免**（穿自家）。
    const groups = wallVar
      ? (GROUP_COVER_SOLID << 16) | 0xffff                                   // 墙：始终挡
      : opts.owner === 'player'
        ? (GROUP_COVER_PLAYER << 16) | 0xffff                                // 城墙：背面豁免玩家子弹
        : (GROUP_WALL << 16) | 0xffff;                                       // 敌人掩体：非孔部分背面豁免敌弹
    // ★ 物理形状（用户定 2026-09-29）：
    //   · 敌人掩体（cover,enemy）= 带真孔的复合体（下沿/上沿/立柱；正面靠孔穿）；
    //   · 玩家城墙（cover,player）= 内部实心（自家子弹**始终豁免**）；
    //   · 墙（wall）= 实心单盒（GROUP_COVER_SOLID 两面全挡）。
    const hasSlit = !wallVar && opts.owner !== 'player';
    const phys: StructureOptions['physics'] = hasSlit
      ? {
          type: 'fixed',
          options: {
            shape: { type: 'cuboid', hx: COVER_W / 2, hy: COVER_SLIT_Y0 / 2, hz: COVER_T / 2 },
            shapeOffset: { x: 0, y: COVER_SLIT_Y0 / 2, z: 0 },
            extraColliders: [
              {
                shape: { type: 'cuboid', hx: COVER_W / 2, hy: (COVER_H - COVER_SLIT_Y1) / 2, hz: COVER_T / 2 },
                offset: { x: 0, y: (COVER_SLIT_Y1 + COVER_H) / 2, z: 0 },
              },
              {
                shape: { type: 'cuboid', hx: (COVER_W - COVER_SLIT_W) / 4, hy: (COVER_SLIT_Y1 - COVER_SLIT_Y0) / 2, hz: COVER_T / 2 },
                offset: { x: -(COVER_W + COVER_SLIT_W) / 4, y: (COVER_SLIT_Y0 + COVER_SLIT_Y1) / 2, z: 0 },
              },
              {
                shape: { type: 'cuboid', hx: (COVER_W - COVER_SLIT_W) / 4, hy: (COVER_SLIT_Y1 - COVER_SLIT_Y0) / 2, hz: COVER_T / 2 },
                offset: { x: (COVER_W + COVER_SLIT_W) / 4, y: (COVER_SLIT_Y0 + COVER_SLIT_Y1) / 2, z: 0 },
              },
              // ★ 射击孔无膜（用户定 2026-09-29）：孔口不贴任何薄膜——窗口对所有子弹通透。
            ],
            collisionGroups: groups,
          },
        }
      : {
          type: 'fixed',
          options: {
            shape: { type: 'cuboid', hx: size.w / 2, hy: size.h / 2, hz: size.d / 2 },
            shapeOffset: { x: 0, y: size.h / 2, z: 0 },
            rotation: { x:0, y:Math.sin((opts.heading??0)/2), z:0, w:Math.cos((opts.heading??0)/2) },
            collisionGroups: groups,
          },
        };
    super(em, {
      x: opts.x, y: opts.y, z: opts.z,
      physics: phys,
      // ★ 中立实体：双方子弹都能打（sameTeam 只对 player/ally 互免）
      camp: 'neutral',
      hp: opts.hp ?? COVER_HP,
      defense: 2,
    });
    this.owner = opts.owner ?? 'enemy';
    this.variant = opts.variant ?? 'cover';
    this.poster = opts.poster !== false;
    this.hasSlit = this.variant === 'cover';
    this.anchored = slab || opts.anchored===true;
    this.heading = opts.heading ?? 0;
    this.fwdX = Math.sin(this.heading); this.fwdZ = Math.cos(this.heading);
    this.rgtX = this.fwdZ; this.rgtZ = -this.fwdX;
    this.baseMaxHp = this.maxHp;
    this.baseDefense = this.defense;
    this.buildTime = opts.buildTime ?? 0;
    // ★ 视锥判据球由渲染层自报（CoverRenderer.visBounds：掩体 4.0m 宽 × 4.5m 高）
    //   ⇒ 无需在此手写常量；尺寸变了也不会漏改判据。
    // ★ 建造进度必须与渲染器同步（否则基类默认 1 → onUpdate 直接 return，永远停在起始缩放）
    this.buildProgress = this.buildTime > 0 ? 0 : 1;
    this.attachToScene(scene);
    const r = this.renderer as CoverRenderer | null;
    r?.setYaw(this.heading);
    if (this.buildTime > 0) r?.setBuildProgress(0);
    // ★ 血条（双方可见；跟随墙顶）
    this.attachEffect('health', new HealthBar(scene, this, {
      width: 1.2,
      offsetY: size.h + 0.4,
      color: this.owner === 'player' ? FRIENDLY_HEALTH_COLOR : 0xff3333,
    }));
    // ★ 角色阻挡（所有 CharacterBase 的 separateFromStatics 消费）：
    //   半宽/半厚/半高；yaw = 墙朝向；walkableTop=true（顶面可站/可攀）
    this.blockId = -(this.entity.id * 16 + 1);
    addStaticObstacleRect(
      this.blockId, opts.x, opts.y + size.h / 2, opts.z,
      size.w / 2, size.d / 2, size.h / 2, this.heading, true, !slab, slab, true, slab,
    );
    _coverRegistry.add(this);
    gridInsert(this);
  }

  /** ★ 城墙光环结算（由 updateWallAuras 调用）：多座城墙**叠加**（上限/防御/修复相加），范围内持续回血 */
  applyAura(bonusHp: number, bonusDef: number, healPerSec: number, dt: number): void {
    this.auraHp=bonusHp;this.auraDef=bonusDef;
    const maxHp = this.baseMaxHp + this.relicHp + bonusHp;
    this.maxHp = maxHp;
    this.defense = this.baseDefense + this.relicDef + bonusDef;
    if (this.hp > maxHp) this.hp = maxHp;
    if (healPerSec > 0 && this.hp < maxHp) {
      this.hp = Math.min(maxHp, this.hp + healPerSec * dt);
    }
  }

  override dispose(): void {
    _coverRegistry.delete(this);
    gridRemove(this);
    removeStaticObstacle(this.blockId);
    super.dispose();
  }

  protected createRenderer(scene: THREE.Scene): CoverRenderer {
    // ★ 海报口径（2026-09-19 用户定调）：**玩家造的有海报，敌人造的没有**。
    //   城墙 = 不许笑的脸；墙 = 土木老姐的脸（资产在 public/fx/）
    if(this.variant==='slab')return new CoverRenderer(scene,false,this.poster ? SLAB_ICON_URL : null,true);
    const iconUrl = this.hasSlit
      ? '/characters/protagonist/不许笑.ftx3.gz'   // 城墙：不许笑（资产在 protagonist）
      : '/fx/土木老姐.ftx3.gz';                    // 墙：土木老姐
    return new CoverRenderer(scene, this.hasSlit, this.poster ? iconUrl : null);
  }

  /** 建造插值推进（0→1 长高）+ ★ 随地面变化插值（挖坑/地形改动时平滑沉/升） */
  protected override onUpdate(dt: number): void {
    if (this.buildProgress < 1) {
      this.buildElapsed += dt;
      this.buildProgress = Math.min(1, this.buildTime > 0 ? this.buildElapsed / this.buildTime : 1);
      (this.renderer as CoverRenderer | null)?.setBuildProgress(this.buildProgress);
    }
    if(this.anchored)return;
    // ★ 支撑面跟随（插值）：地形 / 洞顶 / 装饰实体 / 下方墙顶（排除自身）；
    //   变化超过阈值才同步刚体/阻挡索引
    const p = this.entity.position;
    const gy = this.em.placementHeightAt(p.x,p.z,p.y,this.blockId);
    const dy = gy - p.y;
    if (Math.abs(dy) > 1e-3) {
      p.y += dy * Math.min(1, dt * 4);
      this.syncGround();
    }
  }

  /** 地面高度变化后：同步 fixed 刚体 + 重建角色阻挡索引（同 id remove→add） */
  private syncGround(): void {
    const p = this.entity.position;
    const rb = this.entity.rigidBody;
    const phys = this.em.physics;
    if (rb && phys) phys.setPosition(rb.handle, p.x, p.y, p.z);
    removeStaticObstacle(this.blockId);
    addStaticObstacleRect(
      this.blockId, p.x, p.y + COVER_H / 2, p.z,
      COVER_W / 2, COVER_T / 2, COVER_H / 2, this.heading, true, true,
    );
  }

  /**
   * ★ 表现 LOD：几何体不参与 renderAll 的贴片 LOD，这里按距离直接隐藏（lod≥3）
   * ★ 2026-11-07：可见性统一走基类 applyVisibility（贴片/影子/血条一致），
   *   这里**不再**自己调 renderer.setVisible —— 否则会绕过剔除态（出视锥的墙又被显示）。
   */
  override applyViewDistance(distance: number): void {
    super.applyViewDistance(distance);
    // ★ 墙的 LOD 语义是「lod≥3 不画」⇒ 补一条：剔除/不可见时同样不画
    (this.renderer as CoverRenderer | null)?.setVisible(this.visible && this.viewLod < 3 && this.inFrustum);
  }
}
