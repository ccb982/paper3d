// 飞轮和弹簧拨片共用一个固定步长。角度单位 rad，顺时针为正，零位在正上方。
export const TAU = Math.PI*2;
const STEP=1/360;
const clamp=(x:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,x));
const mod=(x:number,n:number)=>((x%n)+n)%n;

// 与盘面绘制同源。销钉离中心 237，拨片支点离中心 275。
export const PIN_R=237, PIVOT=275, TONGUE=55, PIN_SIZE=7;
const RELEASE_AT=Math.acos((PIVOT**2+PIN_R**2-(TONGUE+PIN_SIZE)**2)/(2*PIVOT*PIN_R));
const SPRING=3600, DAMPING=38, INERTIA_RATIO=.0007;
const SETTLE_TIME=.36;
const LIMIT=38;
const INITIAL_RATE=.8, ACCELERATION=.125, RAMP_TIME=16;

/** 发力条以单程为单位，整单共用一个时钟。积分扫速后才取相位，变速时游标不会跳。 */
export class PrintingPower {
  private time=0;
  get rateMultiplier() {
    return 1+Math.min(this.time,RAMP_TIME)*ACCELERATION/INITIAL_RATE;
  }
  get value() {
    // 单程开始约 1.25 秒，16 秒后约 0.36 秒。转向处稍缓，便于踩准高点。
    const ramp=Math.min(RAMP_TIME,this.time);
    const phase=INITIAL_RATE*this.time+ACCELERATION*ramp*(this.time-ramp/2);
    const t=1-Math.abs(phase%2-1);
    return t*(.55+.45*t*(3-2*t));
  }
  step(seconds:number) {
    if(seconds>0 && Number.isFinite(seconds))this.time+=seconds;
  }
}

export class PrintingWheel {
  angle=0;
  velocity=0;
  pointer=0;
  wear=0;
  broken=false;
  private pointerSpeed=0;
  private contact=0;
  private remainder=0;
  private count=6;
  private gripping=false;
  private sinceMove=0;
  private inputTravel=0;
  private quiet=0;
  private pushed=false;
  private overload=false;

  get held(){return this.gripping;}
  get moving(){return Math.abs(this.velocity)>.0001 || Math.abs(this.pointerSpeed)>.06;}
  get engaged(){return this.pushed || this.inputTravel>.035;}
  get restProgress(){return this.held || !this.engaged ? 0 : Math.min(1,this.quiet/SETTLE_TIME);}
  get settled(){return this.restProgress===1;}
  get active(){return this.held || this.moving || (this.engaged && !this.settled);}

  /** 换盘面保留机械位置，不把上一轮的输入或等待时间带到下一轮。 */
  prepare(count:number, overload=false) {
    this.count=count;
    this.overload=overload;
    this.inputTravel=this.quiet=this.remainder=0;
    this.pushed=false;
    this.gripping=false;
  }

  grab():boolean {
    if(this.broken || this.held)return false;
    this.gripping=true;
    this.quiet=this.sinceMove=0;
    return true;
  }

  /** 手指抓紧时是无滑移约束。用最近几十毫秒的角速度估算松手动量。
   *  手指靠近轮缘时力臂更长，快速补拨更容易向轮盘传递动量。 */
  drag(delta:number, seconds:number, radius=1):void {
    if(!this.gripping || this.broken || !Number.isFinite(delta) || !delta)return;
    const dt=clamp(seconds,.003,.12);
    const arm=clamp(radius,.15,1);
    const speed=clamp(delta/dt,-LIMIT,LIMIT);
    const gain=1-Math.exp(-dt*(12+32*arm*arm));
    this.velocity+=(speed-this.velocity)*gain;
    this.sinceMove=0;
    this.inputTravel+=Math.abs(delta);
    // 慢帧或快速大角度甩动也不能穿过销钉。
    const steps=Math.ceil(Math.abs(delta)/.045);
    for(let i=0;i<steps;i++){
      this.angle=mod(this.angle+delta/steps,TAU);
      this.pinContact(true);
    }
    this.stress(Math.abs(delta));
  }

  release():void {
    // 单击时的细小抖动不应把静止的盘面甩出去，或累计成一次新的拨动。
    if(this.gripping && !this.engaged){
      this.inputTravel=0;
      this.velocity=0;
    }
    this.gripping=false;
  }

  /** 单次沿轮缘施加切向冲量。反向冲量先抵消已有角动量，不指定目标角度。
   * 以转动惯量为单位，低档轻推，高档甩出；限速后多余的冲量仍由转轴承受。 */
  strike(direction:-1|1,power:number):boolean {
    if(this.broken || this.held || !Number.isFinite(power))return false;
    const impulse=2.4+22*clamp(power,0,1)**1.4;
    this.velocity=clamp(this.velocity+direction*impulse,-LIMIT,LIMIT);
    this.pushed=true;
    this.quiet=0;
    this.stress(impulse*.18);
    return true;
  }

  /** 只有报价锁定、材料不足时继续强行转动才会损坏轴承。按做功累计，不依赖事件频率。 */
  private stress(travel:number) {
    if(!this.overload || this.broken)return;
    this.wear=Math.min(100,this.wear+travel*Math.max(0,Math.abs(this.velocity)-7)*.17);
    if(this.wear>=100) {
      this.broken=true;
      this.gripping=false;
      this.velocity*=.38;
      this.contact=0;
      this.quiet=0;
    }
  }

  /** 轮缘销钉推开弹簧拨片。约束在拨片尖端脱开，反向拨动时沿原接触面卸力。
   *  返回拨片施加给飞轮的反力矩，低速撞上销钉时可能退回上一格。 */
  private pinContact(held:boolean):number {
    if(this.broken)return 0;
    const phase=mod(this.angle,TAU/this.count)-Math.PI/this.count;
    if(Math.abs(phase)>RELEASE_AT) { this.contact=0;return 0; }
    const x=PIN_R*Math.sin(phase),y=PIVOT-PIN_R*Math.cos(phase);
    const gap=PIN_SIZE+4;
    if(!this.contact){
      // 在销钉刚进入拨片的作用半径时记录它位于哪侧。回弹退回时
      // 不能根据刚反向的速度重选接触面，否则会凭空注入弹簧能量。
      this.contact=-Math.sign(x)||Math.sign(this.velocity)||1;
    }
    const dir=this.contact;
    const deflection=Math.atan2(dir*x+gap,y);
    if(deflection<0)return 0;
    if(dir*this.pointer>deflection+.001)return 0;
    this.pointer=dir*deflection;
    const ratio=PIN_R*(y*Math.cos(phase)-(x+dir*gap)*Math.sin(phase))/(y*y+(x+dir*gap)**2);
    // 单向非弹性接触，拨片惯量折算到盘轴，手持时由手承担冲量。
    const impact=Math.max(0,dir*(ratio*this.velocity-this.pointerSpeed));
    if(!held)this.velocity-=dir*impact*INERTIA_RATIO*ratio/(1+INERTIA_RATIO*ratio*ratio);
    this.pointerSpeed=clamp(ratio*this.velocity,-24,24);
    return -dir*INERTIA_RATIO*ratio*Math.max(0,SPRING*deflection+DAMPING*dir*this.pointerSpeed);
  }

  step(seconds:number):void {
    if(!(seconds>0) || !Number.isFinite(seconds))return;
    this.remainder+=seconds;
    while(this.remainder+1e-10>=STEP){
      this.remainder-=STEP;
      this.pointerSpeed-=STEP*(SPRING*this.pointer+DAMPING*this.pointerSpeed);
      this.pointer+=STEP*this.pointerSpeed;
      const reaction=this.pinContact(this.gripping);
      if(this.gripping){
        this.sinceMove+=STEP;
        if(this.sinceMove>.034)this.velocity*=Math.exp(-52*STEP);
        if(Math.abs(this.velocity)<.02)this.velocity=0;
        continue;
      }
      // 库仑摩擦、轴承粘滞阻力和风阻。静摩擦钳住零速，防止数值震荡。
      const v=this.velocity;
      const torque=reaction-v*(.24+.021*Math.abs(v));
      const predicted=clamp(v+torque*STEP,-LIMIT,LIMIT);
      const friction=(this.broken?24:1.8)*STEP;
      this.velocity=Math.sign(predicted)*Math.max(0,Math.abs(predicted)-friction);
      const delta=(v+this.velocity)*STEP*.5;
      this.angle=mod(this.angle+delta,TAU);
      if(this.moving)this.quiet=0;
      else this.quiet+=STEP;
    }
  }

  sector(count=this.count):number {
    const slice=TAU/count;
    return Math.floor(mod(-this.angle+slice/2,TAU)/slice)%count;
  }
}
