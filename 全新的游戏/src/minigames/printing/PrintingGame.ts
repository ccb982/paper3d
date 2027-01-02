import { simNowMs } from '../../services/SimClock';
import type { MiniGame, MiniGameHost } from '../MiniGameTypes';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { PAYMENT_MATERIALS, PrintingOrder, type PrintingOutcome } from './PrintingOrder';
import { PrintingPower, PrintingWheel, TAU } from './PrintingWheel';
import { PrintingDial } from './PrintingDial';
import './printing.css';

type Stage = 'choose'|'quantity'|'materials'|'price'|'quote'|'broken';
type Sector = {label:string; value: number|string[]};

export class PrintingGame implements MiniGame {
  readonly id='purui_printing';
  readonly title='普瑞印刷';
  readonly hint='看准力度，按空格或点「发力」。停稳前可补力、反拨，也可按住轮缘刹车。';
  private root!: HTMLElement;
  private host!: MiniGameHost;
  private canvas!: HTMLCanvasElement;
  private dial?: PrintingDial;
  private power=new PrintingPower();
  private gauge=this.el('button','printing-power');
  private strength=this.el('strong','printing-strength');
  private mark=this.el('span','printing-power-mark');
  private push=this.el('button','printing-push','发力');
  private reverse=this.el('button','printing-reverse','反拨');
  private lastHit=this.el('span','printing-last-hit');
  private rate=this.el('span','printing-rate');
  private icon?:Element;
  private displayed=-1;
  private info!: HTMLElement;
  private reading=this.el('div','printing-reading');
  private motion=this.el('span','printing-motion');
  private value=this.el('strong','printing-value');
  private pay!: HTMLButtonElement;
  private waiverWrap!: HTMLLabelElement;
  private waiverInput!: HTMLInputElement;
  private leave!: HTMLButtonElement;
  private status!: HTMLElement;
  private wear!: HTMLElement;
  private wearText!: HTMLElement;
  private speed=this.el('span','printing-speed');
  private choices!: HTMLElement;
  private box!: HTMLElement;
  private progress!: HTMLElement;
  private wheel = new PrintingWheel();
  private stage: Stage='choose';
  private sectors: Sector[]=[];
  private materials: string[]=[];
  private priceIndex=0;
  private insufficient=false;
  private raf=0;
  private stamp=0;
  private disposed=false;
  private pointer: {id:number; angle:number|null; at:number}|null=null;
  constructor(private order: PrintingOrder,private icons?: ItemIconRegistry|null) {}
  private name(id:string):string {return this.order.items.getItemConfig(id)?.name??id;}
  private el<K extends keyof HTMLElementTagNameMap>(tag:K, cls:string, text=''):HTMLElementTagNameMap[K] {
    const node=document.createElement(tag);node.className=cls;node.textContent=text;return node;
  }
  mount(parent:HTMLElement,host:MiniGameHost):void {
    this.host=host;
    this.root=this.el('section','printing-game');
    this.progress=this.el('div','printing-progress');
    this.status=this.el('div','printing-status');
    this.choices=this.el('div','printing-catalog');
    this.box=this.el('div','printing-workbench');
    const machine=this.el('div','printing-machine');
    const bezel=this.el('div','printing-wheel-bezel');
    this.canvas=this.el('canvas','printing-wheel');
    this.canvas.setAttribute('aria-label','印刷转盘。可拖动轮缘，或用左右方向键发力。');
    this.canvas.tabIndex=0;
    bezel.append(this.canvas);
    this.wearText=this.el('span','printing-wear-text');
    const gauges=this.el('div','printing-gauges');
    gauges.append(this.speed,this.wearText);
    const track=this.el('div','printing-wear-track');
    this.wear=this.el('div','printing-wear-fill');track.append(this.wear);
    this.reading.append(this.motion,this.value);
    const rail=this.el('span','printing-rail');
    rail.append(this.el('span','printing-fill'),this.mark,this.el('span','printing-cursor'));
    this.gauge.setAttribute('aria-label','按当前力度发力');
    this.gauge.append(this.el('span','printing-power-label','力度'),rail,this.strength);
    machine.append(bezel,this.gauge);
    this.info=this.el('div','printing-info');
    const readout=this.el('div','printing-readout');
    readout.append(this.reading,this.info,this.rate,gauges,track);
    this.box.append(machine,readout);
    const actions=this.el('div','printing-actions');
    this.pay=this.el('button','printing-pay','支付材料');
    this.pay.type='button';this.pay.onclick=()=>this.purchase();
    this.leave=this.el('button','printing-leave','不印了');
    this.leave.type='button';this.leave.onclick=()=>this.finish(this.insufficient?'leave':this.stage==='choose'&&this.order.rewardsEarned>0?'paid':'cancel');
    this.reverse.append(this.el('kbd','','←'));
    this.push.append(this.el('kbd','','空格'));
    for(const b of [this.push,this.reverse,this.gauge]) {
      b.type='button';
      const fire=()=>this.strike(b===this.reverse?-1:1);
      b.onpointerdown=(e)=>{
        if(!e.isPrimary || e.button!==0)return;
        e.preventDefault();
        fire();
      };
      // 键盘或辅助技术产生的 click 没有 pointerdown。
      b.onclick=e=>{ if(e.detail===0)fire(); };
    }
    const strip=this.el('div','printing-strip');
    strip.append(this.status,this.progress);
    this.waiverWrap=this.el('label','printing-waiver');this.waiverWrap.style.cssText='display:none;align-items:center;gap:6px;font-size:12px;cursor:pointer';
    this.waiverInput=document.createElement('input');this.waiverInput.type='checkbox';
    this.waiverInput.onchange=()=>{ if(this.stage==='quote') this.pay.disabled=this.insufficient&&!(this.waiverInput.checked&&this.order.waiverAvailable); };
    this.waiverWrap.append(this.waiverInput,document.createTextNode('使用教父的卡（今日抵扣本次材料）'));
    actions.append(this.leave,this.lastHit,this.reverse,this.push,this.waiverWrap,this.pay);
    this.root.append(strip,this.choices,this.box,actions);
    parent.append(this.root);
    this.canvas.addEventListener('pointerdown',this.pointerDown);
    this.canvas.addEventListener('pointermove',this.pointerMove);
    this.canvas.addEventListener('pointerup',this.pointerUp);
    this.canvas.addEventListener('pointercancel',this.pointerCancel);
    this.canvas.addEventListener('lostpointercapture',this.pointerCancel);
    window.addEventListener('keydown',this.keyDown,true);
    window.addEventListener('blur',this.releaseInput);
    this.showChoose();
  }
  private showChoose():void {
    this.stage='choose';
    this.insufficient=false;
    this.progress.textContent='连印 '+this.order.rewardProgress+' / 3　·　已获 AMA-10的毛 × '+this.order.rewardsEarned;
    this.status.textContent=this.order.paid?'印刷完毕。下一组想印什么？':'选择一种已持有的 L0–L3 道具。';
    this.box.hidden=true;this.pay.hidden=true;this.waiverWrap.style.display='none';this.choices.hidden=false;
    this.syncControls();
    this.leave.textContent='不印了';
    this.choices.replaceChildren();
    const available=this.order.availableItems;
    if(!available.length){
      this.status.textContent='普瑞印刷：只能印刷L0–L3道具，需要有原件。';
      this.choices.append(this.el('div','printing-empty','没有可印刷的L0–L3道具。请携带至少一件原件。'));
    }
    for(const item of available){
      const b=this.el('button','printing-item');
      b.type='button';b.dataset.item=item.id;
      if(this.icons){const icon=this.icons.createIconElement(item.id);icon.classList.add('printing-item-icon');b.append(icon);}
      b.append(this.el('span','printing-item-name',item.name+' ×'+this.order.ownedCount(item.id)));
      const { maximum, label } = this.order.printLimit(item.id);
      if (label) b.append(this.el('small','',label));
      b.disabled = maximum < 1;
      b.onclick=()=>{
        if(!this.order.choose(item.id))return;
        this.choices.hidden=true;this.box.hidden=false;this.materials=[];this.priceIndex=0;
        this.icon=b.querySelector('.printing-item-icon')??undefined;
        this.wheel=new PrintingWheel();
        this.power=new PrintingPower();
        this.dial??=new PrintingDial(this.canvas);
        this.setWheel('quantity',Array.from({length: 6},(_,i)=>i%maximum+1).map(n=>({label:String(n),value:n})), '第一步 · 印刷数量');
      };
      this.choices.append(b);
    }
  }
  private setWheel(stage:Stage,sectors:Sector[],label:string):void {
    this.stage=stage;this.sectors=sectors;
    this.status.textContent=label;
    this.wheel.prepare(sectors.length);
    this.dial!.setFace(sectors.map(s=>s.label),stage==='materials');
    this.pay.hidden=true;this.waiverWrap.style.display='none';
    this.syncControls();this.renderInfo();this.draw();this.animate();
  }
  private materialSectors():Sector[] {
    // Single and double material quotes are mixed on the same visible wheel.
    const shuffled=[...PAYMENT_MATERIALS];
    for(let i=shuffled.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];}
    return shuffled.slice(0,6).map((id,i)=>{
      const ids=i%2===0?[id]:[id,shuffled[(i+4)%shuffled.length]];
      return {label:ids.map(m=>this.name(m)).join(' / '),value:ids};
    });
  }
  private nextPrice():void {
    const id=this.materials[this.priceIndex];
    this.setWheel('price',[1,2,3,4,5,6].map(n=>({label:String(n),value:n})),
      '第三步 · '+this.name(id)+' / 每件单价');
  }
  private landed():void {
    const result=this.sectors[this.wheel.sector(this.sectors.length)]?.value;
    if(this.stage==='quantity'&&typeof result==='number'){
      this.order.quantity=result;
      this.setWheel('materials',this.materialSectors(),'第二步 · 支付材料');
    }else if(this.stage==='materials'&&Array.isArray(result)){
      this.materials=result;this.priceIndex=0;this.nextPrice();
    }else if(this.stage==='price'&&typeof result==='number'){
      this.order.prices.push({itemId:this.materials[this.priceIndex],unit:result});
      this.priceIndex++;
      if(this.priceIndex<this.materials.length)this.nextPrice();
      else this.showQuote();
    }
  }
  private showQuote():void {
    this.stage='quote';
    if(!this.order.itemId||!this.order.canPrint(this.order.itemId)){
      this.insufficient=false;this.pay.hidden=true;
      this.status.textContent='原件已经不在手上，无法继续印刷。';
      this.leave.textContent='告辞';this.syncControls();this.renderInfo();this.draw();return;
    }
    this.insufficient=!this.order.canPay;
    this.status.textContent=this.insufficient?'材料不够。普瑞印刷看着你，等你作决定。':'报价已锁定，可以支付材料。';
    this.pay.hidden=false;this.pay.disabled=this.insufficient;
    this.waiverWrap.style.display=this.order.waiverAvailable?'inline-flex':'none';
    this.waiverInput.checked=false;
    this.wheel.prepare(this.sectors.length,this.insufficient);
    this.leave.textContent=this.insufficient?'买不起，告辞':'不买了';
    this.syncControls();this.renderInfo();this.draw();
    if(this.insufficient)this.animate();
  }
  private renderInfo():void {
    this.info.replaceChildren();
    const title=this.el('div','printing-order-title',this.order.itemId?this.name(this.order.itemId):'');
    const heading=this.el('div','printing-heading');
    if(this.icon)heading.append(this.icon);
    heading.append(title,this.el('div','printing-quantity',this.order.quantity?'× '+this.order.quantity:'× ?'));
    this.info.append(this.el('div','printing-label','本次印刷'),heading);
    const label=this.order.itemId && this.order.printLimit(this.order.itemId).label;
    if(label)this.info.append(this.el('small','',label));
    if(!this.materials.length){
      const row=this.el('div','printing-price-row');
      row.append(this.el('b','','支付材料'),this.el('small','','单价待定'),this.el('span','','待转'));
      this.info.append(row);
    }
    for(const id of this.materials){
      const price=this.order.prices.find(p=>p.itemId===id);
      const have=this.order.items.accessibleCount(id);
      const row=this.el('div','printing-price-row');
      row.append(this.el('b','',this.name(id)),this.el('small','',price?'单价 '+price.unit+' × '+this.order.quantity:'单价待转'));
      if(price){
        const cost=price.unit*this.order.quantity;
        const line=this.el('span',have<cost?'printing-short':'printing-enough',have+' / '+cost);line.title='持有 / 需要';
        row.append(line);
      }else row.append(this.el('span','','持有 '+have));
      this.info.append(row);
    }
    if(this.stage==='quote'&&this.insufficient){
      this.info.append(this.el('div','printing-warning','报价已锁定。继续猛转，轴承可能会断……'));
    }
  }
  private purchase():void {
    if(this.stage!=='quote'||this.insufficient)return;
    const result=this.order.pay(this.waiverInput.checked&&this.order.waiverAvailable);
    if(result==='ok')this.showChoose();
    else if(result==='reward'){
      this.showChoose();
      this.status.textContent='普瑞印刷：连续三单！这根AMA-10的毛送你。还想印什么？';
    }
    else if(result==='short'||result==='invalid')this.showQuote();
    else if(result==='full'){
      this.status.textContent='印刷入库失败。请检查背包空间和存档，材料未扣除。';
      this.leave.textContent='告辞';this.leave.onclick=()=>this.finish('full');
      this.pay.disabled=true;
    }
  }
  private get canTurn():boolean {
    return !this.disposed && this.stage!=='choose' && this.stage!=='broken' &&
      (this.stage!=='quote' || this.insufficient);
  }
  private syncControls():void {
    this.reverse.hidden=this.push.hidden=!this.canTurn;
    this.gauge.disabled=!this.canTurn;
    this.rate.hidden=!this.canTurn;
    this.lastHit.textContent='';
    this.mark.hidden=true;
    this.displayed=-1;
  }
  private strike(direction:-1|1):void {
    if(!this.canTurn || this.pointer || this.displayed<0)return;
    // 以玩家最后看到的读数结算，避免低帧率下按键事件取到尚未显示的下一格。
    const power=this.displayed;
    this.advanceTime(simNowMs());
    if(!this.wheel.strike(direction,power/100))return;
    this.mark.hidden=false;
    this.mark.style.bottom=power+'%';
    this.lastHit.textContent=(direction>0?'正拨  ':'反拨  ')+power+'%';
    this.lastHit.getAnimations().forEach(a=>a.cancel());
    this.lastHit.animate([{transform:'translateX(-5px)',color:'#fff'}, {transform:'none'}],{duration:220});
    this.animate();
  }
  private animate():void {
    if(this.raf || this.disposed)return;
    this.stamp=simNowMs();
    this.raf=requestAnimationFrame(this.frame);
  }
  private advanceTime(now:number):void {
    if(now<=this.stamp)return;
    const dt=Math.min(.25,(now-this.stamp)/1000);
    if(this.canTurn)this.power.step(dt);
    if(this.wheel.active)this.wheel.step(dt);
    this.stamp=now;
  }
  private frame=(_wallTimestamp:number):void=>{
    this.raf=0;
    if(this.disposed)return;
    this.advanceTime(simNowMs());
    if(this.wheel.broken && this.stage!=='broken'){
      this.stage='broken';
      this.releaseInput();
      this.syncControls();
      this.renderInfo();
      this.leave.disabled=this.pay.disabled=true;
      this.status.textContent='咔嚓！转轴断了……';
    }
    this.draw();
    if(this.wheel.settled && this.stage!=='quote'){
      if(this.stage==='broken')this.finish(this.order.breakWheel());
      else this.landed();
      return;
    }
    if(this.canTurn || this.wheel.active)this.raf=requestAnimationFrame(this.frame);
  };

  private pointerDown=(e:PointerEvent):void=>{
    if(!this.canTurn || this.pointer || e.button!==0)return;
    const p=this.dial!.point(e);
    if(p.radius<.17 || p.radius>1.07)return;
    e.preventDefault();
    if(this.raf)this.advanceTime(simNowMs());
    if(!this.wheel.grab())return;
    this.pointer={id:e.pointerId,angle:p.angle,at:e.timeStamp};
    this.canvas.setPointerCapture(e.pointerId);
    this.animate();
  };
  private sample(e:PointerEvent):void {
    const hand=this.pointer;
    if(!hand || hand.id!==e.pointerId || this.wheel.broken)return;
    this.advanceTime(simNowMs());
    const p=this.dial!.point(e);
    // 穿过轴心时角度不连续。重新接触轮缘再建立参照，不能凭空多转半圈。
    if(p.radius<.14){hand.angle=null;hand.at=e.timeStamp;return;}
    if(hand.angle!=null) {
      const d=p.angle-hand.angle;
      const delta=Math.atan2(Math.sin(d),Math.cos(d));
      if(Math.abs(delta)<.0001)return;
      this.wheel.drag(delta,(e.timeStamp-hand.at)/1000,p.radius);
    }
    hand.angle=p.angle;hand.at=e.timeStamp;
  }
  private pointerMove=(e:PointerEvent):void=>{
    if(this.pointer?.id!==e.pointerId)return;
    const samples=e.getCoalescedEvents?.();
    if(samples?.length)for(const s of samples)this.sample(s);
    else this.sample(e);
  };
  private pointerUp=(e:PointerEvent):void=>{
    if(this.pointer?.id!==e.pointerId)return;
    this.sample(e);
    this.releaseInput();
  };
  private pointerCancel=(e:PointerEvent):void=>{
    if(this.pointer?.id===e.pointerId)this.releaseInput();
  };
  private keyDown=(e:KeyboardEvent):void=>{
    if(!this.canTurn || this.pointer || e.altKey || e.metaKey || e.ctrlKey ||
      (e.code!=='ArrowRight' && e.code!=='ArrowLeft' && e.code!=='Space'))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(e.repeat)return;
    this.strike(e.code==='ArrowLeft'?-1:1);
  };
  private releaseInput=():void=>{
    const id=this.pointer?.id;
    this.pointer=null;
    this.wheel.release();
    if(id!=null && this.canvas.hasPointerCapture(id))this.canvas.releasePointerCapture(id);
    // Reflect release immediately, even when the next game frame is throttled.
    if (!this.disposed && this.dial && this.canvas.isConnected) this.draw();
  };

  private draw():void {
    const wheel=this.wheel;
    this.dial!.draw(wheel);
    const power=this.canTurn?Math.round(this.power.value*100):0;
    if(this.displayed!==power) {
      this.displayed=power;
      this.gauge.style.setProperty('--power',power+'%');
      this.strength.textContent=this.canTurn?power+'%':'—';
    }
    if(!this.rate.hidden) {
      const text='发力条速度  × '+this.power.rateMultiplier.toFixed(1);
      if(this.rate.textContent!==text)this.rate.textContent=text;
    }
    const state=wheel.broken?'转轴断裂':this.stage==='quote'?'报价锁定':
      this.pointer?'手动控盘':wheel.moving?'惯性滑行':wheel.engaged?'等待停稳':'等待发力';
    const label=wheel.broken?'损坏':this.stage==='quote'?(this.insufficient?'材料不足':'待支付'):
      this.sectors[wheel.sector()].label;
    if(this.motion.textContent!==state)this.motion.textContent=state;
    if(this.value.textContent!==label){
      this.value.textContent=label;
      this.value.classList.toggle('is-number',/^\d+$/.test(label));
    }
    const rpm=Math.round(wheel.velocity*60/TAU);
    const speed=(rpm>0?'顺时针  ':rpm<0?'逆时针  ':'')+Math.abs(rpm)+' 转/分';
    if(this.speed.textContent!==speed)this.speed.textContent=speed;
    this.canvas.style.cursor=this.pointer?'grabbing':this.canTurn?'grab':'default';
    this.wear.style.width=wheel.wear+'%';
    const wear=wheel.broken?'轴承已损坏':wheel.wear>0?'轴承损耗 '+Math.floor(wheel.wear)+'%':'轴承完好';
    if(this.wearText.textContent!==wear)this.wearText.textContent=wear;
    this.wearText.classList.toggle('printing-short',wheel.wear>50);
  }
  private finish(outcome:PrintingOutcome):void {
    this.order.end(outcome);this.host.finish(this.order.paid*33,outcome);
  }
  dispose():void {
    this.disposed=true;
    if(this.raf)cancelAnimationFrame(this.raf);
    this.raf=0;
    this.releaseInput();
    this.canvas.removeEventListener('lostpointercapture',this.pointerCancel);
    window.removeEventListener('keydown',this.keyDown,true);
    window.removeEventListener('blur',this.releaseInput);
    this.canvas.removeEventListener('pointerdown',this.pointerDown);
    this.canvas.removeEventListener('pointermove',this.pointerMove);
    this.canvas.removeEventListener('pointerup',this.pointerUp);
    this.canvas.removeEventListener('pointercancel',this.pointerCancel);
    this.dial?.dispose();
    this.root.remove();
  }
}
