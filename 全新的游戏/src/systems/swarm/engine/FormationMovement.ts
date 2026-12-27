// 只算部署目的地。指令归 EngineBridge，路线归队长，攻击由单位自己决定。
import type { LiveSquad, LiveView } from './EngineBridge';
import type { Pt } from '../CoverGeom';

const distance = (a: Pt,b: Pt) => Math.hypot(a.x-b.x,a.z-b.z);
const polar = (p: Pt,a: number,r: number) => ({ x:p.x + Math.cos(a)*r, z:p.z + Math.sin(a)*r });
type Project = (x: number,z: number) => Pt;
type Mission = 'flank' | 'press' | 'screen' | 'reserve' | 'withdraw' | 'breakthrough';
interface Leg extends Pt {
  mission: Mission;
  until: number;
  assault: boolean;
  started: number;
  best: number;
}
interface MovementInput {
  from: LiveSquad;
  now: number;
  ship: Pt;
  player: Pt;
  assault: boolean;
  project: Project;
  line: Iterable<Pt>;
}

/** 相同射界内只罚最拥挤的方向，避免射手数量压过可射击、可达与地形收益。 */
export function crossfireCost(origin: Pt, x: number, z: number, other: Pt): number {
  const dx=x-origin.x, dz=z-origin.z, ax=other.x-origin.x, az=other.z-origin.z;
  const dot=dx*ax+dz*az;
  if (dot<=0) return 0;
  const cosine=dot / Math.sqrt((dx*dx+dz*dz)*(ax*ax+az*az));
  return Math.max(0,(cosine-0.86)*80);
}

/** 就近支援。飞行射手优先选能同时覆盖受援队与玩家的空域。 */
export function supportPosition(ward: Pt, threat: Pt, nominal: Pt, range: number, project: Project): Pt {
  const point = project(nominal.x,nominal.z);
  const reach = Math.max(1,range-3);
  if (distance(point,threat)<=reach && distance(point,ward)<=reach) return point;
  const d = distance(ward,threat), a = Math.atan2(threat.z-ward.z,threat.x-ward.x);
  let best = point, cost = Infinity;
  // 先照顾受援队，玩家超出支援范围时不跟着玩家离开防区。
  const approach = Math.min(reach,Math.max(8,d-reach+2));
  for (const turn of [0,0.26,-0.26]) {
    const p=polar(ward,a+turn,approach), q=project(p.x,p.z);
    const delta=Math.max(0,distance(q,threat)-reach) + 2*Math.max(0,distance(q,ward)-reach);
    const score=delta*5 + distance(q,point)*0.1;
    if (score<cost) { cost=score; best=q; }
  }
  return best;
}

/** 一队一段。侧翼只在总攻入口转进一次，受阻或时间到就交回接舰选点。 */
export class FormationMovement {
  private readonly legs = new Map<number,Leg>();
  private readonly wings = new Map<number,number>();
  private readonly committed = new Set<number>();
  private readonly retry = new Map<number,number>();
  private assault = false;

  constructor(private readonly live: LiveView) {}

  sync(units: ReadonlyMap<number,LiveSquad>, assault: boolean): void {
    if (this.assault!==assault) {
      this.assault=assault;
      this.legs.clear(); this.committed.clear(); this.retry.clear();
    }
    for (const cache of [this.legs,this.wings,this.committed,this.retry]) {
      for (const id of cache.keys()) if (!units.has(id)) cache.delete(id);
    }
    for (const r of units.values()) {
      if (r.doctrine?.mode!=='flank' || this.wings.has(r.id)) continue;
      let balance=0;
      for (const wing of this.wings.values()) balance+=wing;
      this.wings.set(r.id,balance>0 ? -1 : 1);
    }
  }

  release(id: number): void { this.legs.delete(id); this.retry.delete(id); }

  next(input: MovementInput): Leg | null {
    const {from,now,ship,player,assault,project,line}=input;
    const {id,doctrine:t}=from;
    const old=this.legs.get(id);
    const threshold=t?.retreatHp ?? 0;
    const withdrawing=!assault && threshold>0 && (from.hpRatio ?? 1)<=
      threshold+(old?.mission==='withdraw' ? 0.08 : 0);
    const mode=t?.mode;
    let mission: Mission;
    if (withdrawing) mission='withdraw';
    else if (from.role!=='melee') { this.release(id); return null; }
    else if (mode==='flank') mission='flank';
    else if (assault) return null;
    else if (mode==='screen') mission='screen';
    else if (mode==='regroup') mission='reserve';
    else if (mode==='press') mission=from.singleton ? 'breakthrough' : 'press';
    else return null;

    if (old && old.mission===mission && old.assault===assault) {
      const d=distance(from,old), q=project(old.x,old.z);
      if (d<old.best-1) { old.best=d; old.started=now; }
      const arrived=d<=4;
      if (now<old.until && distance(q,old)<1 && (arrived || now-old.started<12) &&
          (!assault || !arrived) && (this.live.canReach?.(id,old.x,old.z) ?? true)) return old;
    }
    this.legs.delete(id);
    if (assault && this.committed.has(id)) return null;
    if ((this.retry.get(id) ?? 0)>now && !withdrawing) return null;

    const r=distance(from,ship), angle=Math.atan2(from.z-ship.z,from.x-ship.x);
    const wing=this.wings.get(id) ?? 1;
    const pts: Pt[]=[];
    const add=(p: Pt) => {
      const q=project(p.x,p.z);
      if (!pts.some(a => distance(a,q)<1)) pts.push(q);
    };
    if (mission==='withdraw') {
      const a=Math.atan2(from.z-player.z,from.x-player.x);
      // 后撤到一次安全间隔后稳定驻守，避免把负伤队推到全图边缘。
      if (distance(from,player)>=Math.max(40,t?.standoff ?? 0)) add(from);
      else for (const d of [20,12]) for (const turn of [0,0.55,-0.55,1,-1]) add(polar(from,a+turn,d));
    } else if (mission==='flank') {
      if (assault) {
        this.committed.add(id);
        if (r<18) return null;
      }
      const sweep=assault ? (from.elite ? 1.18 : 0.88) : Math.min(0.72,32/Math.max(1,r));
      const d=assault ? Math.min(32,r*0.62) : Math.max(15,r-19);
      for (const k of [1,0.72,1.24,0.48]) for (const delta of [0,6]) add(polar(ship,angle+sweep*wing*k,d+delta));
    } else if (mission==='reserve' || mission==='screen') {
      let anchor: Pt | undefined;
      for (const p of line) {
        if (distance(from,p)>72) continue;
        if (!anchor || distance(from,p)<distance(from,anchor)) anchor=p;
      }
      // 有驻地就以射手为基准。没有射手时，盾卫靠近内缘，大剑手留在外侧。
      const base=anchor ?? polar(ship,angle,mission==='screen' ? Math.max(15,r-22) : Math.min(r,88));
      const toward=Math.atan2(player.z-base.z,player.x-base.x);
      const offset=mission==='screen' ? (t?.screenDist ?? 6) : -15;
      for (const turn of [0,0.45,-0.45,0.9,-0.9]) add(polar(base,toward+turn,offset));
    } else {
      const target=t?.chase && distance(from,player)<26 ? player : ship;
      const a=Math.atan2(target.z-from.z,target.x-from.x);
      const step=Math.max(0,Math.min(30,distance(from,target)-3));
      for (const d of [step,step*0.6]) for (const turn of [0,0.32,-0.32,0.65,-0.65]) add(polar(from,a+turn,d));
    }

    const ok=this.live.canReachBatch?.(id,pts) ?? pts.map(p=>this.live.canReach?.(id,p.x,p.z) ?? true);
    let best: Pt | undefined, score=-Infinity;
    for (let i=0;i<pts.length;i++) {
      const p=pts[i];
      if (!ok[i]) continue;
      if (mission==='withdraw' && distance(p,player)+0.1<distance(from,player)) continue;
      if (mission==='flank' && wing*((from.x-ship.x)*(p.z-ship.z)-(from.z-ship.z)*(p.x-ship.x)) < 3*r) continue;
      const terrain=this.live.scoreAt?.(id,p.x,p.z) ?? 0;
      if (terrain<=-1e8 && from.role!=='flyer') continue;
      const room=from.singleton ? (this.live.openAt?.(p.x,p.z) ?? 0) : 0;
      const value=Math.max(-3,Math.min(3,terrain)) + 4*room - distance(pts[0],p)*0.32 - i*0.12;
      if (value>score) { best=p; score=value; }
    }
    if (!best) { this.retry.set(id,now+2); return null; }
    const leg={...best,mission,assault,started:now,best:distance(from,best),
      until:now+(assault ? 24 : mission==='screen' ? 8 : 15)};
    this.legs.set(id,leg);
    return leg;
  }
}
