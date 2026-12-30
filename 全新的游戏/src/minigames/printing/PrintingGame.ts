import type { MiniGame, MiniGameHost } from '../MiniGameTypes';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { PAYMENT_MATERIALS, PrintingOrder, type PrintingOutcome } from './PrintingOrder';
import { PrintingWheel, TAU } from './PrintingWheel';
import { PrintingDial } from './PrintingDial';
import './printing.css';

type Stage = 'choose'|'quantity'|'materials'|'price'|'quote'|'broken';
type Sector = {label:string; value: number|string[]};

export class PrintingGame implements MiniGame {
  readonly id='purui_printing';
  readonly title='普瑞印刷 / 临时印刷委托';
  readonly hint='沿盘缘拖动，松手滑行。停稳前可再拨、反拨或按住刹车。';
  private root!: HTMLElement;
  private host!: MiniGameHost;
  private canvas!: HTMLCanvasElement;
  private dial!: PrintingDial;
  private info!: HTMLElement;
  private reading=this.el('div','printing-reading');
  private motion=this.el('span','printing-motion');
  private value=this.el('strong','printing-value');
  private pay!: HTMLButtonElement;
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
  private key='';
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
    this.canvas.setAttribute('aria-label','手动印刷转盘，可拖动或按住左右方向键');
    this.canvas.tabIndex=0;
    this.dial=new PrintingDial(this.canvas);
    bezel.append(this.canvas);
    this.wearText=this.el('span','printing-wear-text');
    const gauges=this.el('div','printing-gauges');
    gauges.append(this.speed,this.wearText);
    const track=this.el('div','printing-wear-track');
    this.wear=this.el('div','printing-wear-fill');track.append(this.wear);
    this.reading.append(this.motion,this.value);
    machine.append(bezel);
    this.info=this.el('div','printing-info');
    const readout=this.el('div','printing-readout');
    readout.append(this.reading,this.info,gauges,track);
    this.box.append(machine,readout);
    const actions=this.el('div','printing-actions');
    this.pay=this.el('button','printing-pay','支付材料');
    this.pay.type='button';this.pay.onclick=()=>this.purchase();
    this.leave=this.el('button','printing-leave','不印了');
    this.leave.type='button';this.leave.onclick=()=>this.finish(this.insufficient?'leave':this.stage==='choose'&&this.order.rewardsEarned>0?'paid':'cancel');
    actions.append(this.leave,this.pay);
    this.root.append(this.progress,this.status,this.choices,this.box,actions);
    parent.append(this.root);
    this.canvas.addEventListener('pointerdown',this.pointerDown);
    this.canvas.addEventListener('pointermove',this.pointerMove);
    this.canvas.addEventListener('pointerup',this.pointerUp);
    this.canvas.addEventListener('pointercancel',this.pointerCancel);
    this.canvas.addEventListener('lostpointercapture',this.pointerCancel);
    window.addEventListener('keydown',this.keyDown,true);
    window.addEventListener('keyup',this.keyUp,true);
    window.addEventListener('blur',this.releaseInput);
    this.showChoose();
  }
  private showChoose():void {
    this.stage='choose';
    this.insufficient=false;
    this.progress.textContent='下一根 AMA-10的毛  '+this.order.rewardProgress+' / 3 · 本次已获得 '+this.order.rewardsEarned+' 根';
    this.status.textContent=this.order.paid?'印刷完毕。下一组想印什么？':'选择一种已持有的 L0–L3 道具。';
    this.box.hidden=true;this.pay.hidden=true;this.choices.hidden=false;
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
        this.wheel=new PrintingWheel();
        this.setWheel('quantity',Array.from({length: 6},(_,i)=>i%maximum+1).map(n=>({label:String(n),value:n})), '第一步 · 印刷数量');
      };
      this.choices.append(b);
    }
  }
  private setWheel(stage:Stage,sectors:Sector[],label:string):void {
    this.stage=stage;this.sectors=sectors;
    this.status.textContent=label;
    this.wheel.prepare(sectors.length);
    this.dial.setFace(sectors.map(s=>s.label),stage==='materials');
    this.pay.hidden=true;
    this.renderInfo();this.draw();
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
      this.leave.textContent='告辞';this.renderInfo();this.draw();return;
    }
    this.insufficient=!this.order.canPay;
    this.status.textContent=this.insufficient?'材料不够。普瑞印刷看着你，等你作决定。':'报价已锁定，可以支付材料。';
    this.pay.hidden=false;this.pay.disabled=this.insufficient;
    this.wheel.prepare(this.sectors.length,this.insufficient);
    this.leave.textContent=this.insufficient?'买不起，告辞':'不买了';
    this.renderInfo();this.draw();
  }
  private renderInfo():void {
    this.info.replaceChildren();
    const title=this.el('div','printing-order-title',this.order.itemId?this.name(this.order.itemId):'');
    this.info.append(this.el('div','printing-label','本次印刷'),title,
      this.el('div','printing-quantity',this.order.quantity?'× '+this.order.quantity:'数量待转'));
    const label=this.order.itemId && this.order.printLimit(this.order.itemId).label;
    if(label)this.info.append(this.el('small','',label));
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
      this.info.append(this.el('div','printing-warning','材料不足。报价不能重转，转盘却还能拨动……'));
    }
  }
  private purchase():void {
    if(this.stage!=='quote'||this.insufficient)return;
    const result=this.order.pay();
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
  private animate():void {
    if(this.raf || this.disposed)return;
    this.stamp=performance.now();
    this.raf=requestAnimationFrame(this.frame);
  }
  private advanceTime(now:number):void {
    if(now<=this.stamp)return;
    this.wheel.step(Math.min(.25,(now-this.stamp)/1000));
    this.stamp=now;
  }
  private frame=(now:number):void=>{
    this.raf=0;
    if(this.disposed)return;
    this.advanceTime(now);
    if(this.wheel.broken && this.stage!=='broken'){
      this.stage='broken';
      this.releaseInput();
      this.leave.disabled=this.pay.disabled=true;
      this.status.textContent='咔嚓！转轴断了……';
    }
    this.draw();
    if(this.wheel.active){this.raf=requestAnimationFrame(this.frame);return;}
    if(!this.wheel.settled)return;
    if(this.stage==='broken'){this.finish(this.order.breakWheel());return;}
    if(this.stage!=='quote')this.landed();
  };

  private point(e:PointerEvent) {
    const r=this.canvas.getBoundingClientRect();
    const x=e.clientX-r.left-r.width/2,y=e.clientY-r.top-r.height/2;
    return {angle:Math.atan2(y,x),radius:Math.hypot(x,y)/(r.width*.44)};
  }
  private pointerDown=(e:PointerEvent):void=>{
    if(!this.canTurn || this.pointer || this.key || e.button!==0)return;
    const p=this.point(e);
    if(p.radius<.17 || p.radius>1.07)return;
    e.preventDefault();
    if(this.raf)this.advanceTime(e.timeStamp);
    if(!this.wheel.grab())return;
    this.pointer={id:e.pointerId,angle:p.angle,at:e.timeStamp};
    this.canvas.setPointerCapture(e.pointerId);
    this.animate();
  };
  private sample(e:PointerEvent):void {
    const hand=this.pointer;
    if(!hand || hand.id!==e.pointerId || this.wheel.broken)return;
    this.advanceTime(e.timeStamp);
    const p=this.point(e);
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
      (e.code!=='ArrowRight' && e.code!=='ArrowLeft'))return;
    e.preventDefault();e.stopPropagation();
    if(e.repeat)return;
    if(this.raf)this.advanceTime(e.timeStamp);
    this.key=e.code;
    this.wheel.turn(e.code==='ArrowRight'?1:-1);
    this.animate();
  };
  private keyUp=(e:KeyboardEvent):void=>{
    if(this.key && this.key===e.code){
      this.advanceTime(e.timeStamp);
      this.releaseInput();
    }
  };
  private releaseInput=():void=>{
    const id=this.pointer?.id;
    this.pointer=null;
    this.key='';
    this.wheel.release();
    this.wheel.turn(0);
    if(id!=null && this.canvas.hasPointerCapture(id))this.canvas.releasePointerCapture(id);
  };

  private draw():void {
    const wheel=this.wheel;
    this.dial.draw(wheel);
    const state=wheel.broken?'转轴断裂':this.stage==='quote'?'报价锁定':
      this.pointer?'手动控盘':this.key?'施力中':wheel.moving?'惯性滑行':wheel.engaged?'等待停稳':'拖动盘缘';
    const label=wheel.broken?'损坏':this.stage==='quote'?(this.insufficient?'材料不足':'待支付'):
      this.sectors[wheel.sector()].label;
    if(this.motion.textContent!==state)this.motion.textContent=state;
    if(this.value.textContent!==label)this.value.textContent=label;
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
    window.removeEventListener('keyup',this.keyUp,true);
    window.removeEventListener('blur',this.releaseInput);
    this.canvas.removeEventListener('pointerdown',this.pointerDown);
    this.canvas.removeEventListener('pointermove',this.pointerMove);
    this.canvas.removeEventListener('pointerup',this.pointerUp);
    this.canvas.removeEventListener('pointercancel',this.pointerCancel);
    this.root.remove();
  }
}
