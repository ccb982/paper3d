// Combat-only independent HUD: global node network, not the current player buff or local loaded nodes.
import type {AllySupport} from '../../systems/ally/AllyProgression';
import {relayBenefitsHTML,relayCurrentSupportHTML,relayRepairHTML,relayPct} from '../../ui/shared/RelayGuide';

export class RelaySupportHud{
  private readonly root=document.createElement('section');
  private readonly nodeCount=document.createElement('strong');
  private readonly attack=document.createElement('b');
  private readonly health=document.createElement('b');
  private readonly helpDock=document.createElement('div');
  private readonly helpButton=document.createElement('button');
  private readonly help=document.createElement('aside');
  private readonly current=document.createElement('div');
  private pinned=false;
  get helpOpen():boolean{return !this.help.hidden&&!this.root.hidden;}
  private lastCount=-1;
  private lastSupport?:AllySupport;
  private visible=false;
  private readonly observer:ResizeObserver;
  constructor(private readonly anchor:HTMLElement,private readonly canOpenHelp=()=>true){
    this.root.className='combat-relay-support';
    this.root.hidden=true;
    const header=document.createElement('div');header.className='combat-relay-title';
    const label=document.createElement('span');label.textContent='据点增幅';
    this.nodeCount.className='combat-relay-count';
    header.append(label,this.nodeCount);
    const values=document.createElement('div');values.className='combat-relay-values';
    const metric=(label:string,value:HTMLElement,kind:string)=>{
      const row=document.createElement('span');row.className='combat-relay-metric';
      const caption=document.createElement('span');caption.textContent=label;
      value.className='combat-relay-'+kind;row.append(caption,value);return row;
    };
    values.append(metric('攻',this.attack,'attack'),metric('生命',this.health,'health'));
    this.helpDock.className='combat-relay-help-dock';
    this.helpButton.type='button';this.helpButton.className='combat-relay-help-button';
    this.helpButton.textContent='?';this.helpButton.setAttribute('aria-label','节点功能说明（H）');
    this.helpButton.setAttribute('aria-expanded','false');this.helpButton.setAttribute('aria-controls','combat-relay-help');
    const key=document.createElement('kbd');key.textContent='H';key.className='combat-relay-help-key';key.setAttribute('aria-hidden','true');
    this.help.className='combat-relay-help';this.help.id='combat-relay-help';this.help.hidden=true;
    this.help.setAttribute('aria-label','为什么要修节点');
    const title=document.createElement('header');title.className='combat-relay-help-title';
    const heading=document.createElement('strong');heading.textContent='为什么要修节点？';
    const close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label','关闭节点说明');
    title.append(heading,close);
    const body=document.createElement('div');body.innerHTML=relayBenefitsHTML()+relayRepairHTML();
    this.current.className='combat-relay-help-current';
    this.help.append(title,this.current,body);
    this.helpDock.append(this.helpButton,key,this.help);
    this.root.append(header,values,this.helpDock);
    this.helpDock.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')this.showHelp(false);});
    this.helpDock.addEventListener('pointerleave',()=>{if(!this.pinned)this.closeHelp();});
    this.helpButton.addEventListener('focus',()=>this.showHelp(false));
    this.helpButton.addEventListener('blur',()=>{if(!this.pinned&&!this.helpDock.matches(':hover'))this.closeHelp();});
    this.helpButton.addEventListener('click',()=>{if(this.pinned)this.closeHelp();else this.showHelp(true);});
    close.addEventListener('click',()=>this.closeHelp());
    for(const event of ['pointerdown','mousedown','mousemove','pointermove','wheel','click','contextmenu'])this.helpDock.addEventListener(event,e=>e.stopPropagation());
    window.addEventListener('keydown',this.onKeyDown,true);
    document.addEventListener('click',this.onOutsidePointer,true);
    document.body.append(this.root);
    // Share only the screen alignment with the clock; never attach inside its DOM.
    // Reposition only on layout changes (including orientation/visibility), not every frame.
    this.observer=new ResizeObserver(this.syncPosition);
    this.observer.observe(anchor);
    window.addEventListener('resize',this.syncPosition);
  }
  private readonly syncPosition=()=>{
    if(!this.visible)return;
    const r=this.anchor.getBoundingClientRect();
    if(r.width<=0||r.height<=0)return;
    this.root.style.left=r.left+'px';
    this.root.style.top=(r.bottom+6)+'px';
    this.root.style.width=r.width+'px';
    if(this.helpOpen)this.positionHelp();
  };
  private positionHelp():void{
    const r=this.helpButton.getBoundingClientRect();
    const w=Math.min(360,window.innerWidth-16);
    const x=Math.max(8,Math.min(r.right,window.innerWidth-w-8));
    const y=Math.max(8,Math.min(r.top,window.innerHeight-Math.min(320,window.innerHeight*.78)-8));
    this.help.style.width=w+'px';this.help.style.left=x+'px';this.help.style.top=y+'px';
    this.help.style.maxHeight=Math.max(80,window.innerHeight-y-8)+'px';
  }
  private showHelp(pin:boolean):void{
    if(!this.visible||!this.canOpenHelp())return;
    this.pinned=this.pinned||pin;this.help.hidden=false;this.root.classList.add('help-open');
    this.helpButton.setAttribute('aria-expanded','true');this.positionHelp();
  }
  closeHelp():void{
    this.pinned=false;this.help.hidden=true;this.root.classList.remove('help-open');this.helpButton.setAttribute('aria-expanded','false');
  }
  private readonly onOutsidePointer=(e:MouseEvent)=>{if(this.helpOpen&&e.target instanceof Node&&!this.helpDock.contains(e.target)){this.closeHelp();e.preventDefault();e.stopImmediatePropagation();}};
  private readonly onKeyDown=(e:KeyboardEvent)=>{
    if(e.repeat||e.ctrlKey||e.altKey||e.metaKey||!this.visible)return;
    if(e.code==='Escape'&&this.helpOpen){e.preventDefault();e.stopImmediatePropagation();this.closeHelp();return;}
    if(e.code!=='KeyH'||!this.canOpenHelp()||e.target instanceof HTMLElement&&e.target.matches('input,textarea,[contenteditable=true]'))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(this.helpOpen)this.closeHelp();else this.showHelp(true);
  };
  setVisible(v:boolean):void{
    this.visible=v;
    this.root.hidden=!v;
    if(!v)this.closeHelp();
    if(v)this.syncPosition();
  }
  update(count:number,support:AllySupport):void{
    if(count===this.lastCount&&support===this.lastSupport)return;
    this.lastCount=count;this.lastSupport=support;
    const pct=relayPct;
    this.current.innerHTML=relayCurrentSupportHTML(support);
    this.nodeCount.textContent='已修 '+count;
    this.attack.textContent=pct(support.bonus);
    this.health.textContent=pct(support.health);
    this.root.setAttribute('aria-label','已修复 '+count+' 座节点。有效据点范围内友军继承玩家攻击 '+pct(support.bonus)+'，生命 '+pct(support.health)+'，防御 '+pct(support.defense)+'，攻速 '+pct(support.tempo)+'，回血 '+pct(support.recovery)+'，暴击 '+pct(support.critical)+'，闪避 '+pct(support.avoidance));
  }
  dispose():void{
    window.removeEventListener('keydown',this.onKeyDown,true);
    document.removeEventListener('click',this.onOutsidePointer,true);
    this.observer.disconnect();
    window.removeEventListener('resize',this.syncPosition);
    this.root.remove();
  }
}
