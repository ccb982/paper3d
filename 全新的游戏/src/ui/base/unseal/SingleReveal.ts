import { MathUtils } from 'three';
import { lightColors, rarityLight } from '../GachaLight';
import { backlight, letter, stencil } from './RevealScene';
import { loadRewardArt, loadStar, sheet, type SingleReward } from './RewardArt';
import './singleReveal.css';

const ease=MathUtils.smoothstep;
export const rewardKinds={
  care:['关爱','LETTER','M3 7H29V25H3ZM3 7L16 18 29 7'],
  inRun:['道具','SUPPLY','M3 9L16 3 29 9V23L16 30 3 23ZM3 9L16 16 29 9M16 16V30M10 6L23 13V18'],
  outRun:['遗物','RELIC','M3 12L10 4H22L29 12 16 29ZM3 12H29M10 4L16 29 22 4'],
  boss:['首领','BOSS','M4 23L2 8 10 14 16 4 22 14 30 8 28 23ZM5 27H27'],
};
const secondsPerStar=.112;
const subtitles:Record<string,string>={
  black_crown:'Black Crown',gravel_love:"Gravel's Love",zuzong_launcher:'Launcher',
  morton:'Morton',kaltsit_coat:"Kal’tsit's Coat",xiyangyang:'Xiyangyang',grudge_hatred:'Grudge',
  ifrit_residual_flame:"Ifrit's Ember",gummy_honey_candy:"Gummy's Honey Candy",
  frostnova_spicy_candy:"FrostNova's Spicy Candy",kaltsit_drone:"Closure's Drone",
  hair_dryer:'Hair Dryer',washing_machine:'Washing Machine',yuandeng:"Logos' Stool",
  shu_jie_xx:"Shu's Armor",yusheng_mengmengxiang:'Yusheng',
};

export function rewardName(r:SingleReward){return r.kind==='boss'?'普瑞塞斯':r.name}

export interface RevealEntry {
  reward:SingleReward;
  image:Promise<HTMLCanvasElement|null>;
  star:Promise<HTMLCanvasElement|null>;
}

/** 每包只解一次星星、信封和重复道具。缩略图只读画布，逐张揭晓时才挂载原图。 */
export function prepareEntries(rewards:readonly SingleReward[]):RevealEntry[]{
  const images=new Map<string,RevealEntry['image']>();
  const star=loadStar().catch(e=>{console.warn('[开包] 星级纹理未加载',e);return null});
  return rewards.map(reward=>{
    const key=reward.kind==='care'?'letter':reward.id+':'+(reward.iconFrame??0);
    let image=images.get(key);
    if(!image){
      image=reward.kind==='care'?Promise.resolve(letter()):loadRewardArt(reward).catch(e=>{
        console.warn('[开包] 奖励图像未加载',e);return null;
      });
      images.set(key,image);
    }
    return {reward,image,star};
  });
}

/** 包口镜头结束后直接接管结果展示。使用开包页外部时钟，跳过时可直接求终态。 */
export class SingleReveal {
  readonly el=document.createElement('div');
  private readonly art:HTMLElement;
  private readonly caption:HTMLElement;
  private readonly stars:HTMLElement[];
  private readonly motes:CanvasRenderingContext2D;
  private readonly mote=sheet(36,36);
  private readonly flashAt:number;
  private readonly reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  private lastPaint=-1;
  private printed=-1;
  private alive=true;
  ready=false;

  constructor(private entry:RevealEntry,stamp?:(image:HTMLCanvasElement|null)=>void,private quick=false){
    const r=entry.reward,root=this.el;
    const [type,tag,path]=rewardKinds[r.kind];
    const colors=lightColors[rarityLight(r.rarity)];
    const name=rewardName(r);
    const title=r.kind==='boss'?'PRIESTESS':r.kind==='care'?'FROM PRIESTESS':(subtitles[r.id]??tag).toUpperCase();
    this.flashAt=1.46+(r.rarity-3)*secondsPerStar;
    root.className='sr-stage';root.hidden=true;root.dataset.kind=r.kind;
    root.style.setProperty('--tint',colors[0]);
    root.style.setProperty('--band',colors.length>1?'linear-gradient(90deg,'+colors.join(',')+')':colors[0]);
    root.innerHTML=`
      <div class="sr-field"></div><div class="sr-insignia"></div>
      <div class="sr-hero"></div><div class="sr-vignette"></div>
      <div class="sr-stars" aria-label="${r.rarity}星"></div>
      <div class="sr-title">
        <div class="sr-line">
          <div class="sr-kind"><small>${tag}</small>${type}</div>
          <svg viewBox="0 0 32 32" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2"/></svg>
          <strong></strong>
        </div>
        <div class="sr-id"></div>
      </div>
      <div class="sr-dialogue"></div>
      <div class="sr-glint"></div><div class="sr-bloom"></div>
      <div class="sr-next">点击继续 <i></i></div>`;
    const find=(s:string)=>root.querySelector<HTMLElement>('.sr-'+s)!;
    find('field').append(backlight(colors));
    find('insignia').append(stencil(r.rarity,tag));
    this.art=find('hero');
    this.caption=find('dialogue');
    this.caption.setAttribute('aria-label',r.description);
    const heading=root.querySelector('strong')!;
    heading.textContent=name;
    find('id').textContent=title;
    if(r.isNew){
      const badge=document.createElement('b');
      badge.textContent='NEW';find('id').prepend(badge);
    }
    this.motes=sheet(1040,468);
    const dot=this.mote;
    dot.fillStyle='#fffde6';dot.shadowColor='#fff6a9';dot.shadowBlur=8;
    dot.fill(new Path2D('M18 11L11 25H25Z'));
    this.motes.canvas.className='sr-dust';find('insignia').after(this.motes.canvas);
    this.stars=Array.from({length:r.rarity},()=>{
      const star=document.createElement('span');
      star.textContent='★';find('stars').append(star);return star;
    });
    // 先放占位图形。快速跳过、解码失败也能读到已入账的完整文字。
    this.art.append(root.querySelector('svg')!.cloneNode(true));
    stamp?.(null);
    entry.image.then(image=>{
      if(!this.alive||!image)return;
      this.art.replaceChildren(image);stamp?.(image);
    });
    entry.star.then(source=>{
      if(!this.alive||!source)return;
      for(const star of this.stars){
        const c=sheet(source.width,source.height);
        c.drawImage(source,0,0);star.replaceChildren(c.canvas);
      }
    });
  }

  private particles(t:number,burst:number){
    if(this.lastPaint>=0&&(this.reduced||t-this.lastPaint<1/31))return;
    this.lastPaint=t;
    const c=this.motes;
    c.clearRect(0,0,c.canvas.width,c.canvas.height);
    for(let i=0;i<48;i++){
      const p=(i*.7183+t*(.033+i%7*.004)+.14*burst)%1;
      const x=(i*437.23)%1040+12*Math.sin(t*.35+i);
      const y=423-350*p;
      const w=3+2.7*(i%6);
      c.globalAlpha=(.18+.14*(i%6))*Math.sin(p*Math.PI);
      c.drawImage(this.mote.canvas,x-w,y-w,w*2,w*2);
    }
  }

  render(t:number){
    const root=this.el,s=root.style;
    this.particles(t,ease(t,this.flashAt,this.flashAt+.96));
    this.art.style.setProperty('--drift',String(this.reduced?0:Math.sin(t*1.48)));
    if(this.ready)return;
    root.hidden=false;
    const flash=this.flashAt;
    const color=flash+.47;
    // 十连换页时保留极短的逆光剪影，避免每一张都重复整段白闪。
    const appear=this.quick?ease(t,.035,.12):ease(t,color-.08,color+.49);
    const bloom=this.quick?0:ease(t,flash-.08,flash+.35)*(1-ease(t,color+.045,color+.65));
    const rise=ease(t,0,this.quick ? .105 : .45);
    s.setProperty('--rise',String(rise));
    s.setProperty('--color',String(appear));
    s.setProperty('--light',String(this.reduced?0:bloom));
    s.setProperty('--glint',String(this.reduced||this.quick?0:Math.max(0,1-Math.abs(t-color-.44)/.64)));
    const pull=this.quick ? .065*(1-ease(t,0,.55)) : .12*(1-ease(t,color,color+1.1))*appear;
    s.setProperty('--pull',String(this.reduced?1:1.06-.06*rise+pull));
    this.stars.forEach((star,i)=>{
      const a=this.quick?t+.3:t-.55-i*secondsPerStar;
      const pop=ease(a,0,.115),settle=ease(a,.10,.31);
      star.style.opacity=String(pop);
      star.style.transform='scale('+(this.reduced?1:1+.69*(1-settle))+')';
      star.style.setProperty('--spark',String(pop*(1-settle)));
    });
    const text=this.entry.reward.description;
    const at=this.quick ? .14 : color+.38;
    const count=Math.floor(text.length*ease(t,at,at+Math.min(1.6,text.length*.043)));
    if(this.printed!==count){
      this.printed=count;this.caption.textContent=text.slice(0,count);
    }
    this.ready=count===text.length&&t>at+.37;
    root.classList.toggle('sr-settled',this.ready);
  }

  dispose(){
    this.alive=false;this.el.remove();
  }
}
