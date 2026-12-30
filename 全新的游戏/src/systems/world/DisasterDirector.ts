import { hash2 } from '../../services/map/TerrainNoise';
import { BLIZZARD, BLIZZARD_EVENT } from './Blizzard';

/** 每个普通出击日只抽一次天灾，抽签与帧率、镜头、选址重试互相独立。 */
export const METEOR = {
  chance: .4, warning: 9, flight: 4.2, near: 72,
  smokeRise: 22, smokeClear: 100, smokeEnd: 160,
  damage: 40, scorchSeconds:42, poisonSeconds:118, poisonRadius:8, poisonHeight:6,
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
/** Authored game-effect envelope. The same parameters drive the fog lease and
 * the damage field; no separate visual timer or grid solver. */
export function meteorPoisonProfile(t:number){
  if(t<=0||t>=METEOR.poisonSeconds)return {radius:0,density:0};
  const growth=smooth(t/44),fade=smooth((t-76)/(METEOR.poisonSeconds-76));
  return {radius:(.36+(METEOR.poisonRadius-.36)*growth)*(1-.65*fade),
    density:smooth((t-3.5)/21)*(1-fade)};
}
export function meteorPoisonDensityAt(s:MeteorStrike,t:number,x:number,z:number,fog=meteorPoisonProfile(t)):number{
  if(fog.density<=0||fog.radius<=0)return 0;
  const ratio=Math.hypot(x-s.x,z-s.z)/(s.radius*fog.radius);
  return fog.density*(1-smooth((ratio-.54)/.46));
}
export function poisonTickDamage(maxHp:number,density:number){
  return density>=.08?Math.max(1,maxHp*.03*density):0;
}
/** Local post-impact hazard, independent of rendering and camera. Ground is sampled
 * after excavation; roof/floor strata and airborne targets are gated separately. */
export function meteorHazards(strikes:readonly MeteorStrike[],age:number,x:number,y:number,z:number,ground:(x:number,z:number)=>number){
  let scorch=false,poisonDensity=0,foot:number|undefined;
  for(const s of strikes){
    const t=age-s.at;
    if(t<0||t>=METEOR.poisonSeconds)continue;
    const d=Math.hypot(x-s.x,z-s.z)/s.radius;
    const fog=meteorPoisonProfile(t);
    if(d>Math.max(t<METEOR.scorchSeconds?1.15:0,fog.radius))continue;
    foot??=ground(x,z);
    const h=y-foot;
    if(h<-.65||h>METEOR.poisonHeight)continue;
    if(t<METEOR.scorchSeconds&&d<=1.15&&h<=.85)scorch=true;
    if(fog.radius>0&&d<fog.radius){
      const vertical=1-smooth((h-3)/(METEOR.poisonHeight-3));
      poisonDensity=Math.max(poisonDensity,meteorPoisonDensityAt(s,t,x,z,fog)*vertical);
    }
  }
  return {scorch,poison:poisonDensity>=.08,poisonDensity};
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
  plan:ReturnType<typeof dailyDisaster>;
  private forcedSequence=0;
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
  /** Debug invokes the same warning/flight/impact pipeline, replacing only a pending or finished event. */
  force(kind:'meteor'|'blizzard',site:()=>DisasterSite,warn:()=>void):boolean {
    if(this.active&&!this.finished)return false;
    const salt=++this.forcedSequence*17389;
    this.plan=kind==='meteor'?{kind,id:METEOR_EVENT+':'+this.day,start:0,count:5+Math.floor(hash2(this.day,2,this.seed+salt)*3)}:{kind,id:BLIZZARD_EVENT+':'+this.day,start:0};
    this.age=0;this.impacted=0;this.waiting=0;this.finished=false;this.active=true;
    this.strikes=kind==='meteor'?meteorSites(this.seed+salt,this.day,this.plan.kind==='meteor'?this.plan.count:5,site()):[];
    warn();return true;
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
