// ============================================================
// modes/world/EngineWiring —— 新蜂群引擎装配（本体侧；《移植清单》P2）
// ============================================================
// 把 rts 验证过的"引擎 + 队长核 + 战术侧"接进本体 WorldMode：
//   LiveView（引擎只读输入） → EngineBridge（唯一指挥链）→ SquadRegistry（队长核）
//   ＋ swarm 源注入（live order / fire gate / squad state / gone / tier 交接）
//   ＋ tactics（SectorBuilder/BattalionManager，0.5s 摊销）
// 不包含：调试覆盖层 / 命令面板（按用户口径不移植）。
// ============================================================

import type * as THREE from 'three';
import type { EntityManager } from '../../entity/EntityManager';
import type { EnemyBase } from '../../entity/EnemyBase';
import type { RasterMap } from '../../services/map/RasterMap';
import type { ChunkManager } from '../../services/map/ChunkManager';
import {type MobDef, WorldSpawner} from '../../systems/spawn/WorldSpawner';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import { AUTONOMY, SWARM } from '../../systems/swarm/SwarmConfig';
import { simNow } from '../../services/SimClock';
import { AGENT_TARGET_SHIP } from '../../systems/swarm/AgentPool';
import { EngineBridge, type LiveSquad } from '../../systems/swarm/engine/EngineBridge';
import { CharacterFxManager } from '../../services/fx/CharacterFxManager';
import { KIND } from '../../systems/swarm/TerrainSemantics';
import { SquadRegistry } from '../../systems/swarm/squad/SquadRegistry';
import { setLiveOrderSource } from '../../systems/swarm/squad/Anchor';
import { SectorBuilder } from '../../systems/swarm/tactics/SectorBuilder';
import { BattalionManager } from '../../systems/swarm/tactics/BattalionManager';
import { EARLY_DEPLOYMENT_END } from '../../systems/swarm/PostureFn';
import type { ExplorationSite } from '../../systems/swarm/engine/ExplorationPressure';

export interface EngineWiringHost {
  swarm: SwarmSystem;
  spawner: WorldSpawner;
  raster: RasterMap;
  scene: THREE.Scene;
  entities: EntityManager;
  chunks: ChunkManager | null;
  enemies: () => EnemyBase[];
  mobDefs: () => MobDef[];
  player(): { x: number; y?:number;z: number };
  ship(): { x: number; y?:number;z: number };
  surfaceAt(x: number, z: number): number;
  /** 主攻随机种子（可复现） */
  seed?: number;
  explorationSites?(now:number):readonly ExplorationSite[];
  boss?():boolean;
}

export interface EngineWiring {
  bridge: EngineBridge;
  tick(dt: number): void;
  dispose(): void;
}

/** 巡逻位移记录（判官豁免用）：近 30s 位移最大差值 >4m = 真在巡 */
function makePatrolMoved(): (uid: number, x: number, z: number, now: number) => boolean {
  const track = new Map<number, { t: number[]; x: number[]; z: number[] }>();
  return (uid, x, z, now) => {
    let tr = track.get(uid);
    if (!tr) { tr = { t: [], x: [], z: [] }; track.set(uid, tr); }
    tr.t.push(now); tr.x.push(x); tr.z.push(z);
    while (tr.t.length > 0 && now - (tr.t[0] as number) > 30) { tr.t.shift(); tr.x.shift(); tr.z.shift(); }
    if (track.size > 1024) track.clear();
    let mnX = Infinity, mxX = -Infinity, mnZ = Infinity, mxZ = -Infinity;
    for (let i = 0; i < tr.x.length; i++) {
      const vx = tr.x[i] as number, vz = tr.z[i] as number;
      if (vx < mnX) mnX = vx; if (vx > mxX) mxX = vx;
      if (vz < mnZ) mnZ = vz; if (vz > mxZ) mxZ = vz;
    }
    return Math.max(mxX - mnX, mxZ - mnZ) > 4;
  };
}

export function installEngineWiring(host: EngineWiringHost): EngineWiring {
  const { swarm, spawner, raster } = host;
  let nowS = 0;
  const patrolMoved = makePatrolMoved();

  // ---------- 队长核（唯一执行层） ----------
  const roleOf = (id: number): 'engineer' | 'flyer' | 'ranged' | 'melee' => {
    const sq = swarm.squads.get(id);
    const def = sq ? host.mobDefs()[sq.mobKind] as { role?: string; isAir?: boolean } | undefined : undefined;
    return sq?.builders ? 'engineer' : def?.isAir ? 'flyer' : def?.role === 'ranged' ? 'ranged' : 'melee';
  };
  const guardSlot = (id: number, anchor: { x: number; z: number }, q: { x: number; z: number }) => {
    const sem = swarm.data.semantics;
    const kind = sem.kindAt(anchor.x,anchor.z);
    if ((kind === KIND.Peak || kind === KIND.Plateau) && sem.kindAt(q.x,q.z) !== kind) return false;
    if (swarm.data.battlePosture !== 'assault') return true;
    const s = host.ship(), sq = swarm.squads.get(id), def = sq && host.mobDefs()[sq.mobKind];
    return !!s && !!def && Math.hypot(q.x-s.x,q.z-s.z) <= spawner.mobAgentStats(def).range - 1;
  };
  // 只缓存静态名册参数。位置、血量和队令仍从本拍读取。
  const motionStats = new WeakMap<MobDef, { speed: number; range: number }>();
  const statsOf = (def: MobDef) => {
    let stats = motionStats.get(def);
    if (!stats) { stats = spawner.mobAgentStats(def); motionStats.set(def,stats); }
    return stats;
  };
  let bridge: EngineBridge | null = null;
  setLiveOrderSource((id: number) => {
    const cur = bridge?.writer.store.get(id);
    return cur
      ? { kind: cur.order.kind, target: cur.order.target, anchor: cur.order.anchor, threat: cur.order.threat }
      : null;
  });
  swarm.setFireGate((uid: number) => bridge?.timers.canFire(uid) ?? true);
  const cores = new SquadRegistry(
    roleOf,
    (r, now) => bridge?.squads.report(r, now),
    (id: number) => {
      const sq = swarm.squads.get(id);
      return sq ? sq.members.size : 0;
    },
    {
      squadOf: (id: number) => swarm.squads.get(id) ?? null,
      ensurePath: (state, squad, now) => swarm.ensurePathFor(state, squad, now),
      // 巡逻腿围绕固定锚点交替，不能每次把当前位置当圆心向外漂。
      patrolNext: (id, x, z, ax, az, r, leg) => {
        const base = Math.atan2(z - az, x - ax) + (leg > 0 ? 1 : -1) * Math.PI / 2;
        for (const radius of [r, r * 0.6, r * 0.3]) {
          for (let i = 0; i < 8; i++) {
            const angle = base + i * Math.PI / 4;
            const q = swarm.data.movementGoal(id, ax + Math.cos(angle) * radius, az + Math.sin(angle) * radius);
            if (Math.hypot(q.x - x, q.z - z) > 2 && swarm.reachFrom(id, q.x, q.z)) return q;
          }
        }
        return null;
      },
      leaderTarget: (state, _squad, lx, lz) => swarm.leaderTarget(state, lx, lz),
      shipPoint: () => host.ship(),
      playerPoint: () => host.player(),
      coversNear: (x,z,r) => swarm.data.coverSitesNear(x,z,r),
      shelter: (c, threat, slot) => swarm.data.shelters(c, threat, slot),
      guardSlot,
      upperTarget:(x,z,y)=>!!swarm.data.passTable.upperAt(x,z,y),
      canReach: (id, x, z) => swarm.reachFrom(id, x, z),
      protectNext: (id, x, z, ax, az, r, leg) => {
        const p = swarm.patrolNext(x, z, ax, az, r, leg);
        if (!p) return null;
        const q = swarm.data.movementGoal(id, p.x, p.z);
        return swarm.reachFrom(id, q.x, q.z) && Math.hypot(q.x - x, q.z - z) > 1.5 ? q : null;
      },
      coverFrom: (tx, tz, x, z) => swarm.data.debugHasCover(tx, tz, x, z),
      movementGoal: (id, x, z, exact) => swarm.data.movementGoal(id, x, z, exact),
      fireAllowed: (uid) => bridge?.timers.canFire(uid) ?? true,
      applyDirective: (uid, order, dir, until, ax, az) => swarm.applyDirectivePort(uid, order, dir, until, ax, az),
      mobTactics: (mi) => host.mobDefs()[mi]?.tactics ?? null,
    },
  );
  swarm.setSquadStateSource((id: number) => cores.stateOf(id) ?? null);
  swarm.setSquadGone((id: number) => {
    cores.drop(id);
    bridge?.writer.release(id);
    bridge?.squads.remove(id);
  });

  // ---------- LiveView → EngineBridge ----------
  bridge = new EngineBridge({
    player: () => host.player(),
    boss:()=>host.boss?.()??false,
    ship: () => host.ship(),
    squads: () => {
      const out: LiveSquad[] = [];
      for (const sq of swarm.squads.all()) {
        const def = host.mobDefs()[sq.mobKind];
        const role = sq.builders ? 'engineer' : def?.isAir ? 'flyer' : def?.role === 'ranged' ? 'ranged' : 'melee';
        const lead = sq.members.get(sq.leaderUid);
        let lx = 0, lz = 0;
        if (lead) { lx = lead.x; lz = lead.z; }
        else { const c = { x: 0, z: 0 }; swarm.squads.centroidOf(sq.id, c); lx = c.x; lz = c.z; }
        let sh = 0, sm = 0;
        for (const m of sq.members.values()) { sh += m.hp; sm += m.maxHp; }
        const cv = cores.viewOf(sq.id);
        out.push({
          id: sq.id, leaderUid: sq.leaderUid, role, x: lx, z: lz,y:lead?.y,
            raid: swarm.raidTarget(sq.leaderUid),
          doctrine: def?.tactics?.engine, suicide: sq.suicide, singleton: sq.singleton, elite: def?.elite,
          speed: def && statsOf(def).speed, range: def && statsOf(def).range,
          alive: sq.members.size, full: sq.members.size + sq.casualties,
          hpRatio: sm > 0 ? sh / sm : 1,
          phase: cv?.phase, atom: cv?.atom, progress: cv?.progress, stillS: cv?.stillS,
        });
      }
      return out;
    },
    enemies: () => {
      const out: { uid: number; x: number; z: number }[] = [];
      for (const e of host.enemies()) out.push({ uid: e.swarmUid, x: e.position.x, z: e.position.z });
      const pool = swarm.pool;
      for (let i = 0; i < pool.count; i++) out.push({ uid: pool.swarmUid[i], x: pool.x[i], z: pool.z[i] });
      return out;
    },
    attackables: () => {
      const eng = new Set<number>();
      for (const sq of swarm.squads.all()) if (sq.builders) for (const uid of sq.members.keys()) eng.add(uid);
      const out: { uid: number; x: number; z: number;y:number; range?: number }[] = [];
      const rCache = new Map<number, number>();
      const rangeOf = (mi: number): number => {
        let r = rCache.get(mi);
        if (r === undefined) { const def = host.mobDefs()[mi]; r = def ? spawner.mobAgentStats(def).range : 25; rCache.set(mi, r); }
        return r;
      };
      for (const e of host.enemies()) {
        if (e.dead || e.hp <= 0 || e.lifeState !== 'active') continue;
        if (eng.has(e.swarmUid)) continue;
        const sq = swarm.squads.squadOf(e.swarmUid);
        const mi = sq?.mobKind ?? -1;
        const ranged = mi >= 0 && host.mobDefs()[mi]?.role === 'ranged';
        out.push({ uid: e.swarmUid, x: e.position.x, y:e.position.y,z: e.position.z, range: ranged ? rangeOf(mi) : undefined });
      }
      const pool = swarm.pool;
      for (let i = 0; i < pool.count; i++) {
        if (eng.has(pool.swarmUid[i])) continue;
        out.push({ uid: pool.swarmUid[i], x: pool.x[i], y:pool.y[i],z: pool.z[i], range: pool.ranged[i] === 1 ? pool.meleeRange[i] : undefined });
      }
      return out;
    },
    engineer: () => swarm.data.engineerPort(guardSlot),
    creation: () => swarm.data.combatCreationPort(),
    posture: () => swarm.data.postureP,
    attackDesire:uid=>swarm.attackDesireFor(uid),
    assault: () => swarm.data.battlePosture === 'assault',
    ascentTarget: id => swarm.data.ascentTarget(id),
    explorationSites: now => host.explorationSites?.(now)??[],
    underAttack: (id: number) => {
      const t = swarm.recentHits.get(id);
      return t !== undefined && nowS - t <= AUTONOMY.SQUAD_ALERT_S;
    },
    clampRing: (x, z) => swarm.data.clampToRing(x, z),
    sectorLock: (id, x, z) => swarm.data.sectorLockTarget(id, x, z),
    flyerSpot: (id, x, z) => swarm.data.flyerSupportPoint(id, x, z),
    blockedAt: (x, z) => raster.tileDefAt(x, z).genRole === 'pit',
    groundHeight: (x,z,y) => y===undefined?swarm.data.deploymentHeight(x,z):raster.surfaceHeightAtFor(x,z,y),
    scoreAt: (id, x, z) => swarm.data.scoreForSquad(id, x, z),
    openAt: (x,z) => {
      // 大体型优先选周围留有一格余量的落脚点，硬通行仍由队长导航验证。
      let n = 0;
      for (const d of [-3,3]) {
        if (swarm.data.canTraverse(x,z,x+d,z)) n++;
        if (swarm.data.canTraverse(x,z,x,z+d)) n++;
      }
      return n;
    },
    canReach: (id, x, z,y) => swarm.reachFrom(id, x, z,y),
    // ★ 批量可达（治"engine 卡数秒"）：一个队长起点 × 多候选 → 一次 BFS 铺开
    canReachBatch: (id, pts) => swarm.reachBatchFrom(id, pts),
    coversNear: (x,z,r) => swarm.data.coverSitesNear(x,z,r),
    airGarrison: (id) => {
      const sq = swarm.squads.get(id);
      return !!sq && host.mobDefs()[sq.mobKind]?.tactics?.engine?.mode === 'garrison';
    },
    garrisonSpot: (id,x,z,occupied,previous) => {
      const sq = swarm.squads.get(id), def = sq && host.mobDefs()[sq.mobKind];
      if (!def) return null;
      const { range } = statsOf(def);
      return swarm.data.rangedGarrison(id,x,z,{
        range, standoff: def.tactics?.engine?.standoff ?? range * 0.9, occupied, previous,
        preferCover: def.tactics?.engine?.preferCover,
        airHeight: def.isAir ? def.airAltitude ?? 3 : 0,
      });
    },
    stuckR: (uid: number) => {
      const sq = swarm.squads.squadOf(uid);
      if (!sq) return undefined;
      const ost = bridge?.writer.store.get(sq.id)?.order;
      if (ost?.state === 'protect') {
        const m = sq.members.get(sq.leaderUid);
        if (m && Math.hypot(m.x - ost.target.x, m.z - ost.target.z) <= 14) return 1.5;
      }
      return undefined;
    },
    agents: () => {
      const p = swarm.pool; const out: { uid: number; x: number; z: number }[] = [];
      for (let i = 0; i < p.count; i++) out.push({ uid: p.swarmUid[i], x: p.x[i], z: p.z[i] });
      return out;
    },
    t01: () => swarm.data.lastT01,
    ledgerTotal: () => swarm.ledger.total,
    burstRemaining:()=>Math.max(0,Math.min(swarm.ledger.remaining,WorldSpawner.MAX_ALIVE-host.enemies().length-swarm.count)),
    reinforcementSituation:()=>{
      const l=swarm.ledger;
      return {committed:l.committed,alive:l.alive};
    },
    setReleaseCap: (cap: number, committedCap: number) => swarm.ledger.setReleaseLimits(cap, committedCap),
    exemptOf: (uid: number) => {
      const sq = swarm.squads.squadOf(uid);
      if (!sq) return null;
      if (swarm.orderKindOf(sq.id) === 'garrison') return 'garrison';
      {
        const ost = bridge?.writer.store.get(sq.id)?.order;
        if (ost?.mission === 'explore-guard' && ost.state==='hold') return 'garrison';
        if (ost?.mission === 'harass' && ost.state==='hold') return 'combat';
        if (ost?.mission === 'explore-patrol' && ost.state==='hold') return 'patrol';
        if (ost?.mission === 'patrol') {
          const m = sq.members.get(uid);
          if (m && patrolMoved(uid, m.x, m.z, nowS)) return 'patrol';
        }
      }
      if (sq.type === 'ranged' && bridge?.hasFirePermit(uid) === true) return 'fire';
      const hitAt = swarm.recentHits.get(sq.id);
      if (hitAt !== undefined && nowS - hitAt <= AUTONOMY.SQUAD_ALERT_S) return 'hit';
      const p = swarm.pool;
      for (let i = 0; i < p.count; i++) {
        if (p.swarmUid[i] === uid && p.noDemoteUntil[i] > nowS) return 'combat';
      }
      return null;
    },
    retire: (uid: number, why: string) => {
      if (why === 'stuck') {
        const sq = swarm.squads.squadOf(uid);
        const def = sq ? host.mobDefs()[sq.mobKind] as { elite?: boolean; squadMode?: string } | undefined : undefined;
        const special = !!def && (def.elite === true || def.squadMode === 'singleton');
        if (special) {
          const respawn = (x: number, y: number, z: number, mhp: number): boolean => {
            for (let k = 0; k < 6; k++) {
              const a2 = (k / 6) * Math.PI * 2;
              const r = k === 0 ? 0 : 2 + (k % 3) * 2;
              const qx = x + Math.cos(a2) * r, qz = z + Math.sin(a2) * r;
              const qy = raster.surfaceHeightAt(qx, qz);
              if (spawner.spawnSingle(def as never, qx, qy, qz, -1, false, mhp)) return true;
            }
            const c = swarm.data.clampToRing(x, z);
            if (Math.hypot(c.x - x, c.z - z) > 1 && spawner.spawnSingle(def as never, c.x, raster.surfaceHeightAt(c.x, c.z), c.z, -1, false, mhp)) return true;
            return spawner.spawnSingle(def as never, c.x, raster.surfaceHeightAt(c.x, c.z), c.z, -1, true, mhp);
          };
          for (const e of host.enemies()) {
            if (e.swarmUid !== uid) continue;
            const x = e.position.x, z = e.position.z, y = e.position.y;
            const mhp = (e as { maxHp?: number }).maxHp ?? 0;
            e.retire('recycled');
            respawn(x, y, z, mhp);
            return true;
          }
          const p = swarm.pool;
          for (let i = 0; i < p.count; i++) {
            if (p.swarmUid[i] !== uid) continue;
            const x = p.x[i], y = p.y[i], z = p.z[i], mhp = p.maxHp[i];
            swarm.recycleByUid(uid, why);
            respawn(x, y, z, mhp);
            return true;
          }
        }
      }
      for (const e of host.enemies()) {
        if (e.swarmUid !== uid) continue;
        e.retire(why === 'stuck' ? 'stuck' : 'despawned');
        return true;
      }
      spawner.dropStashByUid(uid);
      return swarm.recycleByUid(uid, why);
    },
    cancel: (squadId) => cores.drop(squadId),
    emit: (squadId, order, now) => { cores.accept(squadId, order, now); },
  });

  // ---------- 战术侧（扇区/大队；0.5s 摊销；只读计划，不发令） ----------
  const sectors = new SectorBuilder(swarm.data.shipHighland);
  const battalions = new BattalionManager();
  const mainSectors: number[] = [0];
  let acc = 0, roll = 0;
  let planSeen: typeof swarm.data.defensePlan = null;
  const seed = host.seed ?? 4242;
  const tacticalTick = (): void => {
    const swd = swarm.data;
    const ship = host.ship();
    const shipY = raster.surfaceHeightAtFor(ship.x,ship.z,ship.y??raster.surfaceHeightAt(ship.x,ship.z));
    if (planSeen !== swd.defensePlan) {
      planSeen = swd.defensePlan;
      sectors.clear();
      battalions.clear();
      mainSectors.length = 0;
      roll = 0;
    }
    const band = swd.fortifyBand;
    sectors.buildOne(ship.x, ship.z, shipY, band.rLo, band.rHi,
      (x, z) => swd.deploymentHeight(x, z), (x, z) => !swd.passTable.canStand(x, z) || raster.tileDefAt(x, z).genRole === 'pit');
    const recs: { id: number; role: 'engineer' | 'melee' | 'ranged' | 'flyer'; alive: number; x: number; z: number; atom?: string; phase?: string; progress?: number; stillS?: number }[] = [];
    for (const r of bridge!.squads.all()) recs.push({ id: r.id, role: r.role, alive: r.alive, x: r.x, z: r.z, atom: r.atom, phase: r.phase, progress: r.progress, stillS: r.stillS });
    battalions.refresh(recs);
    battalions.regroup();
    {
      const p01 = swarm.data.postureP;
      const k = p01 < 0.4 ? 1 : p01 < 0.75 ? 2 : 3;
      // 初轮等各扇区采样完成后再随机选，避免默认值 [0] 永远锁死首波。
      const unavailable = mainSectors.some((sec) => !sectors.sectors[sec]?.points.length);
      if (mainSectors.length !== k || unavailable || (roll === 0 && sectors.sectors.every(s => s.scanned))) {
        if (sectors.sectors.every(s => s.scanned)) roll++;
        const sel = sectors.selectMain(k, (seed * 2654435761 + roll * 7919) >>> 0);
        if (sel.length > 0) mainSectors.length = 0, mainSectors.push(...sel);
        else if (mainSectors.length === 0) mainSectors.push(0);
      }
    }
    battalions.deploy(mainSectors, ship.x, ship.z);
    battalions.gaps(mainSectors);
    swarm.data.mainSectors = [...mainSectors];
    swarm.data.squadSectorOf = (id) => battalions.deployPlan.get(id) ?? -1;
    const anchorCache = new Map<number, { stamp: number; a: { x: number; z: number } | null }>();
    swarm.data.sectorAnchorOf = (sec) => {
      const stamp = swarm.data.pathStamp;
      const hit = anchorCache.get(sec);
      if (hit && hit.stamp === stamp) return hit.a;
      const dispersed = swd.battlePosture !== 'assault' && swd.lastT01 <= EARLY_DEPLOYMENT_END;
      // Give the first sector scan time to finish so the very first reserve allocation
      // is not spent in the only sector scanned before the other seven.
      if (dispersed && !sectors.sectors.every(s => s.scanned)) return null;
      const pts = sectors.sectors[sec]?.points;
      if (!pts || pts.length === 0) { anchorCache.set(sec, { stamp, a: null }); return null; }
      if (dispersed) {
        // Sample legal anchors across the entire available sector, instead of
        // spawning every scout along its nearest-to-ship edge. The cache serves
        // the same tactical beat; the next beat may select another anchor.
        const start = Math.floor(Math.random() * pts.length);
        const ring = swd.ring;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[(start+i)%pts.length];
          if (p.d < ring.minD || (ring.maxD >= 0 && p.d > ring.maxD) || !swd.canAdvanceFrom(p.x,p.z)) continue;
          const a = { x: p.x, z: p.z };
          anchorCache.set(sec, { stamp, a });
          return a;
        }
      }
      let a: { x: number; z: number } | null = null;
      let bestReachD = Infinity;
      for (const p of pts) {
        if (p.d >= bestReachD || !swd.canAdvanceFrom(p.x, p.z)) continue;
        bestReachD = p.d; a = { x: p.x, z: p.z };
      }
      anchorCache.set(sec, { stamp, a });
      return a;
    };
  };

  // ★ 运行时诊断口（用户控制台：__wire.diag()）
  (globalThis as unknown as { __wire?: unknown }).__wire = {
    diag: () => ({
      plan: !!swarm.data.defensePlan,
      tableReady: swarm.data.passTable.ready,
      sectors: sectors.sectors.length,
      squads: [...bridge!.squads.all()].length,
      orders: bridge!.writer.recent(8).length,
      enemies: host.enemies().length,
      enemyPos: host.enemies().slice(0, 12).map((e) => [Math.round(e.position.x), Math.round(e.position.z)]),
      poolN: swarm.pool.count,
      poolPos: (() => { const p = swarm.pool; const out: [number, number][] = []; for (let i = 0; i < Math.min(12, p.count); i++) out.push([Math.round(p.x[i]), Math.round(p.z[i])]); return out; })(),
      squadStates: [...bridge!.squads.all()].slice(0, 8).map((x) => `${x.id}:${x.phase ?? ''}`),
      units: host.enemies().slice(0, 6).map((e) => {
        const cs = cores.stateOf(e.squadId ?? -1);
        return `${e.swarmUid}@sq${e.squadId ?? '-'} act=${e.activation ?? '?'} car=${e.carrier ?? '?'} ctrl=${e.controlSource ?? '-'} mt=${e.moveTarget ? 'Y' : 'N'} st=${cs?.execState ?? '-'} tgt=${cs?.order?.target ? `${Math.round(cs.order.target.x)},${Math.round(cs.order.target.z)}` : '-'}`;
      }),
      phase: swarm.data.stage,
      p: +swarm.data.postureP.toFixed(2),
      t01: +swarm.data.lastT01.toFixed(2),
      sch: +swarm.data.postureSchedule.toFixed(2),
      prov: +swarm.data.postureProvocation.toFixed(2),
      postureNow: swarm.data.battlePosture,
      posture: swarm.data.battlePosture,
    }),
    swarm, bridge, cores,
    /** ★ 死亡特效池探针（每类 3 个/复用计数；用户定 2026-09-30） */
    fxDbg: () => CharacterFxManager.dbg(),
  };
  let disposed = false;
  return {
    bridge,
    tick(dt: number): void {
      if (disposed) return;
      nowS = simNow();
      bridge!.tick(dt, nowS);
      cores.tick(dt, nowS, (id) => {
        const sq = swarm.squads.get(id);
        const lead = sq?.members.get(sq.leaderUid);
        return lead ? { x: lead.x, z: lead.z } : null;
      });
      acc += dt;
      if (acc >= 0.5) { acc = 0; tacticalTick(); }
      void SWARM; void AGENT_TARGET_SHIP;   // 保留引用（配置单源；供后续接线）
    },
    dispose(): void {
      disposed = true;
      setLiveOrderSource(null);
      swarm.setFireGate(() => true);
      swarm.setSquadStateSource(null);
    },
  };
}
