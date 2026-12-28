import { hash2 } from '../../services/map/TerrainNoise';
import { BLIZZARD, BLIZZARD_EVENT } from './Blizzard';

/** 每个普通出击日只抽一次天灾，抽签与帧率、镜头、选址重试互相独立。 */
export const METEOR = {
  chance: .4, warning: 9, flight: 4.2, near: 72,
  smokeRise: 22, smokeClear: 100, smokeEnd: 160,
  damage: 40,
} as const;
export const METEOR_EVENT = 'disaster:meteor';
type Position = {x:number; y:number; z:number};
export interface MeteorStrike extends Position {
  id: string;
  at: number;
  radius: number;
  dx: number;
  dz: number;
  rise: number;
}
export interface DisasterSite {
  observer: Position;
  ground(x:number,z:number):number;
}
export function dailyDisaster(seed:number,day:number) {
  const roll=hash2(day,0,seed+82130);
  if (roll>=METEOR.chance+BLIZZARD.chance) return null;
  const start=.10+hash2(day,1,seed+82130)*.48;
  if(roll>=METEOR.chance)return {kind:'blizzard' as const,id:BLIZZARD_EVENT+':'+day,start};
  return {
    kind: 'meteor' as const, id: METEOR_EVENT+':'+day,
    start,
    count: 5 + Math.floor(hash2(day,2,seed+82130)*3),
  };
}

/** 两颗在近区圆盘，其余在外环。均按面积随机，不看镜头、船、角色或地貌，不重抽。 */
export function meteorSites(seed:number,day:number,count:number,site:DisasterSite):MeteorStrike[] {
  const out:MeteorStrike[]=[];
  const random=(i:number,lane:number)=>hash2(day+i*127,lane,seed+82141);
  const angle=random(-1,0)*2*Math.PI;
  for(let i=0;i<count;i++){
    const local=i===0||i===3;
    const radius=local?10+random(i,0)*3:7+random(i,0)*3;
    const bearing=random(i,4)*2*Math.PI;
    const min=local?0:78, max=i===0?42:local?64:145;
    const distance=Math.sqrt(min*min+random(i,5)*(max*max-min*min));
    const x=site.observer.x+distance*Math.sin(bearing);
    const z=site.observer.z+distance*Math.cos(bearing);
    const length=65+random(i,3)*48;
    out.push({id:METEOR_EVENT+':'+day+':'+i,x,y:site.ground(x,z),z,radius,
      at:METEOR.warning+i*3+random(i,1)*1.2,
      dx:Math.sin(angle)*length,dz:Math.cos(angle)*length,rise:138+random(i,2)*45});
  }
  return out;
}

export function meteorPosition(s:MeteorStrike, remaining:number, out:Position) {
  const u=Math.min(1,Math.max(0,remaining/METEOR.flight));
  out.x=s.x+s.dx*u;
  out.z=s.z+s.dz*u;
  // Constant lateral velocity, accelerating descent. u=0 is the exact ground contact.
  out.y=s.y+s.rise*u*(1.22-.22*u);
}
export function meteorDamage(s:MeteorStrike,x:number,y:number,z:number){
  const d=Math.hypot(x-s.x,y-s.y,z-s.z)/s.radius;
  return d>=1?0:Math.round(METEOR.damage*(1-d*d));
}
function smooth(t:number){
  const a=Math.max(0,Math.min(1,t));
  return a*a*(3-2*a);
}
export function ashDensity(age:number) {
  return smooth(age/METEOR.smokeRise)*(1-smooth((age-METEOR.smokeClear)/(METEOR.smokeEnd-METEOR.smokeClear)));
}

/** A world-owned simulation. Missed frames still commit every crossed strike exactly once. */
export class DisasterDirector {
  readonly plan;
  strikes:MeteorStrike[]=[];
  age=0;
  active=false;
  impacted=0;
  finished=false;
  private waiting=0;
  constructor(private seed:number,private day:number,alreadyHit:boolean){
    this.plan=alreadyHit?null:dailyDisaster(seed,day);
    this.finished=!this.plan;
  }
  get smokeAge(){return this.impacted ? this.age-this.strikes[0].at : 0;}
  advance(dt:number, progress:number, site:()=>DisasterSite, warn:()=>void, impact:(s:MeteorStrike)=>void){
    if(this.finished||!this.plan||dt<=0||!Number.isFinite(dt))return;
    if(!this.active){
      this.waiting+=dt;
      if(this.waiting<8||progress<this.plan.start)return;
      if(progress>=.92){this.finished=true;return;}
      this.active=true;
      if(this.plan.kind==='meteor')this.strikes=meteorSites(this.seed,this.day,this.plan.count,site());
      warn();
      return;
    }
    this.age+=dt;
    if(this.plan.kind==='blizzard'){
      if(this.age>=BLIZZARD.end)this.finished=true;
      return;
    }
    while(this.impacted<this.strikes.length && this.age>=this.strikes[this.impacted].at){
      impact(this.strikes[this.impacted++]);
    }
    if(this.smokeAge>=METEOR.smokeEnd)this.finished=true;
  }
}
