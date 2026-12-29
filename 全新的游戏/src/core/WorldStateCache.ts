// ============================================================
// WorldStateCache —— 世界 / 地图持久化（v3：统一常驻放置物）
// ============================================================
// 设计（用户定调）：**每个存档一张持久地图**；每天随机出生点；植被每天重建；
//   其余不重建（坑洞 / 地形记录 / 已探索 / 地图标记 / 墙 / 召唤友军）。
//
// 单一记录（按主种子）：`arknights_rogue_world_<seed>`
//   v3 字段：
//     · levels      挖坑层数（chunkKey → 层数数组；b64）
//     · mapRecords  地形记录（chunkKey → blockTypes；大地图回放用；b64）
//     · explored    小地图已探索记忆（稠密位图 + 稀疏格；b64）
//     · markers     玩家地图标记（x/z/label/color）
//     · enemyWalls  敌人施工的掩体/墙（**独立记录**：不占玩家墙上限、不吃玩家墙光环；
//                   实体类型 EnemyCoverEntity）
//     · placedObjects 玩家所有常驻放置物（统一协议；旧 walls/allies/turrets 自动迁移）
//
// 写入时机：WorldMode exit / beforeunload / 周期自动保存（15s）
// 清理：LRU 保留最近 MAX_ENTRIES 份；删档 clearWorldStates()
// 失败静默：缓存不是关键路径（容量/隐私模式等都不应影响游戏）
// ============================================================

import type { ExploredMaskState } from '../services/map/ExploredMask';
import { cellKeyToXZ, chunkKeyOf } from '../services/map/RasterMap';
import { CHUNK_SIZE } from '../services/map/ChunkGenerator';
import {readMapPlacement,type MapPlacementRecord} from './MapPlacementRecord';

/** 城墙/墙记录（对应 CoverEntity 的持久化面） */
export interface WallRec {
  x: number; y: number; z: number;
  heading: number;
  variant: 'cover' | 'wall';
  hp: number;
  owner: 'player' | 'enemy';
}

/** 召唤友军记录（仅祖宗；kind 保留兼容旧档读取，旧档 drone 记录恢复时丢弃） */
export interface AllyRec {
  kind: 'drone' | 'sentinel';
  x: number; y: number; z: number;
  hp: number;
  itemId: string;
  /** 祖宗站桩基座高（drone 忽略） */
  stationaryBaseY?: number;
}

/** 地图常驻放置物：保留原形态、原位和当前耐久，旧档缺省为空。 */
export interface TurretRec {
  kind: 'dryer' | 'washer' | 'merged';
  x: number; y: number; z: number;
  hp: number; maxHp: number;
  stationaryBaseY: number;
}

/** 地图标记记录 */
export interface MarkerRec {
  x: number; z: number;
  label: string;
  color: string;
}

export interface WorldStateData {
  seed: number;
  /** 挖坑层数（chunkKey → 层数数组） */
  levels: [number, Uint8Array][];
  meteorBreaches?: [number,number[]][];
  roofDamage?: [number,[number,number][]][];
  /** ★ 地形记录（chunkKey → blockTypes；大地图回放） */
  mapRecords: [number, Uint8Array][];
  placedObjects: MapPlacementRecord[];
  /** 敌人施工仍保留独立记录；玩家放置物走公共协议。 */
  enemyWalls: WallRec[];
  /** ★ 小地图已探索记忆（持久；每天只换出生点） */
  explored?: ExploredMaskState | null;
  /** ★ 玩家地图标记（跨模式/跨天保留） */
  markers: MarkerRec[];
}

interface WorldStateRec {
  v: 2|3;
  seed: number;
  savedAt: number;
  levels: [number, string][];
  meteorBreaches?: [number,number[]][];
  roofDamage?: [number,[number,number][]][];
  mapRecords: [number, string][];
  placedObjects?:MapPlacementRecord[];
  /** v1/v2 旧数据仅用于迁移；v3 不重复写入。 */
  walls?: WallRec[];
  enemyWalls?: WallRec[];
  allies?: AllyRec[];
  turrets?: TurretRec[];
  markers: MarkerRec[];
  explored?: {
    x0: number; z0: number; w: number; h: number;
    count: number; bits: string; sparse: number[];
    /** ★ 稀疏格按 chunk 聚合的 60×60 位图（新档；旧档无此字段 → 回退 sparse 数组） */
    chunks?: [string, string][];
  } | null;
}

const KEY_PREFIX = 'arknights_rogue_world_';
/** 最多保留的世界缓存份数（LRU：按 savedAt 淘汰最旧） */
const MAX_ENTRIES = 4;

function keyOf(seed: number): string {
  return `${KEY_PREFIX}${seed}`;
}

function bytesToB64(u8: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin);
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * ★ 探索稀疏格 → 按 chunk 聚合的 60×60 位图（2026-11-14 修 QuotaExceeded）：
 *   旧格式把稀疏格直接存 JSON 数字数组，28 万格 ≈ 2.3MB；探索是"开雾圆盘"
 *   ⇒ chunk 内高度稠密，聚合后每个满 chunk 只要 4.8KB（原 28.8KB），通常省 5~6 倍。
 */
function encodeSparseChunks(sparse: number[]): [string, string][] {
  const map = new Map<string, Uint8Array>();
  for (const k of sparse) {
    const c = cellKeyToXZ(k);
    const cx = Math.floor(c.x / CHUNK_SIZE);
    const cz = Math.floor(c.z / CHUNK_SIZE);
    const key = `${cx},${cz}`;
    let bits = map.get(key);
    if (!bits) {
      bits = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
      map.set(key, bits);
    }
    bits[(c.z - cz * CHUNK_SIZE) * CHUNK_SIZE + (c.x - cx * CHUNK_SIZE)] = 1;
  }
  const out: [string, string][] = [];
  for (const [key, bits] of map) out.push([key, bytesToB64(bits)]);
  return out;
}

/** ★ 探索 chunk 位图 → 稀疏格键列表（与 encodeSparseChunks 互逆）
 *  ★ 2026-07-13 删除：读档侧不再需要它 —— 新档直接把 chunk 位图交给 ExploredMask.fromState
 *    （旧实现要"解成 266 万格键 → 再建回位图"，白折腾两遍：慢 + 20MB 临时数组）。
 *    旧档（无 chunks）走原始 sparse 数组，不经过这里。 */

/** ★ 完整档曾因配额失败 → 本页面后续直接走降级档（避免每次重算 5MB 大串再抛异常） */
let degradedOnce = false;

/**
 * ★ 坑洞掩码压缩（2026-11-14 用户定调「chunk 掩码压缩，等需要用了解压拿出来改」）：
 *   levels 是 60×60 的层数掩码（3600B，绝大多数是 0），直接 b64 每块 4.8KB；
 *   游程编码后「没挖过」的块只剩几个字符，挖过的块通常也 < 200B。
 *   格式：`r:` + b64(游程流) / `b:` + b64(原始) / 无前缀 = 旧档原始 b64。
 *   游程流每段 3B：value(1B) + 长度(2B LE)。
 */
function encodeLevelsMask(lv: Uint8Array): string {
  const runs: number[] = [];
  let i = 0;
  while (i < lv.length) {
    const v = lv[i];
    let j = i + 1;
    while (j < lv.length && lv[j] === v) j++;
    const n = j - i;
    runs.push(v, n & 0xff, (n >> 8) & 0xff);
    i = j;
  }
  // 游程流不划算（每格都在变）→ 原样存
  if (runs.length >= lv.length) return 'b:' + bytesToB64(lv);
  return 'r:' + bytesToB64(new Uint8Array(runs));
}

/** 坑洞掩码解压（见 encodeLevelsMask；len = CHUNK_SIZE²） */
function decodeLevelsMask(s: string, len: number): Uint8Array {
  if (s.startsWith('r:')) {
    const src = b64ToBytes(s.slice(2));
    const out = new Uint8Array(len);
    let o = 0;
    for (let i = 0; i + 2 < src.length; i += 3) {
      const v = src[i];
      const n = src[i + 1] | (src[i + 2] << 8);
      if (o + n >= len) {
        out.fill(v, o, len);
        break;
      }
      out.fill(v, o, o + n);
      o += n;
    }
    return out;
  }
  return b64ToBytes(s.startsWith('b:') ? s.slice(2) : s);
}

/** 保存世界状态（v3）。★ 容量降级链（2026-09-19）：完整 → 丢地形记录 → 丢探索位图 →
 *  最小集（坑洞/敌墙/常驻物/标记）。任何一级成功即返回；全失败才告警（缓存非关键路径）。 */
export function saveWorldState(data: WorldStateData): void {
  // ★ 探索稀疏区：**直接用 ExploredMask 已维护好的 chunk 位图**（零重扫）。
  //   ★ 2026-07-13：旧实现每次保存都 encodeSparseChunks(sparse) 重扫全部稀疏格
  //   （实测 266 万格 ≈ 500ms ⇒ "每到一个新 chunk 卡 0.5s"）。新格式由 ExploredMask
  //   在 mark 时增量维护 chunk 位图 ⇒ 这里只编码 chunk 数（~1300 个）而非 266 万格。
  //   ★ 兼容：老状态（没有 chunks）才回退到重扫。
  const exploredChunks = data.explored
    ? (data.explored.chunks && data.explored.chunks.length > 0
        ? data.explored.chunks.map(([key, bits]) => {
            // ★ 运行时用整数 chunkKey（V8 Map 整数键更快）⇒ 存档仍写 "cx,cz" 字符串（格式定稿）
            const cz = (key % 8192) - 4096;
            const cx = Math.floor(key / 8192) - 4096;
            return [`${cx},${cz}`, bytesToB64(bits)] as [string, string];
          })
        : encodeSparseChunks(data.explored.sparse))
    : null;
  const build = (withRecords: boolean, withExplored: boolean): WorldStateRec => {
    const ex = withExplored ? data.explored : null;
    return {
      v: 3,
      seed: data.seed,
      savedAt: Date.now(),
      levels: data.levels.map(([k, lv]) => [k, encodeLevelsMask(lv)]),
      meteorBreaches: data.meteorBreaches,
      roofDamage: data.roofDamage,
      mapRecords: withRecords ? data.mapRecords.map(([k, bt]) => [k, bytesToB64(bt)]) : [],
      placedObjects:data.placedObjects,
      enemyWalls: data.enemyWalls,
      markers: data.markers,
      explored: ex ? {
        x0: ex.x0, z0: ex.z0, w: ex.w, h: ex.h,
        count: ex.count, bits: bytesToB64(ex.bits),
        sparse: [], // ★ 新档不再写原始稀疏数组（体积大头）；读取端走 chunks
        chunks: exploredChunks ?? [],
      } : null,
    };
  };
  const attempts: [boolean, boolean][] = degradedOnce
    ? [[false, true], [false, false]]
    : [[true, true], [false, true], [false, false]];
  for (let i = 0; i < attempts.length; i++) {
    const [recs, exp] = attempts[i];
    try {
      if (i > 0) {
        // ★ 关键修复（2026-11-14）：降级重试前先删旧值 —— 否则旧的 ~5MB 记录仍占配额，
        //   最小集（几百 KB）也会因「旧值 + 新值 > 上限」永远写不进去（QuotaExceeded 死循环）。
        localStorage.removeItem(keyOf(data.seed));
      }
      const rec = build(recs, exp);
      const json = JSON.stringify(rec);
      localStorage.setItem(keyOf(data.seed), json);
      console.info(
        `[世界缓存] 保存 seed=${data.seed} 坑洞=${data.levels.length} 地形记录=${recs ? data.mapRecords.length : 0}`
        + ` 探索=${exp && data.explored ? data.explored.count : 0} 标记=${data.markers.length} 常驻物=${data.placedObjects.length}`
        + ` 敌墙=${data.enemyWalls.length}`
        + ` 体积=${(json.length / 1024).toFixed(0)}KB`,
      );
      return;
    } catch (e) {
      if (recs && exp) degradedOnce = true; // 完整档已不可能 → 本页面后续直接降级
      console.warn('[世界缓存] 保存降级重试（丢记录/探索）:', e);
    }
  }
  console.warn('[世界缓存] 保存失败（已降级到最小集仍失败）');
}

/** 旧混存敌墙迁移时去重，避免同时存在于两个旧字段的记录重复恢复。 */
function readEnemyWalls(rec:Partial<WorldStateRec>):WallRec[]{
  const seen=new Set<string>(),out:WallRec[]=[];
  for(const w of [...(rec.enemyWalls??[]),...(rec.walls??[]).filter(w=>w?.owner==='enemy')]){
    if(!w||![w.x,w.y,w.z,w.heading,w.hp].every(Number.isFinite)||w.hp<=0)continue;
    const key=[w.x,w.y,w.z,w.heading,w.variant].join(':');if(seen.has(key))continue;seen.add(key);out.push({...w,owner:'enemy'});
  }return out;
}

/** v3 单一真源优先，即使为空也不从旧字段复活已拆除的物体。 */
function readPlacedObjects(rec:Partial<WorldStateRec>):MapPlacementRecord[]{
  const raw:unknown[]=Array.isArray(rec.placedObjects)?rec.placedObjects:[
    ...(rec.walls??[]).filter(w=>w&&w.owner!=='enemy').map(w=>({type:'wall',x:w.x,y:w.y,z:w.z,hp:w.hp,data:{variant:w.variant,heading:w.heading,baseMaxHp:w.hp}})),
    ...(rec.allies??[]).filter(a=>a&&a.kind==='sentinel').map(a=>({type:'sentinel',x:a.x,y:a.y,z:a.z,hp:a.hp,data:{itemId:a.itemId,stationaryBaseY:a.stationaryBaseY??a.y}})),
    ...(rec.turrets??[]).filter(t=>t&&['dryer','washer','merged'].includes(t.kind)).map(t=>({type:'turret',x:t.x,y:t.y,z:t.z,hp:t.hp,maxHp:t.maxHp,data:{variant:t.kind,stationaryBaseY:t.stationaryBaseY}})),
  ];
  return raw.map(readMapPlacement).filter((r):r is MapPlacementRecord=>r!==null);
}

/** 读取世界状态（同 seed）；v1/v2 旧记录迁移至统一常驻物协议。 */
export function loadWorldState(seed: number): WorldStateData | null {
  try {
    const raw = localStorage.getItem(keyOf(seed));
    if (!raw) return null;
    const rec = JSON.parse(raw) as WorldStateRec | (Partial<WorldStateRec> & { v: 1 });
    if (!rec || rec.seed !== seed) return null;
    const ex = rec.explored;
    console.info(
      `[世界缓存] 读取 seed=${seed} 坑洞=${(rec.levels ?? []).length} 地形记录=${(rec.mapRecords ?? []).length}`
      + ` 探索=${ex ? ex.count : 0} 标记=${(rec.markers ?? []).length}`,
    );
    return {
      seed: rec.seed,
      levels: (rec.levels ?? []).map(([k, b]) => [k, decodeLevelsMask(b, CHUNK_SIZE * CHUNK_SIZE)] as [number, Uint8Array]),
      meteorBreaches: rec.meteorBreaches ?? [],
      roofDamage: rec.roofDamage ?? [],
      mapRecords: (rec.mapRecords ?? []).map(([k, b]) => [k, b64ToBytes(b)] as [number, Uint8Array]),
      placedObjects:readPlacedObjects(rec),
      enemyWalls: readEnemyWalls(rec),
      markers: rec.markers ?? [],
      explored: ex ? {
        x0: ex.x0, z0: ex.z0, w: ex.w, h: ex.h,
        count: ex.count, bits: b64ToBytes(ex.bits),
        // ★ 新档：直接把 chunk 位图交给 ExploredMask.fromState（**不再解成 266 万个格键**）
        //   —— 旧实现 decodeSparseChunks → fromState 再建回位图 = 白折腾两遍（慢 + 20MB 临时数组）。
        chunks: ex.chunks && ex.chunks.length > 0
          ? ex.chunks.map(([k, b]) => {
              // ★ 存档是 "cx,cz" 字符串 ⇒ 还原成运行时用的整数 chunkKey
              const comma = k.indexOf(',');
              const cx = Number(k.slice(0, comma));
              const cz = Number(k.slice(comma + 1));
              return [chunkKeyOf(cx, cz), b64ToBytes(b)] as [number, Uint8Array];
            })
          : undefined,
        // ★ 旧档（无 chunks）→ 回退原始稀疏数组
        sparse: ex.chunks && ex.chunks.length > 0 ? [] : (ex.sparse ?? []),
      } : null,
    };
  } catch (e) {
    console.warn('[WorldStateCache] 读取失败（忽略）:', e);
    return null;
  }
}

/** LRU 清理：最多 MAX_ENTRIES 份，且总量不超过 3MB（给 localStorage 5MB 配额留余量） */
export function pruneWorldStates(max = MAX_ENTRIES): void {
  try {
    const entries: { key: string; savedAt: number; size: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(KEY_PREFIX)) continue;
      const raw = localStorage.getItem(k) ?? '';
      let savedAt = 0;
      try {
        savedAt = (JSON.parse(raw) as { savedAt?: number }).savedAt ?? 0;
      } catch { /* 损坏项按最旧处理 */ }
      entries.push({ key: k, savedAt, size: raw.length });
    }
    if (entries.length <= 1) return;
    entries.sort((a, b) => b.savedAt - a.savedAt);
    let total = 0;
    for (let i = 0; i < entries.length; i++) {
      total += entries[i].size;
      // ★ 至少保留最新一份；超过份数或总量超 3MB 就从这里往后全删
      if (i >= max || (i > 0 && total > 3 * 1024 * 1024)) {
        for (let j = i; j < entries.length; j++) localStorage.removeItem(entries[j].key);
        break;
      }
    }
  } catch { /* 忽略 */ }
}

/** 清空全部世界缓存（删档 / ?wipe=1） */
export function clearWorldStates(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(KEY_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch { /* 忽略 */ }
}
