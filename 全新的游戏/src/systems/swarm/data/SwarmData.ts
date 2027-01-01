// ============================================================
// data/SwarmData —— 蜂群数据面（**无指挥语义**；重写 P4 归位）
// ============================================================
// 职责（只做数据/查询/端口，不做决策、不发令）：
//   · 地形与表：DefensePlan / 事实表 TerrainSemantics / 兵种评分 UnitScoring / L2 工事（HoleMask/HoleTable）/ PassTable
//   · 事态与环：PostureFn（p/frontP）+ 环形活动区（ringBounds/clampToRing）+ t01 时钟
//   · 工事数据：FortifyPlanner（需求/分区）+ 施工带（fortifyBand）+ 阶段 S1/S2
//   · 编制统计：RosterController；生成执行：四兵种管理器自有创建接口（模式层注入原子生成口）
// 消费方：新引擎（经 main/LiveView 单源读取）、队长核端口、导航/SteerPick 表桥、UI/探针只读。
// ============================================================

import { ROSTER_TARGET } from '../RosterController';
import { RasterMap } from '../../../services/map/RasterMap';
import { highlandDeployment } from './HighlandDeployment';
import { ShipHighland } from '../tactics/SectorBuilder';
import type { SwarmSystem } from '../SwarmSystem';
import { analyzeLandingTerrain, analyzeScanBody, scanBegin, scanStep, scanTake, type DefensePlan, type ScanBuild } from '../LandingTerrain';
import type { BattlePosture } from '../Posture';
import { PostureFn,EARLY_DEPLOYMENT_END } from '../PostureFn';
import { CYCLE_SECONDS } from '../../../core/DayLength';
import { TerrainSemantics, L1_R, R_MAX } from '../TerrainSemantics';
import { type TacticalCtx, scoreFor, scoreTileAt } from '../engine/UnitScoring';
import { rangedGarrisonSpot, type GarrisonQuery, type GarrisonSite } from '../engine/RangedManager';
import { shieldsTorso, type CoverSite } from '../../../entity/CoverEntity';
import { coveredSlots } from '../squad/HoldCover';
import { trenchSeat } from './EngineerTerrain';
import type { Pt } from '../CoverGeom';
import { flyerSupportSpot } from '../engine/FlyerManager';
import { CoverTables } from './CoverTables';
import { PlanData } from './PlanData';
import { samplerFor } from '../../../services/map/TerrainSampler';
import type { TerrainDigArea } from '../../../services/map/TerrainDigArea';
import { PassTable } from '../nav/PassTable';
import { RosterController } from '../RosterController';
import { makeCombatCreationPort, makeEngineerPort } from './Ports';
import { FortifyPlanner, NEED_DONE } from '../FortifyPlanner';
import { angleOfPoint, secOfPoint, clampAngleToSector } from '../Sectors';
import type { EngineerPort } from '../engine/EngineerManager';
import { canSegment } from '../nav/LocalStep';
import { setSteerTable } from '../../../entity/SteerPick';
import type { UnitRole, SquadType } from '../../../entity/SwarmUnit';
import type { MobRole } from '../engine/contracts';

/** ★ 坑底硬阈值（低于此高度不可走 → 禁止再挖；与 EngineerManager 端口同口径） */
/** ★ L3 寻路亲和（P1-3）：scoreFor 归一 ±PATH_AFF_N 分 → 倍率 ∓PATH_AFF_W（与掩体折扣相乘） */
const PATH_AFF_N = 8;
const PATH_AFF_W = 0.25;

export class SwarmData {
  /** ★ 落点计划 / 活动环 / 施工带（PlanData；2026-09-30 抽出） */
  readonly planning = new PlanData();
  /** ★ L1 敌人地形语义表（静态主体 + ★动态战壕覆盖层；《RTS架构.md》§1；落地/换落点重算） */
  private terrainFacts = new TerrainSemantics();
  get semantics(): TerrainSemantics { return this.terrainFacts; }
  private refreshMask = false;
  /** ★ 工事表集合（HoleMask/HoleTable + 掩体加成 + LOS 地形层；2026-09-30 抽出） */
  readonly covers = new CoverTables({
    plan: () => this.planning.defensePlan,
    builtList: () => this.fortify.builtList(),
    builtVersion: () => this.fortify.builtVersion,
    forgetCover: (x, z) => this.fortify.forgetCover(x, z),
    pass: () => this.passTable,
  });
  get holeMask(): import('../HoleMask').HoleMask { return this.covers.mask; }
  get holeTable(): import('../HoleTable').HoleTable { return this.covers.table; }
  /** ★ 工程阶段（S1）：造掩体端口（模式层注入；生成 CoverEntity(owner:'enemy', poster:false)）
   *  face = 正面朝向点（D5 战术件：岗哨斜件 45° / 封口横向；缺省 = 朝舰） */
  buildCover: ((x: number, z: number, variant: 'cover' | 'wall', face?: { x: number; z: number }) => void) | null = null;
  /** ★ S1：挖战壕端口（模式层注入；每次一块 7×7m、1 层） */
  digTrench: ((x: number, z: number) => void) | null = null;
  /**
   * ★★ 批量挖战壕端口（模式层注入；一次 tick 的多遍挖掘合并为一批）。
   *   ★ 为什么需要：每遍挖掘都会触发【1m 深度场窗扫】（r+12 米窗口 ≈ 50×50 格，
   *     每格一次包络场求值 → 4 条射线）——一次 tick 连挖 5 遍 = 5 次窗扫（≈7800 格次），
   *     而窗扫是幂等的（挖完再扫一次 == 逐遍扫）⇒ 合并成 1 次，结果完全相同。
   *   缺省 = 逐点 dig（语义相同，只是慢）。
   */
  digTrenchBatch: ((points: { x: number; z: number }[]) => void) | null = null;
  /** ★ 每防区敌人掩体数量（模式层注入：存活实体 + 待物化；工兵掩体上限用；null = 不设上限） */
  coverCountsBySector: (() => number[]) | null = null;
  private spawnMob: ((x: number, z: number, role: UnitRole, elite?: boolean, near?: boolean) => boolean) | null = null;
  private spawnBuilder: ((x: number, z: number) => boolean) | null = null;
  /** ★ 装配原子生成口（模式层一次性注入；此后再无其他创建入口） */
  attachSpawnPorts(ports: {
    mob: (x: number, z: number, role: UnitRole, elite?: boolean, near?: boolean) => boolean;
    builder: (x: number, z: number) => boolean;
  }): void {
    this.spawnMob = ports.mob;
    this.spawnBuilder = ports.builder;
  }
  /** ★ 当前态势（引擎内部变量；驱动各编队命令强度） */
  battlePosture: BattlePosture = 'fortify';
  /** ★ 态势函数（M2：p = clamp(schedule(t) + provocation)；连续权重插值） */
  private readonly postureFn = new PostureFn();
  /** ★ 态势调试值：攻势强度 / 日程 / 挑衅（覆盖层与测试读取） */
  postureP = 0;
  /** ★ 实时玩家位置（tick 刷新；scoreTypeAt/SteerPick 兵种分用——比 rebuild 烙进 score 的新） */
  private viewPX = 0;
  private viewPZ = 0;
  postureSchedule = 0;
  postureProvocation = 0;
  /** 没有世界太阳钟输入的独立演练使用相同的30分钟日程。 */
  private rhythmT = 0;
  /** 太阳钟缺失时的全天时长 */
  private static readonly DAY_RHYTHM_S = CYCLE_SECONDS;
  /** 挑衅采样：最近命中戳（防重复计）+ 击杀差分 */
  private readonly hitSeen = new Map<number, number>();
  private lastKills = 0;
  /** ★ 调试/测试：日程进度覆盖（0~1；<0 = 关闭覆盖，用太阳钟） */
  debugDayT01 = -1;
  /** ★ 最近一次归一化当日进度（时间轴 UI 读） */
  lastT01 = 0;

  /** ★ 时间轴拖动（调试/演示）：**绝对**设置当日进度，事态/命令随之重算 */
  scrubDay(v: number): void {
    this.debugDayT01 = Math.max(0, Math.min(1, v));
    // ★ 自由快进/倒退（用户定）：拖动即**重算姿态状态**（解总攻锁/清挑衅/闸门归零）→ 事态/环可反向
    this.postureFn.reset(this.lastNowS);
    this.planning.resetClock();   // ★ 拖动即重算事态环（下一拍）
  }

  /** ★ 恢复实时时钟（清拖动覆盖） */
  followRealtime(): void {
    this.debugDayT01 = -1;
    this.postureFn.reset(this.lastNowS);
    this.planning.resetClock();   // ★ 恢复实时即重算事态环（下一拍）
  }
  /** 进入总攻时的兵力（撤退判定基准） */
  private aliveAtPosture = 0;
  /** ★ 地块有利位置评分表（全兵种共用；掩体/态势变化即重建） */
  /** ★ 评分数据源（查询时算；无第四网格）：每拍重建 = 三张表句柄 + 权重 + 玩家位 */
  private tacticCtx: TacticalCtx | null = null;
  /** ★ 距离系数时间增益（指挥器每拍写；1 = 无增益） */
  distGain = 1;
  /** 评分表触发戳（换落点 +1） */
  private scoreStamp = 0;
  /** ★ 前进闸门（事态函数给；0~1 只增）：整条战线离舰角落差可放行的比例——"稳步推进" */
  private frontP = 0;
  /** 态势代次（切换 → 触发整队） */
  private postureEpoch = 0;
  /** 最近一拍实秒（scrub/恢复实时重置姿态用） */
  private lastNowS = 0;
  /** ★ 原始当日进度（hooks.dayT01；第一波起停止新增施工——队长层派件读） */
  private lastDayRaw = -1;

  /** 最近一次大队决策（调试/测试读取） */
  lastDecision: { squad: number; kind: string; at: number } | null = null;
  /** ★ N0 可行性表（迷宫抽象）；★ 随地形走（用户定 2026-09-27）：keeper 负责标脏/节流重建 */
  readonly passTable = new PassTable();
  /** ★ §13.1 编制比例（占比统计 + 缺口；只读） */
  readonly roster = new RosterController();
  /** ★ §13.3 工事规划（最危险区域选择） */
  readonly fortify = new FortifyPlanner();

  /** ★ 施工带（PlanData 公式；总攻不收敛为点） */
  get fortifyBand(): { rLo: number; rHi: number; minD: number; maxD: number; frontP: number; pushM: number } {
    return this.planning.band(this.frontP);
  }
  private fortifyAccum = 0;

  constructor(private readonly swarm: SwarmSystem) {
  }

  /** ★ 环形夹取（公开给队长核（port.clampRing））：径向夹进 [下限, 上限]；
   *  未启用/未就绪 → 原样返回；收拢态（上限<下限）→ 上限主导（收拢到 0=舰船点） */
  clampToRing(x: number, z: number): { x: number; z: number } {
    return this.planning.clampToRing(x, z);
  }

  /** 总攻使用引擎已验过的舰旁站位（含工兵和保护任务），不把它们二次压成舰心。 */
  movementGoal(id: number, x: number, z: number, exact = false): { x: number; z: number } {
    const sq = this.swarm.squads.get(id);
    const lead = sq?.members.get(sq.leaderUid);
    const project = (px: number, pz: number) => {
      if (this.battlePosture === 'assault') return { x: px, z: pz };
      const p = this.clampToRing(px, pz);
      return sq?.builders ? p : this.sectorLockTarget(id, p.x, p.z);
    };
    const q = project(x, z);
    if (!sq || !lead || exact || this.swarm.isAirUnit(sq.leaderUid) || !this.passTable.ready) return q;
    // 战线运动可能把合法目标挤进坑，单向落差也可能切断下一阶段的推进路线。
    const keepExit = this.canAdvanceFrom(lead.x, lead.z);
    const usable = (p: { x: number; z: number }): boolean =>
      this.passTable.reachable(lead.x, lead.z, p.x, p.z) && (!keepExit || this.canAdvanceFrom(p.x, p.z));
    if (usable(q)) return q;
    for (const r of [4, 8, 12]) {
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4;
        const side = project(q.x + Math.cos(a) * r, q.z + Math.sin(a) * r);
        if (usable(side)) return side;
      }
    }
    return { x: lead.x, z: lead.z };
  }

  /** 非总攻且队长在环带内时，将目标夹进本扇区。 */
  sectorLockTarget(id: number, x: number, z: number): { x: number; z: number } {
    return this.planning.sectorLockTarget(x, z, (sid) => {
      const sq = this.swarm.squads.get(sid);
      const lead = sq ? sq.members.get(sq.leaderUid) : undefined;
      return lead ? { x: lead.x, z: lead.z } : null;
    }, id);
  }

  /** ★ S0 勘察：舰船落地周边地形检测 → DefensePlan（高地/掩体位/来向/三环）。掩体朝舰侧+5m、战壕留原位；
   *  可行性表（2026-09-30 修）：**以舰为中心**、半径罩住 舰↔落点 走廊（否则打到舰西侧 outside）。 */
  /** ★ 落地布置分项耗时（ms；性能面板定位用，2026-09-30） */
  readonly planPerf = { analyze: 0, pass: 0 };

  planDefense(cx: number, cz: number, radius = 80, now = 0, shipX?: number, shipZ?: number): DefensePlan | null {
    const raster = RasterMap.current;
    if (!raster) return null;
    const _tA = performance.now();
    // ★ 把舰船位置传下去当战术轴参照（2026-11-15 修）：不传 ⇒ 用落点扫描的
    //   "最可走方向"，可能背离舰船 ⇒ 战壕线/掩体位被摆到 200m 外的施工带之外。
    const plan = analyzeLandingTerrain(raster, cx, cz, radius, shipX, shipZ);
    this.planPerf.analyze = performance.now() - _tA;
    const _tP = performance.now();
    this.passTable.build(raster, shipX ?? cx, shipZ ?? cz, radius, shipX!==undefined && shipZ!==undefined);
    this.planPerf.pass = performance.now() - _tP;
    return this.applyPlan(plan, cx, cz, radius, now, shipX, shipZ);
  }

  // ★ 触地期预算化预计算（2026-09-30 修 F 卡顿）：扫描体+可行表按帧切片推进；
  //   落稳收尾 commitPlan 只做提交（几毫秒）。prepare/step/commit 与 planDefense 完全同口径。
  private planPrep: {
    scan: ScanBuild;
    facts: TerrainSemantics;
    build: Generator<void>;
    highland: ShipHighland;
    flood: Generator<void>;
    cx: number; cz: number; radius: number;
    shipX: number; shipZ: number;
  } | null = null;

  /** ★ 分片：开始预计算（触地起；参数 = planDefense 同参） */
  preparePlan(cx: number, cz: number, radius: number, shipX: number, shipZ: number): void {
    const raster = RasterMap.current;
    if (!raster) return;
    const facts = new TerrainSemantics(), sampler = samplerFor(raster), highland = new ShipHighland();
    const factR = Math.min(R_MAX, Math.max(L1_R, Math.hypot(cx - shipX, cz - shipZ) + 60));
    this.planPrep = {
      scan: scanBegin(raster, cx, cz, radius),
      facts, highland,
      flood: highland.buildSteps(shipX, shipZ, raster.surfaceHeightAtFor(shipX, shipZ, Infinity),
        (x, z) => this.deploymentHeight(x, z)),
      build: facts.buildSteps({
        heightAt: (x, z) => this.deploymentHeight(x,z),
        roleAt: (x, z) => sampler.roleAt(raster, x, z),
      }, shipX, shipZ, factR, cx, cz),
      cx, cz, radius, shipX, shipZ,
    };
    this.passTable.beginBuild(raster, shipX, shipZ, radius, true);
  }

  /** ★ 分片：推进（ms 预算）；返回是否全部就绪 */
  stepPlan(msBudget: number): boolean {
    const P = this.planPrep;
    if (!P) return true;
    const t0 = performance.now();
    for (;;) {
      if (P.scan.phase < 3) {
        scanStep(P.scan, 2);
      } else if (!this.passTable.ready) {
        this.passTable.stepBuild(2);
      } else if (!P.facts.isReady) {
        P.build.next();
      } else if (P.flood.next().done) {
        return true;
      }
      if (performance.now() - t0 >= msBudget) return false;
    }
  }

  /** ★ 分片：提交（落稳收尾；未完成则当场补完再提交） */
  commitPlan(now = 0): DefensePlan | null {
    const P = this.planPrep;
    if (!P) return null;
    this.planPrep = null;
    const raster = RasterMap.current;
    if (!raster) return null;
    if (P.scan.phase < 3) while (!scanStep(P.scan, 1e9)) { /* 补完 */ }
    if (!this.passTable.ready) while (!this.passTable.stepBuild(1e9)) { /* 补完 */ }
    const _tA = performance.now();
    // ★ 与 planDefense 同口径：战术轴参照 = 舰船位置（战壕线/掩体位朝舰侧摆）
    const plan = analyzeScanBody(scanTake(P.scan), P.shipX, P.shipZ);
    for (const _ of P.build) { /* 落地时如有剩余，补完再替换 */ }
    for (const _ of P.flood) { /* 共用防区和工兵的高原判定 */ }
    this.terrainFacts = P.facts;
    this.planPerf.analyze = performance.now() - _tA;
    this.planPerf.pass = 0;
    const result = this.applyPlan(plan, P.cx, P.cz, P.radius, now, P.shipX, P.shipZ);
    this.shipHighland.adopt(P.highland);
    return result;
  }

  /** ★ 分片：放弃预计算（落点漂移/取消） */
  abortPlan(): void {
    this.planPrep = null;
  }

  /** ★ 提交共用尾段：状态落位/表绑定/节律复位（与同步口径完全一致） */
  private applyPlan(plan: DefensePlan, cx: number, cz: number, radius: number, now: number, shipX?: number, shipZ?: number): DefensePlan | null {
    this.planning.setPlan(plan);
    this.shipHighland.clear();
    this.engineerPlateauKey = '';
    this.approach.clear();
    this.refreshMask = true;
    this.planning.tick(0, .38, shipX ?? cx, shipZ ?? cz);
    this.approachSpawn=highlandDeployment(RasterMap.current,this.passTable,shipX??cx,shipZ??cz);
    this.scoreStamp++;          // ★ 评分表触发戳（换落点重算）
    this.tacticCtx = null;
    this.swarm.attachPassTable(this.passTable);     // ★ N1：表 → 命令门/小队寻路（可行性寻路启用）
    this.planning.stage = 'S1';
    // ★ 换登陆点 = 重新部署：取消上一落点排队的兵力，本落点重新起一个大队
    //   （舰船会不断移动换登陆点；每次落地都要有自己的防御布置）
    this.planning.resetPush();   // ★ 前推里程复位（换落点）
    // ★ 单日节律复位（§3.5）：只复位无太阳钟的演练时钟，实际战斗仍保持日出绝对进度
    this.rhythmT = 0;
    this.hitSeen.clear();
    setSteerTable(null);
    this.lastKills = this.swarm.ledger.kills;
    this.postureFn.reset(now);
    this.battlePosture = 'fortify';
    // ★ 兵力创建：**四兵种管理器自有创建接口**（用户定 2026-09-26）——
    //   本层只提供原子生成口与防区锚点；旧班底/大队/回收名单创建已删。
    return this.planning.defensePlan;
  }

  /** ★ 防守布置（读；阶段机 S0~S6 消费） */
  get defensePlan(): DefensePlan | null { return this.planning.defensePlan; }
  /** ★ PortHost 口径（工兵战壕件的来源；与上面的 getter 同源，只是方法名避开重名） */
  defensePlanOf(): DefensePlan | null { return this.planning.defensePlan; }
  setDefensePlan(plan: DefensePlan | null): void { this.planning.setPlan(plan); }
  get stage(): 'S0' | 'S1' | 'S2' { return this.planning.stage; }
  get lastShipX(): number { return this.planning.lastX; }
  get lastShipZ(): number { return this.planning.lastZ; }
  get cmdLogRingClamps(): number { return this.planning.clamps; }

  /** ★ 每帧：事态/环/地形表/工事数据/生成队列（数据面 tick）
   *  @param dayT01 当日进度 0~1（太阳钟：日出=0 / 次日日出=1；<0 = 无输入 → 内部兜底钟） */
  /** ★ 事态闸门（调试/探针读：frontP 单调推进、minD 允许离舰半径） */
  get frontGate(): { frontP: number; minD: number } {
    return { frontP: this.frontP, minD: this.planning.ring().minD };
  }

  /** ★ 环形活动区（事态函数**单源**；新引擎 OrderValidator ① / 队长令同口径）：
   *  [minD, maxD] = 允许的离舰半径区间 + 环心（舰船）。未就绪 = (-1,-1)。 */
  get ring(): { minD: number; maxD: number; cx: number; cz: number } {
    return this.planning.ring();
  }

  /** ★ 地形表只读视图（队长掩体校验/外部读用；队长经 resolveAnchor 传入） */
  /** ★ 阶段二：代价代次（掩体/地形重评 +1；加权寻路的偏好重算依据） */
  get pathStamp(): number {
    return this.scoreStamp;
  }

  /** ★ 调试/探针：掩体校验真源（与队长同源 hasCoverFrom） */
  debugHasCover(tx: number, tz: number, x: number, z: number): boolean {
    return this.covers.debugHasCover(tx, tz, x, z);
  }

  tick(dt: number, now: number, playerX = 0, playerZ = 0, dayT01 = -1, shipX = 0, shipZ = 0): void {
    this.lastNowS = now;
    this.lastDayRaw = this.debugDayT01 >= 0 ? this.debugDayT01 : dayT01;   // ★ 生效日进度（时间轴拖动同口径）
    this.viewPX = playerX;
    this.viewPZ = playerZ;
    this.roster.tick(dt, this.swarm.squads);   // ★ §13.1 编制占比统计（4Hz）
    // ★ 工事（数据侧）：前推棘轮 + 缺口计数——位置查询/派件/施工全在新引擎 EngineerManager
    this.fortifyAccum += dt;
    if (this.fortifyAccum >= 0.5) {
      this.fortifyAccum = 0;
      const DONE = NEED_DONE;   // ★ 需求达标线（need < DONE = 该区已够工事）
      // ★ 前推（§13.4）：8 区全达标才推进；每拍 ≤0.5m；封顶 frontP×120m（事态允许）
      // ★ 未扫描 → 不算达标；已扫描但**无可行点**（-∞，如海面）→ 视为达标（不可施工，不阻塞前推）
      const allDone = this.fortify.safety.every((v, i) => this.fortify.scanned[i] && (!Number.isFinite(v) || v < DONE));
      // ★ 总攻不推（施工带已收缩为点）；其余达标即推，2m/s（用户定：前压提速）
      if (allDone) this.planning.advancePush(this.frontP, this.battlePosture === 'assault');
    }
    // ★ 态势函数（M2）：p = clamp(schedule(t) + provocation)
    //   日程 = 太阳钟（无输入 → 落地起算兜底钟）；挑衅 = 被击 + 击杀（衰减在 PostureFn 内）
    this.rhythmT += dt;
    // ★ 节奏口径：日出起算 → 30分钟到达1，换着陆点不重排波次节奏
    const dRaw = this.debugDayT01 >= 0 ? this.debugDayT01 : dayT01;
    const t01 = dRaw>=0 ? Math.min(1,Math.max(0,dRaw)) : Math.min(1,this.rhythmT/SwarmData.DAY_RHYTHM_S);
    this.lastT01 = t01;
    // ★ 距离系数时间增益（用户定 2026-09-25）：t01=0 → ×1；t01=1 → ×(1+24)=×25（碾压地形）
    this.distGain = 1 + 24 * Math.max(0, Math.min(1, t01));
    // ★ 兵力放行/波次已迁新引擎（EngineBridge.situation）；本层只算事态与环
    for (const [id, t] of this.swarm.recentHits) {
      if (this.hitSeen.get(id) !== t) { this.hitSeen.set(id, t); this.postureFn.provoke(0.01); }
    }
    if (this.hitSeen.size > 64) {
      for (const id of this.hitSeen.keys()) if (!this.swarm.recentHits.has(id)) this.hitSeen.delete(id);
    }
    const killed = this.swarm.ledger.kills - this.lastKills;
    if (killed > 0) { this.lastKills = this.swarm.ledger.kills; this.postureFn.provoke(0.03 * killed); }
    const aliveRatio = this.aliveAtPosture > 0
      ? this.swarm.ledger.alive / this.aliveAtPosture : 1;
    const st = this.postureFn.update(dt, t01, aliveRatio, now);
    this.postureP = st.p;
    if (this.planning.stage === 'S1' && t01 >= EARLY_DEPLOYMENT_END) this.planning.stage = 'S2';
    this.frontP = st.frontP;
    this.postureSchedule = st.schedule;
    this.postureProvocation = st.provocation;
    const next = st.posture;
    if (next !== this.battlePosture) {
      this.battlePosture = next;
      this.postureEpoch++;   // ★ 态势切换 → 进攻队列重新整队
      // 进总攻：记撤退判定基准；离开总攻：清基准（aliveRatio 回到 1）
      this.aliveAtPosture = next === 'assault' ? this.swarm.ledger.alive : 0;
    }
    // ★ 地块评分表重建（换落点/态势变化才全量重算；掩体/挖掘走局部重算）
    if (this.lastShipX !== shipX || this.lastShipZ !== shipZ) this.approach.clear();
    // 白昼巡逻部署保持在外部探索地带；总攻时才收束兵力环。
    this.planning.tick(dt, this.battlePosture==='assault'?this.postureP:.38, shipX, shipZ);
    const plan = this.planning.defensePlan;
    if (plan) {
      const raster = RasterMap.current;
      if (raster) {
        // ★ 战术上下文（D3：事实 + 事态 → 兵种管理器策略合成；本层不再有评分表）
        const hasShip0 = Number.isFinite(shipX + shipZ);
        this.tacticCtx = {
          facts: this.semantics,
          heightAt: (x: number, z: number) => this.deploymentHeight(x,z),
          bonus: this.covers.bonusCached(),
          waterAt: (x, z) => this.isWaterAt(x, z), isDugAt: (x, z) => this.holeMask.isDug(x, z),
          // 路线只认玩家方向的实墙遮挡。地形遮挡与战壕另有独立特征。
          coverFromAt: (x, z) => this.holeTable.covers.some(c =>
            (x-c.x)**2 + (z-c.z)**2 <= 25 && shieldsTorso(c,
              { x:playerX, z:playerZ, y:this.passTable.heightAt(playerX,playerZ)+1.6 },
              { x, z, y:this.passTable.heightAt(x,z)+1.5 })),
          ship: hasShip0 ? { x: shipX, z: shipZ } : { x: plan.cx, z: plan.cz },
          player: { x: playerX, z: playerZ },
          p: this.postureP, posture: this.battlePosture,
          distGain: this.distGain, weights: new Map(),
        };
        setSteerTable(this);   // ★ 表桥：实体侧 SteerPick 也能读表（同内核）
        // ★ 地形事实表（静态·**舰心窗**）：未建/舰动/换落点时重建；半径罩住 舰↔落点 走廊（dist+60）
        const hasShip = Number.isFinite(shipX + shipZ);
        const cxs = hasShip ? shipX : plan.cx, czs = hasShip ? shipZ : plan.cz;
        const corridor = Math.hypot(plan.cx - cxs, plan.cz - czs);
        const radius = Math.min(R_MAX, Math.max(L1_R, corridor + 60));
        const a = this.semantics.anchor;
        const ao = this.semantics.aoAnchor;
        if (!this.semantics.isReady || a.x !== cxs || a.z !== czs || ao.x !== plan.cx || ao.z !== plan.cz) {
          const smp = samplerFor(raster);
          this.semantics.build({
            heightAt: (x, z) => this.deploymentHeight(x,z),
            roleAt: (x, z) => smp.roleAt(raster, x, z),
          }, cxs, czs, radius, plan.cx, plan.cz);
          this.refreshMask = true;
        }
        if (this.refreshMask) {
          this.refreshMask = false;
          // 壕沟和工事防区以舰为中心。保留固定大小的分帧扫描窗口，远处按需读深度。
          this.holeMask.build({ digDepthAt: (x, z) => raster.levelDepthAt(x, z) },
            Math.floor(cxs), Math.floor(czs));
          const dbg = typeof location !== 'undefined'
            && (location.search.includes('l1dbg') || location.search.includes('swarmdbg'));
          if (dbg) {
            const st = this.semantics.stats();
            console.log('[L1] 地形事实表构建完成', JSON.stringify(st));
          }
          (globalThis as unknown as { __l1?: TerrainSemantics }).__l1 = this.semantics;
          const gw = globalThis as unknown as {
            __holeMask?: import('../HoleMask').HoleMask;
            __holeTable?: import('../HoleTable').HoleTable;
          };
          gw.__holeMask = this.holeMask;
          gw.__holeTable = this.holeTable;
        }
        // ★★★ 敌用工事表（动态 2Hz）：坑洞（掩码×深×近）+ 掩体（活注册表×遮蔽×近）
        if (this.covers.tick(dt, this.semantics, playerX, playerZ)) this.scoreStamp++;   // 掩体增减 → 评分代次 +1
      }
    }
    // ★ 事态环（1Hz；用户定）：范围按秒更新——避免每子步抖动引发夹环改令

    // ★ 波次判定/兵力放行已迁新引擎（`EngineBridge.situation`：t01 + releaseAt → setReleaseCap/spawnBattalion）
    //   本层只留原子生成口与地形/工事数据。
  }

  /** ★ 工兵数据/落地端口（新引擎 EngineerManager 消费；旧工事指挥链已销毁）：
   *  数据 = 分区/需求/环带/可达；建造位置查询 + 施工落地都在这一个口上（单源）。 */
  /** ★ 舰船关联高地判定（防区/工兵件 共同排除；用户定 2026-09-26） */
  onShipPlateau(x: number, z: number): boolean {
    const raster = RasterMap.current;
    if (!raster) return false;
    if (!this.planning.defensePlan) return false;
    const shipY = this.deploymentHeight(this.lastShipX, this.lastShipZ);
    return this.shipHighland.contains(this.lastShipX, this.lastShipZ, shipY, x, z,
      (px, pz) => this.deploymentHeight(px, pz));   // ★ 连通高原整片排除（用户定 2026-09-27②）
  }

  /** 工兵仅排除真正具有地势优势的舰船高原，不把整片连通平原当作禁建区。
   *  舰位和高度不变时只算一次，防区原有高地口径不变。 */
  private engineerPlateauKey = '';
  private engineerElevated = false;
  engineerProtectedGround(x:number,z:number):boolean {
    const sx=this.lastShipX,sz=this.lastShipZ;
    if(Math.hypot(x-sx,z-sz)<24)return true;
    const sy=this.deploymentHeight(sx,sz), key=sx+','+sz+','+sy;
    if(this.engineerPlateauKey!==key){
      this.engineerPlateauKey=key;this.engineerElevated=false;
      for(const r of [30,60,90]){
        let lower=0;
        for(let i=0;i<16;i++){
          const a=i*Math.PI/8,h=this.deploymentHeight(sx+Math.cos(a)*r,sz+Math.sin(a)*r);
          if(Number.isFinite(h)&&h<=sy-2)lower++;
        }
        if(lower>=4){this.engineerElevated=true;break;}
      }
    }
    return this.engineerElevated&&this.onShipPlateau(x,z);
  }

  /** ★ 与主角相连高原缓存（工兵建造点门；用户定 2026-09-27） */
  readonly shipHighland = new ShipHighland();

  /** 窗口内复用静态通行表，连通高原的外围一圈才需要查地形。 */
  deploymentHeight(x: number, z: number): number {
    const h = this.passTable.heightAt(x, z);
    return Number.isFinite(h) ? h : RasterMap.current?.surfaceHeightAt(x, z) ?? NaN;
  }

  /** ★ 主攻扇区（tactics 注入；工兵优先投放） */
  mainSectors: number[] = [];

  squadSectorOf: ((id: number) => number) | null = null;
  sectorAnchorOf: ((sec: number) => { x: number; z: number } | null) | null = null;

  // ---- 端口宿主（data/Ports.ts 工厂消费；只暴露端口真正需要的） ----
  get system(): SwarmSystem { return this.swarm; }
  ship(): { x: number; z: number } { return { x: this.lastShipX, z: this.lastShipZ }; }
  band(): { rLo: number; rHi: number } { const b = this.fortifyBand; return { rLo: b.rLo, rHi: b.rHi }; }
  outerRing(): number { return this.planning.outerMax; }
  dayRaw(): number { return this.lastDayRaw; }
  /** 普通近战按实际人数补缺，原石虫一窝多人也只占用自己的编制。 */
  spawnRole(role: MobRole, x: number, z: number): boolean {
    const ledger = this.swarm.ledger;
    if (!this.spawnMob || !ledger.canSpawn() || role === 'engineer') return false;
    if (role !== 'melee') return this.spawnMob(x,z,role,false,true);
    // 牢杰随首波正常补入，直接进入总攻也能补。单体首领没有日常名额。
    if (!ledger.eliteDeployed && (this.battlePosture === 'assault' || this.postureP >= 0.45)
        && this.spawnMob(x,z,'assault',true,true)) {
      ledger.eliteDeployed = true;
      return true;
    }
    const counts = { assault: 0, shield: 0, logistics: 0 };
    for (const sq of this.swarm.squads.all()) {
      if (sq.builders) continue;
      if (sq.type === 'defense') counts.shield += sq.members.size;
      else if (sq.type === 'assault' || sq.type === 'logistics') counts[sq.type] += sq.members.size;
    }
    const roles = ['assault','shield','logistics'] as const;
    const total = counts.assault + counts.shield + counts.logistics + 1;
    const share = ROSTER_TARGET.assault + ROSTER_TARGET.shield + ROSTER_TARGET.logistics;
    const gap = (r: typeof roles[number]) => total * ROSTER_TARGET[r] / share - counts[r];
    for (const r of [...roles].sort((a,b) => gap(b)-gap(a))) {
      if (this.spawnMob(x,z,r,false,true)) return true;
    }
    return false;
  }
  spawnBuilderAt(x: number, z: number): boolean {
    if (!this.spawnBuilder) return false;
    return this.spawnBuilder(x, z);
  }

  combatCreationPort(): import('../engine/SquadCreation').CreationPort {
    return makeCombatCreationPort(this);
  }

  engineerPort(guardSlot?: (id: number, anchor: Pt, q: Pt) => boolean): EngineerPort {
    return makeEngineerPort(this, guardSlot);
  }

  /** 旧部署维护（engineeringTick）已删除（用户定 2026-09-25）：战斗队由新引擎发令、工兵由 EngineerManager。 */

  /** ★ 坡面方位（表标注；上坡函数用）：weld+climb 位 → 轴向法线 + 边中点 */
  canStep(x: number, z: number, dx: number, dz: number,y?:number): boolean {
    return this.passTable.layerForLeg(x,z,y,x+dx*4,z+dz*4).canStep(x, z, dx, dz);
  }

  canTraverse(x: number, z: number, tx: number, tz: number,y?:number): boolean {
    return canSegment(this.passTable.layerForLeg(x,z,y,tx,tz), x, z, tx, tz).ok;
  }

  climbRunAt(x: number, z: number, dx = 0, dz = 0,y?:number): { x: number; z: number; ux: number; uz: number; width: number; rise: number; lx: number; lz: number } | null {
    return this.passTable.layerForLeg(x,z,y,x+dx*4,z+dz*4).climbRunAt(x, z, dx, dz);
  }


  /** ★ 调试/测试：强制切态势（覆盖态势函数自动转移；总攻同样锁定） */
  setPosture(p: BattlePosture, now = 0): void {
    this.postureFn.force(p, now);
    this.battlePosture = p;
    this.aliveAtPosture = p === 'assault' ? this.swarm.ledger.alive : 0;
  }

  /** 仅静态禁区。后挖的战壕和掩体不修改连通图。 */
  blockedAt(x: number, z: number): boolean {
    return this.passTable.ready && !this.passTable.canStand(x, z);
  }

  private readonly approach = new Map<number, boolean>();
  private approachSpawn: ReturnType<typeof highlandDeployment>;

  /** 长盘山路按小队错峰前推，先到上部弯道待命，总攻仍由原事态函数决定。 */
  ascentTarget(id: number): {x:number; z:number} | undefined {
    const wave=id%3;
    if (this.lastT01 < .08 + .12*wave) return;
    return this.approachSpawn?.rally[wave];
  }

  /** 从部署格能否向舰旁推进。舰船本格可能是孤立高台，不能用反向可达替代。 */
  canAdvanceFrom(x: number, z: number): boolean {
    const t = this.passTable;
    const region = t.regionAt(x, z);
    if (region < 0) return false;
    const cached = this.approach.get(region);
    if (cached !== undefined) return cached;
    const ok = this.canReachShipArea(x, z);
    this.approach.set(region, ok);
    return ok;
  }

  private canReachShipArea(x: number, z: number): boolean {
    const t = this.passTable;
    const sx = this.lastShipX, sz = this.lastShipZ;
    if (t.reachable(x, z, sx, sz)) return true;
    for (let r = 2; r <= 40; r += 2) {
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4;
        if (t.reachable(x, z, sx + Math.cos(a) * r, sz + Math.sin(a) * r)) return true;
      }
    }
    return false;
  }

  /** 编队散布后逐员验点；总攻保留 50m 投放锚，不能把援兵夹到舰心。 */
  deploymentPoint(x: number, z: number, air: boolean): { x: number; z: number } | null {
    if (!this.defensePlan) return { x, z };
    const p = this.battlePosture === 'assault' ? { x, z } : this.clampToRing(x, z);
    if (air) return p;
    const q=this.approachSpawn?.place(p) ?? p;
    return this.canAdvanceFrom(q.x,q.z) ? q : null;
  }

  /** ★ 表高（SteerTable 桥；出水爬岸判定用） */
  heightAt(x: number, z: number): number {
    return this.passTable.heightAt(x, z);
  }

  /** ★ 局部坡度梯度（执行层坡面优化：上坡必须**从坡正面**=沿梯度/fall line 直上）
   *  ±2m 中心差分 → 单位化梯度（gx,gz 指向最陡上升方向）+ 坡度幅值 mag；表未就绪 → {0,0,0} */
  slopeGradAt(x: number, z: number): { gx: number; gz: number; mag: number } {
    const t = this.passTable;
    if (!t || !t.ready) return { gx: 0, gz: 0, mag: 0 };
    const gx = (t.heightAt(x + 2, z) - t.heightAt(x - 2, z)) / 4;
    const gz = (t.heightAt(x, z + 2) - t.heightAt(x, z - 2)) / 4;
    // ★ 表外 → heightAt=NaN：返回零梯度（防 NaN 污染执行层期望方向）
    if (!Number.isFinite(gx) || !Number.isFinite(gz)) return { gx: 0, gz: 0, mag: 0 };
    const mag = Math.hypot(gx, gz);
    if (mag < 1e-4) return { gx: 0, gz: 0, mag: 0 };
    return { gx: gx / mag, gz: gz / mag, mag };
  }

  /** ★ 表分查询（执行层候选方向打分用；未就绪/表外 → null） */
  scoreAt(x: number, z: number): number | null {
    return scoreTileAt(this.tacticCtx, x, z);
  }

  /** ★ 工兵要塞需求分：兵种分（defense 档）× 掩体缺口；水/坑/硬边排除（null）
   *  ——"该守且没掩体"的地方分最高（D5 将换"件优先级梯队"） */
  fortifyNeed(x: number, z: number): number | null {
    if (this.covers.blockedNow(x, z)) return null;
    const ctx = this.tacticCtx;
    if (!ctx) return null;
    const val = scoreFor('logistics', ctx, x, z, this.viewPX, this.viewPZ);
    if (val <= -1e8) return null;
    const cover = ctx.bonus.get(`${Math.round(x / 4)},${Math.round(z / 4)}`) ?? 0;
    const deficit = 1 - Math.min(1, Math.max(0, cover) / 2.5);   // COVER_FULL = 2.5
    return val * deficit;
  }

  /** ★ L3 兵种分（D3：路由到该兵种管理器系数表） */
  scoreForType(type: SquadType, x: number, z: number, playerX = 0, playerZ = 0): number {
    if (!this.tacticCtx) return -1e9;
    return scoreFor(type, this.tacticCtx, x, z, playerX, playerZ);
  }

  /** ★ SteerTable 扩展：16 向候选按兵种打分；读实时玩家位置 */
  scoreTypeAt(type: string, x: number, z: number): number | null {
    if (!this.tacticCtx) return null;
    return scoreFor(type as SquadType, this.tacticCtx, x, z, this.viewPX, this.viewPZ);
  }

  /** ★ 近寻路分（D7）：有队 → 按该队兵种策略（近战/远程/工兵各自消费）；无上下文 → null */
  scoreForSquad(sid: number, x: number, z: number, route = false): number | null {
    if (!this.tacticCtx) return null;
    const squad = this.swarm.squads.get(sid);
    // 生成池和行动职责分离。能施工的盾类用工兵的背坡/掩体系数。
    const type = squad?.builders ? 'logistics' : squad?.type ?? 'mixed';
    return scoreFor(type, this.tacticCtx, x, z, this.viewPX, this.viewPZ, route);
  }

  /** ★ parity 断言用：同上下文复算 mixed */
  scoreMixedAt(x: number, z: number): number | null {
    if (!this.tacticCtx) return null;
    return scoreFor('mixed', this.tacticCtx, x, z);
  }

  /** ★ 水域查询（允许站立；执行层在水中 → 上岸权重） */


  /** ★ 飞行支援驻位（D7 选点函数）：被支援队旁 ±45° 14m（不叠队、卡威胁向） */
  flyerSupportPoint(id: number, x: number, z: number): { x: number; z: number } {
    return flyerSupportSpot({ x, z }, this.planning.ship(), id);
  }

  /** 只有已经物化的活墙提供几何保护。规划掩体、待建件和战壕只影响地形偏好。 */
  coverSitesNear(x: number, z: number, r: number): readonly CoverSite[] {
    return this.holeTable.covers.filter(c => c.hp > 0 && (c.x-x)**2 + (c.z-z)**2 <= r*r);
  }

  shelters(c: CoverSite, threat: Pt, slot: Pt): boolean {
    const raster = RasterMap.current;
    if (!raster) return false;
    return shieldsTorso(c,
      { ...threat, y: raster.surfaceHeightAt(threat.x,threat.z) + 1.6 },
      { ...slot, y: raster.surfaceHeightAt(slot.x,slot.z) + 1.5 });
  }

  rangedGarrison(sid: number, x: number, z: number,
    opts: Pick<GarrisonQuery,'range'|'standoff'|'occupied'|'previous'|'airHeight'|'preferCover'>): GarrisonSite | null {
    const ctx = this.tacticCtx;
    if (!ctx || !ctx.facts.isReady) return null;
    const rec = this.swarm.squads.get(sid);
    const from = rec?.members.get(rec.leaderUid) ?? { x, z };
    const ship = this.planning.ship(), assault = this.battlePosture === 'assault';
    const reachable = (px: number,pz: number) => !!opts.airHeight ||
      (this.swarm.reachFrom(sid,px,pz) && this.canAdvanceFrom(px,pz) && !this.isWaterAt(px,pz));
    const secured: Pt[] = [], trenches: Pt[] = [];
    if (!opts.airHeight) {
      for (const c of this.coverSitesNear(ship.x,ship.z,assault ? opts.range + 5 : 190)) {
        secured.push(...coveredSlots(c, ctx.player, { shelter: (wall,ref,q) => this.shelters(wall,ref,q) }));
      }
    }
    const raster = RasterMap.current;
    if (raster && !opts.airHeight) {
      const ring = this.ring;
      for (const p of this.fortify.builtList()) {
        if (p.kind !== 'trench') continue;
        const d = Math.hypot(p.x-ship.x,p.z-ship.z);
        if (assault ? d > opts.range-1 : d < ring.minD || (ring.maxD >= 0 && d > ring.maxD)) continue;
        if (trenchSeat(raster,p,ctx.player)) trenches.push(p);
      }
    }
    return rangedGarrisonSpot(ctx,from,secOfPoint(from.x,from.z,ship.x,ship.z),
      { ...opts, secured, trenches, reachable, ring: assault ? undefined : this.ring });
  }

  /** ★ 水域查询（地形真相：地块角色 liquid；用户定 2026-09-25 三张表原则） */
  isWaterAt(x: number, z: number): boolean {
    return RasterMap.current?.tileDefAt(x, z).genRole === 'liquid';
  }

  /** ★ 挖坑链路计时（性能面板；noteMs = 挖坑帧同步部分） */
  readonly digPerf = { noteMs: 0 };

  /** ★★ 全地形破坏中央入口（ChunkManager.onTerrainDig；玩家子弹也走这）：
   *  1m 深度场窗扫 → HoleTable + 直读掩码（挖过即战壕）+ 采样缓存失效。
   *  ★ 2026-09-30 用户定（致命 bug 修复）：**挖坑/战壕绝不动可行表（PassTable）**——
   *   可行表只反映静态地形（自然坑/崖/水），动态破坏走 HoleMask/HoleTable + 移动层实探；
   *   此前挖坑触发 0.5s 拍整表重建（~71ms 单帧 + 战壕边缘被误判爬升墙 → 卡死风险）。
   *  ★ 2026-09-30：工事表重建改**异步分片**（covers.markDirty 立即起算；无 2Hz 单帧尖峰）。 */
  noteTerrainDig(x: number, z: number, r = 16): void {
    const t0 = performance.now();
    this.holeMask.refresh(x, z, r + 12);                        // ★ L2 工事源（1m 深度场；评分查询时直读 → 挖过即战壕）
    const raster = RasterMap.current;
    if (raster) samplerFor(raster).invalidateArea(x, z, r + 6); // ★ 统一采样缓存同步失效
    this.covers.markDirty();       // ★ 掩体/坑洞表：立即触发分片重建（不等 0.5s 拍 → 修改延迟最小）
    this.digPerf.noteMs = performance.now() - t0;
  }

  /** 地形编辑同帧批量数据通知：不改变读取语义，只去重深度采样与缓存失效。 */
  noteTerrainDigBatch(areas:readonly TerrainDigArea[]):void {
    if(!areas.length)return;
    const t0=performance.now();
    this.holeMask.refreshBatch(areas,12);
    const raster=RasterMap.current;
    if(raster)samplerFor(raster).invalidateAreas(areas,6);
    this.covers.markDirty();
    this.digPerf.noteMs=performance.now()-t0;
  }

  /** ★ 地形脏区（模式层挖改/建造都调这个）：noteTerrainDig 单入口别名 */
  markTerrainDirty(x: number, z: number, r = 12): void {
    this.noteTerrainDig(x, z, r);
    if (Number.isFinite(this.lastShipX)) this.fortify.markDirty(x, z, this.lastShipX, this.lastShipZ); else this.fortify.dirty.fill(true);   // ★ 表变化→标脏（查询前即时重算）
  }

  /**
   * ★★ 仅工事表标脏（2026-11-08）：**不做深度场窗扫**。
   *   ★ 为什么需要：造掩体只建**实体**（不挖地形），却走了 markTerrainDirty
   *     → noteTerrainDig → holeMask.refresh(x, z, r+12)：窗口 ≈48×48 = 2304 格，
   *     每格一次包络场求值（4 条射线）⇒ 造一座掩体就白扫 2304 格深度场。
   *   ★ 语义等价：深度场只记录「挖过的地形凹陷」；掩体是实体，不改地形高度场
   *     → 深度场与高度采样缓存都不需要失效。真正要标脏的是**工事表**
   *     （掩体影响工事评分/密度判定）。
   */
  markBuiltOnly(x: number, z: number): void {
    this.covers.markDirty();       // ★ 掩体/坑洞表：异步分片重建（不变地形）
    if (Number.isFinite(this.lastShipX)) this.fortify.markDirty(x, z, this.lastShipX, this.lastShipZ);
    else this.fortify.dirty.fill(true);
  }

  /** ★ 调试：态势一行摘要（覆盖层/测试读取） */
  postureInfo(): string {
    return `态势 ${this.battlePosture} p=${this.postureP.toFixed(2)}`
      + ` 日程=${this.postureSchedule.toFixed(2)} 挑衅=${this.postureProvocation.toFixed(2)}`;
  }

  /** 清理（退出模式） */
  clear(now = 0): void {
    this.planning.reset();
    this.covers.clear();
    this.postureFn.reset(now);
    this.battlePosture = 'fortify';
    this.aliveAtPosture = 0;
    this.rhythmT = 0;
    this.debugDayT01 = -1;
    this.hitSeen.clear();
    this.postureP = 0;
    this.postureSchedule = 0;
    this.postureProvocation = 0;
    this.tacticCtx = null;
    this.abortPlan();
    this.passTable.clear();
    this.approachSpawn=undefined;
    this.semantics.clear();
    this.shipHighland.clear();
    this.engineerPlateauKey = '';
    this.approach.clear();
    setSteerTable(null);
    this.fortify.clear();
  }
}
