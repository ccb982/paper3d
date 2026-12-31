// 使用机器人蹲起/跳跃的同一条髋、膝、脊柱和肩关节标定路径。
// squatCommon 只有数学函数，游戏不初始化实验室的 World、控制器和调试全局变量。
import {samplePPath} from '../../../../stickman-lab-v3/src/core/command/squatCommon';

export const rabbitStance=samplePPath;
export const REST_CENTER=1.14;
export const STEP=1/120;
export const TAU=Math.PI*2;
const gravity=9.81;
const fastDepth=.60,airDepth=.12;
const clamp=(x:number,a:number,b:number)=>Math.max(a,Math.min(b,x));
export function smooth(t:number){
  const u=clamp(t,0,1);
  return u*u*(3-2*u);
}

export type HopPhase='gather'|'launch'|'air'|'land'|'hold'|'rise2'|'fall'|'roll';
export interface RabbitPose {
  depth:number; clearance:number; roll:number; lean:number; tuck:number; impact?:number;
}

export function centerHeight(depth:number){
  // 将仿真人的髋、膝屈曲量映射到短腿；压低躯干时脚掌始终留在地面。
  const q=samplePPath(depth);
  return REST_CENTER-.318*(1-Math.cos((q.hip-q.knee)*.5));
}

/** 滚动时采用足、收起的前掌、团身和头部的支撑包络。
 *  旋转中心会随当前触地点升降，脚掌重新成为最低点后才能交回跳跃。 */
export function supportHeight(depth:number,roll:number){
  const h=centerHeight(depth);
  if(!roll)return h;
  const s=Math.abs(Math.sin(roll)),c=Math.cos(roll);
  const foot=(h-.16)*c+.30*s+Math.hypot(.24*s,.16*c);
  const torso=.15*c+Math.hypot(.63*s,.64*c);
  const head=-.80*c+Math.hypot(.71*s,.58*c);
  return Math.max(foot,torso,head);
}

/** RiseCommandV2 的离地、触地、吸收、双脚保持和再起立顺序。
 *  兔子只解算质心、脚底接触和翻滚轴，不假设人形骨架的质量和关节长度。
 *  连续推进使用固定步长，所有距离以米计。 */
export class RabbitMotion implements RabbitPose {
  phase:HopPhase='gather';
  x=0;z=0;
  depth=0;clearance=0;roll=0;lean=0;tuck=0;
  impact=0;
  landings=0;
  hops=0;
  recoveries=0;
  private age=0;
  private vx=0;
  private vy=0;
  private vz=0;
  private spin=0;
  private direction=1;
  private launchDepth=.84;
  private startDepth=0;
  private absorb=.35;
  private slowTime=0;
  private untilNextHop=false;
  private fallHeight=0;
  private fallDepth=0;
  private fallTime=0;

  get rolling(){return this.phase==='roll'||this.phase==='fall'}
  get canFall(){return !this.untilNextHop&&!this.rolling}
  get supported(){return !this.rolling&&this.phase!=='air'&&this.clearance===0}

  private enter(phase:HopPhase){this.age=0;this.phase=phase}

  knock(side:number){
    if(!this.canFall)return false;
    this.untilNextHop=true;
    // 留出一整圈的距离。腾空中击倒保留竖向动量，不会吸回地面。
    this.direction=Math.abs(this.x)>.28?-Math.sign(this.x):side>=0?1:-1;
    this.fallDepth=this.depth;
    this.fallTime=0;
    this.fallHeight=centerHeight(this.depth)+this.clearance;
    this.vz*=.14;
    this.vy=Math.max(-3,this.vy*.43)+1.15;
    // 预估落到肩侧所需时间，高空受击时减小侧向冲量，避免滚出取景框。
    const time=(this.vy+Math.sqrt(this.vy**2+2*gravity*(this.fallHeight-.55)))/gravity;
    this.vx=this.direction*Math.min(2.65,(1.23-this.direction*this.x)/time);
    this.spin=5.45;
    this.enter('fall');
    return true;
  }

  private stepTumble(dt:number){
    const d=this.direction;
    this.fallTime+=dt;
    this.depth=this.fallDepth+(.73-this.fallDepth)*smooth(this.fallTime/.18);
    this.tuck=Math.min(1,this.tuck+dt*9);
    this.lean*=Math.exp(-14*dt);
    let a=Math.abs(this.roll);
    if(this.phase==='fall'){
      this.fallHeight+=this.vy*dt-.5*gravity*dt*dt;
      this.vy-=gravity*dt;
      // 先落到肩侧，空中翻到侧身后等待接触。
      a+=Math.min(this.spin,(1.57-a)*6)*dt;
      this.x+=this.vx*dt;this.z+=this.vz*dt;
      const bottom=supportHeight(this.depth,a);
      this.clearance=Math.max(0,this.fallHeight-bottom);
      if(this.vy<0&&this.clearance===0){
        this.spin=clamp(5.3+Math.abs(this.vy)*.44,5.5,8.5);
        this.impact=1;this.vy=0;this.enter('roll');
      }
    }else{
      // 肩背受力带动滚动，临近脚掌时制动；沿接触弧长平移。
      const remaining=TAU-a;
      this.spin+=((remaining<1.05?3.15:7.35)-this.spin)*(1-Math.exp(-9*dt));
      const da=Math.min(remaining,this.spin*dt);
      this.x+=d*da*Math.min(.72,supportHeight(this.depth,a))*.85;
      a+=da;
      this.tuck=smooth((TAU-a)/1.35);
      if(a>=TAU-1e-7){
        this.roll=0;this.recoveries++;
        this.contact(3.2);
        return;
      }
    }
    this.roll=-d*a;
  }

  private contact(speed:number){
    this.clearance=this.vx=this.vy=this.vz=0;
    this.impact=clamp(speed/4,.35,1);
    this.startDepth=this.depth;
    this.absorb=clamp(Math.max(this.depth+.055,.26+speed*.048),.3,.84);
    this.landings++;
    this.enter('land');
  }

  private launch(){
    // 由已蓄的腿部弹性能决定离地速度，落点只用于解水平初速度。
    this.vy=(REST_CENTER-centerHeight(this.launchDepth))*15.7;
    const airTime=2*this.vy/gravity;
    const side=Math.abs(this.x)<.45?(this.hops%2===0?1:-1):-Math.sign(this.x);
    const target=side*(1.35+2.63*(.5+.5*Math.cos(this.hops*2.41)));
    this.vx=clamp((target-this.x)/airTime,-6.8,6.8);
    this.vz=(Math.sin(1.94*this.hops+.6)*1.12-this.z)/airTime;
    this.hops++;this.untilNextHop=false;this.enter('air');
  }

  step(dt:number){
    this.age+=dt;
    this.impact*=Math.exp(-9*dt);
    if(this.rolling){this.stepTumble(dt);return}
    const t=this.age;
    switch(this.phase){
      case 'gather':{
        this.depth=this.launchDepth*smooth(t/.25);
        if(t>=.25){
          // RiseCommandV2 用反解平滑曲线的时间分隔慢起与快速蹬伸。
          let lo=0,hi=1;
          for(let i=0;i<18;i++){
            const mid=(lo+hi)*.5;
            if(smooth(mid)<1-fastDepth/this.launchDepth)lo=mid;else hi=mid;
          }
          this.slowTime=hi*.30;
          this.enter('launch');
        }
        break;
      }
      case 'launch':
        this.depth=t<this.slowTime?this.launchDepth*(1-smooth(t/.30)):
          fastDepth*(1-smooth((t-this.slowTime)/.13));
        if(this.depth<=0)this.launch();
        break;
      case 'air':
        this.x+=this.vx*dt;this.z+=this.vz*dt;
        this.clearance+=this.vy*dt-.5*gravity*dt*dt;this.vy-=gravity*dt;
        this.depth=airDepth*smooth(t/.095);
        this.tuck=.52*smooth(t/.13)*smooth((this.vy+3.8)/2.3);
        if(this.clearance<=0&&this.vy<0)this.contact(-this.vy);
        break;
      case 'land':{
        const u=Math.min(1,t/.145);
        this.depth=this.startDepth+(this.absorb-this.startDepth)*(1-(1-u)**2);
        this.tuck*=Math.exp(-30*dt);
        if(u>=1)this.enter('hold');
        break;
      }
      case 'hold':
        if(t>=.12)this.enter('rise2');
        break;
      case 'rise2':
        this.depth=this.absorb*(1-smooth(t/.24));
        if(t>=.27){
          this.launchDepth=.79+.096*Math.cos(this.hops*2.18);
          this.enter('gather');
        }
        break;
    }
    this.lean+=(-this.vx*.027-this.lean)*(1-Math.exp(-11*dt));
  }
}
