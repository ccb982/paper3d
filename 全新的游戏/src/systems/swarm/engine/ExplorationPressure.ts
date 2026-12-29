// 白昼探索压力：只产任务数据，实际发令仍由 EngineBridge / OrderWriter 完成。
import type { LiveSquad } from './EngineBridge';
import type { Pt } from '../CoverGeom';

export type ExplorationSite = Pt & { id:string; kind:'chest'|'relay' };
export type ExplorationMission = 'explore-patrol'|'explore-guard'|'harass';
export type ExplorationOrder = Pt & { mission:ExplorationMission; hold:boolean };
type Lease = { point:Pt; origin:Pt; until:number; site?:string; serial:number };
const dist=(a:Pt,b:Pt)=>Math.hypot(a.x-b.x,a.z-b.z);
const polar=(p:Pt,a:number,r:number)=>({x:p.x+Math.cos(a)*r,z:p.z+Math.sin(a)*r});
export const HARASS_INTERVAL=65;
export const HARASS_HOLD=18;

/** Distribute the early quarter over daylight so instant kills cannot spend all future raids.
 * The existing cumulative cap remains the hard upper bound. */
export function explorationReleaseCap(total:number,t01:number,upper:number):number {
  const early=Math.floor(total/4);
  if(t01>=.45)return upper;
  const first=Math.max(1,Math.floor(early*.6));
  const staged=first+Math.floor((early-first)*Math.max(0,t01)/.45+1e-9);
  return Math.min(upper,staged);
}

export class ExplorationPressure {
  private plans=new Map<number,Lease>();
  private raid?:{id:number;point:Pt;arrived?:number;ship:Pt};
  private nextRaid=0;
  private previousRaid?:number;
  private started=false;
  reset(){this.plans.clear();this.raid=undefined;this.nextRaid=0;this.previousRaid=undefined;this.started=false;}

  /** No player position enters this controller. Only world sites, independent squads and ship. */
  update(now:number, squads:readonly LiveSquad[], ship:Pt, sites:readonly ExplorationSite[],
    reach:(id:number,pts:readonly Pt[])=>boolean[], shipPoint:(s:LiveSquad)=>Pt|null,
    coverScore?:(p:Pt)=>number):Map<number,ExplorationOrder>{
    const out=new Map<number,ExplorationOrder>();
    const live=new Map(squads.map(s=>[s.id,s]));
    for(const id of this.plans.keys())if(!live.has(id))this.plans.delete(id);
    if(!this.started){this.started=true;this.nextRaid=now+15;}
    if(this.raid){
      const r=this.raid,s=live.get(r.id);
      if(!s || dist(r.ship,ship)>12 || (r.arrived!==undefined&&now-r.arrived>=HARASS_HOLD) ||
        (s.stillS??0)>25 && dist(s,r.point)>5){
        this.previousRaid=r.id;this.raid=undefined;
        this.nextRaid=Math.max(this.nextRaid,now+15);
      }else if(dist(s,r.point)<=((s.range??0)>10?3:1.2) && r.arrived===undefined)r.arrived=now;
    }
    // Reserve one small raid group before assigning any new guards or patrols.
    if(!this.raid && now>=this.nextRaid){
      const candidates=squads.filter(s=>s.alive>0&&(s.hpRatio??1)>.25).sort((a,b)=>
        (a.id===this.previousRaid?90:0)-(b.id===this.previousRaid?90:0)
        +(a.alive-b.alive)*12+((a.range??0)>10?-40:0)-((b.range??0)>10?-40:0)
        +dist(a,ship)-dist(b,ship));
      for(const s of candidates.slice(0,4)){
        const p=shipPoint(s);
        if(!p)continue;
        this.raid={id:s.id,point:p,ship:{...ship}};
        this.nextRaid=now+HARASS_INTERVAL;
        const old=this.plans.get(s.id);
        this.plans.set(s.id,{origin:old?.origin??{x:s.x,z:s.z},point:{x:s.x,z:s.z},until:now,serial:old?.serial??0});
        break;
      }
      if(!this.raid && candidates.length)this.nextRaid=now+3;
    }
    if(this.raid)out.set(this.raid.id,{...this.raid.point,mission:'harass',hold:this.raid.arrived!==undefined});

    const known=new Map(sites.map(s=>[s.id,s]));
    const used=new Set<string>();
    for(const [id,p] of this.plans){
      if(out.has(id))continue;
      if(p.site && !known.has(p.site)){p.site=undefined;p.until=now;}
      if(p.site)used.add(p.site);
    }
    const limit=Math.floor((squads.length-(this.raid?1:0))/3);
    for(const squad of squads){
      if(out.has(squad.id))continue;
      let p=this.plans.get(squad.id);
      const origin=p?.origin??{x:squad.x,z:squad.z};
      const serial=(p?.serial??0)+1;
      // Guard one site per squad, never retarget all enemies to a newly discovered chest.
      if(!p?.site && used.size<limit && (!p || now>=p.until)){
        const near=sites.filter(s=>!used.has(s.id)&&dist(s,squad)<90&&dist(s,ship)>24)
          .sort((a,b)=>(a.kind==='chest'?0:15)-(b.kind==='chest'?0:15)+dist(squad,a)-dist(squad,b));
        for(const site of near.slice(0,2)){
          const pts:Pt[]=[];
          for(const r of (squad.role==='ranged'?[14,8]:[7,12]))for(let i=0;i<8;i++)pts.push(polar(site,i*Math.PI/4+squad.id*.37,r));
          const ok=reach(squad.id,pts);
          const choices=pts.filter((q,i)=>ok[i]&&dist(q,ship)>24).sort((a,b)=>
            (coverScore?.(b)??0)-(coverScore?.(a)??0)+.018*(dist(a,squad)-dist(b,squad)));
          if(!choices.length)continue;
          p={point:choices[0],origin,until:now+45,site:site.id,serial};
          this.plans.set(squad.id,p);used.add(site.id);break;
        }
      }
      if(p?.site){
        if(now>=p.until){
          // Revalidate after terrain edits, not every decision tick.
          if(!reach(squad.id,[p.point])[0]){used.delete(p.site);p.site=undefined;p.until=now;}
          else p.until=now+25;
        }
        if(p.site){out.set(squad.id,{...p.point,mission:'explore-guard',hold:dist(squad,p.point)<=3});continue;}
      }
      if(!p || now>=p.until){
        // Stable local patrol territory; no radial convergence on the ship/player.
        const pts:Pt[]=[];
        const angle=squad.id*2.39996323+serial*1.618;
        for(const r of [35,22,12])for(let i=0;i<8;i++){
          const q=polar(origin,angle+i*Math.PI/4,r);
          if(dist(q,ship)>=34&&dist(q,squad)>4)pts.push(q);
        }
        const ok=reach(squad.id,pts);
        const point=pts.find((_,i)=>ok[i])??{x:squad.x,z:squad.z};
        p={point,origin,serial,until:now+(dist(squad,point)<=2?12:22+(squad.id%8))};
        this.plans.set(squad.id,p);
      }
      out.set(squad.id,{...p.point,mission:'explore-patrol',hold:dist(squad,p.point)<=2});
    }
    return out;
  }
}
