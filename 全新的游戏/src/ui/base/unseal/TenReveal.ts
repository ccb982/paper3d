import { MathUtils } from 'three';
import { lightColors, rarityLight } from '../GachaLight';
import { sheet } from './RewardArt';
import { rewardKinds, rewardName, SingleReveal, type RevealEntry } from './SingleReveal';
import './tenReveal.css';

const ease=MathUtils.smoothstep;
const two=(n:number)=>String(n).padStart(2,'0');

/** 舞台后方的灯箱和地面反光单独画一次，十道稀有度光束与各自的纸卡对齐。 */
function stageLights(){
  const c=sheet(1440,648);
  const wash=(x:number,y:number,w:number,h:number,color:string)=>{
    c.save();c.translate(x,y);c.scale(w,h);
    const g=c.createRadialGradient(0,0,0,0,0,1);
    g.addColorStop(0,color);g.addColorStop(.35,color+'66');g.addColorStop(1,color+'00');
    c.fillStyle=g;c.fillRect(-1,-1,2,2);c.restore();
  };
  c.fillStyle='#060609';c.fillRect(0,0,1440,648);
  c.globalCompositeOperation='lighter';
  wash(720,382,1080,411,'#343335');
  wash(720,552,1190,238,'#363530');
  for(const x of [-8,161,441,680,1019,1279,1448]){
    wash(x,509,147,166,'#a49f8d');
    wash(x,498,75,212,'#464542');
    c.fillStyle='#fffef0d9';
    c.beginPath();c.moveTo(x-58,482);c.lineTo(x+58,482);c.lineTo(x+42,526);c.lineTo(x-42,526);c.fill();
    wash(x,504,66,64,'#fffde0');
    for(let i=0;i<14;i++)wash(x,531+i*8,94+i,17,'#121110');
  }
  wash(720,502,559,105,'#ccc5b6');
  wash(720,523,809,3,'#fffde1');
  for(let i=0;i<39;i++)wash(719+Math.sin(17*i)*156,536+i*3,178+i*9,2,'#26231f');
  for(let i=0;i<160;i++){
    const x=i*379.73%1440,y=i*i*69.41%626;
    c.fillStyle=['#fff4','#fffa','#fff7','#fff2'][i%4];
    const r=i%11===0?3:1;
    c.beginPath();c.moveTo(x,y-r);c.lineTo(x+r,y+r);c.lineTo(x-r,y+r);c.fill();
  }
  return c.canvas;
}

/** 十连和单抽共用揭晓镜头。全程只保留当前一张的大图与粒子层。 */
export class TenReveal {
  readonly el=document.createElement('div');
  private readonly counter=document.createElement('div');
  private readonly reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  private current?:SingleReveal;
  private index=0;
  private since=0;
  private alive=true;
  private settled=false;
  ready=false;

  constructor(private entries:RevealEntry[],stamp:(image:HTMLCanvasElement|null)=>void){
    this.el.className='tr-stage';
    this.el.hidden=true;
    this.counter.className='tr-counter';
    this.counter.setAttribute('aria-live','polite');
    this.showCard(stamp);
  }

  private showCard(stamp?:(image:HTMLCanvasElement|null)=>void){
    const entry=this.entries[this.index];
    const quick=this.index>0&&entry.reward.rarity<6;
    this.current=new SingleReveal(entry,stamp,quick);
    this.counter.textContent=two(this.index+1)+' / '+two(this.entries.length);
    this.el.replaceChildren(this.current.el,this.counter);
  }

  advance(t:number){
    if(!this.current)return;
    if(!this.current.ready){
      this.current.render(6);
      return;
    }
    if(this.index===this.entries.length-1){this.summary(t);return}
    this.current.dispose();
    this.index++;this.since=t;
    this.showCard();
  }

  private strip(entry:RevealEntry,i:number,details:HTMLElement){
    const r=entry.reward,light=rarityLight(r.rarity),colors=lightColors[light];
    const [type,,path]=rewardKinds[r.kind];
    const name=rewardName(r);
    const btn=document.createElement('button');
    btn.type='button';btn.className='tr-card';
    btn.dataset.kind=r.kind;btn.dataset.light=light;
    btn.style.setProperty('--tint',colors[0]);
    btn.style.setProperty('--beam',colors.length>1?'linear-gradient(100deg,'+colors.join(',')+')':colors[0]);
    btn.style.setProperty('--offset',String((i%2?-1:1)*[17,16,14,16,11,16,7,10,15,6][i]));
    btn.setAttribute('aria-label',`第${i+1}抽，${r.rarity}星${type}，${name}，${r.description}`);
    btn.setAttribute('aria-pressed','false');
    const glyph=`<svg viewBox="0 0 32 32" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2.3"/></svg>`;
    btn.innerHTML=`
      <span class="tr-beam"></span>
      <span class="tr-face">
        <span class="tr-print"></span>
        <span class="tr-art">${glyph}</span>
        <span class="tr-name"></span>
        ${r.isNew?'<b>NEW</b>':''}
        <span class="tr-wash"></span>
      </span>
      <span class="tr-stars">${'★'.repeat(r.rarity)}</span>
      <span class="tr-kind">${glyph}</span>`;
    const label=btn.querySelector<HTMLElement>('.tr-name')!;
    label.textContent=r.kind==='care'?'关爱 '+r.id.split('_').pop():name;
    if(name.length>5&&r.kind!=='care')label.classList.add('tr-long');
    entry.star.then(star=>{
      if(!this.alive||!star)return;
      const stars=sheet(74*(r.rarity-1)+88,88);
      for(let j=0;j<r.rarity;j++)stars.drawImage(star,74*j,0,88,88);
      btn.querySelector('.tr-stars')!.replaceChildren(stars.canvas);
    });
    entry.image.then(image=>{
      if(!this.alive||!image)return;
      const c=sheet(288,Math.max(1,Math.round(288*image.height/image.width)));
      c.drawImage(image,0,0,c.canvas.width,c.canvas.height);
      btn.querySelector('.tr-art')!.replaceChildren(c.canvas);
    });
    btn.onclick=()=>{
      const prev=this.el.querySelector('[aria-pressed=true]');
      prev?.setAttribute('aria-pressed','false');
      const select=prev!==btn;
      btn.setAttribute('aria-pressed',String(select));
      details.hidden=!select;
      if(!select)return;
      const title=document.createElement('strong');
      title.textContent=two(i+1)+'　'+name;
      details.replaceChildren(title,document.createTextNode(r.description));
    };
    return btn;
  }

  summary(t:number){
    if(this.ready)return;
    this.current?.dispose();this.current=undefined;
    this.ready=true;this.since=t;
    const root=this.el;
    root.classList.add('tr-summary');
    root.innerHTML=`<div class="tr-lights"></div><div class="tr-row"></div>
      <div class="tr-detail" aria-live="polite" hidden></div>
      <div class="tr-hint">点击卡片查看详情　·　点击空白继续</div>`;
    const details=root.querySelector<HTMLElement>('.tr-detail')!;
    root.querySelector('.tr-lights')!.append(stageLights());
    root.querySelector('.tr-row')!.append(...this.entries.map((entry,i)=>this.strip(entry,i,details)));
  }

  canClose(t:number){return t-this.since>=.38}

  render(t:number){
    this.el.hidden=false;
    const time=t-this.since;
    if(this.current){this.current.render(time);return}
    if(this.settled)return;
    // 先让奇偶列和品类标记反向归位，再统一扫亮，留下各自星级的光柱。
    const s=this.el.style,age=this.reduced?2:time;
    s.setProperty('--travel',String((1-ease(age,0,.62))**2));
    s.setProperty('--charge',String(ease(age,.77,1.66)));
    s.setProperty('--shine',String(ease(age,.84,1.21)*(1-ease(age,1.22,1.74))));
    s.setProperty('--hint',String(ease(age,1.55,2)));
    this.settled=age>=2;
  }

  dispose(){
    this.alive=false;this.current?.dispose();this.el.remove();
  }
}
