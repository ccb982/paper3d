import type {SnowField} from '../../services/map/SnowField';

export const ICE_FOOTING={
  safeSpeed:4.65, walkSpeed:3.35, fallTime:.96, immunity:2.4,
  // At a full run on bare ice, about one fall per 54 metres before recovery.
  riskPerMeter:.0185,
} as const;
type Position={x:number;y:number;z:number};
const ease=(t:number)=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};

/** Integrates the intent BEFORE CharacterCore's normal collision sweep.
 * Fall risk accrues on actual distance travelled, never on time spent running
 * into a wall. Frozen controls, jumps and rides relinquish momentum immediately. */
export class IceFooting {
  private vx=0;
  private vz=0;
  private x=0;
  private z=0;
  private previousDt=0;
  private remaining=0;
  private immune=0;
  private risk=0;
  private threshold=-1;
  private day=-1;
  private motion={x:0,y:0,speed:0};
  constructor(private random:()=>number=Math.random){}
  get fallen(){return this.remaining>0;}
  get pose(){
    return ease((ICE_FOOTING.fallTime-this.remaining)/.19)*ease(this.remaining/.33);
  }
  reset(){
    this.vx=this.vz=this.remaining=this.previousDt=0;
    this.risk=0;this.threshold=-1;
  }
  move(field:SnowField|undefined,p:Position,dt:number,dx:number,dz:number,speed:number,
    axis:number,walk:boolean,blocked:boolean){
    this.immune=Math.max(0,this.immune-dt);
    if(!field?.active||blocked||dt<=0){
      this.reset();return;
    }
    if(this.day!==field.run){this.reset();this.day=field.run;this.immune=0;}
    const s=field.sample(p.x,p.z,p.y);
    const contact=!!s&&Math.abs(p.y-s.ground-s.depth)<.22;
    const slippery=contact&&(s!.ice||field.wind>.01);
    if(!slippery&&!this.fallen){this.reset();return;}
    let dist=this.previousDt?Math.hypot(p.x-this.x,p.z-this.z):0;
    if(dist>Math.max(1.3,speed*this.previousDt*1.65)){
      this.reset();dist=0;
      if(!slippery)return;
    }
    const actual=this.previousDt?dist/this.previousDt:0;
    this.x=p.x;this.z=p.z;this.previousDt=dt;
    const steering=dx!==0||dz!==0;
    const desired=walk?Math.min(ICE_FOOTING.walkSpeed,speed*.49):speed*Math.min(1,axis);
    const fast=steering&&desired>ICE_FOOTING.safeSpeed;
    // The compressed trail grips less than powder. Wind also affects ordinary land.
    const grip=s?.ice?.93:Math.min(.88,.53+field.wind*.34);
    const slip=grip*(1-.46*Math.min(1,(s?.depth??0)*3.3))+.05*Math.min(1,(s?.compact??0)*9);
    const mag=Math.hypot(this.vx,this.vz);
    const turn=steering&&mag>.1?1-Math.max(-1,Math.min(1,(dx*this.vx+dz*this.vz)/mag)):0;
    if(!this.fallen&&fast&&actual>ICE_FOOTING.safeSpeed&&!this.immune&&slippery){
      if(this.threshold<0)this.threshold=-Math.log(Math.max(1e-10,1-this.random()));
      const excess=Math.min(2,(actual-ICE_FOOTING.safeSpeed)/2.75);
      this.risk+=dist*ICE_FOOTING.riskPerMeter*excess*(.54+.53*slip)*(1+1.55*turn);
      if(this.risk>=this.threshold){
        this.remaining=ICE_FOOTING.fallTime;this.immune=this.remaining+ICE_FOOTING.immunity;
        this.threshold=-1;this.risk=0;
      }
    }
    if(this.fallen){
      // A short uncontrolled slide, followed by a stationary recovery.
      const decay=Math.exp(-dt*(slippery?3.9:14));
      this.vx*=decay;this.vz*=decay;
      this.remaining=Math.max(0,this.remaining-dt);
      if(this.remaining<.31)this.vx=this.vz=0;
    }else{
      const k=steering?(fast?10.3-6.1*slip:14):mag>3.7?8-5.3*slip:8.1;
      const response=1-Math.exp(-dt*k);
      this.vx+=(dx*desired-this.vx)*response;
      this.vz+=(dz*desired-this.vz)*response;
    }
    const v=Math.hypot(this.vx,this.vz);
    this.motion.speed=v>.045?v:0;
    this.motion.x=this.motion.speed?this.vx/v:0;
    this.motion.y=this.motion.speed?this.vz/v:0;
    return this.motion;
  }
}