// ============================================================
// engine/EngineBridge —— 蜂群引擎（命令侧；用户定稿九条）：**唯一指挥源**，每拍一队一标签 + 数据载荷。
//   标签 protect/hold/patrol/march/assault（march 到点换 hold；hold/patrol/protect 持续）；
//   四源：① 玩家令 ② 总攻（舰旁可站点）③ 工兵活源（件数据）④ 唯一兜底=行军↔巡逻交替。
//   其余机制不存在；管理器只编成/补兵；开火独立（AttackQueues/TimerManager）。
// ============================================================

import type { MobRole, SquadOrder } from './contracts';
import type { EngineTactics } from '../../../entity/SwarmUnit';
import { FormationMovement, supportPosition, crossfireCost } from './FormationMovement';
import { Positions } from './Positions';
import { SquadManager } from './SquadManager';
import { MeleeManager } from './MeleeManager';
import { RangedManager } from './RangedManager';
import { FlyerManager } from './FlyerManager';
import { EngineerManager, engineerSquadTarget, type EngineerPort, type EngineerPost } from './EngineerManager';
import { OrderWriter, SquadOrderStore } from './OrderWriter';
import { committedLimitAt, ASSAULT_RESERVE_EARLIEST,EARLY_DEPLOYMENT_END,activeForceLimitAt,AdaptiveReinforcement,attackDesireAt,engagementRadius,type ReinforcementSituation } from '../PostureFn';
import type { Pt } from '../CoverGeom';
import {waveIndexAt,FINAL_WAVE,ASSAULT_INTERVAL_SECONDS,CYCLE_SECONDS} from '../../../core/DayLength';
import { Protect } from './Protect';
import { rangedStep, type RangedSpot } from './RangedDeploy';
import type { GarrisonSite } from './RangedManager';
import { AttackQueues,queueDistance } from './AttackQueues';
import { TimerManager } from './TimerManager';
import { EngineCore } from './EngineCore';
import { ExplorationPressure, PlayerPressure, OpeningPatrol, type ExplorationSite } from './ExplorationPressure';

export interface LiveSquad {
  raid?: { x: number; z: number };
  id: number;
  leaderUid?: number;
  role: MobRole;
  x: number;
  z: number;
  y?:number;
  alive: number;
  doctrine?: EngineTactics;
  suicide?: boolean;
  singleton?: boolean;
  elite?: boolean;
  speed?: number;
  range?: number;
  /** 整队存活成员血量比，供轮换和撤收使用。 */
  hpRatio?: number;
  /** ★ 满编人数（§3.G 存活占比判据） */
  full?: number;
  /** 队长核执行状态（HUD/判官用；命令侧只读不改） */
  phase?: string;
  atom?: string;
  progress?: number;
  stillS?: number;
}

export interface LiveView {
  player(): { x: number; z: number;y?:number } | null;
  boss?():boolean;
  ship(): { x: number; z: number;y?:number } | null;
  squads(): LiveSquad[];
  /** 下发回调（实机：队长核 accept；影子模式不调） */
  cancel?(squadId: number): void;
  emit?(squadId: number, order: SquadOrder, now: number): void;
  /** 全体敌方单位（含代理）——攻击队列/统一计时；缺省 → 不跑 */
  enemies?(): { uid: number; x: number; z: number;y?:number }[];
  /** 可攻击单位（排除工兵） */
  attackables?(): { uid: number; x: number; z: number;y?:number; range?: number }[];
  /** 工兵数据/落地端口（活源目标） */
  engineer?(): EngineerPort | null;
  /** 创建端口（四管理器共用） */
  creation?: () => import('./SquadCreation').CreationPort | null;
  /** 事态进度（补兵节拍变量） */
  posture?(): number;
  attackDesire?(uid:number):number;
  /** 总攻 */
  assault?(): boolean;
  /** 硬通行（总攻目标吸附用） */
  blockedAt?(x: number, z: number): boolean;
  groundHeight?(x: number, z: number,y?:number): number;
  scoreAt?(id: number, x: number, z: number): number | null;
  openAt?(x: number,z: number): number;
  /** ★ 附近已建掩体（账本；常驻驻守门用——有"更靠舰"的掩体才驻守，否则先随前进循环走） */
  coversNear?(x: number, z: number, r: number): readonly { x: number; z: number }[];
  /** ★ 飞行支援驻位（缺省=被支援队位） */
  flyerSpot?(squadId: number, x: number, z: number): { x: number; z: number };
  /** 地面远程、使用驻守策略的飞行射手。自爆、保护和支援另按原职责发令。 */
  airGarrison?(id: number): boolean;
  garrisonSpot?(id: number, x: number, z: number, occupied: (x: number, z: number) => number, previous?: Pt): GarrisonSite | null;
  /** 池代理位置（卡死判官在册） */
  agents?(): readonly { uid: number; x: number; z: number }[];
  /** 卡死豁免（驻守/交战…） */
  exemptOf?(uid: number): string | null;
  /** ★ §3.G：该队是否近期被击（命中窗 = squad alert 窗） */
  underAttack?(squadId: number): boolean;
  /** ★ §3.G：后撤点夹环（单源 SwarmData.clampToRing） */
  clampRing?(x: number, z: number): { x: number; z: number };
  /** ★ §0.3 防区锁：非总攻 + 队长在环带内 → 目标夹进本扇区；带外（溢出）→ 原样 */
  sectorLock?(squadId: number, x: number, z: number): { x: number; z: number };
  /** ★ 保护队放宽逃逸阈值：真跟到被保护对象旁才放宽；缺省 = 全局 STUCK.BBOX_R */
  stuckR?(uid: number): number | undefined;
  /** ★ 发令门：该目标从该队出发真的可达吗（只认可达点，不然接令后必站桩；缺省=不校验）。 */
  canReach?(squadId: number, x: number, z: number,y?:number): boolean;
  /** ★ 批量可达（用户定 2026-12-14）：一个起点 × 多个候选点 → 一次 BFS 铺开，
   *  逐点 O(1)。选点热循环（舰旁/游荡/前进）本该整批问，逐点 A* 会顶出秒级卡顿。
   *  缺省 → 回落 canReach 逐点问。 */
  canReachBatch?(squadId: number, pts: readonly { x: number; z: number;y?:number }[]): boolean[];
  /** 计时销毁/卡死回收落地 */
  retire?(uid: number, why: string): boolean;
  /** 归一当日进度 0~1 */
  t01?(): number;
  ascentTarget?(id: number): Pt | undefined;
  explorationSites?(now:number): readonly ExplorationSite[];
  /** 兵力计划总数（账本） */
  ledgerTotal?(): number;
  burstRemaining?():number;
  reinforcementSituation?():ReinforcementSituation|undefined;
  /** 写兵力放行上限（账本闸门真源仍在账本） */
  setReleaseCap?(cap: number, committedCap: number): void;
}

export class EngineBridge {
  readonly pos = new Positions();
  readonly squads = new SquadManager();
  readonly melee: MeleeManager;
  readonly ranged: RangedManager;
  readonly flyer: FlyerManager;
  readonly engineer: EngineerManager;
  readonly writer = new OrderWriter(new SquadOrderStore());
  readonly protect = new Protect();
  readonly queues = new AttackQueues();
  readonly timers: TimerManager;
  /** 开火射程（米；canFire 判定缺省） */
  fireRange = 25;
  private lastSlow = -1e9;
  /** 池代理 uid 集合（判官名册：live.enemies() 含代理 → 用 agents() 剔除） */
  private readonly poolAgentUids = new Set<number>();
  private readonly timerPositions=new Map<number,{uid:number;x:number;z:number}>();

  /** ★★ 唯一兜底：每队一条"行军↔巡逻交替"计划（用户定稿第 8 条） */
  private readonly plan = new Map<number, { mode: 'move' | 'patrol'; x: number; z: number; until: number }>();
  private static readonly PLAN_ADV = 30;          // 每段向舰推进距离（米）
  private static readonly PLAN_NEAR = 10;         // 距舰这么近就不再推进（就地巡逻）
  private static readonly PLAN_PATROL_S = 10;     // 每段之间的巡逻时长（秒）
  private static readonly PLAN_ROAM = 36;         // ★ 近战游荡半径（用户定 2026-09-30：到处游荡）
  private static readonly PLAN_MOVE_TIMEOUT = 25; // 单段安全超时（秒）
  private static readonly HOLD_R = 8;             // 到达判定（=队长到位口径）

  private readonly rangedSpots = new Map<number, RangedSpot>();
  private readonly rangedRetry = new Map<number, number>();
  private rangedAssault = false;

  /** 只查询阵地，不产生额外发令口。 */
  garrisonOf(id: number): Readonly<RangedSpot> | undefined { return this.rangedSpots.get(id); }
  /** ★ 飞行支援：非飞行队被打 → 调最近飞行队赶来（支援点=被支援队实时位置，漂移>8m 重发；8s 归建）。 */
  private readonly flyerSupport = new Map<number, { atkId: number; x: number; z: number; hitAt: number }>();
  /** ★ §3.G 工兵保护-支援（用户定 2026-09-29；第一波之后启用） */
  private readonly protectorOf = new Map<number, number>();          // 工兵队 → 保护队
  private readonly supportOf = new Map<number, number>();            // 工兵队 → 支援队
  private readonly switchAt = new Map<number, number>();             // 换保护滞回
  private readonly protG = new Map<number, { x: number; z: number }>();  // 保护点已发位置
  private readonly woundAt = new Map<number, number>();              // 最近被打时刻
  private readonly retreatT = new Map<number, { x: number; z: number }>(); // 后撤目标缓存
  private static readonly PROTECT_SWITCH_S = 5;    // 换保护冷却（秒）
  private static readonly PROTECT_G_MOVE = 8;      // 保护点重发阈值（米）
  private static readonly RETREAT_DIST = 30;       // 后撤距离（米）
  private static readonly RETREAT_REFRESH_D = 6;   // 后撤目标漂移重算阈值（米）
  private static readonly SUPPORT_RELEASE_S = 8;   // 威胁解除后支援归建（秒）

  /** 波次/放行（决策源状态；releaseCap 仍走账本） */
  private wave1Sent = false;
  private finalSent = false;
  private lastT01 = -1;
  readonly dbg = { ticks: 0, shadow: false, ringMin: 0, ringMax: 0, issued: 0, refreshed: 0, spread: 0, last: '' };
  /** 影子模式：只算不发（仅调试用） */
  shadow = false;
  /** 直控模式：关引擎 decide/write（只执行玩家指令） */
  directMode = false;

  private readonly core: EngineCore;
  private readonly formation: FormationMovement;
  private readonly exploration=new ExplorationPressure();
  private readonly playerPressure=new PlayerPressure();
  private readonly openingPatrol=new OpeningPatrol();
  private burstCursor=0;
  private readonly adaptiveReinforcement=new AdaptiveReinforcement();
  private allocationWave=-1;
  private carryCap=0;
  private scheduledCap=0;
  private activeCap=0;

  constructor(private readonly live: LiveView) {
    this.formation = new FormationMovement(live);
    this.timers = new TimerManager({
      // 判官在册：只判 L3 实体（live.enemies() 含代理 → 用 agents() 剔除）
      roster: () => {
        const out: number[] = [];this.timerPositions.clear();
        // The entire timer tick uses one live-position snapshot. Previously every uid
        // allocated/scanned the complete enemy roster again (quadratic work).
        for (const e of this.live.enemies?.() ?? []) if (e.uid > 0 && !this.poolAgentUids.has(e.uid)) {out.push(e.uid);this.timerPositions.set(e.uid,e);}
        return out;
      },
      posOf: (uid) => this.timerPositions.get(uid)??null,
      exemptOf: (uid) => this.live.exemptOf?.(uid) ?? null,
      bboxR: (uid) => this.live.stuckR?.(uid),
      onExpire: (uid, why) => {
        const hit = this.live.retire?.(uid, why) ?? false;
        this.dbg.last = `expire#${uid}:${why}${hit ? '' : '(gone)'}`;
      },
    });
    const creationOf = () => this.live.creation?.() ?? null;
    this.melee = new MeleeManager(this.squads, creationOf);
    this.ranged = new RangedManager(this.squads, creationOf);
    this.flyer = new FlyerManager(this.squads, creationOf);
    this.engineer = new EngineerManager(this.squads, () => {
      const p = this.live.engineer?.() ?? null;
      if (!p) return null;
      return {
        ...p, playerOf: () => this.pos.player(),
        posts: () => this.engineerPosts(),
        suspended: (id) => {
          if (!p.assault() && this.writer.store.get(id)?.order.source === 'player') return true;
          const guard = this.protectorOf.get(id);
          return this.wave1Sent && (this.live.underAttack?.(id) === true ||
            (guard !== undefined && this.live.underAttack?.(guard) === true));
        },
      };
    });
    this.core = new EngineCore({
      perceive: (now) => this.perceive(now),
      situation: (now) => this.situation(now),
      decide: (now) => this.decide(now),
      write: (now) => this.write(now),
      debug: () => this.debug(),
    });
  }

  private nowS = 0;

  tick(dt: number, now: number): void {
    this.nowS = now;
    this.core.tick(dt, now);
  }

  /** ★ 玩家命令入口：玩家 → 唯一发令器（player 旁路，无 TTL，直到被新命令覆盖） */
  playerOrder(squadId: number, kind: SquadOrder['kind'], target: { x: number; z: number }): boolean {
    const order: SquadOrder = {
      kind,
      source: 'player',
      target,
      state: EngineBridge.labelOf(kind),
      threat: this.pos.player() ?? undefined,
      seq: 0,
      ttl: 0,
    };
    const ok = this.writer.issue(squadId, order, { now: this.nowS, player: true });
    if (ok && !this.shadow) this.live.emit?.(squadId, order, this.nowS);
    return ok;
  }

  playerOrderAll(kind: SquadOrder['kind'], target: { x: number; z: number }): number {
    let n = 0;
    for (const rec of [...this.squads.all()]) if (this.playerOrder(rec.id, kind, target)) n++;
    this.dbg.last = `playerAll ${kind} →${n}队`;
    return n;
  }

  playerOrderNear(kind: SquadOrder['kind'], target: { x: number; z: number }, r: number): number {
    let n = 0;
    for (const rec of [...this.squads.all()]) {
      const p = this.pos.squad(rec.id);
      if (!p) continue;
      if (Math.hypot(p.x - target.x, p.z - target.z) <= r && this.playerOrder(rec.id, kind, target)) n++;
    }
    this.dbg.last = `playerNear ${kind} r=${r} →${n}队`;
    return n;
  }

  /** 玩家 kind → 标签（唯一映射；缺省行军） */
  private static labelOf(kind: SquadOrder['kind']): SquadOrder['state'] {
    switch (kind) {
      case 'protect': return 'protect';
      case 'defend': case 'garrison': return 'hold';
      case 'patrol': return 'patrol';
      default: return 'march';
    }
  }

  private perceive(now: number): void {
    const p = this.live.player();
    if (p) this.pos.setPlayer(p.x, p.z,p.y);
    const s = this.live.ship();
    if (s) this.pos.setShip(s.x, s.z,s.y);
    this.poolAgentUids.clear();
    for (const a of this.live.agents?.() ?? []) this.poolAgentUids.add(a.uid);
    // 阵亡清册：不在世的旧记录即删
    const visible = this.live.squads();
    const liveIds = new Set(visible.map(s => s.id));
    for (const rec of [...this.squads.all()]) if (!liveIds.has(rec.id)) this.squads.remove(rec.id);
    for (const sq of visible) {
      if (!this.squads.get(sq.id)) this.squads.register(sq.id, sq.role, sq.alive, now);
      this.pos.setSquad(sq.id, sq.x, sq.z,sq.y);
      this.squads.report(
        { squadId: sq.id, x: sq.x, z: sq.z, alive: sq.alive,
          atom: (sq.atom ?? 'act') as never, phase: (sq.phase ?? 'executing') as never,
          hpRatio: sq.hpRatio, progress: sq.progress, stillS: sq.stillS },
        now,
      );
      // ★ 队长自报进度/静止 → 发令器稳定门（引擎只记录，不逐拍指挥）
      const rec = this.squads.get(sq.id);
      if (rec) this.writer.advance(sq.id, rec.progress ?? 0, rec.stillS ?? 0);
    }
    // 1Hz 慢拍：攻击队列 + 统一计时（开火子系统的数据面）
    if (now - this.lastSlow >= 1) {
      this.lastSlow = now;
      const p = this.pos.player();
      if (p) this.queues.setOwner('player', p.x, p.z,p.y);
      const sh = this.pos.ship();
      if (sh) this.queues.setOwner('ship', sh.x, sh.z,sh.y);
      const attack = this.live.attackables?.() ?? this.live.enemies?.() ?? [];
      const attackByUid=new Map(attack.map(e=>[e.uid,e]));
      this.queues.update(attack, (uid) => this.canFire(uid, attackByUid), this.timers);
      this.timers.tick(now);
    }
  }

  /** 开火许可查询（判官豁免：站桩射击 ≠ 发呆） */
  hasFirePermit(uid: number): boolean {
    return this.timers.canFire(uid);
  }

  /** ★ 舰旁可站点：以舰为中心 8 向 ≤40m 圆环 → 离舰最近 ∧ 本队真可达（发令门）的可站点；缓存 2s 复检。 */
  private readonly assaultSpot = new Map<number, { x: number; z: number;y?:number; at: number; air: boolean }>();
  /** 负缓存（找不到可达点的时刻；2s 内不重扫——扫描含 BFS，防每拍重算） */
  private readonly assaultNoSpot = new Map<number, number>();

  /** 白天骚扰选能开火的舰旁站位；远程无需走到船脚下。 */
  private harassPoint(u:LiveSquad,ship:Pt&{y?:number},now:number):(Pt&{y?:number})|null {
    const range=u.range??2;
    const radius=Math.max(.85,Math.min(24,engagementRadius(range,attackDesireAt(this.lastT01))*.75)),base=Math.atan2(u.z-ship.z,u.x-ship.x);
    const pts:(Pt&{y?:number})[]=[];
    for(const r of [radius,radius*.75])for(const turn of [0,.45,-.45,.9,-.9,1.7,-1.7,Math.PI])
      pts.push({x:ship.x+Math.cos(base+turn)*r,z:ship.z+Math.sin(base+turn)*r});
    const y=this.live.groundHeight?.(ship.x,ship.z,ship.y);
    for(const p of pts)if(u.role!=='flyer'&&ship.y!==undefined)p.y=this.live.groundHeight?.(p.x,p.z,ship.y);
    const ok=this.reachAny(u.id,pts);
    const q=pts.find((p,i)=>ok[i]&&(u.role==='flyer'||y===undefined||Math.abs((this.live.groundHeight?.(p.x,p.z,ship.y)??y)-y)<3));
    return q??this.shipSidePoint(u.id,ship.x,ship.z,now,u,u.role==='flyer',u.singleton,ship.y);
  }
  /** 玩家追踪只取本队实际可达站位，超出地形窗时先向玩家方向推进一段。 */
  private pursuitPoint(u:LiveSquad,player:Pt&{y?:number}):(Pt&{y?:number})|null {
    const distance=Math.max(.9,Math.min(16,(u.range??2)*.65));
    const base=Math.atan2(u.z-player.z,u.x-player.x);
    const pts:(Pt&{y?:number})[]=[];
    for(const r of [distance,Math.max(2,distance*.6),Math.max(4,distance)])for(const turn of [0,.65,-.65,1.4,-1.4,Math.PI]){
      const x=player.x+Math.cos(base+turn)*r,z=player.z+Math.sin(base+turn)*r;
      pts.push({x,z,y:u.role==='flyer'?player.y:this.live.groundHeight?.(x,z,player.y)});
    }
    const d=Math.hypot(player.x-u.x,player.z-u.z);
    if(d>20)for(const len of [45,24,12])for(const turn of [0,.6,-.6]){
      const a=base+Math.PI+turn,k=Math.min(d-3,len);
      const x=u.x+Math.cos(a)*k,z=u.z+Math.sin(a)*k;
      pts.push({x,z,y:this.live.groundHeight?.(x,z,u.y)});
    }
    const valid=this.reachAny(u.id,pts);
    return pts.find((p,i)=>valid[i]&&Number.isFinite(p.x+p.z)&&
      (u.role==='flyer'||p.y===undefined||Number.isFinite(p.y)))??null;
  }
  private shipSidePoint(squadId: number, sx: number, sz: number, now: number, sp: { x: number; z: number }, air: boolean, wide = false,shipY?:number): { x: number; z: number;y?:number } | null {
    const cached = this.assaultSpot.get(squadId);
    if (cached && now - cached.at < 2 && (this.live.canReach?.(squadId, cached.x, cached.z,cached.y) ?? true)) {
      return { x: cached.x, z: cached.z,y:cached.y };
    }
    const noAt = this.assaultNoSpot.get(squadId);
    if (noAt !== undefined && now - noAt < 2) return null;
    // 仍取最近可达圈。新到近战分占较空的方向，同样空闲时优先本队来向。既有落点不随友队挪动。
    const offset = Math.round(Math.atan2(sp.z - sz, sp.x - sx) * 4 / Math.PI);
    const floor = air ? undefined : this.live.groundHeight?.(sx,sz,shipY);
    const cands: { x: number; z: number;y?:number }[] = [];
    for (let r = 2; r <= 40; r += 2) {
      cands.length = 0;
      if (cached && Math.abs(Math.hypot(cached.x - sx, cached.z - sz) - r) < 0.01 &&
          (air || !this.live.blockedAt?.(cached.x, cached.z))) cands.push({ x: cached.x, z: cached.z,y:cached.y });
      for (const k of [0, 1, -1, 2, -2, 3, -3, 4]) {
        const a = ((offset + k + 8) % 8) * Math.PI / 4;
        const x = sx + Math.cos(a) * r, z = sz + Math.sin(a) * r;
        if (!air && this.live.blockedAt?.(x, z)) continue;
        cands.push({ x, z,y:!air&&shipY!==undefined?this.live.groundHeight?.(x,z,shipY):undefined });
      }
      const ok = this.reachAny(squadId, cands);
      let i = ok.indexOf(true);
      if (i < 0) continue;
      if (!air && (!cached || cached.x !== cands[i].x || cached.z !== cands[i].z)) {
        let min = Infinity;
        for (let j = i; j < cands.length && (wide || min > 0); j++) {
          if (!ok[j]) continue;
          let count = 0;
          // 崖边停船时，优先走到舰船所在层，不能把正下方相隔数十米的谷底当作已接敌。
          if (floor !== undefined) {
            const dh = Math.abs((this.live.groundHeight?.(cands[j].x,cands[j].z,shipY) ?? floor)-floor);
            if (dh>1) count += 10+dh;
          }
          for (const [id,p] of this.assaultSpot) {
            if (id === squadId || p.air) continue;
            if ((p.x-cands[j].x)**2 + (p.z-cands[j].z)**2 < 1) count++;
          }
          if (wide) count += 2*(4-(this.live.openAt?.(cands[j].x,cands[j].z) ?? 4));
          if (count < min) { i = j; min = count; }
        }
      }
      const c = cands[i];
      this.assaultSpot.set(squadId, { ...c, at: now, air });
      this.assaultNoSpot.delete(squadId);
      return c;
    }
    this.assaultSpot.delete(squadId);
    this.assaultNoSpot.set(squadId, now);
    return null;   // 40m 内没有本队可达的点 → 交 ② 兜底（常规巡逻前进循环）
  }

  /** ★ 批量可达（缺省 → 逐点 canReach；都没有 → 全放行） */
  private reachAny(squadId: number, pts: readonly { x: number; z: number;y?:number }[]): boolean[] {
    if (this.live.canReachBatch) return this.live.canReachBatch(squadId, pts);
    return pts.map((c) => (this.live.canReach ? this.live.canReach(squadId, c.x, c.z,c.y) : true));
  }

  /** 下一段推进点：朝舰 PLAN_ADV 米（不越带缘）；可行性由队长核长/短寻路负责。 */
  /** ★ 游荡点：非保护近战到处游荡——绕舰 8 向大半径取**可达**点；未接/全不可达 → 退回朝舰推进 */
  private movementCandidate(id: number, x: number, z: number): { x: number; z: number } {
    if (this.live.assault?.()) return { x, z };
    const q = this.live.clampRing?.(x, z) ?? { x, z };
    return this.live.sectorLock?.(id, q.x, q.z) ?? q;
  }

  private wanderPoint(sp: { x: number; z: number }, id: number): { x: number; z: number } | null {
    if (!this.live.canReach && !this.live.canReachBatch) return this.advancePoint(sp, id);
    const ship = this.pos.ship() ?? this.pos.player();
    const base = ship ? Math.atan2(sp.z - ship.z, sp.x - ship.x) : 0;
    const dir = id % 2 === 0 ? 1 : -1, R = EngineBridge.PLAN_ROAM;
    // ★ 8 个候选一次批量问（原逐点 A*）
    const pts: { x: number; z: number }[] = [];
    for (let k = 1; k <= 8; k++) {
      const a = base + dir * k * (Math.PI / 4);
      pts.push(this.movementCandidate(id, sp.x + Math.cos(a) * R, sp.z + Math.sin(a) * R));
    }
    const ok = this.reachAny(id, pts);
    let best = -1, bestScore = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i];
      if (!ok[i] || Math.hypot(q.x - sp.x, q.z - sp.z) <= EngineBridge.HOLD_R) continue;
      const score = this.live.scoreAt?.(id, q.x, q.z) ?? 0;
      if (score > -1e8 && score > bestScore) { best = i; bestScore = score; }
    }
    return best < 0 ? this.advancePoint(sp, id) : pts[best];
  }

  /** ★ 前进点（**可行性校验**）：朝舰 3 距离 × 5 角度取首个可达点；全不可达 → null（回巡逻） */
  private advancePoint(sp: { x: number; z: number }, id: number): { x: number; z: number } | null {
    const ship = this.pos.ship() ?? this.pos.player();
    if (!ship) return null;
    const front = Math.max(EngineBridge.PLAN_NEAR, this.dbg.ringMin > 0 ? this.dbg.ringMin : 0);
    const dx = ship.x - sp.x, dz = ship.z - sp.z;
    const d = Math.hypot(dx, dz);
    if (d <= front) return null;
    const step0 = Math.min(EngineBridge.PLAN_ADV, d - front);
    if (step0 <= 1) return null;
    const base = Math.atan2(dz, dx);
    // ★ 15 个候选一次批量问（原逐点 A*）
    const pts: { x: number; z: number }[] = [];
    for (const k of [1, 0.6, 0.3]) {
      for (const a of [0, 0.45, -0.45, 0.9, -0.9]) {
        const s = step0 * k;
        pts.push(this.movementCandidate(id, sp.x + Math.cos(base + a) * s, sp.z + Math.sin(base + a) * s));
      }
    }
    const ok = this.reachAny(id, pts);
    for (let i = 0; i < pts.length; i++) if (ok[i] && Math.hypot(pts[i].x - sp.x, pts[i].z - sp.z) > EngineBridge.HOLD_R) return pts[i]!;
    return null;
  }

  /** 开火检验（射程；单位自身射程优先） */
  private canFire(uid: number, ents: ReadonlyMap<number,{uid:number;x:number;z:number;y?:number;range?:number}>): boolean {
    const e=ents.get(uid);
    if (!e) return false;
    const p = this.pos.player();
    const s = this.pos.ship();
    const dp = p ? queueDistance(e,p) : Infinity;
    const ds = s ? queueDistance(e,s) : Infinity;
    return Math.min(dp,ds)<=engagementRadius(e.range??this.fireRange,this.live.attackDesire?.(uid)??1);
  }

  private situation(_now: number): void {
    const p = this.pos.player();
    if (!p) return;
    this.protect.refresh(this.pos.squadOf, p.x, p.z);
    const t01 = this.live.t01?.() ?? 0;
    if (t01 < this.lastT01 - 0.2) { this.wave1Sent = false; this.finalSent = false; this.exploration.reset(); this.playerPressure.reset(); this.openingPatrol.reset(); this.adaptiveReinforcement.reset(); this.allocationWave=-1;this.carryCap=0; }
    this.lastT01 = t01;
    const total = this.live.ledgerTotal?.() ?? 0;
    if (!this.wave1Sent && t01 >= EARLY_DEPLOYMENT_END) { this.wave1Sent = true; this.dbg.last = 'wave1'; }
    // Release the remaining third only during final assault and after early daylight.
    // Once legitimately released, withdrawal doesn't put that reserve back into storage.
    if (!this.finalSent && this.live.assault?.() && t01 >= ASSAULT_RESERVE_EARLIEST) {
      this.finalSent = true; this.dbg.last = 'final';
    }
    const baseCap=committedLimitAt(total,t01,this.finalSent);
    const committedCap=this.finalSent||this.live.boss?.()?baseCap:this.adaptiveReinforcement.limit(total,t01,baseCap,_now,this.live.reinforcementSituation?.());
    const wave=waveIndexAt(t01);
    if(wave!==this.allocationWave){
      this.allocationWave=wave;
      // A late landing or a forward time jump also catches up all previous tranches.
      if(wave>0&&wave<FINAL_WAVE)this.carryCap=committedLimitAt(total,(wave-.01)*ASSAULT_INTERVAL_SECONDS/CYCLE_SECONDS,false);
      else this.carryCap=0;
    }
    this.scheduledCap=committedCap;
    this.activeCap=wave===0||this.live.boss?.()?committedCap:activeForceLimitAt(total,t01,this.finalSent);
    this.live.setReleaseCap?.(this.activeCap,committedCap);
  }

  /** 25% 开局、33% 总攻的同一拍投放：保留兵种管理器创建口与原账本。
   * 地形/在场上限不足时停下，下拍补剩余，不绕过物理或并发上限。 */
  private burstDeploy(opening:boolean):void {
    const port=this.live.creation?.();
    const remaining=this.live.burstRemaining;
    if(!port||!remaining||(this.live.ledgerTotal?.()??0)<=0)return;
    const roles=[this.melee,this.ranged,this.melee,this.flyer,this.melee,this.ranged,this.melee,this.melee];
    const budget=Math.min(200,remaining());
    let failed=0;
    for(let i=0;i<budget+roles.length&&remaining()>0&&failed<roles.length;i++){
      const role=roles[this.burstCursor++%roles.length];
      if(role.creation.burstOne(port,opening))failed=0;
      else failed++;
    }
  }

  /** 管理器只编成/补兵（架构第 9 条；ctx = 只读输入） */
  private decide(now: number): void {
    if (this.directMode) return;
    const ctx = { pos: this.pos, now };
    this.melee.sync();
    this.ranged.sync();
    this.flyer.sync();
    this.engineer.sync();
    const opening=!this.live.boss?.()&&!this.finalSent&&this.lastT01<EARLY_DEPLOYMENT_END;
    // 工兵与战斗兵共享本阶段兵力账本，但安全时先预留工程编制。
    // 开局先投一队，再由巡逻战斗兵填满25%；总攻不再补工程队。
    const squads=this.live.squads();
    const combat=squads.filter(s=>s.role!=='engineer'&&!s.raid&&s.alive>0);
    const combatAlive=combat.reduce((n,s)=>n+s.alive,0);
    const pressured=combat.reduce((n,s)=>n+((this.live.underAttack?.(s.id)||(s.hpRatio??1)<.65)?s.alive:0),0);
    const situation=this.live.reinforcementSituation?.();
    const target=engineerSquadTarget(opening,this.finalSent||this.live.boss?.()===true,
      situation?.alive??0,this.activeCap,combatAlive,pressured);
    this.engineer.assign(ctx,target);
    if(opening || (this.finalSent&&!this.live.boss?.())){
      this.burstDeploy(opening);
      if(opening)return;
    }
    if(!opening&&!this.finalSent&&!this.live.boss?.()&&this.carryCap>0){
      const current=this.live.reinforcementSituation?.();
      if(!current||current.committed<this.carryCap){
        // Temporarily cap the same atomic generation path to the OLD tranche,
        // so a pack cannot consume the current tranche during settlement.
        this.live.setReleaseCap?.(this.activeCap,this.carryCap);
        this.burstDeploy(false);
        this.live.setReleaseCap?.(this.activeCap,this.scheduledCap);
      }
      if((this.live.reinforcementSituation?.()?.committed??0)>=this.carryCap)this.carryCap=0;
    }
    this.melee.assign(ctx);
    this.ranged.assign(ctx);
    this.flyer.assign(ctx);
    // 如果常规编队/补员没有填满已授权的在场缺口，仍通过相同创建口补齐。
    // 不等待编队间隔，也不消费未来阶段额度。
    if(!opening&&!this.finalSent&&!this.live.boss?.())this.burstDeploy(false);
  }

  /** ★ 发令（唯一出口）：每队一个标签 + 载荷；段切换强制、稳态同签名去重（不打断执行腿）。 */
  private write(now: number): void {
    if (this.directMode) return;
    const live = new Map(this.live.squads().map(s => [s.id,s]));
    // decide may create a squad after perceive. Register only these new leader
    // snapshots so the reserved harassing force can receive its order immediately.
    for(const u of live.values())if(!this.squads.get(u.id)){
      this.squads.register(u.id,u.role,u.alive,now);
      this.pos.setSquad(u.id,u.x,u.z,u.y);
    }
    for (const cache of [this.plan, this.rangedSpots, this.rangedRetry, this.assaultSpot, this.assaultNoSpot]) {
      for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    }
    const ship = this.pos.ship() ?? this.pos.player();
    if (!ship) return;
    const assault = this.live.assault?.() === true;
    if (!assault && (this.assaultSpot.size > 0 || this.assaultNoSpot.size > 0)) {
      this.assaultSpot.clear(); this.assaultNoSpot.clear();   // 总攻结束 → 清目标/负缓存
    }
    if (this.rangedAssault !== assault) {
      this.rangedSpots.clear(); this.rangedRetry.clear(); this.rangedAssault = assault;
    }
    // 阵地扫描单独分摊。没有合适位置时短暂负缓存，避免整张防区反复扫。
    let scans = 3;
    this.formation.sync(live,assault);
    const combat=[...live.values()].filter(u=>u.role!=='engineer'&&!u.raid&&
      (assault||this.writer.store.get(u.id)?.order.source!=='player'));
    const opening=!this.live.boss?.()&&!assault&&this.lastT01<EARLY_DEPLOYMENT_END;
    const pursuits=opening||this.live.boss?.()?new Map():this.playerPressure.update(now,combat,this.pos.player()??ship,ship,this.lastT01,
      (u,p)=>this.pursuitPoint(u,p));
    const shipCombat=combat.filter(u=>!pursuits.has(u.id));
    const tactical = assault ? this.tacticalPlan(now,new Map([...live].filter(([id])=>!pursuits.has(id)))) : new Map();
    const patrols = opening ? this.openingPatrol.update(now,shipCombat,ship,(id,pts)=>this.reachAny(id,pts)) : assault ? new Map() : this.exploration.update(now,shipCombat,
      ship,this.live.explorationSites?.(now)??[],
      (id,pts)=>this.reachAny(id,pts),
      u=>this.harassPoint(u,ship,now),
      q=>Math.min(4,this.live.coversNear?.(q.x,q.z,7)?.length??0),this.lastT01);
    if(assault)this.exploration.reset();
    for (const id of tactical.keys()) {
      this.formation.release(id);
      this.plan.delete(id);
      this.rangedSpots.delete(id);
      this.assaultSpot.delete(id);
    }
    let issued = 0;

    for (const rec of [...this.squads.all()]) {
      const sp = this.pos.squad(rec.id);
      if (!sp) continue;
      const cur = this.writer.store.get(rec.id);

      const raid = live.get(rec.id)?.raid;
      if (raid) {
        // 维修坐标不受攻舰防区约束。移动仍由队长寻路，开火与掩体仇恨照常裁决。
        this.formation.release(rec.id);
        if (this.send(rec.id, 'assault', raid, now,
          { kind: 'march', mission: 'relay', force: true, noLock: true })) issued++;
        continue;
      }

      // ① 玩家令：原样执行到被新命令覆盖；**march 短时效**（到达→引擎换标 hold）。总攻阶段无例外（被②覆盖）。
      if (!assault && cur && cur.order.source === 'player') {
        this.formation.release(rec.id);
        const label = cur.order.state ?? EngineBridge.labelOf(cur.order.kind);
        if (label === 'march'
          && Math.hypot(cur.order.target.x - sp.x, cur.order.target.z - sp.z) <= EngineBridge.HOLD_R) {
          if (this.send(rec.id, 'hold', { x: cur.order.target.x, z: cur.order.target.z }, now, { kind: 'defend', force: true })) issued++;
        }
        continue;
      }

      const unit = live.get(rec.id);
      if (!unit) continue;
      const exploration=pursuits.get(rec.id)??patrols.get(rec.id);
      if(exploration){
        this.formation.release(rec.id);this.plan.delete(rec.id);this.rangedSpots.delete(rec.id);
        if(this.send(rec.id,exploration.hold?'hold':'march',exploration,now,
          {kind:exploration.hold?'defend':'march',mission:exploration.mission,force:true,noLock:true}))issued++;
        continue;
      }
      // 盘山路的行军距离远大于直线距离。按原有兵力放行，近战分批上行至末段。
      const ascent = !assault && unit.role==='melee' && !tactical.has(rec.id)
        ? this.live.ascentTarget?.(rec.id) : undefined;
      if (ascent && (this.live.canReach?.(rec.id,ascent.x,ascent.z) ?? true)) {
        this.formation.release(rec.id);
        this.plan.delete(rec.id);
        if (this.send(rec.id,'march',ascent,now,{kind:'march',mission:'ascent',force:true,noLock:true})) issued++;
        continue;
      }
      if (unit.role !== 'engineer' && !tactical.has(rec.id)) {
        const leg = this.formation.next({
          from:unit, now, ship, player:this.pos.player() ?? ship, assault,
          project:(x,z) => this.movementCandidate(rec.id,x,z), line:this.rangedSpots.values(),
        });
        if (leg) {
          this.rangedSpots.delete(rec.id);
          this.plan.delete(rec.id);
          const at = Math.hypot(sp.x-leg.x,sp.z-leg.z) <= 4;
          if (this.send(rec.id, at ? 'hold' : 'march', leg, now,
            {kind:at ? 'defend' : 'march', mission:leg.mission, force:true})) issued++;
          continue;
        }
      }
      const shooter = rec.role === 'ranged' ||
        (assault && rec.role === 'flyer' && this.live.airGarrison?.(rec.id));
      if (shooter && !tactical.has(rec.id) && this.live.garrisonSpot) {
        const prev = this.rangedSpots.get(rec.id);
        let deferred = false;
        const step = rangedStep({
          squadId: rec.id, from: sp, now, assault, player: this.pos.player() ?? ship,
          cached: prev ?? null, canReach: this.live.canReach,
          project: (x,z) => this.movementCandidate(rec.id,x,z),
          garrisonSpot: () => {
            if ((this.rangedRetry.get(rec.id) ?? 0) > now) return null;
            if (scans <= 0) { deferred = true; return null; }
            scans--;
            const neighbours = [...this.rangedSpots].filter(([id]) => id !== rec.id);
            const site = this.live.garrisonSpot!(rec.id,sp.x,sp.z,(x,z) => {
              let cost = 0, arc = 0;
              for (const [,p] of neighbours) {
                const dd = (p.x-x)**2 + (p.z-z)**2;
                if (dd < 36) return 90;
                if (dd < 100) cost += 6;
                if (unit.doctrine?.crossfire) arc = Math.max(arc,crossfireCost(ship,x,z,p));
              }
              return cost + arc;
            },prev);
            if (!site) this.rangedRetry.set(rec.id,now + 1.5);
            else this.rangedRetry.delete(rec.id);
            return site;
          },
          holdR: EngineBridge.HOLD_R,
        });
        if (deferred) continue;
        if (step.spot && step.action !== 'fallback') {
          this.rangedSpots.set(rec.id,step.spot);
          const holding = cur?.order.mission === 'garrison' && cur.order.state === 'hold' &&
            Math.hypot(cur.order.target.x-step.spot.x,cur.order.target.z-step.spot.z) <= 1;
          if (!holding && this.send(rec.id,step.action,step.spot,now,
            { kind: step.action === 'hold' ? 'defend' : 'march', mission: 'garrison', force: true })) issued++;
          continue;
        }
        this.rangedSpots.delete(rec.id);
      }
      // ② 总攻：全体到舰旁可站点（同签名去重）；工兵系豁免；远程不压舰（驻守躲掩体）。
      if (assault && !shooter && !tactical.has(rec.id) && rec.role !== 'engineer') {
        // ★ 目标=**以舰为中心、从本队真的可达的最近可站点**（每队各算各的；2s 缓存复检）
        if (unit.suicide) {
          // 接舰点在引信范围内留出刹停余量。飞行队员最后一段各自到点。
          const a = rec.id * 2.39996323, radius = Math.max(0.2,Math.min(1,(unit.range ?? 1.8)*0.55));
          const goal = { x:ship.x+radius*Math.cos(a), z:ship.z+radius*Math.sin(a) };
          const near = Math.hypot(sp.x-ship.x,sp.z-ship.z) <= (unit.range ?? 1.8);
          if (this.send(rec.id,near ? 'hold' : 'assault',goal,now,
            {kind:near ? 'defend' : 'march',mission:'breach',force:true})) issued++;
          continue;
        }
        const at = this.shipSidePoint(rec.id, ship.x, ship.z, now, sp, rec.role === 'flyer',unit.singleton,ship.y);
        if (at) {
          // ★ 到点转驻守：近战/飞天到点后改发 hold（判官豁免；开火独立）。
          const arrived = Math.hypot(at.x - sp.x, at.z - sp.z,(at.y??sp.y??0)-(sp.y??at.y??0)) <= EngineBridge.HOLD_R;
          // 已转驻守的队长会主动到掩体背面，避让或换掩体越过 8m 时不能反复切回总攻。
          if (cur?.order.source === 'engine' && cur.order.state === 'hold' &&
              Math.hypot(cur.order.target.x - at.x, cur.order.target.z - at.z,(cur.order.target.y??0)-(at.y??0)) <= 1) continue;
          if (arrived) {
            if (this.send(rec.id, 'hold', at, now, { kind: 'defend', force: true })) issued++;
            continue;
          }
          const same = cur?.order.source === 'engine' && cur.order.state === 'assault' && cur.order.kind === 'patrol'
            && Math.hypot(cur.order.target.x - at.x, cur.order.target.z - at.z,(cur.order.target.y??0)-(at.y??0)) <= 1;
          if (!same) {
            if (this.send(rec.id, 'assault', at, now, { kind: 'patrol', force: true })) issued++;
          }
          continue;
        }
        // ★ 兜底（用户定 2026-09-29）：寻路不到舰 → 常规巡逻前进循环（④：行军段↔巡逻段交替、朝舰前缘推）。
      }

      // ②.5 ★ §3.G 保护/支援/后撤（只产标签；优先于工活与兜底）
      const tac = tactical.get(rec.id);
      if (tac) {
        if (!tac.keep && this.send(rec.id, tac.state, tac.target, now, { kind: tac.kind, force: tac.force })) issued++;
        continue;
      }
      const stale = cur?.order.kind === 'protect' || cur?.order.mission === 'build';

      // 工兵由管理器给定工位或后方集结点，不进入普通近战推进。
      if (rec.role === 'engineer') {
        const t = this.engineer.targets.get(rec.id);
        if (t) {
          // 队令没有 TTL，正常行军期间保持执行腿。走完后离岗才重新派回。
          const mission = this.engineer.isStaging(rec.id) ? 'stage' : 'build';
          const same = cur?.order.mission === mission &&
            Math.hypot(cur.order.target.x - t.x, cur.order.target.z - t.z) <= 1 &&
            !(rec.phase === 'done' && Math.hypot(sp.x - t.x, sp.z - t.z) > EngineBridge.HOLD_R);
          if (!same) {
            // 工位已通过最终分区和可达性检查。
            if (this.send(rec.id, 'march', { x: t.x, z: t.z }, now, { kind: 'act', mission, force: true, noLock: true })) issued++;
          }
        } else if (cur?.order.source === 'engine') {
          // 工兵无件只取消旧行军，不派巡逻或驻守等兜底任务。
          this.writer.release(rec.id);
          if (!this.shadow) this.live.cancel?.(rec.id);
        }
        continue;
      }

      // ④ 唯一兜底 = 行军 ↔ 巡逻交替（定稿第 8 条）
      if (stale) this.plan.delete(rec.id);   // 旧保护/施工令 → 重置计划，首段强制接管
      let pl = this.plan.get(rec.id);
      if (!pl) { pl = { mode: 'patrol', x: sp.x, z: sp.z, until: now }; this.plan.set(rec.id, pl); }
      if (pl.mode === 'move') {
        const reached = Math.hypot(pl.x - sp.x, pl.z - sp.z) <= EngineBridge.HOLD_R || now >= pl.until;
        if (reached) {
          // 到位 → 巡一段（锚点=当前位置）
          pl.mode = 'patrol'; pl.x = sp.x; pl.z = sp.z; pl.until = now + EngineBridge.PLAN_PATROL_S;
          if (this.send(rec.id, 'patrol', { x: pl.x, z: pl.z }, now, { kind: 'patrol', force: true })) issued++;
        } else {
          const same = cur && cur.order.state === 'march'
            && Math.hypot(cur.order.target.x - pl.x, cur.order.target.z - pl.z) <= 1;
          if (!same) {
            if (this.send(rec.id, 'march', { x: pl.x, z: pl.z }, now, { kind: 'act' })) issued++;
          }
        }
      } else {
        if (now >= pl.until) {
          // ★ 本体口径（2026-09-30 用户定）：**严格跟随事态曲线**——推进不另设硬门，
          //   节奏由"环内界锚落点 + p 驱动收缩"唯一决定（低 p 时 advancePoint 在环缘自然停住）。
          const np = rec.role === 'melee' ? this.wanderPoint(sp, rec.id) : this.advancePoint(sp, rec.id);
          if (np) {
            // 巡完 → 再推进一段
            pl.mode = 'move'; pl.x = np.x; pl.z = np.z; pl.until = now + EngineBridge.PLAN_MOVE_TIMEOUT;
            if (this.send(rec.id, 'march', { x: pl.x, z: pl.z }, now, { kind: 'act', force: true })) issued++;
          } else {
            pl.until = now + EngineBridge.PLAN_PATROL_S;   // 已到舰边 → 持续巡逻
          }
        }
        if (pl.mode === 'patrol') {
          const same = cur && cur.order.state === 'patrol'
            && Math.hypot(cur.order.target.x - pl.x, cur.order.target.z - pl.z) <= 1;
          if (!same) {
            if (this.send(rec.id, 'patrol', { x: pl.x, z: pl.z }, now, { kind: 'patrol', force: stale })) issued++;
          }
        }
      }
    }
    this.dbg.issued = issued;
    this.dbg.refreshed = 0;
  }

  /** 只提供地面射手已经接到的驻守任务。工兵自己认领，不干预射手移动或开火。 */
  private engineerPosts(): EngineerPost[] {
    const out: EngineerPost[] = [];
    const assault = this.live.assault?.() === true;
    for (const [id, site] of this.rangedSpots) {
      if (site.assault !== assault || this.squads.get(id)?.role !== 'ranged') continue;
      const from = this.pos.squad(id);
      const order = this.writer.store.get(id)?.order;
      if (!from || order?.mission !== 'garrison' || order.source === 'player') continue;
      out.push({ id, x: site.x, z: site.z, from, high: site.why === 'peak' || site.why === 'high' });
    }
    return out;
  }

  /** ★ §3.G 工兵保护-支援：只产标签（protect/march）；第一波后启用。 */
  private tacticalPlan(now: number, byId: Map<number, LiveSquad>): Map<number, {
    state: 'protect' | 'march'; target: { x: number; z: number };
    kind: SquadOrder['kind']; force: boolean; keep?: boolean;
  }> {
    const out = new Map<number, { state: 'protect' | 'march'; target: { x: number; z: number };
      kind: SquadOrder['kind']; force: boolean; keep?: boolean }>();
    if (!this.wave1Sent) return out;
    // ★★ 飞行支援：非飞行队被打 → 调最近健康未占用飞行队赶来（漂移>8m 重发）；威胁解除 8s 归建。
    {
      const flyers: LiveSquad[] = [];
      for (const r of byId.values()) if (r.role === 'flyer' && !r.suicide && r.alive > 0 && !this.worn(r) &&
        (this.live.assault?.() || this.writer.store.get(r.id)?.order.source !== 'player')) flyers.push(r);
      // 清理：支援者/被支援者不在场，或威胁解除
      for (const [fid, s] of [...this.flyerSupport]) {
        if (!flyers.some(f=>f.id===fid) || !byId.has(s.atkId) || now - s.hitAt >= EngineBridge.SUPPORT_RELEASE_S) this.flyerSupport.delete(fid);
      }
      for (const r of byId.values()) {
        if (r.role === 'flyer') continue;
        if (this.live.underAttack?.(r.id) !== true) continue;
        // 已有飞行队来援 → 只刷新支援点/时刻
        let has = false;
        for (const s of this.flyerSupport.values()) {
          if (s.atkId !== r.id) continue;
          s.hitAt = now; s.x = r.x; s.z = r.z; has = true;
        }
        if (has) continue;
        // 选最近可用飞行队
        const used = new Set(this.flyerSupport.keys());
        let best: LiveSquad | undefined;
        let bd = Infinity;
        for (const f of flyers) {
          if (used.has(f.id)) continue;
          const d = Math.hypot(f.x - r.x, f.z - r.z);
          if (d < bd) { bd = d; best = f; }
        }
        if (best) {
          this.flyerSupport.set(best.id, { atkId: r.id, x: r.x, z: r.z, hitAt: now });
        }
      }
      for (const [fid, s] of this.flyerSupport) {
        const ward = byId.get(s.atkId)!;
        const nominal = this.live.flyerSpot?.(fid,ward.x,ward.z) ?? ward;
        const dst = supportPosition(ward,this.pos.player() ?? ward,nominal,byId.get(fid)?.range ?? 50,
          (x,z) => this.movementCandidate(fid,x,z));
        const cur = this.writer.store.get(fid);
        const same = cur && cur.order.state === 'march'
          && Math.hypot(cur.order.target.x - dst.x, cur.order.target.z - dst.z) <= 3;
        out.set(fid, {
          state: 'march', target: dst, kind: 'act',
          force: !same, keep: same,
        });
      }
    }
    // 死队清关系（I14）
    for (const eng of [...this.protectorOf.keys()]) {
      if (!byId.has(eng)) {
        this.protectorOf.delete(eng); this.protG.delete(eng); this.switchAt.delete(eng);
        this.woundAt.delete(eng); this.retreatT.delete(eng); this.supportOf.delete(eng);
      }
    }
    for (const eng of [...this.supportOf.keys()]) if (!byId.has(eng)) this.supportOf.delete(eng);
    for (const eng of byId.values()) {
      if (eng.role !== 'engineer') continue;
      // 配对/换队：保护队残（存活≤50% 或 血比<0.5）→ 5s 滞回后换最近健康未占用近战
      let prot = this.protectorOf.get(eng.id);
      let protLive = prot !== undefined ? byId.get(prot) : undefined;
      const guardGoal = protLive && this.movementCandidate(protLive.id,eng.x,eng.z);
      const lost = !!guardGoal && Math.hypot(guardGoal.x-eng.x,guardGoal.z-eng.z)>12;
      // 护卫失联、跨区跟不上、伤亡过重或有盾卫能接替时才考虑换防。
      if ((!protLive || lost || this.worn(protLive) || protLive.doctrine?.mode !== 'screen')
        && now - (this.switchAt.get(eng.id) ?? -1e9) >= EngineBridge.PROTECT_SWITCH_S) {
        const used = new Set<number>();
        for (const [e2, p2] of this.protectorOf) if (e2 !== eng.id) used.add(p2);
        for (const p2 of this.supportOf.values()) used.add(p2);
        const pick = this.pickMelee(eng, byId, used);
        if (pick === undefined && protLive && this.worn(protLive)) {
          this.protectorOf.delete(eng.id); this.protG.delete(eng.id);
          prot = undefined; protLive = undefined;
        } else if (pick !== undefined && (pick !== prot || !protLive)) {
          this.protectorOf.set(eng.id, pick);
          this.switchAt.set(eng.id, now);
          this.protG.delete(eng.id);
          prot = pick; protLive = byId.get(pick);
        }
      }
      // 保护令（G=工兵位；漂移 >8m 才重发，稳态 keep）
      if (prot !== undefined && protLive) {
        const G = { x: eng.x, z: eng.z };
        const last = this.protG.get(eng.id);
        if (!last || this.writer.store.get(prot)?.order.state !== 'protect' ||
            Math.hypot(G.x - last.x, G.z - last.z) > (protLive.doctrine?.mode === 'screen' ? 3 : EngineBridge.PROTECT_G_MOVE)) {
          this.protG.set(eng.id, G);
          out.set(prot, { state: 'protect', target: G, kind: 'protect', force: true });
        } else {
          out.set(prot, { state: 'protect', target: G, kind: 'protect', force: false, keep: true });
        }
      }
      // 被打（工兵或其保护队）：工兵后撤 + 近战赶来支援
      const wounded = this.live.underAttack?.(eng.id) === true
        || (protLive ? this.live.underAttack?.(protLive.id) === true : false);
      if (wounded) {
        this.woundAt.set(eng.id, now);
        const t = this.retreatPoint(eng);
        if (t) {
          const cur = this.writer.store.get(eng.id);
          const same = cur && cur.order.state === 'march'
            && Math.hypot(cur.order.target.x - t.x, cur.order.target.z - t.z) <= 2;
          out.set(eng.id, same
            ? { state: 'march', target: t, kind: 'act', force: false, keep: true }
            : { state: 'march', target: t, kind: 'act', force: true });
        }
        let sup = this.supportOf.get(eng.id);
        if (sup !== undefined && (!byId.get(sup) || this.worn(byId.get(sup)!))) { this.supportOf.delete(eng.id); sup = undefined; }
        if (sup === undefined) {
          const used2 = new Set<number>();
          for (const p2 of this.protectorOf.values()) used2.add(p2);
          for (const p2 of this.supportOf.values()) used2.add(p2);
          const pick2 = this.pickMelee(eng, byId, used2, true);
          if (pick2 !== undefined) { this.supportOf.set(eng.id, pick2); sup = pick2; }
        }
        if (sup !== undefined) {
          const t2 = { x: eng.x, z: eng.z };
          const cur2 = this.writer.store.get(sup);
          const same2 = cur2 && cur2.order.state === 'march'
            && Math.hypot(cur2.order.target.x - t2.x, cur2.order.target.z - t2.z) <= 2;
          out.set(sup, same2
            ? { state: 'march', target: t2, kind: 'act', force: false, keep: true }
            : { state: 'march', target: t2, kind: 'act', force: true });
        }
      } else if (now - (this.woundAt.get(eng.id) ?? -1e9) >= EngineBridge.SUPPORT_RELEASE_S) {
        this.supportOf.delete(eng.id);   // 威胁解除 → 支援归建
      }
    }
    return out;
  }

  /** 残（§3.G）：存活 ≤50% 或 整队血比 <0.5 */
  private worn(r: LiveSquad): boolean {
    const full = r.full ?? 0;
    const aliveRatio = full > 0 ? r.alive / full : 1;
    return aliveRatio <= 0.5 || (r.hpRatio ?? 1) < 0.5;
  }

  /** 优先由能及时到达的盾卫护送，警报增援优先从预备队抽调。 */
  private pickMelee(eng: LiveSquad, byId: Map<number,LiveSquad>, used: Set<number>, rescue=false): number | undefined {
    let best: number | undefined, cost = Infinity;
    for (const r of byId.values()) {
      if (r.role!=='melee' || used.has(r.id) || this.worn(r) || r.elite || r.singleton) continue;
      if (this.writer.store.get(r.id)?.order.source==='player' && !this.live.assault?.()) continue;
      const mode = r.doctrine?.mode;
      const eta = Math.hypot(r.x-eng.x,r.z-eng.z)/Math.max(0.5,r.speed ?? 2.5);
      const bias = rescue ? (mode==='regroup' ? -8 : 0)
        : mode==='screen' ? -14 : mode==='flank' ? 10 : mode==='regroup' ? 5 : 0;
      const value = eta+bias;
      if (value>cost || (value===cost && r.id>=(best ?? Infinity))) continue;
      const goal=this.movementCandidate(r.id,eng.x,eng.z);
      if (Math.hypot(goal.x-eng.x,goal.z-eng.z)>12 || this.live.canReach?.(r.id,goal.x,goal.z)===false) continue;
      best=r.id; cost=value;
    }
    return best;
  }

  /** 后撤点：沿 袭击者→工兵 外推 30m（夹环）；漂移 <6m 用缓存 */
  private retreatPoint(eng: LiveSquad): { x: number; z: number } | null {
    const p = this.pos.player() ?? this.pos.ship();
    if (!p) return null;
    const dx = eng.x - p.x, dz = eng.z - p.z;
    const d = Math.hypot(dx, dz) || 1;
    let t = { x: eng.x + (dx / d) * EngineBridge.RETREAT_DIST, z: eng.z + (dz / d) * EngineBridge.RETREAT_DIST };
    const c = this.live.assault?.() ? null : this.live.clampRing?.(t.x, t.z);
    if (c) t = { x: c.x, z: c.z };
    const old = this.retreatT.get(eng.id);
    if (old && Math.hypot(t.x - old.x, t.z - old.z) <= EngineBridge.RETREAT_REFRESH_D) return { x: old.x, z: old.z };
    if (this.live.canReach && !this.live.canReach(eng.id, t.x, t.z)) return null;
    this.retreatT.set(eng.id, t);
    return t;
  }

  /** 唯一发令路径：标签+载荷 → OrderWriter → 队长核（ok=false 表示同签名被去重/被稳定门 keep，不重发） */
  private send(
    id: number,
    state: NonNullable<SquadOrder['state']>,
    target: { x: number; z: number;y?:number },
    now: number,
    opt?: { kind?: SquadOrder['kind']; mission?: string; force?: boolean; noLock?: boolean },
  ): boolean {
    // ★ §0.3 防区锁（2026-09-30）：非总攻 → 引擎令目标夹进该队扇区（环带外的兵不受锁）
    // 工兵的工位由 EngineerManager 按实际坐标认领，不能按队长当前分区二次夹取。
    // 保护载荷是被保护人的真实位置，防区锁施加在队长解出的拦截点上。
    if (!opt?.noLock && state !== 'protect') { const q=this.movementCandidate(id,target.x,target.z);target={...q,...(target.y===undefined?{}:{y:this.live.groundHeight?.(q.x,q.z,target.y)??target.y})}; }
    // 比较的是最终下发的坐标。战线收缩时，未夹取的计划点可能每拍都不同。
    const active = this.writer.store.get(id)?.order;
    if (active?.source === 'engine' && active.kind === (opt?.kind ?? 'act') && active.state === state &&
        active.mission === opt?.mission && Math.hypot(active.target.x - target.x, active.target.z - target.z,(active.target.y??0)-(target.y??0)) <= 1 &&
        state !== 'protect') return false;
    const order: SquadOrder = {
      kind: opt?.kind ?? 'act',
      source: 'engine',
      target: { x: target.x, z: target.z,...(target.y===undefined?{}:{y:target.y}) },
      state,
      threat: (opt?.mission==='harass'||opt?.mission==='explore-advance') ? this.pos.ship()??target : opt?.mission==='explore-pursuit' ? this.pos.player()??target : opt?.mission?.startsWith('explore-') ? undefined : { x: this.pos.player()?.x ?? target.x, z: this.pos.player()?.z ?? target.z },
      seq: 0,
      ttl: 0,
      mission: opt?.mission,
    };
    const ok = this.writer.issue(id, order, { now, force: opt?.force === true });
    if (ok && !this.shadow) this.live.emit?.(id, order, now);
    return ok;
  }

  private debug(): void {
    this.dbg.ticks++;
    this.dbg.shadow = this.shadow;
    this.dbg.last = `t#${this.dbg.ticks} squads=${this.squads.dbg.count} issued=${this.dbg.issued}`;
  }
}
