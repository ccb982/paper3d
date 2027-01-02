import type { MiniGame, MiniGameHost } from '../MiniGameTypes';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { ZC_ASSET, ZC_MATERIALS, ZC_RELICS, ZcSummonOrder, type ZcAttempt } from './ZcSummonOrder';
import { loadFtxCached } from '../../services/fx/AssetCache';
import { compositeFrameToCanvas } from '../../ui/shared/ftxFrameToCanvas';
import './zc.css';

export class ZcSummonGame implements MiniGame {
  readonly id='zc_summon';
  readonly title='325领域 / 召唤ZC';
  readonly hint='以材料作为供奉，成功召唤即可自选一件遗物。';
  private root!: HTMLElement;
  private host!: MiniGameHost;
  private heading!: HTMLElement;
  private status!: HTMLElement;
  private body!: HTMLElement;
  private foot!: HTMLElement;
  private action!: HTMLButtonElement;
  private inputs = new Map<string,HTMLInputElement>();
  private waiverInput:HTMLInputElement|null=null;
  private selected:string|null=null;
  private disposed=false;
  constructor(private readonly order:ZcSummonOrder,private readonly icons?:ItemIconRegistry|null,
    private readonly hooks:{onSummoned?:()=>void;onDispose?:()=>void}={}){}
  private el<K extends keyof HTMLElementTagNameMap>(tag:K,cls:string,text=''):HTMLElementTagNameMap[K] {
    const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;
  }
  private button(text:string,cls:string,cb:()=>void):HTMLButtonElement{
    const b=this.el('button',cls,text);b.type='button';b.onclick=cb;return b;
  }
  mount(parent:HTMLElement,host:MiniGameHost):void {
    this.host=host;
    this.root=this.el('section','zc-event');
    this.heading=this.el('div','zc-heading');
    this.status=this.el('div','zc-status');
    this.body=this.el('div','zc-event-body');
    this.foot=this.el('div','zc-event-footer');
    this.root.append(this.heading,this.status,this.body,this.foot);parent.append(this.root);
    if(this.order.pending)this.showRelics();else this.showOffer();
  }
  private header():void{
    this.heading.replaceChildren();
    const stats=[[this.order.pending?'下次供奉':'本次供奉',String(this.order.price),'份材料'],[this.order.pending?'下次成功率':'今日成功率',Math.round(this.order.chance*100)+'%','每次成功下降25%'],['累计召唤',String(this.order.totalSuccess),'本存档永久累计']];
    for(const [label,value,small] of stats){
      const card=this.el('div','zc-stat');
      card.append(this.el('small','',label),this.el('b','',value),this.el('span','',small));this.heading.append(card);
    }
  }
  private showOffer(last?:ZcAttempt):void{
    this.header();this.body.replaceChildren();this.foot.replaceChildren();this.inputs.clear();this.waiverInput=null;
    if(this.order.chance===0){
      this.status.textContent='ZC今天太累了，明天再来吧。';
      this.body.append(this.el('div','zc-empty','今日召唤成功率已降为 0%。不再收取任何材料。'));
      this.foot.append(this.button('离开','zc-btn',()=>this.host.finish(0,'tired')));return;
    }
    this.status.textContent=last==='failed'?'这次ZC没有响应。供奉已消耗，价格和成功率保持不变。':
      last==='wrong-location'?'这里不是325地块，无法进行召唤。':
      last==='unfunded'?'材料不足或供奉数量不正确，没有扣除任何材料。':
      '任意材料都可以混合供奉。每次尝试扣除报价，只有成功才会永久涨价。';
    const list=this.el('div','zc-materials');
    for(const m of ZC_MATERIALS){
      const have=this.order.items.accessibleCount(m.id);
      const row=this.el('label','zc-material');
      row.dataset.material=m.id;
      if(this.icons){const icon=this.icons.createIconElement(m.id);icon.classList.add('zc-icon');row.append(icon);}
      const text=this.el('span','zc-material-info');text.append(this.el('b','',m.name),this.el('small','','持有 '+have));
      const input=this.el('input','zc-input');input.type='number';input.min='0';input.max=String(Math.min(have,this.order.price));input.step='1';input.value='0';input.disabled=have===0;
      input.setAttribute('aria-label',m.name+'供奉数量');
      input.oninput=()=>{input.value=String(Math.min(Number(input.max),Math.max(0,Math.trunc(Number(input.value)||0))));this.updatePayment();};
      row.append(text,input);list.append(row);this.inputs.set(m.id,input);
    }
    this.body.append(list);
    if(this.order.waiverAvailable){
      const label=this.el('label','zc-waiver');label.style.cssText='display:flex;align-items:center;gap:8px;margin-top:10px;font-size:13px;cursor:pointer';
      const cb=this.el('input','');cb.type='checkbox';cb.onchange=()=>this.updatePayment();
      label.append(cb,this.el('span','','使用教父的卡（今日抵扣本次供奉材料）'));this.body.append(label);this.waiverInput=cb;
    }
    const auto=this.button('自动凑齐','zc-btn zc-auto',()=>this.autoFill());
    this.action=this.button('召唤ZC','zc-btn zc-primary',()=>this.attempt());
    const leave=this.button('离开','zc-btn',()=>this.host.finish(0,'leave'));
    this.foot.append(this.el('div','zc-sum'),auto,leave,this.action);
    this.autoFill();
  }
  private get payment(){return [...this.inputs].map(([itemId,e])=>({itemId,count:Number(e.value)})).filter(x=>x.count>0);}
  private autoFill():void{
    let left=this.order.price;
    const sorted=[...this.inputs].sort((a,b)=>Number(b[1].max)-Number(a[1].max));
    for(const [,input] of sorted){const n=Math.min(left,Number(input.max));input.value=String(n);left-=n;}
    this.updatePayment();
  }
  private updatePayment():void{
    const n=this.payment.reduce((s,x)=>s+x.count,0), target=this.order.price;
    const sum=this.foot.querySelector('.zc-sum')!;
    sum.textContent=n+' / '+target+' 份';
    sum.classList.toggle('zc-short',n!==target);
    this.action.disabled=n!==target||!this.order.onField;
  }
  private attempt():void{
    if(this.disposed||this.action.disabled)return;
    this.action.disabled=true;
    const result=this.order.attempt(this.payment, !!this.waiverInput?.checked);
    if(result==='success'||result==='pending')this.showRelics();else this.showOffer(result);
  }
  private showRelics():void{
    this.header();this.inputs.clear();this.body.replaceChildren();this.foot.replaceChildren();this.selected=null;
    const portrait=this.el('div','zc-portrait');
    const speech=this.el('div','zc-speech',this.order.chance===0?'ZC：今天太累了……这件你挑吧，明天再来。':'ZC：你居然真的把我召唤来了……挑一件遗物吧。');
    this.status.replaceChildren(portrait,speech);
    this.status.classList.add('zc-speaking');
    void loadFtxCached(ZC_ASSET).then(asset=>{
      if(this.disposed||!portrait.isConnected)return;
      const canvas=compositeFrameToCanvas(asset,asset.resolveFrame('前')??0);
      canvas.className='zc-portrait-image';portrait.replaceChildren(canvas);
    }).catch(()=>{if(portrait.isConnected)portrait.textContent='ZC';});
    const list=this.el('div','zc-relics');
    for(const relic of ZC_RELICS){
      const b=this.button('','zc-relic',()=>{
        this.selected=relic.id;
        for(const node of list.querySelectorAll('button'))node.classList.toggle('zc-selected',node.dataset.relic===relic.id);
        this.action.disabled=false;this.action.textContent='领取 '+relic.name;
      });
      b.dataset.relic=relic.id;
      if(this.icons){const icon=this.icons.createIconElement(relic.id,relic.iconFrame?.(1)??0);icon.classList.add('zc-relic-icon');b.append(icon);}
      const text=this.el('div','zc-relic-text');text.append(this.el('b','',relic.name),this.el('span','',relic.description));b.append(text);list.append(b);
    }
    this.body.append(list);
    this.action=this.button('选择一件遗物','zc-btn zc-primary',()=>{
      if(this.selected&&this.order.claim(this.selected))this.host.finish(100,'claimed');
    });this.action.disabled=true;
    this.foot.append(this.el('div','zc-sum','已成功召唤 · 奖励可稍后领取'),this.button('稍后领取','zc-btn',()=>this.host.finish(100,'pending')),this.action);
    this.hooks.onSummoned?.();
  }
  dispose():void{if(this.disposed)return;this.disposed=true;this.hooks.onDispose?.();this.root.remove();}
}
