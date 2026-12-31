import { sheet } from './RewardArt';

type Ctx=CanvasRenderingContext2D;
function fade(c:Ctx,x:number,y:number,w:number,h:number,core:string,rim:string){
  c.save();c.translate(x,y);c.scale(w,h);
  const g=c.createRadialGradient(0,0,0,0,0,1);
  g.addColorStop(0,core);g.addColorStop(.4,rim);g.addColorStop(1,'transparent');
  c.fillStyle=g;c.fillRect(-1,-1,2,2);c.restore();
}

/** 一次绘制逆光、远景和虚焦光斑，近景粒子跟随演出时钟单独移动。 */
export function backlight(colors:readonly string[]){
  const c=sheet(840,360);
  c.scale(.5,.5);
  c.fillStyle='#07080a';c.fillRect(0,0,1680,720);
  fade(c,840,339,665,468,'#909090','#525555');
  let seed=4639;
  const rand=()=>(seed=Math.imul(seed,48271)>>>0)/4294967296;
  for(let i=0;i<134;i++){
    const x=135+rand()*1410;
    const h=70+rand()*100+Math.abs(x-840)*.22;
    c.fillStyle=i%4===0?'#16191c88':'#08090b9a';
    c.fillRect(x,640-h,12+rand()*56,h);
    c.fillRect(x+5,631-h,rand()*9,-rand()*60);
  }
  c.globalCompositeOperation='lighter';
  for(let i=0;i<28;i++){
    const x=300+rand()*1080,y=185+rand()*376;
    const color=colors[i%colors.length],size=6+rand()*8;
    c.globalAlpha=.33+rand()*.38;
    c.fillStyle=colors.length===1&&color==='#ffffff'?'#ffa57a':color;
    c.beginPath();c.moveTo(x-size,y);c.lineTo(x+size,y);c.lineTo(x,y+size*1.8);c.fill();
    fade(c,x,y-18,25,87,color+'42',color+'1b');
  }
  c.globalAlpha=1;
  // 整层下采样后只柔化一次，避免为每一根光柱开离屏滤镜。
  const soft=sheet(420,180);
  soft.drawImage(c.canvas,0,0,420,180);
  c.globalCompositeOperation='source-over';
  c.drawImage(soft.canvas,0,0,1680,720);
  c.globalCompositeOperation='lighter';
  for(let i=0;i<21;i++){
    const x=233+rand()*1214;
    fade(c,x,547,40+rand()*225,92+rand()*105,'#fff5e759','#fff4df24');
    fade(c,x,511,7+rand()*21,94+rand()*306,'#fff9e733','#fff9e716');
  }
  for(const x of [590,1090]){
    fade(c,x,550,380,137,'#fffefad6','#fff8db60');
    fade(c,x,524,68,260,'#ffffffcf','#ffffff3f');
  }
  for(let i=0;i<colors.length;i++)fade(c,577+523*(i+.5)/colors.length,335,275,416,colors[i]+'2b',colors[i]+'16');
  fade(c,840,540,674,4,'#fffefcbb','#fff1cf60');
  c.globalCompositeOperation='source-over';
  const mask=c.createRadialGradient(840,357,215,840,357,755);
  mask.addColorStop(0,'#07080a00');mask.addColorStop(.58,'#07080a55');mask.addColorStop(1,'#07080a');
  c.fillStyle=mask;c.fillRect(0,0,1680,720);
  return c.canvas;
}

/** 档案等级印刷在塔楼上，星级和品类由同一份抽取结果提供。 */
export function stencil(rank:number,label:string){
  const c=sheet(1060,590);
  const g=c.createLinearGradient(75,460,857,46);
  g.addColorStop(0,'#ffffff06');g.addColorStop(.31,'#fffefa9f');g.addColorStop(1,'#fffdf62b');
  c.fillStyle=g;
  c.fill(new Path2D('M84 223L395 218 587 -68 534 197 1041 19 731 228 927 218 470 450 214 461 366 396Z'));
  c.fill(new Path2D('M346 404L821 319 544 449 193 476ZM508 225L678 -60H610Z'));
  c.fillStyle='#fffef8';
  c.fill(new Path2D('M69 460L165 425 218 270 174 254 188 130H221V156H248V130H279V156H306V130H339L353 254 308 270 360 425 440 460Z'));
  c.globalCompositeOperation='destination-out';
  c.textAlign='center';c.font='1000 204px Arial';c.fillText(String(rank),263,305);
  c.font='bold 24px Arial';c.fillText(label,263,340,102);
  c.font='17px monospace';c.fillText('R.I. / 0'+rank,263,363);
  c.fill(new Path2D('M176 448L222 361 209 412 217 412 214 448Z'));
  c.globalAlpha=.37;
  for(let i=0;i<690;i++)c.fillRect(i*571%1037,i*i*127%496,1+i%11,1+(i%2));
  c.globalAlpha=1;
  c.globalCompositeOperation='source-over';c.font='bold 17px monospace';c.fillText('RHODES ISLAND',234,481);
  return c.canvas;
}

/** 白色关爱复用纸张和火漆意象。原句由字幕逐字显示。 */
export function letter(){
  const c=sheet(700,490);
  c.translate(352,248);c.rotate(-.105);
  const paper=c.createLinearGradient(-260,-173,211,183);
  paper.addColorStop(0,'#fffef7');paper.addColorStop(.55,'#ede5d5');paper.addColorStop(1,'#c6baa5');
  c.fillStyle=paper;c.fillRect(-300,-175,600,350);
  c.strokeStyle='#8a715993';c.lineWidth=2;c.strokeRect(-292,-167,584,334);
  c.fillStyle='#967c6329';
  c.fill(new Path2D('M-299 174L0 -58 299 174Z'));
  c.shadowBlur=10;c.shadowColor='#4835249a';c.shadowOffsetY=6;
  c.fillStyle='#fffbef';c.fill(new Path2D('M-300 -175H300L20 19Q0 31 -20 19Z'));
  c.fillStyle='#7d2826';
  c.beginPath();c.arc(0,7,56,0,2*Math.PI);c.fill();
  c.shadowBlur=c.shadowOffsetY=0;
  c.strokeStyle='#de9684';c.lineWidth=3;c.beginPath();c.arc(0,7,48,0,2*Math.PI);c.stroke();
  c.fillStyle='#e8ac94';c.fill(new Path2D('M0 34C-55 -5 -17 -33 0 -9C17 -33 55 -5 0 34Z'));
  c.fillStyle='#49413a';c.textAlign='center';c.font='30px KaiTi,serif';c.fillText('博 士  亲 启',0,-84);
  c.font='italic 32px Georgia,serif';c.fillText('Priestess',182,130);
  return c.canvas;
}
