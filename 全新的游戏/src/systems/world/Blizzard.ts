/** Simulation values. A single clock drives visibility, snow cover, freezing and thawing. */
export const BLIZZARD={
  chance:.30, warning:12, peak:32, ease:108, calm:132, end:154,
  freezeAt:.82, sample:.1,
} as const;
export const BLIZZARD_EVENT='disaster:blizzard';

function ramp(t:number,start:number,end:number){
  const x=Math.max(0,Math.min(1,(t-start)/(end-start)));
  return x*x*(3-2*x);
}
export function blizzardAt(age:number){
  const front=ramp(age,BLIZZARD.warning,BLIZZARD.peak)*(1-ramp(age,BLIZZARD.ease,BLIZZARD.calm));
  const gust=.5+.5*Math.sin(age*.49+1.6*Math.sin(age*.22));
  const wind=front*(.78+.22*gust);
  const snow=ramp(age,14,57)*(1-ramp(age,BLIZZARD.calm,BLIZZARD.end));
  const ice=ramp(age,16,43)*(1-ramp(age,119,149));
  return {wind,snow,ice,solid:ice>=BLIZZARD.freezeAt};
}

export type ColdKind='player'|'unit'|'stationary';
const rates={
  player:{time:17,hold:2.4},unit:{time:12,hold:3.6},stationary:{time:9,hold:5},
};
export class ColdState {
  exposure=0;
  freezeCount=0;
  private warmTime=0;
  private wind=0;
  remaining=0;
  sheltered=false;
  private recovery=0;
  private readonly seconds:number;
  private readonly hold:number;
  constructor(kind:ColdKind,variation=.5){
    this.seconds=rates[kind].time*(.75+.5*variation);
    this.hold=rates[kind].hold;
  }
  get frozen(){return this.remaining>0;}
  get speed(){return this.frozen?0:this.sheltered?1:Math.max(.25,1-.20*this.wind-.55*this.exposure-.035*this.freezeCount*Math.max(this.wind,this.exposure));}
  get freezeDamageRatio(){return Math.min(.15,.035+.025*Math.max(0,this.freezeCount-1));}
  /** Returns the fraction of max HP lost only on a new freeze, never every sample. */
  step(dt:number,wind:number,sheltered:boolean):number{
    this.sheltered=sheltered;
    this.wind=wind;
    if(sheltered){
      this.warmTime+=dt;
      if(this.warmTime>=5-1e-8){this.freezeCount=Math.max(0,this.freezeCount-1);this.warmTime=0;}
    }else this.warmTime=0;
    if(this.frozen){
      this.remaining=Math.max(0,this.remaining-dt*(sheltered?4:1));
      if(!this.frozen){this.exposure=.1;this.recovery=3;}
      return 0;
    }
    this.recovery=Math.max(0,this.recovery-dt);
    if(sheltered||wind<.25||this.recovery>0){
      this.exposure=Math.max(0,this.exposure-dt*(sheltered?.36:.16));
      return 0;
    }
    this.exposure=Math.min(1,this.exposure+dt*wind/this.seconds);
    if(this.exposure===1){
      this.freezeCount=Math.min(8,this.freezeCount+1);
      this.remaining=Math.min(12,this.hold+1.6*(this.freezeCount-1));
      return this.freezeDamageRatio;
    }
    return 0;
  }
}
