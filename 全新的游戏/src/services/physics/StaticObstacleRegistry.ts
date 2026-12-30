// ============================================================
// StaticObstacleRegistry —— 程序化装饰物（fixed cuboid）的 JS 侧空间索引
// ============================================================
// 背景：角色"静态障碍推挤"原走 rapier queryStaticObstacles
//   （intersectionWithShape + 逐个排除碰撞体循环）——装饰物密集区单次可达毫秒级。
//   静态数据不需要物理引擎每帧查询：创建碰撞体时登记，销毁时注销即可。
// 生命周期：WorldMode.createPropBody 登记 / destroyGround 注销（同一实体 id）。
// 查询：半径圆 → 邻近 8m 网格桶收集（去重），开销 = 邻近桶内障碍数。
// ============================================================

import {COVER_H} from '../../config/coverGeometry';
import {pushOutOBB, segmentOBBHit} from './Collision';
import {EDGE_CLIFF_BAND} from '../map/Refinements';   // ★ 攀爬上限单源 = 掩体高

export interface StaticObstacle {
  id: number;
  x: number; z: number; y: number;
  /** 水平半径（圆形障碍：cuboid hx=hz=r；矩形障碍时 = max(hw,hl)，仅作参考） */
  r: number;
  /** 半高（cuboid hy） */
  hy: number;
  /** 查询去重标记（内部用） */
  q: number;
  /** ★ 定向矩形（可选；船体分段等）：局部半宽 hw / 半长 hl / 朝向 yaw */
  hw?: number;
  hl?: number;
  yaw?: number;
  /** ★ 顶面可站（船体）：脚底 ≥ 顶面-0.1 时不再推挤（站/跳在顶上不推） */
  walkableTop?: boolean;
  /** Moving ship decks are standable, but cannot receive permanent placements. */
  placeableTop?:boolean;
  /** Low fixed decoration is a real step surface, not a wall to climb. */
  stepSurface?: boolean;
  /** 玩家顶板下表面也提供遮蔽与顶头判定。 */
  roof?: boolean;
  enabled?:boolean;
  /** Dynamic settled support is queried for standing only, never a blocking wall. */
  supportOnly?:boolean;
  heightAt?:(x:number,z:number)=>number|null;
  /** ★ 墙标记（城墙/墙）：近战线段被其截断（墙挡近战，2026-09-19） */
  wall?: boolean;
  /** 桶半径（内部：圆=r；矩形=外接半径） */
  br: number;
}

const CELL = 8;
/** 网格桶：key = (ix+4096)*8192 + (iz+4096) */
const buckets = new Map<number, StaticObstacle[]>();
/** 存活障碍（id → 障碍；注销用） */
const live = new Map<number, StaticObstacle>();
/** 查询序号（去重标记） */
let querySeq = 0;

function bucketKey(ix: number, iz: number): number {
  return (ix + 4096) * 8192 + (iz + 4096);
}

/** 登记装饰物碰撞体（x,y,z = 体中心；r = 水平半径；hy = 半高） */
export function addStaticObstacle(id: number, x: number, y: number, z: number, r: number, hy: number): void {
  insert({ id, x, y, z, r, hy, q: 0, br: r });
}

/** ★ 定向矩形障碍（船体分段）：局部 +z = 朝向；walkableTop = 顶面可站（脚底在顶面以上不推） */
export function addStaticObstacleRect(
  id: number, x: number, y: number, z: number,
  hw: number, hl: number, hy: number, yaw: number,
  walkableTop = true, wall = false, stepSurface=false, placeableTop=true, roof=false,
): void {
  const br = Math.hypot(hw, hl);
  insert({ id, x, y, z, r: Math.max(hw, hl), hy, q: 0, hw, hl, yaw, walkableTop, wall, stepSurface, placeableTop, roof, br });
}

function insert(o: StaticObstacle): void {
  const r = o.br;
  if(live.has(o.id))removeStaticObstacle(o.id);
  live.set(o.id, o);
  const x0 = Math.floor((o.x - r) / CELL), x1 = Math.floor((o.x + r) / CELL);
  const z0 = Math.floor((o.z - r) / CELL), z1 = Math.floor((o.z + r) / CELL);
  for (let ix = x0; ix <= x1; ix++) {
    for (let iz = z0; iz <= z1; iz++) {
      const k = bucketKey(ix, iz);
      let arr = buckets.get(k);
      if (!arr) { arr = []; buckets.set(k, arr); }
      arr.push(o);
    }
  }
}

/** 注销装饰物碰撞体（不存在 = no-op；地面 trimesh 会安全命中此分支） */
export function removeStaticObstacle(id: number): void {
  const o = live.get(id);
  if (!o) return;
  live.delete(id);
  const x0 = Math.floor((o.x - o.br) / CELL), x1 = Math.floor((o.x + o.br) / CELL);
  const z0 = Math.floor((o.z - o.br) / CELL), z1 = Math.floor((o.z + o.br) / CELL);
  for (let ix = x0; ix <= x1; ix++) {
    for (let iz = z0; iz <= z1; iz++) {
      const arr = buckets.get(bucketKey(ix, iz));
      if (!arr) continue;
      const i = arr.indexOf(o);
      if (i !== -1) { arr[i] = arr[arr.length - 1]; arr.pop(); }
      if(!arr.length)buckets.delete(bucketKey(ix,iz));
    }
  }
}

/** 半径圆内障碍（写入调用方缓冲，零分配；已去重，命中需调用方按水平距离再筛） */
export function queryStaticObstaclesInto(
  px: number, pz: number, radius: number, out: StaticObstacle[],
): void {
  out.length = 0;
  querySeq++;
  const seq = querySeq;
  const x0 = Math.floor((px - radius) / CELL), x1 = Math.floor((px + radius) / CELL);
  const z0 = Math.floor((pz - radius) / CELL), z1 = Math.floor((pz + radius) / CELL);
  for (let ix = x0; ix <= x1; ix++) {
    for (let iz = z0; iz <= z1; iz++) {
      const arr = buckets.get(bucketKey(ix, iz));
      if (!arr) continue;
      for (const o of arr) {
        if(o.enabled===false||o.supportOnly||o.q===seq)continue;
        o.q = seq;
        out.push(o);
      }
    }
  }
}

/** 在角色所在层上方找最低的玩家顶板，站在板上不会被本层遮蔽。 */
export function slabCeilingAt(x:number,z:number,aboveY:number):number{
  const bucket=buckets.get(bucketKey(Math.floor(x/CELL),Math.floor(z/CELL)));
  let y=Infinity;
  if(bucket)for(const o of bucket){
    if(!o.roof||o.enabled===false||o.y-o.hy<aboveY-1e-5||o.y-o.hy>=y)continue;
    const dx=x-o.x,dz=z-o.z,c=Math.cos(o.yaw!),s=Math.sin(o.yaw!);
    if(Math.abs(dx*c-dz*s)<=o.hw! && Math.abs(dx*s+dz*c)<=o.hl!)y=o.y-o.hy;
  }
  return y;
}

/** Feet intersecting a real slab must be resolved upward, not pushed sideways.
 * Only the foot layer counts: head contact underneath remains a ceiling collision. */
export function slabFootSupportAt(x:number,z:number,footY:number):number|null{
  const bucket=buckets.get(bucketKey(Math.floor(x/CELL),Math.floor(z/CELL)));
  let top=-Infinity;
  if(bucket)for(const o of bucket){
    if(!o.roof||!o.walkableTop||o.enabled===false||o.hw===undefined||o.hl===undefined)continue;
    const y=o.y+o.hy;
    if(footY<o.y-o.hy-.035||footY>=y||y<=top)continue;
    const dx=x-o.x,dz=z-o.z,c=Math.cos(o.yaw??0),s=Math.sin(o.yaw??0);
    if(Math.abs(dx*c-dz*s)<=o.hw+1e-5&&Math.abs(dx*s+dz*c)<=o.hl+1e-5)top=y;
  }
  return Number.isFinite(top)?top:null;
}

/** A deliberate jump toward an exposed slab edge can use the normal cover climb.
 * Do not climb from within its footprint (a jump under a ceiling must remain below).
 * Rise is measured from the actual takeoff floor, not the thin slab's underside. */
const mantleBuf:StaticObstacle[]=[];
export function slabMantleAt(x:number,z:number,footY:number,takeoffY:number,
  dx:number,dz:number,radius:number,bodyHeight:number):{x:number,z:number,top:number}|null{
  queryStaticObstaclesInto(x,z,radius+1.25,mantleBuf);
  let best:{x:number,z:number,top:number}|null=null,score=Infinity;
  for(const o of mantleBuf){
    if(!o.roof||!o.walkableTop||o.hw===undefined||o.hl===undefined)continue;
    const top=o.y+o.hy,rise=top-takeoffY;
    if(rise<=EDGE_CLIFF_BAND||rise>COVER_CLIMB_MAX||top<=footY+.08)continue;
    const c=Math.cos(o.yaw??0),s=Math.sin(o.yaw??0);
    const u=(x-o.x)*c-(z-o.z)*s,v=(x-o.x)*s+(z-o.z)*c;
    const eu=Math.max(-o.hw,Math.min(o.hw,u)),ev=Math.max(-o.hl,Math.min(o.hl,v));
    const ou=u-eu,ov=v-ev,d=Math.hypot(ou,ov);
    // Exterior only, normal jump has a generous but local edge-contact window.
    if(d<radius*.75||d>radius+.36||-(dx*(ou*c+ov*s)+dz*(-ou*s+ov*c))/d<.45)continue;
    const margin=radius+.12;
    const lu=Math.max(-o.hw+margin,Math.min(o.hw-margin,eu));
    const lv=Math.max(-o.hl+margin,Math.min(o.hl-margin,ev));
    const tx=o.x+lu*c+lv*s,tz=o.z-lu*s+lv*c;
    // Both the vertical rise outside the edge and the short traverse above it
    // must have headroom; a nearby higher floor or wall must not be phased through.
    let blocked=false;
    for(const other of mantleBuf){
      if(other===o||other.y+other.hy<=footY+.04)continue;
      const base=other.y-other.hy,otherTop=other.y+other.hy;
      const hw=other.hw??other.r,hl=other.hl??other.r,yaw=other.yaw??0;
      if(base<top+bodyHeight && pushOutOBB(x,z,radius,other.x,other.z,hw,hl,yaw)){
        blocked=true;break;
      }
      if(otherTop>top+.04&&base<top+bodyHeight &&
        segmentOBBHit(x,z,tx,tz,other.x,other.z,hw+radius,hl+radius,yaw)!==null){
        blocked=true;break;
      }
    }
    if(blocked)continue;
    const cost=d+rise*.025;
    if(cost<score){score=cost;best={x:tx,z:tz,top};}
  }
  return best;
}

/** Park/unpark shares the body lifecycle; no invisible support remains in the spatial index. */
export function setStaticObstacleEnabled(id:number,enabled:boolean):void{
  const o=live.get(id);if(o)o.enabled=enabled;
}

/** Same spatial index, exact body cast for sleeping convex pieces. */
export function addSettledSurface(id:number,x:number,y:number,z:number,r:number,heightAt:(x:number,z:number)=>number|null):void{
  insert({id,x,y,z,r,hy:r,q:0,br:r,stepSurface:true,walkableTop:true,supportOnly:true,heightAt});
}

/** Physical support surfaces, independent of the terrain heightfield.
 * Fixed boxes/compound envelopes use their indexed footprint; settled dynamic
 * hulls use their own collision shape. A platform is never selected through a tall wall. */
export function physicalSurfaceTopAt(x:number,z:number,footY:number,stepRise=EDGE_CLIFF_BAND,platformRise=1.6,excludeEntityId?:number,placementOnly=false):number|null{
  const bucket=buckets.get(bucketKey(Math.floor(x/CELL),Math.floor(z/CELL)));
  if(!bucket)return null;
  let highest=-Infinity;
  for(const o of bucket){
    if(!o.walkableTop||o.enabled===false||o.id===excludeEntityId||(placementOnly&&o.placeableTop===false))continue;
    // 顶板比贴地容差薄，仰视射线抵达板底前仍属于下层。
    if(placementOnly&&o.roof&&footY<o.y-o.hy-1e-6)continue;
    let top:number|null=null;
    const dx=x-o.x,dz=z-o.z;
    if(o.heightAt){
      if(dx*dx+dz*dz<=o.br*o.br)top=o.heightAt(x,z);
    }else if(o.hw!==undefined&&o.hl!==undefined){
      const c=Math.cos(o.yaw??0),s=Math.sin(o.yaw??0);
      if(Math.abs(dx*c-dz*s)<=o.hw&&Math.abs(dx*s+dz*c)<=o.hl)top=o.y+o.hy;
    }
    if(top!==null&&top>highest&&top<=footY+(o.stepSurface?stepRise:platformRise)+1e-6)highest=top;
  }
  return Number.isFinite(highest)?highest:null;
}

// ============================================================
// ★ 角色 vs 静态障碍的「是否阻挡」判定（纯函数，便于离屏断言）
// ============================================================

/**
 * 该障碍此刻是否阻挡角色。
 * @param footY 角色脚底世界高度
 * @param halfH 角色身体半高（形状 hy；角色中心 = footY + halfH）
 *
 * 规则：
 *  · walkableTop（船体 / 掩体）：脚底已在顶面以上 → **不挡**（站/跳在顶上）；
 *    ★ **角色整体在障碍下方** → 也不挡 —— 2026-10-27 用户实测「停在高处的飞船，
 *      玩家走到船下面就卡死出不去」：船在悬崖上时水平投影盖住下方地面，
 *      旧代码只判顶面不判底面 → 玩家在船下方被判成撞船 → 被水平推挤，
 *      多段推挤互相抵消 → 原地卡死。缺这条就是根因。
 *  · 普通障碍（圆/矩形）：角色中心不在障碍高度带内 → 不挡（允许上下平台重叠）。
 */
export function obstacleBlocksCharacter(o: StaticObstacle, footY: number, halfH: number): boolean {
  const topY = o.y + o.hy;
  const baseY = o.y - o.hy;
  const centerY = footY + halfH;
  if(o.stepSurface&&footY>=topY-EDGE_CLIFF_BAND-1e-6)return false; // ordinary low step, no horizontal push
  if(o.roof)return Math.min(topY,footY+halfH*2)-Math.max(baseY,footY)>.025;
  if (o.walkableTop) {
    if (footY >= topY - 0.1) return false;    // 站在/跳在顶面 → 不推
    // ★ 墙：按**身体高度区间**判重叠（2026-11-28 打坑实测）——
    //   坑里脚底低于墙基时，只看中心点会被当成"整体在墙下方"放行，
    //   人就会走进墙的下半截（卡在墙里/穿墙）。
    if (o.wall) {
      const bodyTop = footY + halfH * 2;
      return Math.min(topY, bodyTop) - Math.max(baseY, footY) > 0.15;
    }
    if (centerY < baseY - 0.3) return false;  // ★ 整体在障碍下方 → 不推
    if (centerY > topY + 0.3) return false;   // 中心高于障碍顶 → 不推
    return true;
  }
  if (centerY < baseY - 0.3 || centerY > topY + 0.3) return false;
  return true;
}

/** 可攀工事最大高差（米；单源 = 掩体高 + 容差）
 *  ★ 2026-09-29：掩体加高到 COVER_H=4.5 后写死的旧值会导致"爬不上去"。
 *  ★ 2026-11-28：**必须留容差**——墙正好是 COVER_H 高，只要墙基比脚底高一点点
 *    （斜坡、落点地面与站脚地面不同、甚至浮点误差 (base+2.25)+2.25-base 得到
 *     4.500000000000001）rise 就会 > 4.5 → 攀爬判定失败 → 玩家被挡在墙边只能沿墙走。 */
export const COVER_CLIMB_MAX = COVER_H + 0.75;

/** ★ 坑深容差（米）：打坑后脚底可低于墙基多少仍算"贴着墙根"，可按墙基起算高差翻墙。
 *  否则站进坑里 rise = 墙高 + 坑深 > 上限 → 不触发攀爬 → 只能贴着墙走。 */
export const COVER_CLIMB_PIT_MAX = 3.0;
