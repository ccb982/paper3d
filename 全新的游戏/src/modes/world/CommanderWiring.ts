// ============================================================
// CommanderWiring —— 蜂群指挥器端口接线（模式层注入；《RTS架构.md》§3）
// ============================================================
// 兵力创建全权交给蜂群架构：本模块把"生成敌人 / 造掩体 / 挖战壕"三个端口
// 接到模式层实现（WorldSpawner / CoverEntity / ChunkManager），保持 WorldMode 行数收敛。
// ============================================================

import type * as THREE from 'three';
import type { EntityManager } from '../../entity/EntityManager';
import type { UnitRole } from '../../entity/SwarmUnit';
import type { RasterMap } from '../../services/map/RasterMap';
import type { ChunkManager } from '../../services/map/ChunkManager';
import type { MobDef, WorldSpawner } from '../../systems/spawn/WorldSpawner';
import type { SwarmData } from '../../systems/swarm/data/SwarmData';
import { pickDef } from '../../systems/spawn/MobPick';
import { EARLY_DEPLOYMENT_END } from '../../systems/swarm/PostureFn';
import { buildEnemyCover } from './EnemyCoverBuild';

export interface CommanderWiringDeps {
  data: SwarmData;
  spawner: WorldSpawner;
  raster: RasterMap;
  mobDefs: MobDef[];
  entities: EntityManager;
  scene: THREE.Scene;
  chunks: ChunkManager | null;
  /** 可站面高度（WorldMode.deploySurfaceAt 薄包装） */
  surfaceAt: (x: number, z: number) => number;
  /** 玩家位置（生成点距离门控） */
  playerPos: () => { x: number; z: number };
  actorPos?:()=>{x:number;z:number;y?:number};
  /** ★ 兵力闸门（账本 canSpawn；用户定 2026-09-30：HUD 的敌人总数/上限必须真的调控生成） */
  canSpawn?: () => boolean;
}

/** ★ 一次性接线（enter）：buildCover / digTrench / spawnMob */
export function wireCommanderPorts(d: CommanderWiringDeps): void {
  // ★ 掩体朝向修正（rts 口径）：正面朝**舰**（威胁来源）；件数据带 face（岗哨斜件/封口）优先
  d.data.buildCover = (x, z, v, face) =>
    buildEnemyCover(d.entities, d.scene, x, d.surfaceAt(x, z), z, v, d.data.defensePlan, face ?? d.playerPos());
  d.data.digTrench = (x, z) => {
    d.chunks?.digRect(x, z, 3, 3);   // ★ 7×7 宽面：逐级缩小约束下才能挖深
  };
  // ★★ 批量挖战壕（2026-11-08）：一次 tick 的多遍挖掘合并成一次落地
  //   → 深度场窗扫（r+12 米窗口 ≈ 50×50 格 × 包络场）只做 1 次而非 N 次。
  //   逐点 digTrench 仍保留（子弹/单点挖掘走它）。
  d.data.digTrenchBatch = (points) => {
    if (points.length === 0) return;
    if (points.length === 1) { d.chunks?.digRect(points[0].x, points[0].z, 3, 3); return; }
    d.chunks?.digRectBatch(points, 3, 3);
  };
  // ★ 所有地形破坏（子弹/战壕/任何挖坑）→ L1 战壕层（挖改格=战壕）
  if (d.chunks) {
    d.chunks.onTerrainDig = (x, z, r) => d.data.noteTerrainDig(x, z, r);
    d.chunks.onTerrainDigBatch = areas => d.data.noteTerrainDigBatch(areas);
  }
  // ★ 兵力创建（全权在蜂群架构）：按角色挑名册兵种；精英按 elite 标签挑
  //   → 走唯一收口 spawnOne（落点闸门 / MAX_ALIVE / 记账；绕过旧每日配额）
  //   ★ **生成点必须距玩家 ≥80m**：不够就**沿来向向外推**（保持正面阵形，
  //   绝不从玩家径向外推——那会把阵形推成围着玩家的一圈）；到位靠行军
  const deploy = (def: MobDef, x: number, z: number): boolean => {
    if (d.canSpawn && !d.canSpawn()) return false;
    const place = (px: number, pz: number) => d.data.deploymentPoint(px, pz, !!def.isAir);
    // Early scouts are still real entries in the same ledger. Suppress pack expansion
    // only here, before passing through the standard terrain and spawn validation.
    if (d.data.battlePosture !== 'assault' && d.data.lastT01 <= EARLY_DEPLOYMENT_END && !def.canBuild) {
      const q = place(x,z);
      return !!q && d.spawner.spawnSingle(def,q.x,d.raster.surfaceHeightAt(q.x,q.z),q.z);
    }
    return d.spawner.spawnOne(def, x, d.raster.surfaceHeightAt(x, z), z, -1, false, place);
  };
  // 施工兵也可带盾。普通近战补员不能绕过工程队的分区、在途和编制上限。
  const combatDefs = d.mobDefs.filter(m => !m.canBuild);
  const pickAcc: { [k: string]: number } = {};
  let preferActor=true;
  const spawnMobPort = (x: number, z: number, role: UnitRole, elite = false, near = false) => {
    // ★ 兵力闸门（唯一判据 = SwarmLedger.canSpawn）：**配额 total**（累计消耗，击杀不返还）
    //   与**上限 releaseCap**（并发在场，随事态增大）两个变量同时卡
    if (d.canSpawn && !d.canSpawn()) return false;
    const p = d.playerPos();
    const plan = d.data.defensePlan;
    const ax = plan?.approachX ?? 1, az = plan?.approachZ ?? 0;
    let sx = x, sz = z;
    // ★ near（开局班底）：直接在锚点生成（工程队立刻开工）；否则按旧规则外推 ≥80m
    if (!near) {
      for (let i = 0; i < 10 && Math.hypot(sx - p.x, sz - p.z) < 80; i++) {
        sx += ax * 10; sz += az * 10;
      }
    }
    // ★ 兵种选取（用户定 2026-09-27）：同 role **按名册权重轮询全部非精英兵种**（不再只取第一个）；
    //   精英 → 精英；飞行兵包括自爆兵（用户定）。acc 常驻本接线作用域（确定性、均匀）。
    // 出场窗口由补兵端口决定。读档或跨日有同类精英存活时，不重复投放。
    const def = pickDef<MobDef>(combatDefs, role, elite, pickAcc, m=>d.spawner.rosterWeight(m.id));
    if (elite && def) {
      for (const s of d.data.system.squads.all()) {
        if (s.members.size && d.mobDefs[s.mobKind]?.id === def.id) return false;
      }
    }
    if (!def) return false;
    // Later reinforcement beats prioritize vacancies near the separated player
    // while leaving alternating allocations to the existing ship deployment.
    // Same roster, physical spawn validation and daily ledger; no new quota.
    const actor=d.actorPos?.(),ledger=d.data.system.ledger;
    if(actor && d.data.lastT01>=EARLY_DEPLOYMENT_END &&
       Math.hypot(actor.x-p.x,actor.z-p.z)>35 && preferActor){
      let nearby=0;
      for(const squad of d.data.system.squads.all()){
        const m=squad.members.get(squad.leaderUid);
        if(m&&Math.hypot(m.x-actor.x,m.z-actor.z)<60)nearby+=squad.members.size;
      }
      if(nearby<Math.max(2,Math.min(10,Math.ceil(ledger.releaseCap*.35)))){
        const table=d.data.passTable;
        const base=ledger.committed*2.39996323;
        // Spawn outside close combat and only along real reachable ground.
        for(const r of [45,55,65])for(let i=0;i<8;i++){
          const ang=base+i*Math.PI/4,qx=actor.x+Math.cos(ang)*r,qz=actor.z+Math.sin(ang)*r;
          const qy=d.raster.surfaceHeightAt(qx,qz);
          if(!def.isAir&&(!table.canStand(qx,qz)||!table.reachableLayer(qx,qz,qy,actor.x,actor.z,actor.y)))continue;
          if(d.spawner.spawnSingle(def,qx,qy,qz)){preferActor=false;return true;}
        }
      }
    }
    // Scatter scouts in a wider neighborhood, then fall back to the known anchor.
    // deploymentPoint still verifies the resulting ring/terrain route.
    const dispersed = d.data.battlePosture !== 'assault' && d.data.lastT01 <= EARLY_DEPLOYMENT_END;
    // 常规补员与清场补员共享近场生成策略：旧远端锚点先尝试舰旁可达站位。
    // 保留原远端锚点作为地形不允许时的兜底；不影响累计编制。
    if(near && !dispersed && Math.hypot(sx-p.x,sz-p.z)>65){
      const base=Math.atan2(sz-p.z,sx-p.x);
      for(let i=0;i<8;i++){
        const a=base+i*Math.PI/4,r=35+Math.random()*15;
        const qx=p.x+Math.cos(a)*r,qz=p.z+Math.sin(a)*r;
        if(!def.isAir&&(!d.data.passTable.canStand(qx,qz)||!d.data.canAdvanceFrom(qx,qz)))continue;
        if(d.spawner.spawnSingle(def,qx,d.raster.surfaceHeightAt(qx,qz),qz)){preferActor=true;return true;}
      }
    }
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = dispersed ? (i === 5 ? 0 : 8 + Math.random() * 10) : (i === 0 ? 0 : 2 + Math.random() * 6);
      const qx = sx + Math.cos(a) * r;
      const qz = sz + Math.sin(a) * r;
      // 已进入攻势的舰旁补员：合法近场点不再被旧事态环带外推。
      // 同一 spawnSingle 校验地表、并发、账本；地面需有可行通路。
      const dist=Math.hypot(qx-p.x,qz-p.z);
      if(near && !dispersed && dist>=30 && dist<=65 &&
         (def.isAir || (d.data.passTable.canStand(qx,qz)&&d.data.canAdvanceFrom(qx,qz))) &&
         d.spawner.spawnSingle(def,qx,d.raster.surfaceHeightAt(qx,qz),qz)){preferActor=true;return true;}
      if (deploy(def, qx, qz)){preferActor=true;return true;}
    }
    return false;
  };
  // 缺少可施工兵种时如实返回失败，避免把普通兵计成工兵并占用补队宽限。
  const spawnBuilderPort = (x: number, z: number) => {
    if (d.canSpawn && !d.canSpawn()) return false;
    const def = d.mobDefs.find(m => m.canBuild);
    if (!def) return false;
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = i === 0 ? 0 : 2 + Math.random() * 6;
      const sx = x + Math.cos(a) * r;
      const sz = z + Math.sin(a) * r;
      if (deploy(def, sx, sz)) return true;
    }
    return false;
  };
  // ★ 统一装配原子生成口（此后创建只经四兵种管理器；旧名单/班底/大队创建已删）
  d.data.attachSpawnPorts({ mob: spawnMobPort, builder: spawnBuilderPort });
}
