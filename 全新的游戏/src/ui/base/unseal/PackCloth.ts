/** 物资包使用局部坐标，X 沿拉链，Y 向上，+Z 朝向玩家。两道包唇保留各自的顶点。 */
export const COLS = 32, SIDES = 32, STRIDE = SIDES + 1;
export const VERTS = (COLS + 1) * STRIDE;
export const HALF = 1.86;
export const STEP = 1 / 90;
export const at = (i: number, j: number) => 3 * (i * STRIDE + j);
const clamp01 = (x:number) => Math.min(1,Math.max(0,x));
const smooth = (x:number) => { x=clamp01(x); return x*x*(3-2*x); };

// 从后唇沿背面到底缝的裁片截面。另一半镜像到前面，拐角保留弯曲半径。
const profile = [
  [.526,.012],[.528,.164],[.521,.321],[.493,.466],[.451,.602],[.372,.716],
  [.254,.797],[.127,.837],[-.015,.858],[-.148,.851],[-.282,.834],[-.413,.783],
  [-.538,.698],[-.638,.558],[-.685,.379],[-.698,.185],[-.699,0],
];
export interface Grip { index:number; x:number; y:number; z:number }

export class PackCloth {
  readonly rest = new Float32Array(VERTS * 3);
  readonly position = new Float32Array(VERTS * 3);
  private readonly last = new Float32Array(VERTS * 3);
  private readonly weight = new Float32Array(VERTS);
  private readonly seam = new Float32Array(COLS + 1);
  private readonly edges: Float32Array;
  private readonly lambda: Float32Array;
  private leftover = 0;
  private grab: Grip | null = null;
  private forceX = 0;
  private forceY = 0;
  private forceZ = 0;
  progress = 0;

  constructor() {
    const p=this.rest, links:number[]=[];
    for(let i=0;i<=COLS;i++) {
      const u=i/COLS, x=2*u-1;
      const round=1-.22*x**10;
      const belt=Math.exp(-(((Math.abs(x)-.397)*15)**2));
      for(let j=0;j<=SIDES;j++) {
        const k=at(i,j), m=Math.min(j,SIDES-j), s=j>SIDES/2?1:-1;
        const [y,z]=profile[m];
        // 装满后包底平整，两头收拢。正反面的褶子不同，提带的缝线处略微收紧。
        const side=smooth(m/3)*smooth((14-m)/4);
        const fold=.022*Math.sin(29*x+.28*m*s)+.017*Math.sin(17*x-.34*m)
          +.009*Math.sin(46*x+.16*m)+.016*Math.sin(7*x-1.35*m*s);
        const dent=side*(fold*(s>0?1:.4)-.033*belt-.01);
        p[k]=x*(HALF-(.114+.062*Math.sin(m*.27))*x**8);
        p[k+1]=y*round+dent*.88+.012*Math.cos(8*u)*Math.max(0,y);
        p[k+2]=s*z*(round+dent);
        this.weight[k/3]=(i===0||i===COLS)?.31:(m>12?.5:1);
      }
    }
    const link=(a:number,b:number,compliance:number)=>{
      links.push(a,b,Math.hypot(p[a]-p[b],p[a+1]-p[b+1],p[a+2]-p[b+2]),compliance/(STEP*STEP));
    };
    for(let i=0;i<=COLS;i++)for(let j=0;j<=SIDES;j++){
      const a=at(i,j);
      if(i<COLS)link(a,at(i+1,j),.000002);
      if(j<SIDES)link(a,a+3,.000002);
      if(i<COLS && j<SIDES){
        link(a,at(i+1,j+1),.000045);
        link(a+3,at(i+1,j),.000045);
      }
      if(i<COLS-1)link(a,at(i+2,j),.00035);
      if(j<SIDES-1)link(a,a+6,.00062);
      // 端面缝线和内胆横撑限制压扁，包口本身没有贯穿约束。
      if((i===0||i===COLS) && j>0 && j<16)link(a,at(i,SIDES-j),.00002);
      if(j===9 && i%2===0)link(a,at(i,23),.00035);
    }
    this.edges=new Float32Array(links);
    this.lambda=new Float32Array(links.length/4);
    this.reset();
  }

  reset() {
    this.position.set(this.rest);
    this.last.set(this.rest);
    this.progress=this.leftover=this.forceX=this.forceY=this.forceZ=0;
    this.grab=null;
    this.seam.fill(0);
  }

  setZip(value:number) {
    if(Number.isFinite(value))this.progress=clamp01(value);
  }
  setGrip(grip:Grip|null) {this.grab=grip}
  /** 提起、着陆和手部急停时给布料相对包体的速度。 */
  impulse(x:number,y:number,z:number) {
    this.forceX+=x;this.forceY+=y;this.forceZ+=z;
  }
  advance(dt:number) {
    if(!Number.isFinite(dt)||dt<=0)return;
    this.leftover=Math.min(this.leftover+dt,STEP*6);
    while(this.leftover>=STEP-1e-10){this.leftover-=STEP;this.step()}
  }
  private step(){
    const p=this.position, prev=this.last, rest=this.rest;
    // 从右端开到左端，进度和屏幕方向解耦，翻转包体后同样适用。
    const zip=(1-this.progress)*COLS;
    const grip=this.grab;
    for(let i=0;i<=COLS;i++){
      const end=smooth(Math.min(i,COLS-i)/5);
      const released=smooth((i-zip)/1.25)*end;
      this.seam[i]=1-smooth((i-zip)/.85)*Math.min(1,end*4);
      for(let j=0;j<=SIDES;j++){
        const k=at(i,j), m=Math.min(j,SIDES-j), side=j>16?1:-1;
        const lip=1-smooth(m/6);
        const tension=lip*released;
        // 内衬弹性与布口预张力。目标只施力，最终位置由质量、缝线和接触共同决定。
        const spring=(m>=12?1150: i===0||i===COLS?720:115)+lip*178;
        const aperture=(.13+.08*this.progress+.27*smooth((this.progress-.85)/.15))*tension;
        const pull=side*aperture;
        const fold=tension*(side>0?-.19:.075)+.024*lip*Math.exp(-.75*(i-zip)**2);
        const ripple=.028*tension*Math.sin(1.7*i+.45*j);
        const inertia=.25+.75*this.weight[k/3];
        const vx=(p[k]-prev[k])*.958, vy=(p[k+1]-prev[k+1])*.958, vz=(p[k+2]-prev[k+2])*.958;
        prev[k]=p[k];prev[k+1]=p[k+1];prev[k+2]=p[k+2];
        p[k]+=vx+(rest[k]-p[k])*spring*STEP*STEP+this.forceX*inertia*STEP;
        p[k+1]+=vy+((rest[k+1]+fold+ripple-p[k+1])*spring-6.8)*STEP*STEP+this.forceY*inertia*STEP;
        p[k+2]+=vz+(rest[k+2]+pull-p[k+2])*spring*STEP*STEP+this.forceZ*inertia*STEP;
      }
    }
    this.forceX=this.forceY=this.forceZ=0;
    const e=this.edges, w=this.weight, lambda=this.lambda;
    lambda.fill(0);
    for(let pass=0;pass<5;pass++){
      // XPBD 结构、剪切和跨点弯曲约束。奇偶迭代倒序，减轻单向传力偏差。
      for(let n=0;n<e.length;n+=4){
        const k=(pass&1)?e.length-4-n:n;
        const a=e[k],b=e[k+1],wa=w[a/3],wb=w[b/3];
        const dx=p[a]-p[b],dy=p[a+1]-p[b+1],dz=p[a+2]-p[b+2];
        const d=Math.sqrt(dx*dx+dy*dy+dz*dz);
        if(d<1e-7)continue;
        const alpha=e[k+3], idx=k>>2;
        const delta=(e[k+2]-d-alpha*lambda[idx])/(wa+wb+alpha);
        lambda[idx]+=delta;
        const fa=delta*wa/d, fb=delta*wb/d;
        p[a]+=dx*fa; p[a+1]+=dy*fa; p[a+2]+=dz*fa;
        p[b]-=dx*fb; p[b+1]-=dy*fb; p[b+2]-=dz*fb;
      }
      if(grip){
        const a=3*grip.index;
        const dx=grip.x-p[a],dy=grip.y-p[a+1],dz=grip.z-p[a+2];
        const f=Math.min(.24,.024/(Math.sqrt(dx*dx+dy*dy+dz*dz)+1e-6));
        p[a]+=dx*f;p[a+1]+=dy*f;p[a+2]+=dz*f;
      }
      for(let i=0;i<=COLS;i++){
        const a=at(i,0), b=at(i,SIDES);
        // 拉头前方逐齿咬合，解锁后只防止两唇穿过彼此。
        const m=.5*this.seam[i];
        const dx=(p[b]-p[a])*m,dy=(p[b+1]-p[a+1])*m;
        const gap=p[b+2]-p[a+2]-.024;
        const dz=gap<0?gap*.5:gap*m;
        p[a]+=dx;p[b]-=dx;p[a+1]+=dy;p[b+1]-=dy;p[a+2]+=dz;p[b+2]-=dz;
      }
      for(let k=1;k<p.length;k+=3)if(p[k]<-.706)p[k]=-.706;
    }
  }
  sliderPoint(progress:number,out:{x:number;y:number;z:number}){
    return this.seamPoint(.982-.964*clamp01(progress),out);
  }
  /** 插值采样缝线中心，供金属拉头、光源和烟雾共同跟随。 */
  seamPoint(t:number,out:{x:number;y:number;z:number}){
    const c=clamp01(t)*COLS,i=Math.min(COLS-1,Math.floor(c)), f=c-i, p=this.position;
    const a=at(i,0),b=at(i,SIDES),d=3*STRIDE;
    out.x=.5*((p[a]+p[b])*(1-f)+(p[a+d]+p[b+d])*f);
    out.y=.5*((p[a+1]+p[b+1])*(1-f)+(p[a+d+1]+p[b+d+1])*f);
    out.z=.5*((p[a+2]+p[b+2])*(1-f)+(p[a+d+2]+p[b+d+2])*f);
    return out;
  }
  get gap(){
    let sum=0;
    for(let i=1;i<COLS;i++)sum+=this.position[at(i,SIDES)+2]-this.position[at(i,0)+2]-.024;
    return Math.max(0,sum/(COLS-1));
  }
}
