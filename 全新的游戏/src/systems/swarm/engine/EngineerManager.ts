// 工兵只分配工程目标与施工。EngineBridge 统一发令，SquadCore 负责队长导航。
// 每队一区，每件独占一个实际格点。选址、验收、施工与结算使用同一份工单。
import { RoleManager, type RoleCtx } from './RoleManager';
import type { Pt } from '../CoverGeom';
import type { SquadManager } from './SquadManager';
import { ENGINEER_WORK_R, SWARM } from '../SwarmConfig';
import { secOfPoint, sectorMid } from '../Sectors';
import { BUILDER_SQUAD_MAX } from '../SquadTable';
import { FORTIFY_SECTORS } from '../FortifyPlanner';
import type { UnitTactics } from './UnitScoring';
import { KIND, SLOPE_DIR, type TerrainSemantics } from '../TerrainSemantics';

export const ENGINEER_POLICY = {
  WORK_R: ENGINEER_WORK_R,
  TRENCH_PER_COVER: 2,
  COVER_DENSITY_R: 12,
  COVER_DENSITY_MAX: 3,
  COVER_SECTOR_MAX: 5,
  /** 总攻前只使用前三个名额，另外两个留给推进后的射手。 */
  FRONT_RESERVE: 2,
  COVER_TIME_S: 0.8,
  TRENCH_TIME_S: 10,
  DIG_EVERY_S: 2,
  MAX_DIGS: 5,
  /** 连续无进展才换件，不按总路程计时。 */
  STUCK_S: 30,
  REPLENISH_SLOW_S: 10,
  REPLENISH_FAST_S: 2,
  SQUAD_QUOTA: 3,
  ZONE_IDLE_S: 15,
  STAGE_CLEARANCE: 18,
  // ---- ★ 工兵战术实施（D5；用户定 2026-09-30：消费地形语义 → 战术决策） ----
  /** 岗哨三件：斜件后退（米） */
  SENTRY_BACK: 3.5,
  /** 岗哨三件：斜件左右（米） */
  SENTRY_SIDE: 2.5,
  /** 岗哨判定：朝舰缘搜索半径（格；"高地面内向舰侧骤降边缘带 ≤2 格"） */
  SENTRY_EDGE_CELLS: 2,
  /** 战术扫描：半径（米）与步长（米）——岗哨=山顶 / 封口=缝道（4m=地形格，防漏小特征） */
  TACTIC_SCAN_R: 110,
  TACTIC_SCAN_STEP: 4,
  /** 战术扫描重算间隔（秒） */
  TACTIC_RESCAN_S: 3,
  /** 每拍每队最多试几个候选（可达门逐个测） */
  TACTIC_MAX_TRY: 8,
} as const;

/** ★ 工兵件数据（D5 战术实施产物）：位置 + 正面朝向点 */
export interface EngineerPiece {
  x: number;
  z: number;
  /** 正面朝向点（缺省 = 参照舰/玩家） */
  face?: { x: number; z: number };
  tactic: 'sentry' | 'choke' | 'cover' | 'trench';
}


export interface EngineerPost extends Pt { id: number; from: Pt; high: boolean }

/** 建造位置查询 / 施工落地端口（由接线层注入；工兵管理器只消费数据） */
export interface EngineerPort {
  /** 环形施工带 [rLo, rHi]（事态函数口径；含前推棘轮） */
  band(): { rLo: number; rHi: number };
  /** 环心（舰船） */
  ship(): { x: number; z: number };
  /** 该点要塞需求（null = 不可用/不可站） */
  needAt(x: number, z: number): number | null;
  /** 从该队队长位直达可达 */
  canReach(id: number, x: number, z: number): boolean;
  /** 已接到驻守任务的地面远程小队。 */
  posts?(): readonly EngineerPost[];
  projectSite?(x: number, z: number): Pt;
  suspended?(id: number): boolean;
  postCovered?(post: EngineerPost, threat: Pt): boolean;
  wardPieces?(slot: Pt, threat: Pt): EngineerPiece[];
  canWork?(from: Pt, site: Pt): boolean;
  canStage?(p: Pt): boolean;
  canCover?(p: EngineerPiece, threat: Pt, post?: EngineerPost): boolean;
  trenchPlan?(p: Pt, threat: Pt, limit: number): { layers: number; gain: number } | null;
  assault(): boolean;
  /** 第一波后停止新开独立战术工事，保留阵地支援和战壕。 */
  noNewBuild(): boolean;
  /** ★ 本队存活人数（补兵缺口用） */
  aliveOfSquad(id: number): number;
  /** 摊销刷新一个扇区（数据刷新；每拍 1 区 → 全区 ~4s 一轮） */
  refreshSector(cx: number, cz: number, rLo: number, rHi: number): void;
  /** 建造位置查询（危险点优先 → 扇区弧链可达点；`exclude` = 预约/已建/黑名单） */
  pickSpot(
    sec: number, rLo: number, rHi: number,
    canReach?: (x: number, z: number) => boolean,
    exclude?: (x: number, z: number) => boolean,
    /** ★ 施工者位置（朝前方：优先比工兵靠舰的点；用户定 2026-09-27） */
    from?: { x: number; z: number },
  ): { x: number; z: number; score: number } | null;
  canDig(x: number, z: number, layers?: number): boolean;
  /** 造掩体（真源端口；face = 正面朝向点；缺省 = 朝舰） */
  cover(x: number, z: number, variant: 'cover' | 'wall', face?: { x: number; z: number }): void;
  /** ★ 地形事实读取口（D5 工兵战术：山顶岗哨/缝道封口；未接 = 退回常规件） */
  facts?(): TerrainSemantics | null;
  /** 当前威胁方向。缺失时才以舰为参照。 */
  playerOf?(): { x: number; z: number } | null;
  /** ★ 附近已建工事数（密度门；单一建造账本，用户定 2026-09-29） */
  coversNear?(x: number, z: number, r: number): number;
  /** 各区存活墙与待物化墙。未接线时保留本局累计数。 */
  coverCountsBySector?(): readonly number[];
  /** 防御计划中的战壕线。 */
  trenchLine?(): { x: number; z: number }[][] | null;

  /** 挖战壕一遍（≈0.2m） */
  dig(x: number, z: number): void;
  /**
   * ★★ 批量挖战壕（一次 tick 的多遍挖掘合并为一批）。
   *   ★ 为什么需要批量：每遍挖掘都会触发【1m 深度场窗扫】（r+12 米窗口 ≈ 50×50 格，
   *     每格一次包络场求值）——一次 tick 连挖 5 遍 = 5 次窗扫（≈7800 格次），
   *     而窗扫是幂等的（挖完再扫一次 == 逐遍扫）⇒ 合并成 1 次，结果完全相同。
   *   ★ 语义：points = 本批要挖的点（按顺序）；实现方负责逐点挖 + 只做一次脏标记。
   *   缺省未实现 → 回退为逐点 dig（行为等价，只是慢）。
   */
  digBatch?(points: { x: number; z: number }[]): void;
  /** 地形脏标记（评分/采样局部重算） */
  markDirty(x: number, z: number, r: number): void;
  /**
   * ★★ 仅工事表标脏（2026-11-08）：**不做深度场窗扫**。
   *   ★ 为什么需要：造掩体只建**实体**（不挖地形），却走 markDirty →
   *     深度场窗扫（r+12 米窗口 ≈ 48×48 = 2304 格 × 包络场求值）⇒ 白扫。
   *   ★ 语义等价：深度场只记录挖过的地形凹陷；掩体是实体，不改地形高度场。
   *   缺省未实现 → 回退 markDirty（行为等价，只是慢）。
   */
  markBuiltOnly?(x: number, z: number): void;
  /** ★ 补兵：在 (x,z) 附近请求生成施工兵；true = 已受理 */
  requestSpawn(role: 'builder', x: number, z: number): boolean;
  availableSpawns?():number;
  /** ★ 事态进度 0~1（补队节拍驱动；可选：未接 = 0） */
  posture?(): number;
  /** ★ 主攻扇区（优先投工兵；可选：未接 = 全区） */
  mainSectors?(): readonly number[];
  /** ★ 预热门：8 区任务数据全扫描完成后才建/派（可选；未接 = 已就绪） */
  sectorsScanned?(): boolean;
}

/** 编制目标只由当下兵力和受压程度决定；不返还伤亡，不额外开放波次额度。 */
export function engineerSquadTarget(opening:boolean, final:boolean, alive:number, cap:number,
  combatAlive:number, pressured:number):number {
  if (final) return 0;
  if (opening) return 1;
  if (cap<=0 || alive<cap*.75 || combatAlive<6 || pressured>combatAlive*.35) return 0;
  return combatAlive>=15 && cap>=24 ? 3 : 2;
}

const P = ENGINEER_POLICY;
const keyOf = (x: number, z: number) => Math.floor(x) + ',' + Math.floor(z);
const distance = (a: Pt, b: Pt) => Math.hypot(a.x-b.x,a.z-b.z);
const sector = (p: Pt, ship: Pt) => secOfPoint(p.x,p.z,ship.x,ship.z);
type Kind = 'cover' | 'trench';
interface WorkOrder extends EngineerPiece {
  kind: Kind;
  layers?: number;
  zone: number;
  post?: EngineerPost;
  rest?: EngineerPiece[];
  best: number;
  progressAt: number;
}

export class EngineerManager extends RoleManager {
  private readonly spots = new Map<number, WorkOrder>();
  private readonly reserved = new Map<string, number>();
  private readonly work = new Map<number, number>();
  private readonly digs = new Map<number, number>();
  private readonly built = new Set<string>();
  private readonly lastKind = new Map<number, Kind>();
  private readonly sinceCover = new Map<number, number>();
  private readonly lastCover = new Map<number, EngineerPiece>();
  private readonly failed = new Map<number, { site: Pt; from: Pt }>();
  private readonly retries = new Map<number, number>();
  private readonly nextPieces = new Map<number, EngineerPiece[]>();
  private readonly counts = Array<number>(FORTIFY_SECTORS).fill(0);
  private lastAssault = false;
  private readonly staging = new Map<number, Pt & { best: number; progressAt: number }>();
  isStaging(id: number): boolean { return this.staging.has(id); }
  private lastNow = -1;
  /** ★ 补队节拍（分区 → 下次可投放时刻） */
  private readonly spawnAt = new Map<number, number>();
  /** ★ 分区分配（队 → 分区；一队一区、不重合） */
  private readonly zoneOf = new Map<number, number>();
  /** ★ 空转起始时刻（无件持续超时 → 换区；用户定 2026-09-26） */
  private readonly noSpotSince = new Map<number, number>();
  /** ★ 分区“有活”记忆（滞回 15s；防数据回刷/带漂移导致建队抖动） */
  private readonly zoneWorkUntil = new Map<number, number>();
  /** ★ 投放在途宽限期（分区 → 时刻）：**投放后短期不重复投**（防同区连拍堆队） */
  private readonly zoneSpawnGrace = new Map<number, number>();
  private readonly zoneTaken = new Set<number>();

  readonly fortDbg = {
    spots: 0, working: 0, idle: 0, built: 0, maxWork: 0, spawned: 0, sentry: 0, choke: 0, last: '',
    covers: 0, trenches: 0, trenchDigs: 0, trenchPick: 0, abandon: 0, trenchNoDig: 0,
    digCalls: 0, digPoints: 0, squads: 0, stuck: 0, minDist: -1, nearN: 0, sectorCovers: '', coverCap: 0,
    supported: 0, changedPost: 0, interrupted: 0, staging: 0, requests: 0, deferredCap: 0,
  };
  /** ★ 按队完工计数（探针：验证“每队真的开工”） */
  readonly builtBy = new Map<number, number>();

  constructor(
    mgr: SquadManager,
    /** 端口取用（接线层注入；未接线/自检 → null：保持站位） */
    private readonly portOf: () => EngineerPort | null = () => null,
  ) {
    super('engineer', mgr);
  }

  /** 山顶迎舰边缘的岗哨和两翼，逐件复核，落地才记为已建。 */
  private sentryPieces(facts: TerrainSemantics, x: number, z: number, ship: { x: number; z: number }): EngineerPiece[] | null {
    const c = facts.cellAt(x, z);
    if (!c || c.kind !== KIND.Peak) return null;
    // 朝舰缘：±2 格内有迎舰坡面（向舰侧骤降）
    let edge = false;
    for (let dz = -ENGINEER_POLICY.SENTRY_EDGE_CELLS; dz <= ENGINEER_POLICY.SENTRY_EDGE_CELLS && !edge; dz++) {
      for (let dx = -ENGINEER_POLICY.SENTRY_EDGE_CELLS; dx <= ENGINEER_POLICY.SENTRY_EDGE_CELLS && !edge; dx++) {
        const e = facts.cellAt(x + dx * 4, z + dz * 4);
        if (e && e.slope >= 0.25 && e.slopeDir === SLOPE_DIR.Front) edge = true;
      }
    }
    if (!edge) return null;
    const ux0 = ship.x - x, uz0 = ship.z - z;
    const L = Math.hypot(ux0, uz0) || 1;
    const ux = ux0 / L, uz = uz0 / L;          // 朝舰单位
    const rx = -uz, rz = ux;                    // 右手向
    const B = ENGINEER_POLICY.SENTRY_BACK, W = ENGINEER_POLICY.SENTRY_SIDE, H = 10;
    const rot = (vx: number, vz: number, a: number): { x: number; z: number } =>
      ({ x: vx * Math.cos(a) - vz * Math.sin(a), z: vx * Math.sin(a) + vz * Math.cos(a) });
    const lf = rot(ux, uz, Math.PI / 4), rf = rot(ux, uz, -Math.PI / 4);
    const lx = x - ux * B - rx * W, lz = z - uz * B - rz * W;
    const gx = x - ux * B + rx * W, gz = z - uz * B + rz * W;
    const standable = (px: number, pz: number): boolean => facts.isPassableAt(px, pz);
    const out: EngineerPiece[] = [{ x, z, face: { x: x + ux * H, z: z + uz * H }, tactic: 'sentry' }];
    if (standable(lx, lz)) out.push({ x: lx, z: lz, face: { x: lx + lf.x * H, z: lz + lf.z * H }, tactic: 'sentry' });
    if (standable(gx, gz)) out.push({ x: gx, z: gz, face: { x: gx + rf.x * H, z: gz + rf.z * H }, tactic: 'sentry' });
    return out;
  }

  /** ② 缝道封口件：缝道 ∧ W≤2 → 单件，正面=缝道轴向朝舰侧（横跨车道堵路） */
  private chokePiece(facts: TerrainSemantics, x: number, z: number, ship: { x: number; z: number }): EngineerPiece | null {
    const c = facts.cellAt(x, z);
    if (!c || c.kind !== KIND.Gap || c.narrowW < 1 || c.narrowW > 2) return null;
    const DIRS: readonly (readonly [number, number])[] = [[1, 0], [0, 1], [1, 1], [1, -1]];
    const d = c.narrowDir;
    if (d < 0 || d > 3) return null;
    const ax = d === 0 ? 1 : d === 1 ? 0 : d === 2 ? 3 : 2;   // 法线 → 轴向（垂直向）
    let vx = DIRS[ax][0], vz = DIRS[ax][1];
    if (vx * (ship.x - x) + vz * (ship.z - z) < 0) { vx = -vx; vz = -vz; }   // 朝舰侧
    return { x, z, face: { x: x + vx * 10, z: z + vz * 10 }, tactic: 'choke' };
  }
  /** 战术候选扫描（缓存；每 TACTIC_RESCAN_S 秒重扫一次）：岗哨=山顶 / 封口=缝道 */
  private tacticScanAt = -1;
  private tacticCache: { sentry: { x: number; z: number }[]; choke: { x: number; z: number }[] } = { sentry: [], choke: [] };
  /** ★ 调优（2026-09-30）：一个山顶只造**一组**岗哨（8m 格记账）——否则 sentry 候选永不枯竭、choke 被饿死 */
  private readonly sentrySiteDone = new Map<string,Pt>();
  private readonly siteKey = (x: number, z: number): string => `${Math.round(x / 8)},${Math.round(z / 8)}`;
  private sentryBuiltNear(x: number, z: number): boolean {
    const kx = Math.round(x / 8), kz = Math.round(z / 8);
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) if (this.sentrySiteDone.has(`${kx + a},${kz + b}`)) return true;
    }
    return false;
  }
  private refreshTactics(port: EngineerPort, ship: { x: number; z: number }, now: number): void {
    if (now - this.tacticScanAt < ENGINEER_POLICY.TACTIC_RESCAN_S) return;
    this.tacticScanAt = now;
    for (const [key,site] of this.sentrySiteDone) {
      if (port.coversNear?.(site.x,site.z,2) === 0) this.sentrySiteDone.delete(key);
    }
    const facts = port.facts?.() ?? null;
    if (!facts) { this.tacticCache = { sentry: [], choke: [] }; return; }
    const sentry: { x: number; z: number }[] = [];
    const choke: { x: number; z: number }[] = [];
    const R = ENGINEER_POLICY.TACTIC_SCAN_R, ST = ENGINEER_POLICY.TACTIC_SCAN_STEP;
    for (let dz = -R; dz <= R; dz += ST) {
      for (let dx = -R; dx <= R; dx += ST) {
        const x = ship.x + dx, z = ship.z + dz;
        const c = facts.cellAt(x, z);
        if (!c) continue;
        if (c.kind === KIND.Peak) {
          if (!this.sentryBuiltNear(x, z) && this.sentryPieces(facts, x, z, ship)) sentry.push({ x, z });
        } else if (c.kind === KIND.Gap && c.narrowW >= 1 && c.narrowW <= 2) choke.push({ x, z });
      }
    }
    this.tacticCache = { sentry, choke };
  }

  private setZone(id: number, sec: number): void {
    const old = this.zoneOf.get(id);
    if (old !== undefined) this.zoneTaken.delete(old);
    this.zoneOf.delete(id);
    if (sec >= 0) {
      this.zoneOf.set(id,sec);
      this.zoneTaken.add(sec);
      this.zoneSpawnGrace.delete(sec);
    }
    this.noSpotSince.delete(id);
    if (old !== sec) this.nextPieces.delete(id);
  }

  private room(port: EngineerPort, sec: number, id: number): boolean {
    let n = this.counts[sec];
    for (const [other, job] of this.spots) {
      if (other !== id && job.zone === sec && job.kind === 'cover') n++;
    }
    return n < P.COVER_SECTOR_MAX - (port.assault() ? 0 : P.FRONT_RESERVE);
  }

  /** 现场、邻队预约和待物化工事共享密度与占地限制。 */
  private clearSite(port: EngineerPort, id: number, p: Pt, kind: Kind): boolean {
    const key = keyOf(p.x,p.z), owner = this.reserved.get(key);
    if (owner !== undefined && owner !== id) return false;
    const failed = this.failed.get(id);
    if (failed && distance(p,failed.site) < 4) return false;
    if (kind === 'trench' && this.built.has(key)) return false;
    const near = (r: number) => port.coversNear?.(p.x,p.z,r) ?? 0;
    if (near(kind === 'trench' ? 7 : 4)) return false;
    let density = kind === 'cover' ? near(P.COVER_DENSITY_R) : 0;
    for (const [other, q] of this.spots) {
      if (other === id) continue;
      const d = distance(p,q);
      if (kind === 'trench' && q.kind === 'trench') {
        if (Math.abs(p.x-q.x)<7 && Math.abs(p.z-q.z)<7) return false;
      } else if (kind === 'trench' || q.kind === 'trench') {
        if (d <= 7) return false;
      } else {
        if (d <= 4) return false;
        if (d <= P.COVER_DENSITY_R) density++;
      }
    }
    return density < P.COVER_DENSITY_MAX;
  }

  private goodWall(port: EngineerPort, id: number, p: EngineerPiece, threat: Pt, post?: EngineerPost): boolean {
    if (!p.face || Math.min(distance(p,port.ship()),distance(p,threat)) > SWARM.COVER_LAZY_RADIUS) return false;
    return this.clearSite(port,id,p,'cover') && port.canReach(id,p.x,p.z) &&
      (port.canCover?.(p,threat,post) ?? true);
  }

  /** 支援按已下达的阵地配对。先确认实际墙心所在分区可接管，再换区，不抢其它队的工单。 */
  private pickWard(port: EngineerPort, id: number, from: Pt, posts: readonly EngineerPost[], threat: Pt): WorkOrder | null {
    if (!port.wardPieces) return null;
    const ship = port.ship(), own = this.zoneOf.get(id);
    const score = (p: EngineerPost) => distance(from,p) + distance(p,p.from)*0.5 -
      (p.high ? 8 : 0) - (sector(p,ship) === own ? 8 : 0);
    const taken = new Set([...this.spots.values()].map(q => q.post?.id));
    const nearby = posts.filter(p => !taken.has(p.id) && distance(p,p.from) <= 20 && distance(p,from) <= 80)
      .sort((a,b) => score(a)-score(b));
    let tried = 0;
    for (const post of nearby) {
      if (port.postCovered?.(post,threat)) continue;
      if (++tried > P.TACTIC_MAX_TRY) break;
      this.fortDbg.requests++;
      let capped = false;
      for (const wall of port.wardPieces(post,threat)) {
        const sec = sector(wall,ship);
        const owner = sec === own ? undefined : [...this.zoneOf].find(([,zone]) => zone === sec)?.[0];
        if (owner !== undefined && this.spots.has(owner)) continue;
        if (!this.room(port,sec,id)) { capped = true; continue; }
        if (!this.goodWall(port,id,wall,threat,post)) continue;
        if (owner !== undefined) this.setZone(owner,-1);
        this.setZone(id,sec);
        return this.order(wall,sec,from,post);
      }
      if (capped) { this.fortDbg.coverCap++; this.fortDbg.deferredCap++; }
    }
    return null;
  }

  private order(piece: EngineerPiece, zone: number, from: Pt, post?: EngineerPost, rest?: EngineerPiece[]): WorkOrder {
    return { ...piece, kind: piece.tactic === 'trench' ? 'trench' : 'cover', zone,
      post, rest, best: distance(piece,from), progressAt: this.lastNow };
  }

  private pickTactic(port: EngineerPort, id: number, from: Pt, zone: number, threat: Pt): WorkOrder | null {
    const ship = port.ship(), facts = port.facts?.();
    if (!facts) return null;
    this.refreshTactics(port,ship,this.lastNow);
    const sites = [...this.tacticCache.sentry,...this.tacticCache.choke]
      .filter(q => sector(q,ship) === zone && distance(q,from) <= 45)
      .sort((a,b) => distance(from,a) - distance(from,b));
    for (const site of sites.slice(0,P.TACTIC_MAX_TRY)) {
      const choke = this.chokePiece(facts,site.x,site.z,ship);
      const plan = choke ? [choke] : this.sentryPieces(facts,site.x,site.z,ship);
      if (!plan || (!choke && this.sentryBuiltNear(site.x,site.z))) continue;
      if (!this.goodWall(port,id,plan[0],threat)) continue;
      return this.order(plan[0],zone,from,undefined,plan.slice(1));
    }
    return null;
  }

  /** 壕段沿掩体背侧展开，或接入防御计划。候选先粗排，至多对八个点做地形与可达验收。 */
  private pickTrench(port: EngineerPort, id: number, from: Pt, zone: number, threat: Pt,
    posts: readonly EngineerPost[], anchor?: Pt): WorkOrder | null {
    const ship = port.ship(), choices: { p: Pt; score: number; planned: boolean }[] = [];
    const add = (q: Pt, priority: number) => {
      const site = port.projectSite?.(q.x,q.z) ?? q;
      const p = { x: Math.floor(site.x)+0.5, z: Math.floor(site.z)+0.5 };
      if (sector(p,ship) !== zone || this.built.has(keyOf(p.x,p.z)) || distance(p,ship) < 10) return;
      const walk = distance(p,from);
      if (walk > 55 || posts.some(a => distance(a,p) < 6)) return;
      if (port.assault() && distance(p,ship)>90 && distance(p,threat)>90) return;
      choices.push({ p, score: priority - walk*0.35, planned: priority >= 12 && distance(site,q) < 4 });
    };
    const wing = (base: Pt, ref: Pt, back: number, side: number, priority: number) => {
      const d = distance(base,ref) || 1, ux = (base.x-ref.x)/d, uz = (base.z-ref.z)/d;
      for (const sign of [-1,1]) add({ x:base.x+back*ux+sign*side*uz, z:base.z+back*uz-sign*side*ux },priority);
    };
    const c = this.lastCover.get(id);
    if (c && (port.coversNear?.(c.x,c.z,1) ?? 1)>0) wing(c,c.face ?? threat,7,5.5,22);
    for (const post of posts) {
      if (distance(post,from) <= 40) wing(post,threat,8,6,18);
    }
    for (const line of port.trenchLine?.() ?? []) for (const q of line) add(q,12);
    if (anchor) add(anchor,6);
    // 近处战壕延伸当前掩护路线，保持横向间隔，禁止沿威胁方向反复挖穿掩体。
    wing(from,threat,0,8,4);
    wing(from,threat,-8,6,4);
    let best: WorkOrder | undefined, value = -Infinity;
    const seen = new Set<string>();
    for (const {p,score,planned} of choices.sort((a,b) => b.score-a.score)) {
      const k = keyOf(p.x,p.z);
      if (seen.has(k)) continue;
      seen.add(k);
      if (seen.size > P.TACTIC_MAX_TRY) break;
      if (!this.clearSite(port,id,p,'trench') || !port.canReach(id,p.x,p.z)) continue;
      const need = port.needAt(p.x,p.z);
      if (need === null) continue;
      if (!port.canDig(p.x,p.z)) { this.fortDbg.trenchNoDig++; continue; }
      const plan = port.trenchPlan ? port.trenchPlan(p,threat,P.MAX_DIGS) : { layers:P.MAX_DIGS, gain:1 };
      if (!plan) continue;
      const { gain, layers } = plan;
      // 无防线、无墙、无射手受益的散点，只有预计能遮挡躯干时才动土。
      if (!planned && gain < 3) continue;
      const merit = score + gain*12 + Math.min(4,need);
      if (merit > value) {
        best = this.order({ ...p,tactic:'trench' },zone,from);
        best.layers = layers;
        value = merit;
      }
    }
    if (!best) return null;
    this.fortDbg.trenchPick++;
    return best;
  }

  private pickFieldWall(port:EngineerPort,id:number,from:Pt,zone:number,threat:Pt,anchor?:Pt):WorkOrder|null {
    if(!port.canCover)return null;
    const ship=port.ship();
    const choices: {p:Pt;score:number}[]=[];
    const add=(p:Pt)=>{
      if(sector(p,ship)!==zone || distance(p,from)>45 || distance(p,ship)<10) return;
      const need=port.needAt(p.x,p.z);
      if(need===null) return;
      choices.push({p,score:need-distance(p,from)*.15});
    };
    if(anchor)add(anchor);
    for(const r of [4,8,12,20])for(let i=0;i<8;i++){
      const a=i*Math.PI/4;const q=port.projectSite?.(from.x+Math.cos(a)*r,from.z+Math.sin(a)*r)
        ?? {x:from.x+Math.cos(a)*r,z:from.z+Math.sin(a)*r};
      add(q);
    }
    for(const {p} of choices.sort((a,b)=>b.score-a.score).slice(0,12)){
      const wall:EngineerPiece={...p,face:threat,tactic:'cover'};
      if(this.goodWall(port,id,wall,threat))return this.order(wall,zone,from);
    }
    return null;
  }

  private choose(port: EngineerPort, id: number, from: Pt, posts: readonly EngineerPost[], threat: Pt,
    anchors: Map<number, Pt>, independent = false): WorkOrder | null {
    const ward = this.pickWard(port,id,from,posts,threat);
    if (ward) return ward;
    const zone = this.zoneOf.get(id);
    if (zone === undefined) return null;
    const ship = port.ship();
    const wings = this.nextPieces.get(id);
    this.nextPieces.delete(id);
    if (this.room(port,zone,id)) {
      if (wings) {
        for (const [i,p] of wings.entries()) {
          if (sector(p,ship) === zone && this.goodWall(port,id,p,threat)) {
            return this.order(p,zone,from,undefined,wings.slice(i+1));
          }
        }
      }
      if ((!port.noNewBuild() || independent) && (this.sinceCover.get(id) ?? P.TRENCH_PER_COVER) >= P.TRENCH_PER_COVER) {
        const tactic = this.pickTactic(port,id,from,zone,threat);
        if (tactic) return tactic;
        if(independent){
          const wall=this.pickFieldWall(port,id,from,zone,threat,anchors.get(zone));
          if(wall)return wall;
        }
      }
    }
    const trench=this.pickTrench(port,id,from,zone,threat,posts,anchors.get(zone));
    if(trench)return trench;
    // 周围没有可行壕位时，不因软配比永久停工。
    return independent&&this.room(port,zone,id)?this.pickFieldWall(port,id,from,zone,threat,anchors.get(zone)):null;
  }

  /** 待命不值得横穿玩家身边。已在危险区时允许沿远离玩家的方向离开。 */
  private safeStage(from: Pt, to: Pt, threat: Pt): boolean {
    const dx=to.x-from.x, dz=to.z-from.z;
    const t=Math.max(0,Math.min(1,((threat.x-from.x)*dx+(threat.z-from.z)*dz)/(dx*dx+dz*dz || 1)));
    const nearest=Math.hypot(from.x+dx*t-threat.x,from.z+dz*t-threat.z);
    return nearest+0.01 >= Math.min(P.STAGE_CLEARANCE,distance(from,threat));
  }

  /** 暂时无件可做时向前沿后方集结。集结不占工位，也不产生施工计时。 */
  private stage(port: EngineerPort, id: number, from: Pt, posts: readonly EngineerPost[], threat: Pt): void {
    const ship = port.ship();
    const old = this.staging.get(id);
    if (old && distance(old,from)>6 && this.safeStage(from,old,threat) && port.canReach(id,old.x,old.z)) {
      const d = distance(old,from);
      if (d < old.best-1) { old.best = d; old.progressAt = this.lastNow; }
      if (this.lastNow-old.progressAt <= P.STUCK_S) {
        this.targets.set(id,old);
        return;
      }
      this.failed.set(id,{ site:old, from });
      this.fortDbg.stuck++;
    }
    this.staging.delete(id);
    const propose = (q: Pt): boolean => {
      const p = port.projectSite?.(q.x,q.z) ?? q;
      if (distance(p,from)<9 || !this.safeStage(from,p,threat) || port.canStage?.(p) === false || !port.canReach(id,p.x,p.z)) return false;
      for (const [other,site] of this.staging) if (other !== id && distance(site,p)<8) return false;
      const failed = this.failed.get(id);
      if (failed && distance(p,failed.site)<4) return false;
      this.staging.set(id,{ x:p.x, z:p.z, best:distance(p,from), progressAt:this.lastNow });
      this.targets.set(id,p);
      return true;
    };
    // 集结在射手后侧，分开两翼；射手已在身旁时留在当地待命。
    const near = posts.slice().sort((a,b) => distance(from,a)-distance(from,b));
    if (near.length && distance(near[0],from)<22) return;
    for (const a of near.slice(0,3)) {
      const d = distance(a,threat) || 1, ux = (a.x-threat.x)/d, uz = (a.z-threat.z)/d;
      for (const side of [0,10,-10]) {
        if (propose({ x:a.x+ux*12+uz*side, z:a.z+uz*12-ux*side })) return;
      }
    }
    const d = distance(ship,from) || 1;
    const r = port.assault() ? 58 : port.band().rLo+15;
    if (d < r+12) return;
    const a = Math.atan2(from.z-ship.z,from.x-ship.x);
    for (const angle of [a,a+0.15,a-0.15]) {
      if (propose({ x:ship.x+r*Math.cos(angle),z:ship.z+r*Math.sin(angle) })) return;
    }
  }

  private releaseFor(id: number): void {
    const spot = this.spots.get(id);
    if (spot) {
      const key = keyOf(spot.x,spot.z);
      if (this.reserved.get(key) === id) this.reserved.delete(key);
    }
    this.spots.delete(id);
    this.targets.delete(id);
    this.work.delete(id);
    this.digs.delete(id);
  }

  private buildAt(port: EngineerPort, id: number, s: Pt, spot: WorkOrder, dt: number): 'working' | 'done' {
    const kind = spot.kind;
    if (distance(s,spot) > P.WORK_R) return 'working';
    const t = (this.work.get(id) ?? 0) + dt;
    this.work.set(id,t);
    this.fortDbg.maxWork = Math.max(this.fortDbg.maxWork,t);
    if (kind === 'cover') {
      if (t < P.COVER_TIME_S) return 'working';
      port.cover(spot.x,spot.z,'cover',spot.face);
      if (port.markBuiltOnly) port.markBuiltOnly(spot.x,spot.z);
      else port.markDirty(spot.x,spot.z,12);
      this.counts[spot.zone]++;
      this.lastCover.set(id,{ x:spot.x, z:spot.z, face:spot.face, tactic:spot.tactic });
      this.sinceCover.set(id,0);
      this.fortDbg.covers++;
      if (spot.post) this.fortDbg.supported++;
      if (spot.tactic === 'sentry') {
        this.sentrySiteDone.set(this.siteKey(spot.x,spot.z),{ x:spot.x,z:spot.z });
        this.fortDbg.sentry++;
      }
      if (spot.tactic === 'choke') this.fortDbg.choke++;
      if (spot.rest?.length) this.nextPieces.set(id,spot.rest);
    } else {
      const digs = this.digs.get(id) ?? 0;
      const limit = spot.layers ?? P.MAX_DIGS;
      const want = Math.min(limit,Math.floor((t+1e-6)/P.DIG_EVERY_S));
      if (want > digs) {
        // 固定同一块 7×7m 壕段分层下挖，每拍最多一层，避免绕过坑底检查。
        if (port.canDig(spot.x,spot.z,digs)) {
          const point = { x:spot.x,z:spot.z };
          if (port.digBatch) port.digBatch([point]);
          else port.dig(point.x,point.z);
          this.fortDbg.digCalls++;
          this.fortDbg.digPoints++;
          this.fortDbg.trenchDigs++;
          this.digs.set(id,digs+1);
        } else if (!digs) return 'working';
        else this.fortDbg.trenchNoDig++;
      }
      if (t+1e-6 < P.TRENCH_TIME_S && want < limit && (this.digs.get(id) ?? 0) >= want) return 'working';
      this.fortDbg.trenches++;
      this.sinceCover.set(id,(this.sinceCover.get(id) ?? 0)+1);
    }
    this.lastKind.set(id,kind);
    this.built.add(keyOf(spot.x,spot.z));
    this.builtBy.set(id,(this.builtBy.get(id) ?? 0)+1);
    this.failed.delete(id);
    this.fortDbg.last = this.dbg.last = '#' + id + ' 分区' + spot.zone +
      (spot.post ? ' 掩护#' + spot.post.id : ' ' + spot.tactic) + ' @' + keyOf(spot.x,spot.z);
    return 'done';
  }

  private stillValid(port: EngineerPort, id: number, q: WorkOrder, from: Pt,
    posts: readonly EngineerPost[], threat: Pt): boolean {
    const d = distance(q,from);
    if ((d <= P.WORK_R && port.canWork?.(from,q) !== false) || d < q.best-1) {
      q.progressAt = this.lastNow;
      q.best = d;
    }
    if (this.lastNow-q.progressAt > P.STUCK_S) {
      this.failed.set(id,{ site:q, from });
      this.fortDbg.stuck++;
      return false;
    }
    if (q.zone !== this.zoneOf.get(id) || sector(q,port.ship()) !== q.zone) return false;
    if (q.post) {
      const next = posts.find(p => p.id === q.post!.id);
      if (!next || distance(next,q.post) > 0.6 || distance(next,next.from) > 26 || port.postCovered?.(next,threat)) {
        this.fortDbg.changedPost++;
        return false;
      }
    }
    if (q.kind === 'cover') {
      if (!this.room(port,q.zone,id)) { this.fortDbg.coverCap++; return false; }
      if (d > P.WORK_R) return port.canReach(id,q.x,q.z);
      return this.goodWall(port,id,q,threat,q.post);
    }
    // 壕段开挖后不因自身降低了评分而弃件。若有人在施工区立墙，下一层前停止。
    if (!this.clearSite(port,id,q,'trench') || !port.canReach(id,q.x,q.z)) return false;
    if (this.digs.get(id)) return true;
    if (d > P.WORK_R) return true;
    if (!port.canDig(q.x,q.z)) return false;
    if (port.trenchPlan && (this.work.get(id) ?? 0) === 0) {
      const plan = port.trenchPlan(q,threat,P.MAX_DIGS);
      if (!plan) return false;
      q.layers = plan.layers;
    }
    return true;
  }

  assign(ctx: RoleCtx, target: number = P.SQUAD_QUOTA): number {
    const source = this.portOf();
    this.targets.clear();
    if (!source) { this.dbg.assigned = 0; return 0; }
    const port = { ...source };
    // 战况允许就继续开独立工事，危险时仍保留旧的支援工单。
    const independent = target > 0 && !port.assault();
    const { now } = ctx, ship = port.ship(), threat = port.playerOf?.() ?? ship;
    const dt = this.lastNow >= 0 ? Math.max(0,Math.min(1,now-this.lastNow)) : 0;
    this.lastNow = now;
    const counts = port.coverCountsBySector?.();
    if (counts) for (let sec=0; sec<FORTIFY_SECTORS; sec++) this.counts[sec] = counts[sec] ?? 0;
    const ids = [...this.squads].filter(id => port.aliveOfSquad(id) > 0);
    const alive = new Set(ids);
    const assault = port.assault();
    const posts = port.posts?.() ?? [];
    // 现场墙快照在本拍内不变。同一射手只算一次已有掩体，落成的墙另由密度账本立即占位。
    const covered = new Map<number,boolean>();
    const coveredAt = port.postCovered;
    if (coveredAt) {
      port.postCovered = (post,ref) => {
        if (!covered.has(post.id)) covered.set(post.id,coveredAt(post,ref));
        return covered.get(post.id)!;
      };
    }
    if (assault !== this.lastAssault) this.staging.clear();
    for (const id of new Set([...this.zoneOf.keys(),...this.spots.keys(),...this.retries.keys()])) {
      if (alive.has(id)) continue;
      if (this.spots.has(id)) this.fortDbg.interrupted++;
      this.releaseFor(id);
      this.setZone(id,-1);
      this.lastCover.delete(id); this.sinceCover.delete(id); this.lastKind.delete(id);
      this.retries.delete(id); this.staging.delete(id); this.failed.delete(id); this.nextPieces.delete(id);
    }
    const band = port.band();
    port.refreshSector(ship.x,ship.z,band.rLo,band.rHi);
    const ready = port.sectorsScanned?.() ?? true;
    const anchors = new Map<number,Pt>();
    const workZones: number[] = [];
    for (let sec=0; sec<FORTIFY_SECTORS; sec++) {
      // 只读已轮询的区首。取具体工单时才逐个做可达、站位、地基和收益复核。
      const point = port.pickSpot(sec,band.rLo,band.rHi);
      if (point) {
        anchors.set(sec,point);
        this.zoneWorkUntil.set(sec,now+P.ZONE_IDLE_S);
      }
      if (ready && (this.zoneWorkUntil.get(sec) ?? 0) > now) workZones.push(sec);
    }
    let working = 0;
    this.fortDbg.minDist = -1;
    this.fortDbg.nearN = 0;
    for (const id of ids) {
      const from = ctx.pos.squad(id);
      if (!from) { this.releaseFor(id); this.staging.delete(id); continue; }
      const failed = this.failed.get(id);
      if (failed && distance(from,failed.from) >= 4) this.failed.delete(id);
      let q = this.spots.get(id);
      if (port.suspended?.(id)) {
        this.staging.delete(id);
        if (q) {
          this.fortDbg.interrupted++;
          this.releaseFor(id);
        }
        continue;
      }
      if (q && !this.stillValid(port,id,q,from,posts,threat)) {
        this.fortDbg.abandon++;
        this.releaseFor(id);
        q = undefined;
      }
      if (!q) {
        if (assault === this.lastAssault && (this.retries.get(id) ?? 0) > now) {
          const destination = this.staging.get(id);
          if (destination && this.safeStage(from,destination,threat)) this.targets.set(id,destination);
          continue;
        }
        const old = this.zoneOf.get(id);
        const rotate = now - (this.noSpotSince.get(id) ?? now) >= P.ZONE_IDLE_S;
        if (old === undefined || rotate) {
          const angle = Math.atan2(from.z-ship.z,from.x-ship.x);
          const rank = (sec: number) => Math.cos(sectorMid(sec)-angle) + (this.zoneSpawnGrace.has(sec) ? 0.15 : 0);
          const free = workZones.filter(s => !this.zoneTaken.has(s)).sort((a,b) => rank(b)-rank(a));
          if (free.length) this.setZone(id,free[0]);
          else if (independent && !this.zoneTaken.has(sector(from,ship))) this.setZone(id,sector(from,ship));
        }
        const job = this.choose(port,id,from,posts,threat,anchors,independent);
        if (!job) {
          if (!this.noSpotSince.has(id)) this.noSpotSince.set(id,now);
          this.stage(port,id,from,posts,threat);
          this.retries.set(id,now+1.5);
          continue;
        }
        q = job;
        this.staging.delete(id);
        this.noSpotSince.delete(id); this.retries.delete(id);
        this.spots.set(id,q);
        this.reserved.set(keyOf(q.x,q.z),id);
      }
      const d = distance(from,q);
      if (this.fortDbg.minDist < 0 || d < this.fortDbg.minDist) this.fortDbg.minDist = d;
      if (d <= P.WORK_R && port.canWork?.(from,q) !== false) {
        this.fortDbg.nearN++;
        if (this.buildAt(port,id,from,q,dt) === 'done') {
          this.releaseFor(id);
          continue;
        }
        working++;
      }
      this.targets.set(id,{ x:q.x, z:q.z });
    }
    this.lastAssault = assault;
    this.replenish(port,now,ids,workZones,anchors,ctx,target);
    this.dbg.assigned = this.targets.size;
    Object.assign(this.fortDbg, { squads:ids.length, spots:this.spots.size, working,
      staging:this.staging.size, idle:ids.length-this.targets.size, built:this.built.size, sectorCovers:this.counts.join(',') });
    return this.targets.size;
  }

  private replenish(port: EngineerPort, now: number, ids: number[], zones: number[],
    anchors: Map<number,Pt>, ctx: RoleCtx, quota: number): void {
    if (quota<=0 || (port.availableSpawns?.()??1)<=0) return;
    const ship=port.ship(), band=port.band();
    const p = Math.max(0,Math.min(1,port.posture?.() ?? 0));
    const every = P.REPLENISH_SLOW_S + (P.REPLENISH_FAST_S-P.REPLENISH_SLOW_S)*p;
    const main = port.mainSectors?.() ?? [];
    for (const [sec,until] of this.zoneSpawnGrace) {
      if (until<=now || this.zoneTaken.has(sec)) this.zoneSpawnGrace.delete(sec);
    }
    // 优先补充残缺的工程队；分配仍通过原有同兵种就近并队与出生校验。
    for(const id of ids){
      const from=ctx.pos.squad(id), count=port.aliveOfSquad(id);
      if(!from || count>=BUILDER_SQUAD_MAX || count<=0)continue;
      const sec=sector(from,ship);
      if((this.spawnAt.get(sec)??0)>now)continue;
      this.spawnAt.set(sec,now+every);
      let n=0;
      for(let k=count;k<BUILDER_SQUAD_MAX;k++){
        if(!port.requestSpawn('builder',from.x+(k-1)*1.5,from.z))break;
        n++;this.fortDbg.spawned++;
      }
      if(n)return;
    }
    if(ids.length>=quota)return;
    // 不等待八区全部扫描才投首队；已扫描的优先，其余以施工环合法站位兜底。
    const sectors=[...new Set([...zones,...anchors.keys(),...Array.from({length:FORTIFY_SECTORS},(_,i)=>i)])];
    sectors.sort((a,b)=>Number(anchors.has(b))-Number(anchors.has(a))+
      .5*(Number(main.includes(b))-Number(main.includes(a))));
    for(const sec of sectors){
      if(this.zoneTaken.has(sec)||this.zoneSpawnGrace.has(sec)||(this.spawnAt.get(sec)??0)>now)continue;
      // 避免补到已有残队旁边，导致多个编制被合并成同一队。
      if(ids.some(id=>{const q=ctx.pos.squad(id);return q&&sector(q,ship)===sec;}))continue;
      const r=Math.max(35,Math.min(100,(band.rLo+band.rHi)*.5));
      const a=sectorMid(sec), fallback={x:ship.x+Math.cos(a)*r,z:ship.z+Math.sin(a)*r};
      const anchor=anchors.get(sec)??fallback;
      this.spawnAt.set(sec,now+every);
      let n=0;
      for(let k=0;k<BUILDER_SQUAD_MAX;k++){
        if(!port.requestSpawn('builder',anchor.x+(k-1)*1.5,anchor.z))break;
        n++;
      }
      if(n){
        this.fortDbg.spawned+=n;
        this.zoneSpawnGrace.set(sec,now+25);
        // 一拍最多增建一队，后续跟随真实编制及局势补员。
        return;
      }
      if((port.availableSpawns?.()??1)<=0)return;
    }
  }

  override clear(): void {
    super.clear();
    for (const cache of [this.spots,this.reserved,this.work,this.digs,this.built,this.lastKind,this.sinceCover,
      this.lastCover,this.builtBy,this.failed,this.staging,this.retries,this.nextPieces,this.spawnAt,this.zoneOf,
      this.noSpotSince,this.zoneWorkUntil,this.zoneSpawnGrace,this.zoneTaken,this.sentrySiteDone]) cache.clear();
    this.counts.fill(0);
    this.lastNow = -1;
    this.lastAssault = false;
    this.tacticScanAt = -1;
    this.tacticCache = { sentry: [], choke: [] };
    for (const k of Object.keys(this.fortDbg) as (keyof typeof this.fortDbg)[]) {
      if (k === 'last' || k === 'sectorCovers') this.fortDbg[k] = '';
      else this.fortDbg[k] = k === 'minDist' ? -1 : 0;
    }
  }
}

// ============================================================
// ★ 工兵战术系数表（D3 骨架）：远离接敌（靠舰侧施工）；件优先级梯队 = D5 接线
// ============================================================
export const ENGINEER_TACTICS: UnitTactics = {
  mul: { h: 0.5, dist: 0.6, threat: 1.0, cover: 0.9, gap: 0.6, narrow: 0.7, hidden: 0, coverLOS: 0.8, high: 0, front: 0, back: 1.0, near: 0.5 },
  /** ★ D7：**从山背面上去**——背舰坡优先（工兵上山造岗哨走背舰面，不暴露迎舰面） */
  curves: { back: [[0.05, 0.3], [0.45, 0.4], [1, 0.5]], coverLOS: [[0.05, 0.3], [0.45, 0.5], [1, 0.6]] },
  withdraw: { h: 0.5, dist: 0.25, threat: 0.6, cover: 1.2, gap: 0.2, narrow: 0.1, hidden: 0, coverLOS: 0, high: 0, front: 0, back: 0, near: 0 },
  away: 1,
};
