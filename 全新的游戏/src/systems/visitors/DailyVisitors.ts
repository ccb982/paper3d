import type { GameSession } from '../../core/Session';
import { VISITORS } from '../../config/visitors';
import { hash2 } from '../../services/map/TerrainNoise';
export const DAILY_VISITOR_MIN=1,DAILY_VISITOR_MAX=3;
export const ROOM_VISITOR_CHANCE=.2;
const PREFIX='dailyVisitor:';
export class DailyVisitors {
  readonly claims=new Map<string,string>();
  readonly seen=new Set<string>();
  readonly finished=new Set<string>();
  readonly limit:number;
  constructor(private readonly session:GameSession,readonly day:number,private readonly save:()=>void){
    this.limit=DAILY_VISITOR_MIN+Math.floor(hash2(day,13,session.meta.seed+78621)*(DAILY_VISITOR_MAX-DAILY_VISITOR_MIN+1));
    const flags=session.story.flags;
    for(const key of Object.keys(flags)){
      if(!key.startsWith(PREFIX))continue;
      if(flags[key]!==day){delete flags[key];continue;}
      const value=key.slice(PREFIX.length),i=value.lastIndexOf('/');
      if(value.startsWith('claim/')&&i>6){
        const site=value.slice(6,i),id=value.slice(i+1);
        if(site.startsWith('room:'))this.claims.set(site,id);
        else delete flags[key]; // 旧的主动登舰安排不再恢复。
      }
      else if(value.startsWith('seen/'))this.seen.add(value.slice(5));
      else if(value.startsWith('finished/'))this.finished.add(value.slice(9));
    }
    // 旧版当日可能已分配主动登舰或额外 NPC；优先保留已见过的房间居民。
    const entries=[...this.claims].sort((a,b)=>Number(this.seen.has(b[1]))-Number(this.seen.has(a[1])));
    for(const [site,id] of entries.slice(this.limit)){
      this.claims.delete(site);
      delete flags[PREFIX+'claim/'+site+'/'+id];
    }
    const assigned=new Set(this.claims.values());
    for(const id of this.seen)if(!assigned.has(id)){this.seen.delete(id);delete flags[PREFIX+'seen/'+id];}
    for(const id of this.finished)if(!assigned.has(id)){this.finished.delete(id);delete flags[PREFIX+'finished/'+id];}
  }
  get full(){return this.seen.size>=this.limit;}
  get assignedAll(){return this.claims.size>=this.limit;}
  private write(key:string){this.session.story.flags[PREFIX+key]=this.day;this.save();}
  roomRoll(bx:number,bz:number){return hash2(bx,bz,this.session.meta.seed+this.day*7919+92831)<ROOM_VISITOR_CHANCE;}
  claim(key:string,bx:number,bz:number):string|null{
    if(!key.startsWith('room:'))return null;
    const old=this.claims.get(key);
    if(old){
      const flag=VISITORS.find(v=>v.id===old)?.visitConsumedDayFlag;
      return this.finished.has(old)||(flag&&this.session.story.flags[flag]===this.day)||(this.full&&!this.seen.has(old))?null:old;
    }
    if(this.full||this.assignedAll)return null;
    const used=new Set(this.claims.values());
    const free=VISITORS.filter(v=>!used.has(v.id)&&(!v.visitConsumedDayFlag||this.session.story.flags[v.visitConsumedDayFlag]!==this.day));
    if(!free.length)return null;
    const id=free[Math.floor(hash2(bx,bz,this.session.meta.seed+this.day*3877+59431)*free.length)].id;
    this.claims.set(key,id);this.write('claim/'+key+'/'+id);return id;
  }
  markSeen(id:string):boolean{
    if(this.seen.has(id))return true;
    if(this.full)return false;
    this.seen.add(id);this.write('seen/'+id);return true;
  }
  finish(id:string){if(this.finished.has(id))return;this.finished.add(id);this.write('finished/'+id);}
}
