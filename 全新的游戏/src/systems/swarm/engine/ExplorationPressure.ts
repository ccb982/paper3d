// 白昼探索压力：只产任务数据，实际发令仍由 EngineBridge / OrderWriter 完成。
import type { LiveSquad } from './EngineBridge';
import type { Pt } from './Positions';
import {waveIndexAt,waveAgeSeconds,FINAL_WAVE} from '../../../core/DayLength';
import {attackDesireAt} from '../PostureFn';

export type ExplorationSite = Pt & { id:string; kind:'chest'|'relay' };
export type ExplorationMission = 'explore-patrol'|'explore-guard'|'explore-pursuit'|'explore-advance'|'harass';
export type ExplorationOrder = Pt & { mission:ExplorationMission; hold:boolean };
type Lease = { point:Pt; origin:Pt; until:number; site?:string; serial:number };
const dist=(a:Pt,b:Pt)=>Math.hypot(a.x-b.x,a.z-b.z);
const polar=(p:Pt,a:number,r:number)=>({x:p.x+Math.cos(a)*r,z:p.z+Math.sin(a)*r});
export const HARASS_INTERVAL=65;
export const HARASS_HOLD=18;

/** 每波前段（默认两分钟，随波次压缩）是集中袭击窗口，其余时间维持小队间隔骚扰。 */
export function raidGroupLimit(progress:number):number {
  const wave=waveIndexAt(progress);
  return wave===0?0:wave<FINAL_WAVE&&waveAgeSeconds(progress)<120 ? wave+1 : 1;
}

/** 角色和舰船共用编制。开局环舰巡逻，后续按波次留出角色组，
 *  可用队伍至少两组时总是留一组给舰船，最后总攻也不放弃角色。 */
export function pursuitGroupLimit(count:number,progress:number,separation:number):number {
  if(count<=0)return 0;
  const wave=waveIndexAt(progress);
  if(wave===0)return 0;
  if(separation<24)return 1;
  return Math.min(Math.max(1,count-1),Math.max(1,Math.ceil(count*.4)),wave+1);
}

/** 开局巡逻只分配现役队伍，保留日编制给后面的波次。
 * 每次队伍消失/舰船换位，重新按等角度环分摊；最近且可达的队伍补空位。 */
export class OpeningPatrol {
  private slots=new Map<number,{angle:number,point:Pt,until:number,leg:number}>();
  private signature='';
  private ship?:Pt;
  reset(){this.slots.clear();this.signature='';this.ship=undefined;}
  update(now:number,squads:readonly LiveSquad[],ship:Pt,
    reach:(id:number,pts:readonly Pt[])=>boolean[]):Map<number,ExplorationOrder>{
    const out=new Map<number,ExplorationOrder>();
    const sorted=[...squads].filter(s=>s.alive>0).sort((a,b)=>a.id-b.id);
    const signature=sorted.map(s=>s.id).join(',');
    const changed=signature!==this.signature||!this.ship||dist(ship,this.ship)>8;
    const points=(angle:number,leg:number):Pt[]=>{
      const radii=leg%2===0?[65,85,100,48]:[88,62,105,48];
      const sign=leg%2===0?1:-1,angles=[angle+sign*.09,angle,angle-sign*.20,angle+sign*.35,angle-sign*.35];
      return radii.flatMap(r=>angles.map(a=>polar(ship,a,r)));
    };
    if(changed){
      this.signature=signature;this.ship={...ship};this.slots.clear();
      const remaining=[...sorted];
      for(let index=0;index<sorted.length;index++){
        const angle=Math.PI/8+index*Math.PI*2/sorted.length;
        const pts=points(angle,index%2),anchor=pts[0];
        remaining.sort((a,b)=>dist(a,anchor)-dist(b,anchor));
        let found=-1,point:Pt|undefined;
        for(let j=0;j<Math.min(6,remaining.length);j++){
          const ok=reach(remaining[j].id,pts);
          const k=ok.findIndex(Boolean);
          if(k>=0){found=j;point=pts[k];break;}
        }
        if(found<0){found=0;point={x:remaining[0].x,z:remaining[0].z,y:remaining[0].y};}
        const s=remaining.splice(found,1)[0];
        this.slots.set(s.id,{angle,point:point!,leg:index%2,until:now+20});
      }
    }
    for(const s of sorted){
      const slot=this.slots.get(s.id);if(!slot)continue;
      if(!changed&&(now>=slot.until||(dist(s,slot.point)<2.5&&slot.until-now<15&&slot.until-now>5))){
        const pts=points(slot.angle,slot.leg+1),ok=reach(s.id,pts);
        const next=pts.find((p,i)=>ok[i]&&dist(s,p)>7);
        if(next){slot.point=next;slot.leg++;}
        slot.until=now+(next?20:5);
      }
      out.set(s.id,{...slot.point,mission:'explore-patrol',hold:dist(s,slot.point)<2.5});
    }
    return out;
  }
}

export class PlayerPressure {
  private orders=new Map<number,{point:Pt,anchor:Pt,until:number}>();
  private failed=new Map<number,number>();
  reset(){this.orders.clear();this.failed.clear();}
  update(now:number,squads:readonly LiveSquad[],player:Pt,ship:Pt,progress:number,
    pointFor:(s:LiveSquad,target:Pt)=>Pt|null):Map<number,ExplorationOrder>{
    const out=new Map<number,ExplorationOrder>();
    const live=new Map(squads.map(s=>[s.id,s]));
    const limit=pursuitGroupLimit(squads.length,progress,dist(player,ship));
    const ordered=[...squads].sort((a,b)=>Number(!this.orders.has(a.id))-Number(!this.orders.has(b.id))+ (dist(a,player)-dist(b,player))*.01);
    let scans=4;
    for(const s of ordered){
      if(out.size>=limit||s.alive<=0||(s.hpRatio??1)<.2)continue;
      let r=this.orders.get(s.id);
      const stale=!r||dist(r.anchor,player)>4||Math.abs((r.anchor.y??0)-(player.y??0))>1.5||now>=r.until;
      if(stale){
        if((this.failed.get(s.id)??0)>now)continue;
        if(scans<=0){
          // Keep the last valid movement order during the staggered scan; never
          // bounce a pursuit back to patrol just because the per-tick cap was hit.
          if(r&&dist(r.anchor,player)<12)out.set(s.id,{...r.point,mission:'explore-pursuit',hold:dist(s,r.point)<1.2});
          continue;
        }
        scans--;
        const p=pointFor(s,player);
        if(!p){this.orders.delete(s.id);this.failed.set(s.id,now+3);continue;}
        r={point:p,anchor:{...player},until:now+3};this.orders.set(s.id,r);
      }
      if(r)out.set(s.id,{...r.point,mission:'explore-pursuit',hold:dist(s,r.point)<1.2});
    }
    for(const id of this.orders.keys())if(!out.has(id))this.orders.delete(id);
    for(const id of this.failed.keys())if(!live.has(id))this.failed.delete(id);
    return out;
  }
}

export class ExplorationPressure {
  private plans=new Map<number,Lease>();
  private staging=new Map<number,{point:Pt;ship:Pt;radius:number;until:number}>();
  private raids=new Map<number,{id:number;point:Pt;arrived?:number;ship:Pt}>();
  private lastWave=-1;
  private nextRaid=0;
  private previousRaid?:number;
  private started=false;
  reset(){this.plans.clear();this.staging.clear();this.raids.clear();this.lastWave=-1;this.nextRaid=0;this.previousRaid=undefined;this.started=false;}

  /** No player position enters this controller. Only world sites, independent squads and ship. */
  update(now:number, squads:readonly LiveSquad[], ship:Pt, sites:readonly ExplorationSite[],
    reach:(id:number,pts:readonly Pt[])=>boolean[], shipPoint:(s:LiveSquad)=>Pt|null,
    coverScore?:(p:Pt)=>number,progress=0):Map<number,ExplorationOrder>{
    const out=new Map<number,ExplorationOrder>();
    const live=new Map(squads.map(s=>[s.id,s]));
    for(const id of this.plans.keys())if(!live.has(id))this.plans.delete(id);
    const wave=waveIndexAt(progress),groupLimit=raidGroupLimit(progress);
    if(!this.started){this.started=true;this.nextRaid=now+15;}
    if(wave!==this.lastWave){
      if(wave>0)this.nextRaid=now; // 五分钟边界立刻发令；新兵到齐后补满袭击组。
      this.lastWave=wave;
    }
    for(const [id,r] of this.raids){
      const s=live.get(id);
      if(!s || dist(r.ship,ship)>12 || (r.arrived!==undefined&&now-r.arrived>=HARASS_HOLD) ||
        (s.stillS??0)>25 && dist(s,r.point)>5){
        this.previousRaid=id;this.raids.delete(id);
        if(groupLimit===1)this.nextRaid=Math.max(this.nextRaid,now+15);
      }else if(dist(s,r.point)<=((s.range??0)>10?3:1.2) && r.arrived===undefined)r.arrived=now;
    }
    // 攻势窗口结束，剩余小队回巡逻，保留第一支继续施压。
    if(this.raids.size>groupLimit){
      let keep=groupLimit;
      for(const id of this.raids.keys())if(keep--<=0)this.raids.delete(id);
    }
    if(this.raids.size<groupLimit && now>=this.nextRaid){
      const candidates=squads.filter(s=>!this.raids.has(s.id)&&s.alive>0&&(s.hpRatio??1)>.25).sort((a,b)=>
        (a.id===this.previousRaid?90:0)-(b.id===this.previousRaid?90:0)
        +(groupLimit>1?b.alive-a.alive:a.alive-b.alive)*12+((a.range??0)>10?-40:0)-((b.range??0)>10?-40:0)
        +dist(a,ship)-dist(b,ship));
      let sent=0;
      for(const s of candidates.slice(0,groupLimit*4)){
        if(this.raids.size>=groupLimit)break;
        const p=shipPoint(s);
        if(!p)continue;
        this.raids.set(s.id,{id:s.id,point:p,ship:{...ship}});sent++;
        const old=this.plans.get(s.id);
        this.plans.set(s.id,{origin:old?.origin??{x:s.x,z:s.z},point:{x:s.x,z:s.z},until:now,serial:old?.serial??0});
      }
      if(groupLimit>1)this.nextRaid=now+5;
      else if(sent)this.nextRaid=now+HARASS_INTERVAL;
      else if(candidates.length)this.nextRaid=now+3;
    }
    for(const r of this.raids.values())out.set(r.id,{...r.point,mission:'harass',hold:r.arrived!==undefined});

    // 第一波开始，全体非追击/袭舰战斗队向舰外围集结，不再留在远处原地巡逻。
    // 集结环随攻击欲望不断收缩；仍使用原有可达性和命令出口。
    if(wave>0){
      const desire=attackDesireAt(progress);
      for(const id of this.staging.keys())if(!live.has(id))this.staging.delete(id);
      for(const squad of squads){
        if(out.has(squad.id))continue;
        const r=Math.max(12+(1-desire)*52,Math.min(35,(squad.range??2)*.65));
        let plan=this.staging.get(squad.id);
        if(!plan||Math.abs(plan.radius-r)>5||dist(plan.ship,ship)>8||now>=plan.until){
          const a=Math.atan2(squad.z-ship.z,squad.x-ship.x),pts:Pt[]=[];
          for(const rad of [r,r+8,r+16])for(const turn of [0,.45,-.45,.9,-.9,1.6,-1.6,Math.PI])pts.push(polar(ship,a+turn,rad));
          const ok=reach(squad.id,pts);
          const point=pts.find((_,i)=>ok[i])??plan?.point??{x:squad.x,y:squad.y,z:squad.z};
          plan={point,ship:{...ship},radius:r,until:now+8+squad.id%4};
          this.staging.set(squad.id,plan);
        }
        out.set(squad.id,{...plan.point,mission:'explore-advance',hold:dist(squad,plan.point)<=3});
      }
      return out;
    }
    const known=new Map(sites.map(s=>[s.id,s]));
    const used=new Set<string>();
    for(const [id,p] of this.plans){
      if(out.has(id))continue;
      if(p.site && !known.has(p.site)){p.site=undefined;p.until=now;}
      if(p.site)used.add(p.site);
    }
    const limit=Math.floor((squads.length-this.raids.size)/3);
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
