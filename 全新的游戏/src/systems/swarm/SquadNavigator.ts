// 队长核持有执行态。地面路径、跟随和脱困在这里选向，代理和实体共用同一个游标。
import type { SwarmCarrier } from '../../entity/SwarmUnit';
import type { SquadOrderState } from './squad/State';
import type { Squad, SquadTable } from './SquadTable';
import { ENGINEER_WORK_R } from './SwarmConfig';
import { FeasibilityPath } from './nav/LongPath';
import type { PassTable } from './nav/PassTable';
import { localStep, canSegment, preferTerrain, type LocalGrid } from './nav/LocalStep';
import { viaClimbPoints, type ViaPt } from './nav/ClimbVia';
import { coverBlocksLine, viaCoverEnd } from '../../entity/CoverEntity';

export interface NavStep {
  dx: number; dz: number;
  goal: ViaPt;
}
type MemberRoute = { path: ViaPt[]; at: number; gx: number; gz: number; gy?:number; idx: number; force: boolean };
const COVER_STOP_R = 0.12; // 射击孔两侧立柱只有 0.5m 宽，最后一段对准立柱。
const STOP_R = 0.6; // 与实体的 0.55m 停步线留出余量
/** ★ 路线覆盖门（用户定 2026-09-27）：路线=命令执行队列的一部分——未执行 ≥80% 不得覆盖
 *  （长短切换/换路型同理）；仅 目标大位移 / 强制救援 / 已执行≥80% 后的停滞 才允许换。 */
const ROUTE_REPLACE_PROGRESS = 0.8;

export const NAV = {
  /** 目标位移超此值 → 重算（米） */
  RETARGET_DIST: 24,
  /** 求解失败冷却（秒；防每拍重试） */
  FAIL_COOLDOWN_S: 3,
  /** ★ 净推进停滞阈值（秒；S3b：距目标 3s 未缩短 ≥2m → 重算；替代位移/TTL 轮询） */
  STALL_S: 3,
  /** ★ 卡滞位移兜底（用户定 2026-09-29）：非驻守状态，5s 未离开附近 = 卡 */
  STUCK_S: 5,
  /** 卡滞判定半径（米；5s 位移 < 此值 = 没离开附近） */
  STUCK_R: 2,
  // 按游戏帧分别限额，避免跟随重算挤占队长命令。
  LEADER_BUDGET: 4,
  MEMBER_BUDGET: 2,
  /** ★ 长短寻路分界（米；用户定 2026-09-25）：> 此值=长行军→长寻路（FeasibilityPath 全走廊）；
   *  ≤ 此值=交战/巡逻/驻守/就近施工→短寻路（LocalStep 局部绕障） */
  LONG_PATH_DIST: 40,
} as const;

/** ★ 成员到队长长寻路：重算周期（秒）/ 队长位移超限（米）/ 到位半径（米；到位即停） */
const MEMBER_ROUTE_S = 2.5;
const MEMBER_ROUTE_MOVE = 8;
const MEMBER_ARRIVE_R = 1.5;

/** ★ 上坡凭证计数（路线侧） */
export const CLIMB_ROUTE_STATS = { issued: 0, cleared: 0, kept: 0 };

export class SquadNavigator {
  /** ★ 寻路代价倍率（注入 SwarmSystem；★ 重构 P1-3：带小队兵种 → L3 兵种亲和折扣） */
  /** ★ P4 重规划计数（白名单探针：队路径重解次数/分钟口径） */
  readonly dbg = { solves: 0, fail: 0, feasOk: 0, feasBlocked: 0, seg: 0, localOk: 0, localNull: 0, deferred: 0, rescues: 0, detours: 0, memberDetours: 0, terrainRoutes: 0 };
  /** ★ 失败取证（诊断用）：最近 ensurePath 失败的 起点/目标/结果 */
  readonly dbgFail: { sx: number; sz: number; tx: number; tz: number; res: string }[] = [];
  private noteFail(res: string, tx: number, tz: number): void {
    if (this.dbgFail.length >= 16) this.dbgFail.shift();
    this.dbgFail.push({ sx: this._from.x, sz: this._from.z, tx, tz, res });
  }
  /** ★ N1 可行性寻路（恒权·有向；命令门/小队底座用） */
  readonly feas = new FeasibilityPath();
  /** ★ S1：短寻路网格（生产 = PassTable） */
  private table: PassTable | null = null;
  /** 远离舰船的独立战斗使用所在地点的小范围通行表，走同一套队长和格边寻路。 */
  private relay?: SquadNavigator;
  setRelayTable(table?: PassTable): void {
    this.relay = table ? new SquadNavigator() : undefined;
    if (table) this.relay!.setPathTable(table);
  }
  forOrder(state?: SquadOrderState | null): SquadNavigator {
    return state?.order.mission === 'relay' && this.relay ? this.relay : this;
  }
  /** ★ S1：统一评分注入（上层给 data.scoreAt/scoreForSquad；null = 无偏好）——贪心近寻路消费
   *  squadId 可选：有则按**该队兵种**打分（D7；无 → mixed 中性） */
  scoreFn: ((x: number, z: number, squadId?: number) => number | null) | null = null;

  /** ★ N1：接可行性表（表就绪后可行性寻路接管命令门） */
  setPathTable(t: PassTable | null): void {
    this.clear();
    this.table = t;
    this.feas.setTable(t);
  }

  /** ★ 巡逻点查询（用户口径：查询**可行**的移动目标点 → 短寻路来回走）：
   *  以锚点为中心、半径 r 的圆周上采样候选；回首选**从当前位置可行（BFS 可达）**的点；
   *  `leg`（±1）决定以"侧向"为基准扫圈 → 来回走。无可行点 → null（原地待命）。 */
  patrolNext(x: number, z: number, ax: number, az: number, r: number, leg: number): { x: number; z: number } | null {
    const g = this.localGrid();
    if (!g) return null;
    const TAU = Math.PI * 2;
    const base = Math.atan2(z - az, x - ax) + (leg >= 0 ? Math.PI / 2 : -Math.PI / 2);
    for (let k = 0; k < 8; k++) {
      const a = base + (k / 8) * TAU;
      const px = ax + Math.cos(a) * r, pz = az + Math.sin(a) * r;
      if (!this.feas.reachable(x, z, px, pz)) continue;   // ★ 可行性校验（同一条链：BFS 可达）
      return { x: px, z: pz };
    }
    return null;
  }

  private readonly memberRoutes = new Map<number, MemberRoute>();
  private readonly memberWatch = new Map<number, {
    x: number; z: number; at: number; leader?: number; escape?: ViaPt; attempts: number;
  }>();
  private readonly repath = new Set<number>();
  private budgetAt = -1;
  private leaders = 0;
  private followers = 0;

  private take(now: number, member: boolean): boolean {
    if (now !== this.budgetAt) {
      this.budgetAt = now;
      this.leaders = NAV.LEADER_BUDGET;
      this.followers = NAV.MEMBER_BUDGET;
    }
    if (member ? this.followers > 0 : this.leaders > 0) {
      if (member) this.followers--; else this.leaders--;
      return true;
    }
    this.dbg.deferred++;
    return false;
  }

  forceRepath(squadId: number): void { this.repath.add(squadId); }
  dropMemberRoute(uid: number): void {
    this.memberRoutes.delete(uid);
    this.memberWatch.delete(uid);
  }
  memberRouteInfo(uid: number): number { return this.memberRoutes.get(uid)?.path.length ?? -1; }

  /** 路径校验和物理落脚共用同一张表，推挤也不能把单位挤进坑。 */
  validStep(x: number, z: number, tx: number, tz: number, force = false,y?:number,layer?:ViaPt['layer']): boolean {
    return !!this.table?.ready && canSegment(this.table.layerForLeg?.(x,z,y,tx,tz,layer)??this.table, x, z, tx, tz, force).ok;
  }

  /** 单向落差只允许按路线主动下去。分离推挤不得越过回不来的边。 */
  validLanding(x: number, z: number, tx: number, tz: number, next?: ViaPt, settling = false,y?:number): boolean {
    const t = this.table?.layerForLeg?.(x,z,y,tx,tz,next?.layer)??this.table;
    if (!t?.ready) return false;
    const step = canSegment(t,x,z,tx,tz);
    if (!step.ok) return false;
    // 同一连通区也可能只能绕山返回。稳守时不允许邻居把射手推下坡。
    // 挤开队友时没有寻路目标。即使上下层由远处的盘山路连通，也不能被横向挤下断崖。
    if (!next) {
      const back = canSegment(t,tx,tz,x,z);
      if (!back.ok || (settling && (step.climb || back.climb))) return false;
    }
    if (t.regionAt(x,z) === t.regionAt(tx,tz)) return true;
    return !!next && t.reachable(tx,tz,next.x,next.z);
  }

  private advance(path: readonly ViaPt[], i: number, x: number, z: number, force: boolean,y?:number): number {
    i = Math.max(0, Math.min(i, path.length - 1));
    while (i < path.length - 1) {
      const a = path[i], b = path[i + 1];
      if (Math.hypot(a.x - x, a.z - z) > (a.climb ? 0.9 : 1.8)) break;
      if(a.layer!==b.layer&&a.layer&&b.layer&&(Math.hypot(a.x-x,a.z-z)>.6||Math.abs((a.y??y??0)-(y??0))>.7))break;
      // 内拐角必须先走到能看见下一段的位置。强爬不用于剪角。
      if (!this.validStep(x, z, b.x, b.z,false,y,b.layer) && !(force && this.validStep(x, z, b.x, b.z, true,y,b.layer))) break;
      i++;
    }
    return i;
  }

  routeCursor(st: SquadOrderState | null, x: number, z: number,y?:number): ViaPt | null {
    const path = st?.corridor;
    if (!st || !path?.length || !this.table?.ready) return null;
    const i = this.advance(path, st.followIdx ?? 0, x, z, !!st.forcedLeg,y);
    st.followIdx = st.tgtIdx = i;
    const q = path[i];
    const cred = q.climbPt ?? path[i + 1]?.climbPt;
    if (st.climbCred !== cred) {
      if (cred) CLIMB_ROUTE_STATS.issued++;
      else CLIMB_ROUTE_STATS.cleared++;
      st.climbCred = cred;
    }
    return q;
  }

  private toward(x: number, z: number, goal: ViaPt, radius: number): NavStep | null {
    const dx = goal.x - x, dz = goal.z - z;
    const distance = Math.hypot(dx, dz);
    if (distance <= radius) return null;
    return { dx: dx / distance, dz: dz / distance, goal };
  }

  // 只在已选的墙附近检查末段，平时不扫描工事。绕行不改命令或路线游标。
  private approachCover(st: SquadOrderState, x: number, z: number, step: NavStep | null): NavStep | null {
    const c = st.coverWall, t = this.table;
    if (!c || !step || !t?.ready || step.goal.climbPt || (x-c.x)**2 + (z-c.z)**2 > 64) return step;
    const turn = viaCoverEnd(c,{x,z},step.goal,(a,b) => {
      const leg = canSegment(t,a.x,a.z,b.x,b.z);
      return leg.ok && !leg.climb && !coverBlocksLine(a.x,a.z,b.x,b.z);
    });
    if (turn === undefined) return step;
    return turn && this.toward(x,z,turn,COVER_STOP_R);
  }

  /** 空中直航。地面只消费校验后的当前路段，偏出走廊交回队长核重接。 */
  movement(uid: number, air: boolean, x: number, z: number, squad: Squad, st: SquadOrderState, now: number,y?:number): NavStep | null {
    if (now < st.notBefore || (st.until > 0 && now > st.until)) return null;
    const lead = squad.members.get(squad.leaderUid);
    if (!lead || !st.order.target) return null;
    const leader = uid === squad.leaderUid;
    if (air) {
      const terminal = squad.suicide && st.order.mission === 'breach' &&
        (leader || Math.hypot(lead.x-st.order.target.x,lead.z-st.order.target.z)<8);
      if (terminal) return this.toward(x,z,st.order.target,0.3);
      return this.toward(x,z,leader ? st.order.target : lead,leader ? STOP_R : MEMBER_ARRIVE_R);
    }
    if (!leader) {
      const seats = st.coverSlots;
      if (seats && seats.length > 1 && Math.hypot(lead.x - seats[0].x, lead.z - seats[0].z) <= 3) {
        let rank = 1;
        for (const other of squad.members.keys()) if (other !== squad.leaderUid && other < uid) rank++;
        const slot = seats[rank];
        if (slot && Math.hypot(slot.x - x, slot.z - z) < 6 && this.validStep(x, z, slot.x, slot.z) &&
            !canSegment(this.table!, x, z, slot.x, slot.z).climb) {
          const towards = this.toward(x, z, slot, COVER_STOP_R);
          const approach = this.approachCover(st,x,z,towards);
          if (!towards || (approach && !coverBlocksLine(x,z,approach.goal.x,approach.goal.z))) {
            this.dropMemberRoute(uid);
            return approach;
          }
        }
      }
      // 队长已守住无墙阵位时，队员以固定阵位收拢，避免追逐队长被挤出的微小偏移。
      const anchor = st.order.target;
      const formed = !seats?.length && st.execState === 'hold' && st.order.mission === 'garrison' &&
        Math.hypot(lead.x-anchor.x,lead.z-anchor.z) <= NAV.STUCK_R;
      const goal = formed ? anchor : lead;
      return this.approachCover(st,x,z,this.memberStep(uid,x,z,goal.x,goal.z,now,st,y,goal.y));
    }
    if (st.routeLeader !== uid) return null;
    const q = this.routeCursor(st, x, z,y);
    if (!q) return null;
    if (!this.validStep(x, z, q.x, q.z, st.forcedLeg,y,q.layer)) {
      this.forceRepath(squad.id);
      return null;
    }
    const atCover = st.coverSlots?.length && !st.escape && q === st.corridor?.[st.corridor.length - 1];
    const step = this.toward(x, z, q, atCover ? COVER_STOP_R : STOP_R);
    if (step && st.climbCred && !q.climbPt) step.goal = { ...q, climb: true, climbPt: st.climbCred };
    return this.approachCover(st,x,z,step);
  }

  /** 近距先验证短线。掉队后独立缓存接回队长的路线，不挪用队长游标或旧爬坡凭证。 */
  memberStep(uid: number, x: number, z: number, lx: number, lz: number, now: number, st?: SquadOrderState | null,y?:number,ly?:number): NavStep | null {
    const d = Math.hypot(lx - x, lz - z,(ly??y??0)-(y??ly??0));
    const layered=!!(this.table?.upperAt?.(x,z,y)||this.table?.upperAt?.(lx,lz,ly));
    if (!this.table?.ready || d <= MEMBER_ARRIVE_R) {
      this.dropMemberRoute(uid);
      return null;
    }
    // 队员只向队长接回。避让时不沿用先前路线，也不改变小队的任务或进度。
    let w = this.memberWatch.get(uid);
    if (!w || w.leader !== st?.routeLeader) {
      w = { x, z, at: now, leader: st?.routeLeader, attempts: 0 };
      this.memberWatch.set(uid, w);
      this.memberRoutes.delete(uid);
    }
    if (w.escape) {
      const q = w.escape;
      if (now - w.at < NAV.STUCK_S && Math.hypot(q.x - x, q.z - z) > STOP_R &&
          this.validStep(x, z, q.x, q.z)) return this.toward(x, z, q, STOP_R);
      w.escape = undefined;
      w.at = now; w.x = x; w.z = z;
    }
    if (d < 4 || Math.hypot(x - w.x, z - w.z) >= NAV.STUCK_R) {
      w.x = x; w.z = z; w.at = now; w.attempts = 0;
    } else if (now - w.at >= NAV.STUCK_S) {
      w.at = now;
      const target = { x: lx, z: lz };
      w.escape = this.escape(x, z, target, target, (uid + w.attempts++) % 2 ? 1 : -1) ?? undefined;
      this.memberRoutes.delete(uid);
      if (w.escape) {
        this.dbg.memberDetours++;
        return this.toward(x, z, w.escape, STOP_R);
      }
    }
    if (d <= 10&&!layered) {
      const seg = canSegment(this.table, x, z, lx, lz);
      if (seg.ok && !seg.climb) {
        this.memberRoutes.delete(uid);
        return this.toward(x, z, { x: lx, z: lz }, MEMBER_ARRIVE_R);
      }
    }
    let memo = this.memberRoutes.get(uid);
    if (!memo || now - memo.at >= MEMBER_ROUTE_S || Math.hypot(lx - memo.gx, lz - memo.gz,(ly??0)-(memo.gy??ly??0)) > MEMBER_ROUTE_MOVE) {
      if (this.take(now, true)) {
        const route = this.solve(x, z, lx, lz, st?.squadId, d <= NAV.LONG_PATH_DIST, true,y,ly);
        memo = { ...route, at: now, gx: lx, gz: lz,gy:ly, idx: 0 };
        this.memberRoutes.set(uid, memo);
      }
    }
    if (!memo?.path.length) return null;
    const path = memo.path;
    const i = memo.idx = this.advance(path, memo.idx, x, z, memo.force,y);
    const q = path[i];
    if (!this.validStep(x, z, q.x, q.z, memo.force,y,q.layer)) {
      this.memberRoutes.delete(uid);
      return null;
    }
    const cred = q.climbPt ?? path[i + 1]?.climbPt;
    return this.toward(x, z, cred ? { ...q, climb: true, climbPt: cred } : q, STOP_R);
  }

  private localGrid(squadId?: number): LocalGrid | null {
    const t = this.table;
    if (!t || !t.ready) return null;
    const sc = this.scoreFn;
    return {
      canStand: (x, z) => t.canStand(x, z),
      canStep: (x, z, dx, dz) => t.canStep(x, z, dx, dz),
      climbAt: (x, z, dx, dz) => t.climbAt(x, z, dx, dz),
      dropAt: (x, z, dx, dz) => t.dropAt(x, z, dx, dz),
      waterAt: (x, z) => t.waterAt(x, z),
      heightAt: (x, z) => t.heightAt(x, z),
      scoreAt: sc ? (x, z) => sc(x, z, squadId) : undefined,
      climbRunAt: (x, z, dx, dz) => t.climbRunAt(x, z, dx, dz),
    };
  }

  /** 记录解路时的工事版本。仅在重接或换路时消费新偏好，避免造墙触发全队重算。 */
  stampFn: (() => number) | null = null;
  weighted = true;
  private readonly unitsBySquad = new Map<number, SwarmCarrier[]>();
  private readonly _from = { x: 0, z: 0 };

  /** 短路一次产出所有合法段。仅显式任务、近岗和掉队允许尝试强爬，禁区仍不可进。 */
  /** Same A* and slope credentials on each layer, joined only at the actual staircase landing. */
  private layeredPath(x:number,z:number,y:number|undefined,gx:number,gz:number,gy:number|undefined):ViaPt[]|null{
    const t=this.table;if(!t?.upperAt)return null;
    const a=t.upperAt(x,z,y),b=t.upperAt(gx,gz,gy);
    if(gy!==undefined&&gy>=14.4&&!b&&!t.reachableLayer(x,z,y,gx,gz,gy))return [];
    if(!a&&!b)return null;
    const path:ViaPt[]=[];
    const append=(table:PassTable,sx:number,sz:number,tx:number,tz:number,layer:'floor'|'roof')=>{
      const finder=table===t?this.feas:new FeasibilityPath();
      if(table!==t)finder.setTable(table);
      const pts:ViaPt[]=[];
      if(finder.find(sx,sz,tx,tz,pts)!=='ok')return false;
      for(const p of pts)path.push({...p,y:table.heightAt(p.x,p.z),layer});
      return true;
    };
    if(a&&a===b)return append(a.table,x,z,gx,gz,'roof')?path:[];
    if(a&&!append(a.table,x,z,a.portal.x,a.portal.z,'roof'))return [];
    if(!append(t,a?.portal.x??x,a?.portal.z??z,b?.portal.x??gx,b?.portal.z??gz,'floor'))return [];
    if(b&&!append(b.table,b.portal.x,b.portal.z,gx,gz,'roof'))return [];
    return path;
  }
  private solve(x: number, z: number, gx: number, gz: number, id: number | undefined, canForce: boolean, member = false,y?:number,gy?:number) {
    const layered=this.layeredPath(x,z,y,gx,gz,gy);
    if(layered!==null)return {path:layered,force:false};
    const path: ViaPt[] = [];
    const d = Math.hypot(gx - x, gz - z);
    const t = this.table;
    if (!t?.ready || !t.canStand(x, z) || !t.canStand(gx, gz)) return { path, force: false };
    const reachable = t.reachable(x, z, gx, gz);
    if ((this.weighted || canForce) && d <= NAV.LONG_PATH_DIST && (reachable || canForce)) {
      const grid = this.localGrid(id)!;
      const force = !reachable && canForce;
      if (d <= 1.5) {
        const seg = canSegment(grid, x, z, gx, gz, force);
        if (seg.ok) path.push({ x: gx, z: gz, climb: seg.climb });
      } else if (member && d <= 10 && canSegment(grid, x, z, gx, gz).ok) {
        path.push({ x: gx, z: gz, climb: true });
      } else {
        localStep(grid, x, z, gx, gz, force, path);
      }
      if (path.length) {
        this.dbg.seg++; this.dbg.localOk++;
        return { path: viaClimbPoints(t, x, z, path), force };
      }
      this.dbg.localNull++;
    }
    if (reachable && this.feas.find(x, z, gx, gz, path) === 'ok') {
      this.dbg.feasOk++;
      if (this.weighted && !member && preferTerrain(this.localGrid(id)!,x,z,path)) this.dbg.terrainRoutes++;
    } else this.dbg.feasBlocked++;
    return { path, force: false };
  }

  /** 先试左右邻格，再试后撤。候选本身要能走，绕开后也要能回到原任务。 */
  private escape(x: number, z: number, q: ViaPt, target: ViaPt, side: number): ViaPt | null {
    const t = this.table;
    if (!t?.ready) return null;
    const a = Math.atan2(q.z - z, q.x - x);
    let fallback: ViaPt | null = null;
    for (const turn of [side, -side, 2]) {
      const gx = x + 4 * Math.cos(a + turn * Math.PI / 2);
      const gz = z + 4 * Math.sin(a + turn * Math.PI / 2);
      const seg = canSegment(t, x, z, gx, gz);
      if (!seg.ok || seg.climb || !t.reachable(gx, gz, target.x, target.z)) continue;
      if (coverBlocksLine(x, z, gx, gz)) continue;
      // 能横移未必能前进。优先选绕过障碍之后还有一格通路的方向，防止反复回到同一墙角。
      const p = { x:gx, z:gz };
      fallback ??= p;
      const tx = gx + 4*Math.cos(a), tz = gz + 4*Math.sin(a);
      if (turn !== 2 && canSegment(t,gx,gz,tx,tz).ok && t.reachable(tx,tz,target.x,target.z) &&
          !coverBlocksLine(gx,gz,tx,tz)) return p;
    }
    return fallback;
  }

  ensurePath(_squads: SquadTable, squad: Squad, st: SquadOrderState, now: number, leaderAir = false): void {
    const tgt = st.order.target, lead = squad.members.get(squad.leaderUid);
    if (leaderAir || !tgt || !lead || !this.table?.ready) {
      st.corridor = undefined; st.climbCred = undefined;
      st.followIdx = st.tgtIdx = undefined;
      return;
    }
    const { x, z,y } = lead;
    const d = Math.hypot(tgt.x - x, tgt.z - z,(tgt.y??y??0)-(y??tgt.y??0));
    const moved = Math.hypot(tgt.x - st.pathGoalX, tgt.z - st.pathGoalZ,(tgt.y??0)-(st.pathGoalY??tgt.y??0));
    const path = st.corridor;
    const changed = st.routeLeader !== squad.leaderUid;
    const forced = this.repath.has(squad.id) || changed;
    const tail = path?.[path.length - 1];
    const stop = st.coverSlots?.length ? COVER_STOP_R : STOP_R;
    const ended = tail && Math.hypot(tail.x - x, tail.z - z,(tail.y??y??0)-(y??tail.y??0)) <= (st.escape ? STOP_R : stop);
    const working = st.order.mission === 'build' && d <= ENGINEER_WORK_R;
    // 已在件位停步范围内时，即使被挤到格边另一侧也不需要跨边，施工计时仍归工兵管理器。
    if (d <= stop && (working || this.validStep(x, z, tgt.x, tgt.z))) {
      st.watch = undefined; st.escape = false;
      st.corridor = undefined; st.climbCred = undefined; st.followIdx = st.tgtIdx = undefined;
      this.repath.delete(squad.id);
      return;
    }
    // 按实际位移观测，绕山时距目标增大不算卡死。到位施工、驻守不触发横移。
    let watch = st.watch;
    if (!watch || changed || working || (!st.escape && Math.hypot(watch.x - x, watch.z - z) >= NAV.STUCK_R)) {
      watch = st.watch = { x, z, at: now, attempts: 0 };
    }
    let stuck = !!tail && !ended && !working && now - watch.at >= NAV.STUCK_S;
    // 驻守时队友分离可能让队长在落脚位附近微动。近距离仍能直走就继续回位，
    // 不把整个队伍带出阵地。墙、台阶、不可通行边仍走原有救援。
    if (stuck && !st.escape && st.execState === 'hold' && st.order.mission === 'garrison' &&
        d <= NAV.STUCK_R && !coverBlocksLine(x,z,tgt.x,tgt.z)) {
      const segment = canSegment(this.table,x,z,tgt.x,tgt.z);
      if (segment.ok && !segment.climb) { stuck = false; watch.at = now; }
    }
    if (st.stallAt === undefined || d < (st.stallD ?? Infinity) - 2) {
      st.stallAt = now; st.stallD = d;
    }
    const late = !!path && (st.followIdx ?? 0) >= (path.length - 1) * ROUTE_REPLACE_PROGRESS;
    const retarget = moved > NAV.RETARGET_DIST || (!!st.coverSlots?.length && moved > STOP_R) ||
      (moved > stop && late && now - st.stallAt >= NAV.STALL_S);
    if (!forced && !stuck && !retarget && tail && !ended) return;
    if (!forced && !retarget && !tail && st.pathFailedAt > 0 && now - st.pathFailedAt < NAV.FAIL_COOLDOWN_S) return;
    if (!this.take(now, false)) return;
    this.repath.delete(squad.id);
    this.dbg.solves++;
    let detour: ViaPt | null = null;
    if (stuck && !retarget) {
      watch.at = now;
      const side = (squad.id + watch.attempts++) % 2 ? 1 : -1;
      this.dbg.rescues++;
      if (!st.escape) detour = this.escape(x, z, path![st.followIdx ?? 0], tgt, side);
      if (detour) this.dbg.detours++;
    }
    const canForce = st.order.mission === 'force' ||
      (st.execState === 'hold' && d <= 6 && !coverBlocksLine(x, z, tgt.x, tgt.z));
    const route = detour ? { path: [detour], force: false } : this.solve(x, z, tgt.x, tgt.z, squad.id, canForce,false,y,tgt.y);
    st.escape = !!detour;
    st.forcedLeg = route.force;
    st.corridor = route.path.length ? route.path : undefined;
    st.routeLeader = squad.leaderUid;
    st.climbCred = undefined;
    st.followIdx = st.tgtIdx = st.corridor ? 0 : undefined;
    st.pathGoalX = tgt.x; st.pathGoalZ = tgt.z;st.pathGoalY=tgt.y;
    st.pathFromX = this._from.x = x; st.pathFromZ = this._from.z = z;
    st.costStamp = this.stampFn?.() ?? 0;
    st.pathAt = st.stallAt = now; st.stallD = d;
    st.pathFailedAt = st.corridor ? 0 : Math.max(Number.EPSILON, now);
    if (!st.corridor) {
      this.dbg.fail++;
      this.noteFail('blocked/outside', tgt.x, tgt.z);
    }
  }

  steerEntities(
    units: readonly SwarmCarrier[] | undefined,
    squads: SquadTable,
    stateOf: (sid: number) => SquadOrderState | null,
    now: number,
  ): void {
    if (!units || units.length === 0) return;
    const bySquad = this.unitsBySquad;
    bySquad.clear();
    for (const u of units) {
      if (u.carrier !== 'entity' || u.activation !== 'active') continue;
      let arr = bySquad.get(u.squadId);
      if (!arr) { arr = []; bySquad.set(u.squadId, arr); }
      arr.push(u);
    }
    for (const [sid, members] of bySquad) {
      const state = stateOf(sid);
      const active = !!state && (state.until <= 0 || now <= state.until) && now >= state.notBefore;
      if (!active || !state) {
        for (const u of members) u.applySteer(null);
        continue;
      }
      const squad = squads.get(sid);
      if (!squad) {
        for (const u of members) u.applySteer(null);
        continue;
      }
      for (const u of members) {
        const pos = u.position;
        const step = this.forOrder(state).movement(u.swarmUid, u.isAir, pos.x, pos.z, squad, state, now,pos.y);
        let rank = 0;
        for (const uid of squad.members.keys()) if (uid < u.swarmUid) rank++;
        u.formSlot = rank;
        const q = step?.goal;
        // 驻守/等待也提交零向量，消掉上一拍的运动意图，开火交给原有自主逻辑。
        const x = q?.x ?? pos.x, z = q?.z ?? pos.z;
        if (u.moveTarget) {
          u.moveTarget.x = x; u.moveTarget.y = q?.y??pos.y; u.moveTarget.z = z; u.moveTarget.climb = q?.climb;
        } else u.moveTarget = { x, y: q?.y??pos.y, z, climb: q?.climb };
        u.controlSource = 'swarm';
        u.applySteer({
          dirX: step?.dx ?? 0, dirZ: step?.dz ?? 0, speed: u.moveSpeed > 0 ? u.moveSpeed : 2.5,
          stopRadius: state.coverSlots?.length ? COVER_STOP_R : state.order.mission === 'breach' ? 0.3 : undefined,
          source: 'formation', targetX: x, targetY: q?.y??pos.y, targetZ: z,
          climb: q?.climb, climbPt: q?.climbPt,
        });
      }
    }
  }

  clear(): void {
    this.unitsBySquad.clear();
    this.memberRoutes.clear();
    this.memberWatch.clear();
    this.repath.clear();
    this.budgetAt = -1;
  }
}
