import { InputBinding } from './InputBinding';
import { createInputActions } from './InputActions';
import './touch.css';

/** Coarse pointer, not screen width: desktop users keep original bindings. */
export function isTouchDevice(): boolean {
  const override = new URLSearchParams(location.search).get('touch');
  return override === '1' || (override !== '0' && navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches);
}
export function installTouchMode(): void {
  document.documentElement.classList.toggle('touch-mode', isTouchDevice());
}

type Mode = 'world' | 'base';
type Options = { mode: Mode; canvas?: HTMLCanvasElement; onHand?: (hand: 'left'|'right') => void };

/** Device only: no physics, no inventory logic, no synthetic keyboard or mouse events. */
export class TouchBinding extends InputBinding {
  private readonly root: HTMLDivElement;
  private readonly stick: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private readonly controller = new AbortController();
  private moveId: number | null = null;
  private lookId: number | null = null;
  private lookLast = {x:0,y:0};
  private attackId: number | null = null;
  private suspended = false;
  private phase = '';
  private readonly buttons = new Map<string,HTMLButtonElement>();
  constructor(private readonly opts: Options) {
    super();
    this.state.pointer = {x:.5,y:.5};
    this.root = document.createElement('div');
    this.root.className = `touch-controls touch-controls--${opts.mode}`;
    this.root.setAttribute('aria-label','触屏控制');
    this.stick = document.createElement('div');
    this.stick.className = 'touch-stick';
    this.stick.setAttribute('aria-label','移动摇杆');
    this.knob = document.createElement('div');
    this.knob.className = 'touch-stick-knob';
    this.stick.append(this.knob);
    this.root.append(this.stick);
    const main = document.createElement('div'); main.className = 'touch-actions';
    const top = document.createElement('div'); top.className = 'touch-menu';
    const add=(parent:HTMLElement,id:string,label:string,action:()=>void)=>{
      const b=document.createElement('button');b.type='button';b.className='touch-btn touch-'+id;b.textContent=label;
      b.dataset.touchAction=id;b.setAttribute('aria-label',label);this.buttons.set(id,b);parent.append(b);
      b.addEventListener('pointerdown',e=>{if(e.button!==0||this.suspended)return;e.preventDefault();e.stopPropagation();action();},{signal:this.controller.signal});
      return b;
    };
    const signal=this.controller.signal;
    add(main,'interact','交互',()=>{this.state.pressed.interact=true;this.state.pressed.useItem=true;});
    const jump=add(main,'jump','跳跃',()=>{this.state.pressed.jump=true;this.state.held.jump=true;});
    jump.addEventListener('pointerdown',e=>jump.setPointerCapture(e.pointerId),{signal});
    for(const ev of ['pointerup','pointercancel','lostpointercapture'])jump.addEventListener(ev,()=>{this.state.held.jump=false;},{signal});
    if(opts.mode==='world'){
      const fire=add(main,'attack','发射',()=>{});
      fire.addEventListener('pointerdown',e=>{if(this.suspended||this.attackId!==null)return;this.attackId=e.pointerId;this.state.pressed.attack=true;this.state.held.attack=true;fire.setPointerCapture(e.pointerId);},{signal});
      for(const ev of ['pointerup','pointercancel','lostpointercapture'])fire.addEventListener(ev,e=>{if((e as PointerEvent).pointerId!==this.attackId)return;this.attackId=null;this.state.held.attack=false;},{signal});
      add(main,'cancel','取消装填',()=>{this.state.pressed.cancelUse=true;});
      add(top,'inventory','背包',()=>{this.state.pressed.inventory=true;});
      add(top,'map','地图',()=>{this.state.pressed.map=true;});
      add(top,'allies','友军',()=>{this.state.pressed.allyRoster=true;});
      add(top,'zoom-in','＋',()=>{this.state.zoomAxis-=120;});
      add(top,'zoom-out','－',()=>{this.state.zoomAxis+=120;});
      const c=opts.canvas;
      if(c){
        c.addEventListener('pointerdown',e=>{if(this.suspended||e.pointerType==='mouse'||this.lookId!==null||e.clientX<innerWidth*.42)return;e.preventDefault();this.lookId=e.pointerId;this.lookLast={x:e.clientX,y:e.clientY};c.setPointerCapture(e.pointerId);},{signal});
        c.addEventListener('pointermove',e=>{if(this.suspended||e.pointerId!==this.lookId)return;e.preventDefault();this.state.lookAxis.x+=(e.clientX-this.lookLast.x)*1.5;this.state.lookAxis.y+=(e.clientY-this.lookLast.y)*1.5;this.lookLast={x:e.clientX,y:e.clientY};},{signal});
        for(const ev of ['pointerup','pointercancel','lostpointercapture'])c.addEventListener(ev,e=>{if((e as PointerEvent).pointerId===this.lookId)this.lookId=null;},{signal});
      }
    }else{
      add(main,'left-hand','左手',()=>opts.onHand?.('left'));
      add(main,'right-hand','右手',()=>opts.onHand?.('right'));
      add(main,'zoom-in','＋',()=>{this.state.zoomAxis-=120;});
      add(main,'zoom-out','－',()=>{this.state.zoomAxis+=120;});
    }
    this.root.append(main,top);document.body.append(this.root);
    this.stick.addEventListener('pointerdown',e=>{if(this.suspended||this.moveId!==null||e.button!==0)return;e.preventDefault();e.stopPropagation();this.moveId=e.pointerId;this.stick.setPointerCapture(e.pointerId);this.move(e);},{signal});
    this.stick.addEventListener('pointermove',e=>{if(e.pointerId===this.moveId&&!this.suspended){e.preventDefault();this.move(e);}},{signal});
    for(const ev of ['pointerup','pointercancel','lostpointercapture'])this.stick.addEventListener(ev,e=>{if((e as PointerEvent).pointerId===this.moveId)this.stopMove();},{signal});
    window.addEventListener('blur',()=>this.clear(),{signal});
    window.addEventListener('pagehide',()=>this.clear(),{signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.clear();},{signal});
    window.addEventListener('resize',()=>this.clear(),{signal});
  }
  private move(e:PointerEvent):void{
    const r=this.stick.getBoundingClientRect(), radius=Math.max(1,r.width*.37);
    let x=(e.clientX-r.left-r.width/2)/radius,y=(e.clientY-r.top-r.height/2)/radius;
    const m=Math.hypot(x,y);if(m>1){x/=m;y/=m;}if(m<.12){x=0;y=0;}
    this.state.moveAxis={x,y};this.knob.style.transform=`translate(${x*radius}px,${y*radius}px)`;
  }
  private stopMove():void{this.moveId=null;this.state.moveAxis={x:0,y:0};this.knob.style.transform='';}
  private clear():void{
    this.stopMove();this.lookId=null;this.attackId=null;
    this.state= createInputActions();this.state.pointer={x:.5,y:.5};
  }
  update():void{}
  setPointerLock(_locked:boolean):void{} // A touch drag replaces pointer lock.
  setLockSuspended(suspended:boolean):void{if(this.suspended===suspended)return;this.suspended=suspended;this.root.hidden=suspended;if(suspended)this.clear();}
  setPhase(phase:string):void{
    if(this.phase===phase)return;this.phase=phase;this.root.dataset.phase=phase;
    const b=this.buttons.get('interact');if(b)b.textContent=phase==='sail'?'停靠':'交互';
    if(phase==='sail'){this.state.held.attack=false;this.attackId=null;}
  }
  forceUnlock():void{this.clear();}
  dispose():void{this.clear();this.controller.abort();this.root.remove();}
}
