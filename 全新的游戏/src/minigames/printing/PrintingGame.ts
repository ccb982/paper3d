import type { MiniGame, MiniGameHost } from '../MiniGameTypes';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { PAYMENT_MATERIALS, PrintingOrder, type PrintingOutcome } from './PrintingOrder';
import { PrintingWheel } from './PrintingWheel';
import './printing.css';

type Stage = 'choose'|'quantity'|'materials'|'price'|'quote'|'broken';
type Sector = {label:string; value: number|string[]};
const TAU = 2*Math.PI;

export class PrintingGame implements MiniGame {
  readonly id='purui_printing';
  readonly title='普瑞印刷 / 临时印刷委托';
  readonly hint='印多少、用什么材料、多少钱，都由转盘决定。';
  private root!: HTMLElement;
  private host!: MiniGameHost;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private info!: HTMLElement;
  private spin!: HTMLButtonElement;
  private pay!: HTMLButtonElement;
  private leave!: HTMLButtonElement;
  private status!: HTMLElement;
  private wear!: HTMLElement;
  private wearText!: HTMLElement;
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
  private lastSector=-1;
  private peg=0;
  private disposed=false;
  private pointer: {id:number; angle:number; change:number; at:number}|null=null;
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
    this.canvas.width=600;this.canvas.height=600;
    this.canvas.setAttribute('aria-label','可拖动拨转的印刷转盘');
    this.ctx=this.canvas.getContext('2d')!;
    bezel.append(this.canvas);
    this.wearText=this.el('div','printing-wear-text','轴承 完好');
    const track=this.el('div','printing-wear-track');
    this.wear=this.el('div','printing-wear-fill');track.append(this.wear);
    this.spin=this.el('button','printing-spin','拨动转盘');
    this.spin.type='button';this.spin.addEventListener('click',()=>this.kick());
    machine.append(bezel,this.wearText,track,this.spin);
    this.info=this.el('div','printing-info');
    this.box.append(machine,this.info);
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
    this.spin.disabled=false;this.spin.textContent='拨动转盘';
    this.pay.hidden=true;this.lastSector=-1;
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
      this.setWheel('materials',this.materialSectors(),'第二步 · 随机支付材料');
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
      this.insufficient=false;this.pay.hidden=true;this.spin.disabled=true;
      this.status.textContent='原件已经不在手上，无法继续印刷。';
      this.leave.textContent='告辞';this.renderInfo();this.draw();return;
    }
    this.insufficient=!this.order.canPay;
    this.status.textContent=this.insufficient?'材料不够。普瑞印刷看着你，等你作决定。':'报价已锁定，可以支付材料。';
    this.pay.hidden=false;this.pay.disabled=this.insufficient;
    this.spin.disabled=!this.insufficient;
    this.spin.textContent=this.insufficient?'再拨一下':'报价已锁定';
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
  private kick(strength=12,direction=1):void {
    if(this.disposed||this.stage==='choose'||this.stage==='broken')return;
    if(this.stage==='quote'){
      if(!this.insufficient)return;
      this.wheel.impulse(strength*direction);
      if(this.wheel.broken){
        this.stage='broken';this.spin.disabled=true;this.leave.disabled=true;this.pay.disabled=true;
        this.status.textContent='咔嚓！转轴断了……';
        this.spin.textContent='转盘损坏';
      }
      this.animate();return;
    }
    if(this.wheel.start(Math.random,Math.max(3,Math.min(6,Math.round(strength/5)+2)),direction)){
      this.spin.disabled=true;this.animate();
    }
  }
  private animate():void {
    if(this.raf)return;
    this.stamp=performance.now();
    this.raf=requestAnimationFrame(this.frame);
  }
  private frame=(now:number):void=>{
    this.raf=0;if(this.disposed)return;
    const dt=Math.min(.05,Math.max(0,(now-this.stamp)/1000));this.stamp=now;
    this.wheel.step(dt);
    const sector=this.wheel.sector(this.sectors.length);
    if(sector!==this.lastSector){this.lastSector=sector;this.peg=0.42*Math.sign(this.wheel.velocity||1);}
    this.peg*=Math.exp(-dt*15);
    this.draw();
    if(this.wheel.moving){this.raf=requestAnimationFrame(this.frame);return;}
    this.peg=0;this.draw();
    if(this.stage==='broken'){this.finish(this.order.breakWheel());return;}
    if(this.stage!=='quote')this.landed();
  };
  private pointerAngle(e:PointerEvent):number{
    const r=this.canvas.getBoundingClientRect();
    return Math.atan2(e.clientY-r.top-r.height/2,e.clientX-r.left-r.width/2);
  }
  private pointerDown=(e:PointerEvent):void=>{
    if(this.stage==='choose'||this.stage==='broken'||(this.stage==='quote'&&!this.insufficient)||this.pointer)return;
    e.preventDefault();this.canvas.setPointerCapture(e.pointerId);
    this.pointer={id:e.pointerId,angle:this.pointerAngle(e),change:0,at:performance.now()};
  };
  private pointerMove=(e:PointerEvent):void=>{
    if(!this.pointer||this.pointer.id!==e.pointerId)return;
    const angle=this.pointerAngle(e);
    const delta=Math.atan2(Math.sin(angle-this.pointer.angle),Math.cos(angle-this.pointer.angle));
    this.pointer.angle=angle;this.pointer.change+=delta;
    if(this.stage==='quote'&&this.insufficient&&Math.abs(delta)>.04)this.kick(Math.min(20,Math.abs(delta)*34),Math.sign(delta));
  };
  private pointerUp=(e:PointerEvent):void=>{
    if(!this.pointer||this.pointer.id!==e.pointerId)return;
    const p=this.pointer;this.pointer=null;
    if(this.canvas.hasPointerCapture(e.pointerId))this.canvas.releasePointerCapture(e.pointerId);
    // A drag transfers angular momentum; a tap delivers a standard impulse.
    const speed=Math.abs(p.change)/Math.max(.05,(performance.now()-p.at)/1000);
    this.kick(Math.max(12,Math.min(30,12+speed*2)),Math.sign(p.change)||1);
  };
  private pointerCancel=():void=>{this.pointer=null;};
  private draw():void {
    const c=this.ctx, w=this.canvas.width, r=w*.42, cx=w/2,cy=w/2;
    c.clearRect(0,0,w,w);
    c.save();c.translate(cx,cy);
    const a=this.wheel.angle,n=this.sectors.length;
    if(!n){c.restore();return;}
    c.shadowColor='#0c111a66';c.shadowBlur=20;c.beginPath();c.arc(0,0,r+11,0,TAU);c.fillStyle='#13191e';c.fill();c.shadowBlur=0;
    c.save();c.rotate(a);
    const slice=TAU/n;
    for(let i=0;i<n;i++){
      const start=-Math.PI/2+i*slice-slice/2;
      c.beginPath();c.moveTo(0,0);c.arc(0,0,r,start,start+slice);c.closePath();
      c.fillStyle=i%2===0?'#edf0ed':'#29343b';c.fill();c.strokeStyle='#7c8b8b';c.lineWidth=2;c.stroke();
      const mid=start+slice/2;
      c.save();c.rotate(mid);c.translate(r*.67,0);c.rotate(Math.PI/2);
      c.fillStyle=i%2===0?'#252d33':'#f1f3ef';c.textAlign='center';c.textBaseline='middle';
      const labels=this.sectors[i].label.split(' / ');
      c.font='bold '+(labels.length>1?24:this.stage==='materials'?28:49)+'px Microsoft YaHei, sans-serif';
      labels.forEach((label,j)=>c.fillText(label,0,(j-(labels.length-1)/2)*27,r*.58));c.restore();
      const pegAngle=start;c.beginPath();c.arc(Math.cos(pegAngle)*(r-5),Math.sin(pegAngle)*(r-5),5,0,TAU);c.fillStyle='#cfb889';c.fill();
    }
    c.beginPath();c.arc(0,0,r+3,0,TAU);c.strokeStyle='#e0e2dd';c.lineWidth=6;c.stroke();
    c.beginPath();c.arc(0,0,47,0,TAU);c.fillStyle='#151b21';c.fill();c.strokeStyle='#c1c7c6';c.lineWidth=5;c.stroke();
    c.beginPath();c.arc(0,0,28,0,TAU);c.fillStyle=this.wheel.broken?'#ad543e':'#8d9a9e';c.fill();
    c.lineWidth=4;c.strokeStyle='#343c42';c.beginPath();c.moveTo(-20,0);c.lineTo(20,0);c.stroke();
    if(this.wheel.broken){
      c.strokeStyle='#a93124';c.lineWidth=8;c.beginPath();c.moveTo(0,0);c.lineTo(-45,37);c.lineTo(-25,84);c.lineTo(-96,176);c.lineTo(-80,239);c.stroke();
      c.beginPath();c.moveTo(0,0);c.lineTo(64,-32);c.lineTo(102,-102);c.lineTo(175,-170);c.stroke();
    }
    c.restore();
    // stationary sprung pointer; peg deflection responds to wheel passage.
    c.save();c.translate(0,-r-27);c.rotate(this.peg);
    c.beginPath();c.moveTo(-16,-8);c.lineTo(16,-8);c.lineTo(0,43);c.closePath();c.fillStyle='#d9a756';c.fill();c.strokeStyle='#38302a';c.lineWidth=4;c.stroke();c.restore();c.restore();
    this.wear.style.width=this.wheel.wear+'%';
    this.wearText.textContent=this.wheel.broken?'轴承 已损坏':this.wheel.wear>0?'轴承损耗 '+Math.floor(this.wheel.wear)+'%':'轴承 完好';
    this.wearText.classList.toggle('printing-short',this.wheel.wear>50);
  }
  private finish(outcome:PrintingOutcome):void {
    this.order.end(outcome);this.host.finish(this.order.paid*33,outcome);
  }
  dispose():void {
    this.disposed=true;
    if(this.raf)cancelAnimationFrame(this.raf);
    this.raf=0;
    if(this.pointer&&this.canvas.hasPointerCapture(this.pointer.id))this.canvas.releasePointerCapture(this.pointer.id);
    this.pointer=null;
    this.canvas.removeEventListener('pointerdown',this.pointerDown);
    this.canvas.removeEventListener('pointermove',this.pointerMove);
    this.canvas.removeEventListener('pointerup',this.pointerUp);
    this.canvas.removeEventListener('pointercancel',this.pointerCancel);
    this.root.remove();
  }
}
