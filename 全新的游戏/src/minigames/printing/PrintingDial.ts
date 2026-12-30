import { PIN_R, PIN_SIZE, PIVOT, TONGUE, TAU, type PrintingWheel } from './PrintingWheel';

type Ctx=CanvasRenderingContext2D;
function circle(c:Ctx,r:number,fill:string|CanvasGradient,x=0,y=0) {
  c.beginPath();c.arc(x,y,r,0,TAU);c.fillStyle=fill;c.fill();
}
function metal(c:Ctx,r:number,...colors:string[]) {
  const g=c.createLinearGradient(-r,-r,r,r);
  colors.forEach((s,i)=>g.addColorStop(i/(colors.length-1),s));
  return g;
}
function ring(c:Ctx,r:number,stroke:string,width:number) {
  c.beginPath();c.arc(0,0,r,0,TAU);c.strokeStyle=stroke;c.lineWidth=width;c.stroke();
}
function sector(c:Ctx,start:number,arc:number,inner:number,outer:number,fill:string) {
  c.beginPath();c.arc(0,0,outer,start,start+arc);c.arc(0,0,inner,start+arc,start,true);
  c.closePath();c.fillStyle=fill;c.fill();
}

/** 盘面与刻度只在换挡时绘制。逐帧仅旋转缓存并叠加高光、指针和故障反馈。 */
export class PrintingDial {
  private readonly face=document.createElement('canvas');
  private readonly ctx: Ctx;
  private slice=0;
  private shine: CanvasGradient;
  private lastAngle=NaN;
  private lastPointer=0;
  private lastRest=0;
  private lastBroken=false;
  constructor(canvas:HTMLCanvasElement) {
    const size=canvas.width=canvas.height=this.face.width=this.face.height=800;
    this.ctx=canvas.getContext('2d')!;
    this.ctx.setTransform(size/600,0,0,size/600,size/2,size/2);
    this.shine=metal(this.ctx,210,'#fff6','#fff0','#fff0','#02081627','#fff1');
  }

  setFace(labels:string[],material:boolean) {
    this.lastAngle=NaN;
    const c=this.face.getContext('2d')!, size=this.face.width;
    c.setTransform(size/600,0,0,size/600,size/2,size/2);
    c.clearRect(-300,-300,600,600);
    const slice=this.slice=TAU/labels.length;
    circle(c,265,metal(c,245,'#f7f3dd','#687177','#333b44','#ccd0c9','#59636b'));
    circle(c,260,'#161e25');
    ring(c,256,'#a1a8a8',1.5);
    for(let t=0;t<120;t++){
      c.rotate(TAU/120);c.fillStyle=t%5?'#899699':'#e5e8dd';
      c.fillRect(-1,-253,t%5?1.3:2,t%5?5:10);
    }
    circle(c,238,'#0b1116');
    for(let i=0;i<labels.length;i++){
      const bright=i%2===0;
      c.save();c.rotate(i*slice);
      sector(c,-Math.PI/2-slice/2+.006,slice-.012,41,233,bright?'#e7e7dc':'#28343d');
      sector(c,-Math.PI/2-slice/2+.04,slice-.08,218,224,bright?'#bf8b43':'#65717a');
      c.fillStyle=bright?'#17222b':'#fffef5';
      c.textAlign='center';c.textBaseline='middle';
      const parts=labels[i].split(' / ');
      c.font=material?'700 30px "Microsoft YaHei", sans-serif':'700 80px Arial, sans-serif';
      parts.forEach((part,j)=>c.fillText(part,0,-158+(j-(parts.length-1)*.5)*35,126));
      c.rotate(-slice/2);
      circle(c,PIN_SIZE+4,'#0e1218bb',0,-PIN_R+2);
      circle(c,PIN_SIZE+1,'#946436',0,-PIN_R);
      circle(c,PIN_SIZE-1,'#eabd75',0,-PIN_R-1);
      circle(c,2.5,'#fff4ce',-2,-PIN_R-3);
      c.restore();
    }
    circle(c,65,'#10181d');
    ring(c,61,'#929c9f',2);
    circle(c,52,metal(c,50,'#fcdb99','#bd914f','#86582b','#f9d497'));
    circle(c,43,'#19232c');
    ring(c,34,'#434e56',2);
    c.fillStyle='#f5d19c';c.font='italic 900 29px Arial';c.textAlign='center';c.textBaseline='middle';
    c.fillText('RP',-1,1);
  }

  draw(w:PrintingWheel) {
    const progress=w.restProgress;
    if(this.lastAngle===w.angle && Math.abs(this.lastPointer-w.pointer)<.0005 &&
       this.lastRest===progress && this.lastBroken===w.broken)return;
    this.lastAngle=w.angle;
    this.lastPointer=w.pointer;
    this.lastRest=progress;
    this.lastBroken=w.broken;
    const c=this.ctx;
    c.clearRect(-300,-300,600,600);
    c.save();
    if(w.broken)c.translate(4*Math.sin(w.angle*2),6);
    circle(c,280,this.shine);
    circle(c,275,'#11191f');
    c.save();c.rotate(w.angle);
    c.drawImage(this.face,-300,-300,600,600);
    if(w.broken) {
      c.strokeStyle='#501c10';c.lineWidth=9;
      c.beginPath();c.moveTo(-113,223);c.lineTo(-56,127);c.lineTo(-81,117);
      c.lineTo(-23,63);c.lineTo(-33,19);c.lineTo(0,4);c.lineTo(70,-39);
      c.lineTo(93,-131);c.lineTo(140,-140);c.lineTo(172,-204);c.stroke();
      c.strokeStyle='#ff9955';c.lineWidth=3;c.stroke();
    } else {
      sector(c,w.sector()*this.slice-Math.PI/2-this.slice*.5+.036,this.slice-.072,216,229,'#ffb743');
    }
    c.restore();
    circle(c,264,this.shine);
    // 轴心的确认环闭合前还可随时抓住；重新施力时立即消退。
    if(!w.broken && progress>0)sector(c,-Math.PI/2,TAU*progress,54,60,'#ffce74');
    // 固定读数线与会被销钉掀起的拨片分离，正反向都读十二点钟。
    c.fillStyle='#ffbb55';c.fillRect(-2,-213,4,16);
    c.translate(0,-PIVOT);
    c.rotate(w.broken?1.26:-w.pointer);
    c.beginPath();c.moveTo(-15,-6);c.lineTo(-10,24);c.lineTo(-4,TONGUE);
    c.lineTo(4,TONGUE);c.lineTo(10,24);c.lineTo(15,-6);c.closePath();
    c.strokeStyle='#16191d';c.lineWidth=6;c.stroke();c.fillStyle='#f9ae37';c.fill();
    c.fillStyle='#ffe2a2';c.fillRect(-4,12,3,26);
    circle(c,18,'#101820');circle(c,13,'#c0c6c4');circle(c,8,'#48515b');
    c.fillStyle='#14171a';c.fillRect(-6,-2,12,4);
    c.restore();
  }
}
