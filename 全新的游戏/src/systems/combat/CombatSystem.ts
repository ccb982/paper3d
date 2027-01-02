// ============================================================
// CombatSystem —— 命中解析层（《实体架构.md》§9.5 / P5）
// ============================================================
// 从 WorldMode 搬出（行为零变化）：
//   ① resolveBulletHit：子弹命中唯一入口 ——
//        祖宗弹 → 落点生成站桩友军；实体 → applyDamage；静态世界 → resolveImpact 一次权威判定
//   ② updateAgentHits：玩家/友军子弹 vs 蜂群代理（线段 vs 人群网格 → damageAgent → 飘字/回池）
// 掉落 / 友军生成 / 水面波动由模式层回调注入（物品 / UI / 水系统各自归口）。
// ============================================================

import type { BulletEntity, BulletHitPayload } from '../../services/combat/BulletEntity';
import type { BulletManager } from '../../services/combat/BulletManager';
import { applyDamage } from '../../services/combat/DamagePipeline';
import { bulletImpact } from '../../services/physics/BodyImpact';
import type { PhysicsWorld } from '../../services/physics/PhysicsWorld';
import type { ChunkManager, ImpactReport } from '../../services/map/ChunkManager';
import { playSfx } from '../../services/audio/Sfx';
import type { SwarmSystem } from '../swarm/SwarmSystem';
import type { EntityBase } from '../../entity/EntityBase';
import type { Visibility } from '../../services/visibility';
import { sweepTerrainCrossing, terrainNormalAt } from '../../services/combat/TerrainSweep';

/**
 * ★ 命中后子弹停放高度（米）：地表之上抬升一点，避免贴地时下一物理步
 *   又被判成「起点在地下」而误触发第二次命中。
 */
const BULLET_GROUND_LIFT = 0.02;

/** 爆裂黎明按命中瞬间的面板伤害独立结算，半径不受镜头和渲染缩放影响。 */
export const DAWN_BURST = { radius: 5, maxHeightDelta: 3, damageRatio: 1.2 } as const;
type ImpactPoint = BulletHitPayload['point'];

function liveEnemy(e: EntityBase): boolean {
  return e.camp === 'enemy' && e.entity.kind === 'enemy' && !e.dead && e.hp > 0
    && !e.tierStashed && e.lifeState === 'active';
}

function inBurst(p: ImpactPoint, x: number, y: number, z: number): boolean {
  const dx = x - p.x, dz = z - p.z;
  return dx*dx + dz*dz <= DAWN_BURST.radius ** 2 && Math.abs(y-p.y) <= DAWN_BURST.maxHeightDelta;
}

export interface CombatSystemDeps {
  physics: PhysicsWorld | null;
  swarm: SwarmSystem;
  /** 在场敌人。扫掠兜底检查可见性，爆炸按世界坐标判定。 */
  enemies?: () => readonly EntityBase[];
  /** ★ 统一可见性判据（锁定/命中/批量渲染唯一口径）；返回 null = 本帧未构建 */
  vis?: () => Visibility | null;
  /** 玩家/友军子弹池（代理线段判定只扫这个池；敌方弹不参与） */
  bullets: BulletManager;
  /**
   * ★ 全部子弹池（地形兜底扫掠用；玩家/友军/敌方弹走同一条判据）。
   *   敌方弹也穿地形（只是不挖坑）⇒ 一并覆盖。
   */
  allBulletPools: BulletManager[];
  chunks: ChunkManager;
  /** 友军弹落地生成站桩友军（WorldMode.spawnSentinelAt） */
  spawnSentinelAt(x: number, z: number, surfaceY:number): void;
  /** 静态命中掉落结算（WorldMode.spawnItemDrops） */
  spawnItemDrops(impact: ImpactReport): void;
  /** 命中点附近水面波动（WaterFx.agitateNear）★ fromPlayer=false ⇒ 敌人涟漪有上限 */
  agitateWaterNear(x: number, z: number, fromPlayer: boolean): void;
  /** 代理命中伤害数字（世界飘字） */
  showAgentDamage(x: number, y: number, z: number, dmg: number): void;
  /**
   * ★ 地形高度采样（数据层唯一真源 = RasterMap.baseSurfaceHeightAt）。
   *   地形物理 collider 是【分区懒建】的（chunk 创建时只有 1/9 分区建好，
   *   玩家周边 1 chunk 外的其余分区永不预建）⇒ 大片看得见的地形没有碰撞体，
   *   子弹打上去不产生物理接触 → 直接穿过去（用户实测：进入地图初期最明显）。
   *   ⇒ 地形命中改由高度场扫掠裁决，不依赖 collider 是否已建。
   *   返回 null = 该处数据未加载 → 判为未知（不判命中）。
   */
  terrainHeightAt(x: number, z: number): number | null;
  /** All projectile pools may displace loose snow, including enemy shots. */
  onGroundBreach?(x:number,z:number):void;
  onSnowContact?(from:ImpactPoint,to:ImpactPoint,impact:boolean):void;
  /** Optional game environmental contact: visual triggers, never modifies projectile physics. */
  onSceneContact?(from: {x:number;y:number;z:number},to:{x:number;y:number;z:number}):void;
}

export class CombatSystem {
  constructor(private readonly deps: CombatSystemDeps) {}

  /** Shared proxy-hit settlement + HUD feedback. Capture point before a hit can
   * trigger a carrier change; never read a recycled pool slot after settlement. */
  damageAgent(i:number,damage:number,lift=1.4):number {
    const {swarm}=this.deps;
    if(!swarm.agentAlive(i))return 0;
    const x=swarm.agentX(i),y=swarm.agentY(i),z=swarm.agentZ(i);
    const final=swarm.damageAgent(i,damage);
    if(final>0)this.deps.showAgentDamage(x,y+lift,z,final);
    return final;
  }

  /** 物理接触、实体扫掠、代理扫掠共用一次首击判定。直接伤害致死也会引爆。 */
  private hitActor(b: BulletEntity, target: EntityBase | number, point: ImpactPoint, base: number): void {
    const burst = (typeof target === 'number' || liveEnemy(target)) && b.takeDawnBurst();
    b.hitFx?.(typeof target === 'number' ? null : target, point, burst);
    if (typeof target === 'number') this.damageAgent(target, base);
    else {
      const result=applyDamage(base,b,target,{hitPoint:point});
      if(target.receiveImpact && result.final>0 && !target.dead) target.receiveImpact(bulletImpact(b,point,base));
    }
    if (!burst) return;

    // 直接命中者也吃一次爆炸。大型敌人的接触点可能离脚底超过 3 米。
    const damage = Math.round(base * DAWN_BURST.damageRatio);
    if (typeof target !== 'number' && liveEnemy(target)) {
      applyDamage(damage, b, target, { type: 'dawn_burst', hitPoint: point });
    }
    for (const e of this.deps.enemies?.() ?? []) {
      if (e === target || !liveEnemy(e)) continue;
      const p = e.position;
      if (!inBurst(point, p.x, p.y, p.z)) continue;
      applyDamage(damage, b, e, { type: 'dawn_burst', hitPoint: { x: point.x, y: e.hitAnchorY(), z: point.z } });
    }
    const { swarm } = this.deps;
    for (let i = 0; i < swarm.count; i++) {
      if (!swarm.agentAlive(i)) continue;
      if (i !== target && !inBurst(point, swarm.agentX(i), swarm.agentY(i), swarm.agentZ(i))) continue;
      this.damageAgent(i, damage, i === target ? 1.95 : 1.4);
    }
  }

  /** ★★ 命中解析层（唯一入口）：一次子弹碰撞 → 全分类结算。
   *   敌人实体 → 伤害管线 + 'damage' 事件（combat 归口）；
   *   静态世界（地块 / 装饰物）→ resolveImpact 一次权威判定 →
   *     地形扣除（消费地块属性）/ 水面波动 / 物品掉落（消费报告三键）。
   *
   *  ★ 2026-11-07 新增分支：**结构件命中（staticKind==='structure'）→ 子弹反弹**。
   *   水泥台座是建筑结构，不该被挖出坑（用户定 2026-11-07）。
   *   ⇒ 只播击中特效 + 金属撞击音，**不改地形、不掉落**；
   *     反弹由物理层 restitution 处理（子弹刚体 restitution=0.8）。
   */
  resolveBulletHit({ self, other, staticKind, point, damage }: BulletHitPayload,
    from=self.prevPhysPos??point,alreadyTraced=false): void {
    // Stamp against the pre-excavation ground and stop the segment at first contact.
    if(!alreadyTraced)this.deps.onSnowContact?.(from,point,!other&&staticKind!=='structure');
    if(self.camp==='player')this.deps.onSceneContact?.(point,point);
    if (!other || self.allyOnHit) self.hitFx?.(other, point, false);
    // ★ 祖宗弹：命中/落地 → 在落点生成站桩友军，子弹就地回收（不结算伤害、不改地形）
    if (self.allyOnHit) {
      self.deactivate();
      self.recycle?.();
      this.deps.spawnSentinelAt(point.x, point.z, point.y);
      return;
    }
    if (other) {
      // 伤害/事件统一在 applyDamage 内结算（base 已含攻击力 → 不再叠加）
      // ★ 命中点 = bullet 接触点（payload 自带）→ 受击染料落在中弹处
      this.hitActor(self, other, point, damage);
      return;
    }
    // ★ 结构件（水泥台座等）：子弹反弹 —— 不挖地形、不掉落（物理层已按 restitution 反弹）
    if (staticKind === 'structure') {
      playSfx('bulletGround');
      return;
    }
    // ★ 敌方弹（弩箭等）打地形：不改造地形、不掉落 —— 否则玩家能靠敌人弹"挖矿"
    //   （命中特效仍由 BulletEntity.hitFx 播放，反馈不缺）
    // ★★ 2026-12-07：敌方弹**也要水面涟漪**（只是有上限），所以这里不再直接 return，
    //   先 resolveImpact（只读）判水面，再决定要不要动地形。
    const enemyBullet = self.camp === 'enemy';
    const impact = this.deps.chunks.resolveImpact(point.x, point.y, point.z);
    if (enemyBullet) {
      // hit = 真打在水面；edge = 落在岸边（涟漪点会就近吸附到水面）⇒ 两者都给涟漪
      if (impact.water !== 'none') this.deps.agitateWaterNear(point.x, point.z, false);
      return;
    }
    this.deps.chunks.queueBulletImpact(impact,self.camp==='player'); // 玩家独立即时地形通道；其余游戏实体帧末合批
    if(self.camp==='player'&&!impact.capHit&&impact.water!=='hit')this.deps.onGroundBreach?.(point.x,point.z);
    // ★ 击地 / 击水音：water='hit' = 真打在水面上 → 水花；
    //   'edge'（岸边地块）和 'none' 都算打到实地 → 击地音（水面另有波动，不重复响）
    if (impact.water === 'hit') playSfx('bulletWater', 70);
    else playSfx('bulletGround');
    // ★ 玩家/友军子弹的涟漪**不设上限**（fromPlayer=true）
    this.deps.agitateWaterNear(point.x, point.z, true); // 水面波动
    if (!impact.capHit) this.deps.spawnItemDrops(impact); // 掉落：ground/water/crystal 全来自报告（洞顶不掉）
  }

  /**
   * ★★ 子弹**反弹**（用户定 2026-12-08）：命中敌人后**不清除**，按法线反射速度继续飞。
   *  ★ 为什么要自己算：蜂群代理**没有刚体** ⇒ 物理层不会反弹（穿过去）；
   *    实体虽然有刚体，但那是 Rapier 的接触响应，和这里的数据层命中不是同一套。
   *  @param cx,cz 命中目标的中心（xz）——法线 = 弹着点 → 目标中心
   */
  private bounceBullet(
    b: import('../../services/combat/BulletEntity').BulletEntity,
    cx: number, cz: number,
  ): void {
    const phys = this.deps.physics;
    const rb = b.entity.rigidBody;
    if (!phys || !rb) return;
    const p = phys.getPosition(rb.handle);
    let nx = p.x - cx, nz = p.z - cz;
    const len = Math.hypot(nx, nz);
    if (len > 1e-4) { nx /= len; nz /= len; }
    else { nx = 1; nz = 0; }
    const v = phys.getLinearVelocity(rb.handle);
    const dot = v.x * nx + v.z * nz;
    // 反射（水平面）+ 竖直分量不动（撞的是竖直贴片，不是地面）
    phys.setLinearVelocity(rb.handle, v.x - 2 * dot * nx, v.y, v.z - 2 * dot * nz);
  }

  /**
   * ★ P2：玩家/友军子弹命中代理 —— 与地形扫掠**同一段轨迹**（见 updateGroundHits）。
   *   ★ 为什么并进地形扫掠（2026-12-01 用户复现"打不中"）：
   *     原来单独在物理步之前用「当前速度 × 渲染 dt」反推起点：
   *       · 渲染帧率 ≠ 固定物理步（120/144Hz 下扫掠段只有真实位移的一半）；
   *       · 且那是上一帧的位移，本帧物理还没跑 → 段与真实弹道错位。
   *     并入 prevPhysPos → cur（真实整帧位移）后，高刷/低帧一致，不再漏扫。 */
  private hitAgentOnSegment(b: import('../../services/combat/BulletEntity').BulletEntity,
    x0: number, z0: number, x1: number, z1: number, y0: number, y1: number,
    physHitEntity = false): boolean {
    if (b.camp === 'enemy') return false;
    const vis = this.deps.vis?.() ?? null;
    // ★ 只允许"L2 档内"的代理参战（距离 ≤140）：L1 远群命中无反馈 ⇒ 不参战；
    //   L2（近，出视锥也算）被击中 ⇒ 立刻升格给反馈。
    const filter = (i: number) => this.deps.swarm.agentAlive(i) && this.deps.swarm.agentHittable(i, vis);
    const idx = this.deps.swarm.count > 0
      ? this.deps.swarm.hitTestSegment(x0, z0, x1, z1, b.hitRadius, filter)
      : -1;

    // ★★ 实体兜底（2026-12-08 严格补丁）——命中半径与**代理同口径**：
    //   代理命中半径 = scale×0.45，实体的物理碰撞体只有 0.28×scale 宽（贴片正反面扁）
    //   ⇒ 升格后同一发子弹"打得到代理、打不到实体"（用户 2026-12-01 / 12-08 复现）。
    //   本段用**同一条轨迹**做 2D 线段判定，半径取「碰撞体 vs 代理口径」的较大者。
    //   守门：① 实体必须可见（visible）② 子弹在该点的 y 必须落在碰撞体竖直范围内
    //        ③ 子弹不得在地形以下（否则等于隔山打牛；地形 collider 是懒建的，不可靠）。
    //   ★ 物理层已在同一帧之前结算过（Rapier 命中会停弹）⇒ 本段只补"物理没打中"的漏网，
    //     不会双命中（子弹已 inactive 的不会被遍历到）。
    if (idx < 0 && !physHitEntity && this.deps.enemies) {
      const list = this.deps.enemies();
      const dx = x1 - x0, dz = z1 - z0;
      const len2 = dx * dx + dz * dz;
      let best: EntityBase | null = null;
      let bestT = Infinity;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e.visible || e.dead || e.articulated) continue;
        if (vis && !vis.renderable(e.position.x, e.position.y + 1.0, e.position.z)) continue;
        const cv = e.collisionVolume as unknown as {
          shape?: { hx?: number; hy?: number; hz?: number };
          offsetY?: number;
        } | null;
        const sh = cv?.shape;
        const halfH = Math.max(0.5, sh?.hy ?? 1);
        const cOff = cv?.offsetY ?? halfH;
        const colliderR = Math.max(0.5, Math.max(sh?.hx ?? 0.5, sh?.hz ?? 0.5));
        // ★ 命中半径取大者：物理碰撞体 vs 代理同口径（scale×0.45）
        const er = Math.max(colliderR, e.proxyHitRadius);
        const px = e.position.x, pz = e.position.z;
        const t = len2 > 1e-8
          ? Math.max(0, Math.min(1, ((px - x0) * dx + (pz - z0) * dz) / len2))
          : 0;
        if (t >= bestT) continue;
        const qx = x0 + dx * t, qz = z0 + dz * t;
        const ddx = px - qx, ddz = pz - qz;
        const rr = er + b.hitRadius;
        if (ddx * ddx + ddz * ddz > rr * rr) continue;
        // ② 竖直范围：子弹必须在碰撞体的竖直区间内（±子弹半径）
        const by = y0 + (y1 - y0) * t;
        const lo = e.position.y + cOff - halfH;
        const hi = e.position.y + cOff + halfH;
        if (by < lo - b.hitRadius || by > hi + b.hitRadius) continue;
        // ③ 地形以下不命中（隔山打牛）；地形未加载（null）→ 不拦
        const th = this.deps.terrainHeightAt(qx, qz);
        if (th !== null && by < th + 0.15) continue;
        bestT = t; best = e;
      }
      if (best) {
        // ★ 命中点 = 本段轨迹的真实交点（用最近命中的 bestT 还原）。
        //   ★★ 2026-12-10 修复：此前用 best.aimAnchorY()（脖子 85%）⇒
        //      打脚/打腿也会在脖子处流血；受击染料必须落在真正击中的部位。
        const qx = x0 + dx * bestT;
        const qz = z0 + dz * bestT;
        const by = y0 + (y1 - y0) * bestT;
        this.deps.onSnowContact?.({x:x0,y:y0,z:z0},{x:qx,y:by,z:qz},false);
        this.hitActor(b, best, { x: qx, y: by, z: qz }, b.damageAtHit());
        b.clearWeakAim();
        // ★ 反弹（不清除子弹）：本路径只在"物理没打中"时触发（速度还是入射的），
        //   所以这里手动反射即可；物理已命中的情况由 Rapier 的接触响应负责。
        this.bounceBullet(b, best.position.x, best.position.z);
        return true;
      }
    }

    if (idx < 0) return false;
    // 代理没有刚体接触点。按本步扫掠线段投影，避免低帧率下火花出现在目标身后。
    const ax=this.deps.swarm.agentX(idx),az=this.deps.swarm.agentZ(idx);
    const dx=x1-x0,dz=z1-z0,len2=dx*dx+dz*dz;
    const t=len2>1e-8?Math.max(0,Math.min(1,((ax-x0)*dx+(az-z0)*dz)/len2)):0;
    const point={x:x0+dx*t,y:y0+(y1-y0)*t,z:z0+dz*t};
    if(!physHitEntity)this.deps.onSnowContact?.({x:x0,y:y0,z:z0},point,false);
    this.hitActor(b, idx, point, b.damageAtHit());
    b.clearWeakAim();
    // ★ 反弹（用户定 2026-12-08）：**不清除子弹**——代理没有刚体，物理层不会弹，
    //   这里按"弹着点 → 代理中心"的法线手动反射速度，子弹继续飞。
    this.bounceBullet(b,ax,az);
    return true;
  }

  /**
   * ★★ 地形命中兜底（数据层扫掠）：**不依赖地形物理 collider 是否已建**。
   *
   *   ★ 为什么需要（2026-11-07 实测定位「子弹穿透地块」根因）：
   *     地形物理是【分区懒建】（ChunkManager.createChunkGround）：
   *       · chunk 创建时**只同步建 1 个分区**（cells[0]；热点 chunk 则是脚下那个）；
   *       · 其余 8 个分区进队列 3 个/帧补建（每个分区 collider 实测 5.5~5.7ms）；
   *       · 玩家周边 1 chunk 外的 8 个分区**永不预建**（LAZY_GROUND_RADIUS=1）。
   *     而视觉建造半径 ±2 chunk（120m）、子弹射程 150m（50m/s × 3s）
   *     ⇒ **大片看得见的地形没有碰撞体** → 子弹打上去不产生物理接触
   *       → 不挖坑、不被拦下 → 视觉上就是子弹穿地块。
   *     （用户实测：「穿透往往出现在地块创建初期」——正是分区还没补齐的那几帧）
   *
   *   ★ 不是 CCD 的锅（实测 rapier 0.14 真跑，50m/s、步长 1/60、球半径 0.05m）：
   *     无 CCD → 1m 厚墙 / 水平薄面 / 30° 斜面 全部穿透
   *     有 CCD → 三种场景全部挡住
   *     ⇒ 刚体级 ccd:true 已足够（软 CCD 预测是冗余，已撤）。
   *       穿透来自「没有碰撞体」，不是「漏检」。
   *
   *   ★ 判据源 = RasterMap.baseSurfaceHeightAt（与渲染网格逐位一致的高度场；
   *     角色贴地走的是同一份高度场 ⇒ 子弹与角色看到的是同一个「地面」）。
   *     台座/石围裙是独立刚体（createStructuralGround，总是建好），由物理层负责。
   *
   *   ★ 去重：物理层若已对该子弹报过静态命中（BulletEntity.hitStaticByPhysics），
   *     说明物理层已拦下并结算过（挖坑/音效/掉落），本步不再重复判定
   *     —— 否则同一个落点会被挖两次（坑深一倍）。
   *
   *   ★ 轨迹段 = 上一物理步位置 → 当前物理步位置（BulletEntity.prevPhysPos 记录）。
   *     不用「当前速度 × dt」反推：反弹后速度方向已变，反推出来的起点是错的
   *     ⇒ 会得到一段根本不存在的弹道。
   */
  updateGroundHits(): void {
    const phys = this.deps.physics;
    if (!phys) return;
    const heightAt = this.deps.terrainHeightAt;
    // ★ 出参复用对象（每弹一份挂在 BulletEntity 上 → 免每步分配）
    for (const pool of this.deps.allBulletPools) {
      pool.forEachActive((b) => {
        if (!b.isActive) return;
        const rb = b.entity.rigidBody;
        if (!rb) return;
        const cur = phys.getPosition(rb.handle);
        const prev = b.prevPhysPos;
        const endH = b.sweepEndH;
        // ★ 物理层本步已报过静态命中 → 已结算过 → 本步让位（防同一落点挖两次）
        if (b.hitStaticByPhysics) {
          b.hitStaticByPhysics = false;
          b.hitEntityByPhysics = false;
          b.prevPhysPos = { x: cur.x, y: cur.y, z: cur.z };
          // ★ 位置被物理层改写（反弹/停下）→ 上一段的终点高度提示作废
          b.prevGroundH = null;
          return;
        }
        if (!prev) {
          // 刚发射（无上一物理步位置）→ 无轨迹段，记起点后返回
          b.prevPhysPos = { x: cur.x, y: cur.y, z: cur.z };
          b.prevGroundH = null;
          return;
        }
        // ★ 代理命中：同一条真实轨迹段（上一帧末 → 本帧末）。
        //   放在地形判定之前：同一段里先判敌人，避免"掠过敌人又穿地"只算挖地。
        // ★ 本帧已物理命中实体 → 实体兜底让位（子弹命中后是弹开，轨迹段仍穿过它 ⇒ 会双伤害）
        const physHitEntity = b.hitEntityByPhysics;
        b.hitEntityByPhysics = false;
        if (this.hitAgentOnSegment(b, prev.x, prev.z, cur.x, cur.z, prev.y, cur.y, physHitEntity)) {
          b.prevPhysPos = null;
          return;
        }
        // ★ 起点高度提示：上一步终点的高度（相邻步首尾相接 ⇒ 免一次重复采样）
        const hit = sweepTerrainCrossing(prev, cur, heightAt, b.prevGroundH, endH);
        if(b.camp==='player'&&!physHitEntity)this.deps.onSceneContact?.(prev,hit??cur);
        if (!hit) {
          if(!physHitEntity)this.deps.onSnowContact?.(prev,cur,false);
          b.prevPhysPos = { x: cur.x, y: cur.y, z: cur.z };
          b.prevGroundH = endH.h;
          return;
        }
        // ★ 物理层没拦下 ⇒ 子弹已穿过地面：按地表法线反弹 + 交解析层结算（挖坑/掉落）
        //   ★ 法线必须在挖坑**之前**取：挖坑会改地形高度，之后的法线已失真
        const v = phys.getLinearVelocity(rb.handle);
        const n = terrainNormalAt(hit.x, hit.z, heightAt);
        const vn = v.x * n.x + v.y * n.y + v.z * n.z;
        if (vn < 0) {
          // 恢复系数与物理层一致（子弹 collider restitution 0.8 × 地面 0 ⇒ 合成 0.4）
          const REST = 0.4;
          phys.setLinearVelocity(
            rb.handle,
            v.x - (1 + REST) * vn * n.x,
            v.y - (1 + REST) * vn * n.y,
            v.z - (1 + REST) * vn * n.z,
          );
        }
        phys.setPosition(rb.handle, hit.x, hit.y + BULLET_GROUND_LIFT, hit.z);
        // ★ 起点改记「修正后」的位置：否则下一段仍从地下出发 → 反复判命中、反复挖坑
        b.prevPhysPos = { x: hit.x, y: hit.y + BULLET_GROUND_LIFT, z: hit.z };
        // ★ 位置被改写到落点 ⇒ 上一步终点高度提示作废（下一步起点高度需重采）
        b.prevGroundH = null;
        b.clearWeakAim();
        this.resolveBulletHit({
          self: b,
          other: null,
          staticKind: 'ground',
          point: { x: hit.x, y: hit.y, z: hit.z },
          damage: b.damageAtHit(),
        },prev,physHitEntity);
      });
    }
  }
}
