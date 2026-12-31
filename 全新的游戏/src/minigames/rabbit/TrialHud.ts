import type {TrialScore} from './TrialScore';
import './rabbit.css';

const pad=(n:number)=>String(n).padStart(2,'0');
const value=(el:HTMLElement,text:string)=>{if(el.textContent!==text)el.textContent=text};

export class TrialHud {
  readonly root=document.createElement('div');
  readonly field:HTMLElement;
  readonly lock:HTMLButtonElement;
  readonly pause:HTMLButtonElement;
  readonly retry:HTMLButtonElement;
  readonly exit:HTMLButtonElement;
  private readonly clock:HTMLElement;
  private readonly avg:HTMLElement;
  private readonly last:HTMLElement;
  private readonly total:HTMLElement;
  private readonly hits:HTMLElement;
  private readonly falls:HTMLElement;
  private readonly status:HTMLElement;
  private readonly prompt:HTMLElement;
  private readonly balance:HTMLElement;
  private readonly sight:HTMLElement;
  private readonly floats:{node:HTMLElement;t:number;x:number;y:number;drift:number}[]=[];
  private count=0;

  constructor(host:HTMLElement){
    const root=this.root;
    root.className='rabbit-hud';
    root.innerHTML=`
      <div class="rt-field" aria-label="瞄准兔子，按住连续开火"></div>
      <div class="rt-summary">
        <div class="rt-label"><i></i>平均 DPS</div>
        <strong class="rt-dps">0.0</strong>
        <div class="rt-recent">近 3 秒 <b>0.0</b></div>
      </div>
      <div class="rt-timer"><span>等待开火</span><time>00:00.0</time></div>
      <button class="rt-exit" aria-label="退出检测">退出检测 <span>×</span></button>
      <div class="rt-balance"><i></i></div>
      <div class="rt-sight" hidden><i></i></div>
      <div class="rt-prompt"></div>
      <div class="rt-footer">
        <div class="rt-numbers">
          <div>总伤害<strong class="rt-total">0</strong></div>
          <div>命中 / 发射<strong class="rt-hits">0 / 0</strong></div>
          <div>击倒<strong class="rt-falls">0</strong></div>
        </div>
        <div class="rt-actions">
          <button class="rt-retry">重测</button>
          <button class="rt-pause">暂停</button>
          <button class="rt-lock" aria-pressed="false"><i></i>锁定连射</button>
        </div>
      </div>`;
    host.append(root);
    const get=(s:string)=>root.querySelector<HTMLElement>('.rt-'+s)!;
    this.field=get('field');
    this.lock=root.querySelector('.rt-lock')!;
    this.pause=root.querySelector('.rt-pause')!;
    this.retry=root.querySelector('.rt-retry')!;
    this.exit=root.querySelector('.rt-exit')!;
    this.avg=get('dps');this.last=get('recent b');this.clock=get('timer time');this.status=get('timer span');
    this.total=get('total');this.hits=get('hits');this.falls=get('falls');
    this.sight=get('sight');this.balance=get('balance');this.prompt=get('prompt');
  }

  display(score:TrialScore,locked:boolean,paused:boolean,recovering:boolean){
    const tenths=Math.floor(score.elapsed*10+1e-7);
    value(this.clock,pad(Math.floor(tenths/600))+':'+pad(Math.floor(tenths/10)%60)+'.'+tenths%10);
    value(this.status,paused?'已暂停':score.shots?'检测中':'等待开火');
    if(!score.shots)value(this.prompt,'瞄准兔子，按住连射 · 累计 '+score.knockThreshold+' 点伤害击倒');
    value(this.avg,score.average.toFixed(1));value(this.last,score.dps3.toFixed(1));
    value(this.total,String(score.total));value(this.hits,score.hits+' / '+score.shots);
    value(this.falls,String(score.falls));
    this.root.classList.toggle('rt-started',score.shots>0);
    this.root.classList.toggle('rt-stopped',paused);
    this.balance.classList.toggle('rt-recovering',recovering);
    this.balance.style.setProperty('--remaining',String(score.balance));
    value(this.pause,paused?'继续':'暂停');
    this.lock.setAttribute('aria-pressed',String(locked));
    this.lock.disabled=paused;
  }

  aim(x:number,y:number,tracking:boolean,visible:boolean){
    this.sight.hidden=!visible;
    this.sight.classList.toggle('rt-tracking',tracking);
    this.sight.style.transform='translate('+x+'px,'+y+'px) translate(-50%,-50%)';
  }

  mark(x:number,y:number){
    this.balance.style.transform='translate('+x+'px,'+y+'px) translate(-50%,0)';
  }

  hit(x:number,y:number,amount:number,fall:boolean){
    const node=document.createElement('div');
    node.className='rt-popup'+(fall?' rt-knock':'');
    node.textContent=String(amount);
    if(fall){
      const tag=document.createElement('small');tag.textContent='击倒';node.append(tag);
    }
    this.root.append(node);
    const sign=x<innerWidth*.22?1:x>innerWidth*.78?-1:++this.count%2?1:-1;
    const gap=Math.min(innerHeight*.15,innerWidth*.12);
    this.floats.push({node,t:0,x:x+gap*sign,y,drift:sign*gap*.28});
  }

  animate(dt:number){
    for(let i=this.floats.length-1;i>=0;i--){
      const f=this.floats[i],t=f.t+=dt;
      if(t>.81){f.node.remove();this.floats.splice(i,1);continue}
      const x=f.x+f.drift*t,y=Math.max(innerHeight*.17,f.y-innerHeight*(.012+.125*t-.045*t*t));
      f.node.style.transform='translate('+x+'px,'+y+'px) translate(-50%,-100%) scale('+(1+.45*Math.exp(-t*21))+')';
      f.node.style.opacity=String(Math.min(1,(.81-t)*3.8));
    }
  }
}
