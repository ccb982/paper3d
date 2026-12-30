import { MOBILE_RUNTIME } from '../RuntimeBudget';
import { InputBinding } from './InputBinding';
import { createInputActions } from './InputActions';
import './touch.css';

/** Coarse pointer, not screen width: desktop users keep original bindings. */
export function isTouchDevice(): boolean {
  return MOBILE_RUNTIME;
}
export function installTouchMode(): void {
  document.documentElement.classList.toggle('touch-mode', isTouchDevice());
}

type Mode = 'world' | 'base';
type Options = { mode: Mode; canvas?: HTMLCanvasElement; allowCanvasGesture?:(x:number,y:number)=>boolean; onHand?: (hand: 'left'|'right') => void; onInventory?:()=>void; onCameraSettings?:()=>void };

/** Device only: no physics, no inventory logic, no synthetic keyboard or mouse events. */
export class TouchBinding extends InputBinding {
  private readonly root: HTMLDivElement;
  private readonly stick: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private readonly controller = new AbortController();
  private moveId: number | null = null;
  private moveOrigin = {x:0,y:0};
  private moveRadius = 42;
  private readonly canvasPoints = new Map<number,{x:number;y:number}>();
  private pinching=false;
  private singleLookId:number|null=null;
  private suppressCanvasClick=false;
  private attackId: number | null = null;
  private jumpHeld=false;
  private suspended = false;
  private phase = '';
  private readonly buttons = new Map<string,HTMLButtonElement>();
  private diag:HTMLDivElement|null=null;
  private diagSource='none';
  private diagMotion=0;
  private diagX=0;
  private diagY=0;
  constructor(private readonly opts: Options) {
    super();
    this.state.pointer = {x:.5,y:.5};
    this.root = document.createElement('div');
    this.root.className = `touch-controls touch-controls--${opts.mode}`;
    this.root.setAttribute('aria-label','触屏控制');
    this.stick = document.createElement('div');
    this.stick.className = 'touch-stick';
    this.stick.hidden = true;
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
    add(main,'interact','交互',()=>this.requestInteract());
    const jump=add(main,'jump','跳跃',()=>{this.state.pressed.jump=true;this.jumpHeld=true;this.state.held.jump=true;});
    jump.addEventListener('pointerdown',e=>jump.setPointerCapture(e.pointerId),{signal});
    for(const ev of ['pointerup','pointercancel','lostpointercapture'])jump.addEventListener(ev,()=>{this.jumpHeld=false;this.state.held.jump=false;},{signal});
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
      if(opts.onCameraSettings)add(top,'camera-settings','镜头',()=>opts.onCameraSettings?.());
    }else{
      if(opts.onHand){
        const hands=document.createElement('div');hands.className='touch-relic-hands';
        for(const hand of ['left','right'] as const){
          const name=hand==='left'?'左手':'右手';
          const b=add(hands,hand+'-hand',name,()=>opts.onHand?.(hand));
          b.className='ui-interact-prompt touch-relic-hand touch-'+hand+'-hand';
          const key=document.createElement('span');key.className='ak-key';key.textContent=name;
          const label=document.createElement('span');label.className='ak-label';
          const action=document.createElement('span');action.className='touch-hand-action';
          const item=document.createElement('span');item.className='ak-relic-name';
          label.append(action,item);b.replaceChildren(key,label);
          b.dataset.prompt='';b.hidden=true;
        }
        this.root.append(hands);
      }
      if(opts.onInventory)add(main,'inventory','背包',()=>opts.onInventory?.());
      add(main,'zoom-in','＋',()=>{this.state.zoomAxis-=120;});
      add(main,'zoom-out','－',()=>{this.state.zoomAxis+=120;});
    }
    if(opts.canvas)this.bindCanvas(opts.canvas);
    this.root.append(main,top);document.body.append(this.root);
    if(new URLSearchParams(location.search).get('touchdiag')==='1'){
      this.diag=document.createElement('div');
      this.diag.style.cssText='position:fixed;left:50%;top:30%;transform:translateX(-50%);z-index:19000;pointer-events:none;background:#000b;color:#fff;padding:6px 10px;font:12px monospace;white-space:pre;';
      document.body.append(this.diag);
    }
    window.addEventListener('blur',()=>this.clear(),{signal});
    window.addEventListener('pagehide',()=>this.clear(),{signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.clear();},{signal});
    let landscape=innerWidth>innerHeight;
    window.addEventListener('resize',()=>{const next=innerWidth>innerHeight;if(next!==landscape){landscape=next;this.clear();}},{signal});
    document.addEventListener('game-orientation-change',()=>this.clear(),{signal});
  }
  /** One finger beginning in the lower-left scene owns a floating stick.
   * Other scene fingers rotate/pinch independently; real UI is never intercepted. */
  private bindCanvas(canvas:HTMLCanvasElement):void{
    const signal=this.controller.signal;
    canvas.style.touchAction='none';
    const span=()=>{const [a,b]=this.canvasPoints.values();return a&&b?Math.hypot(a.x-b.x,a.y-b.y):0;};
    const start=(id:number,x:number,y:number)=>{
      if(this.suspended||this.opts.allowCanvasGesture?.(x,y)===false)return false;
      if(this.moveId===null&&this.inMoveZone(x,y)&&this.canvasPoints.size<2){
        this.beginMove(id,x,y);
        this.suppressCanvasClick=true;
        return true;
      }
      if(this.canvasPoints.size>=2)return false;
      if(!this.canvasPoints.size){
        this.pinching=false;this.suppressCanvasClick=this.moveId!==null;
        // Any uncovered scene pixel outside the reserved movement start can rotate.
        this.singleLookId=id;
      }
      this.canvasPoints.set(id,{x,y});
      if(this.canvasPoints.size===2){this.pinching=true;this.suppressCanvasClick=true;this.state.lookAxis={x:0,y:0};}
      return true;
    };
    const move=(id:number,x:number,y:number)=>{
      if(this.suspended||!Number.isFinite(x)||!Number.isFinite(y))return false;
      if(id===this.moveId){this.move(x,y);this.suppressCanvasClick=true;return true;}
      const old=this.canvasPoints.get(id);if(!old)return false;
      const previous=span();this.canvasPoints.set(id,{x,y});
      if(this.pinching){
        const next=span();if(previous>6&&next>6){
          const delta=Math.log(previous/next)*300;
          this.state.zoomAxis=Math.max(-500,Math.min(500,this.state.zoomAxis+delta));
        }
        return true;
      }
      if(this.opts.mode==='world'&&this.singleLookId===id){
        this.state.lookAxis.x+=(x-old.x)*1.5;this.state.lookAxis.y+=(y-old.y)*1.5;
        if(this.diag){this.diagMotion++;this.diagX+=(x-old.x);this.diagY+=(y-old.y);}
        if(x!==old.x||y!==old.y)this.suppressCanvasClick=true;
        return true;
      }
      return false;
    };
    const end=(id:number)=>{
      if(id===this.moveId){this.stopMove();this.suppressCanvasClick=true;return true;}
      if(!this.canvasPoints.delete(id))return false;
      const wasPinching=this.pinching;
      // Resume from the remaining finger’s latest position, without a jump.
      if(this.canvasPoints.size===1&&wasPinching){this.pinching=false;this.singleLookId=this.canvasPoints.keys().next().value??null;}
      if(!this.canvasPoints.size){this.pinching=false;this.singleLookId=null;}
      return wasPinching;
    };
    // Select the stream from events actually delivered, not API feature detection.
    // X5/WebView may expose TouchEvent but only deliver PointerEvents to the canvas.
    // A normal browser sends pointerdown then touchstart; the native stream takes
    // ownership before any motion, avoiding doubled deltas or pointer-ID collisions.
    let source: 'native'|'pointer'|null=null;
    const onScene=(target:EventTarget|null,x:number,y:number)=>
      target===canvas || document.elementFromPoint(x,y)===canvas;
    const active=()=>this.moveId!==null||this.canvasPoints.size>0;
    const resetGesture=()=>{this.stopMove();this.canvasPoints.clear();this.pinching=false;this.singleLookId=null;};
    window.addEventListener('touchstart',e=>{
      const touches=Array.from(e.changedTouches).filter(p=>onScene(p.target,p.clientX,p.clientY));
      if(!touches.length||this.suspended)return;
      if(source==='pointer')resetGesture();
      source='native';this.diagSource='touch';
      let used=false;for(const p of touches)used=start(p.identifier,p.clientX,p.clientY)||used;
      if(used&&(this.opts.mode==='world'||this.pinching||this.moveId!==null)&&e.cancelable)e.preventDefault();
    },{signal,capture:true,passive:false});
    window.addEventListener('touchmove',e=>{
      if(source!=='native')return;
      let used=false;for(const p of Array.from(e.changedTouches))used=move(p.identifier,p.clientX,p.clientY)||used;
      if(used&&e.cancelable)e.preventDefault();
    },{signal,capture:true,passive:false});
    const finish=(e:TouchEvent)=>{
      if(source!=='native')return;
      let used=false;for(const p of Array.from(e.changedTouches))used=end(p.identifier)||used;
      if(!active())source=null;
      if(used&&e.cancelable)e.preventDefault();
    };
    window.addEventListener('touchend',finish,{signal,capture:true,passive:false});window.addEventListener('touchcancel',finish,{signal,capture:true,passive:false});
    window.addEventListener('pointerdown',e=>{
      if((e.pointerType==='mouse'&&(this.moveId!==null||!this.inMoveZone(e.clientX,e.clientY)))||(source==='native'&&active())||!onScene(e.target,e.clientX,e.clientY)||e.button!==0)return;
      if(!start(e.pointerId,e.clientX,e.clientY))return;
      source='pointer';this.diagSource='pointer';
      // Don't cancel pointerdown on touch: doing so can interfere with native
      // touchstart on embedded engines. touch-action:none already blocks pan.
      if(e.pointerType!=='touch'&&(this.opts.mode==='world'||this.pinching||e.pointerId===this.moveId))e.preventDefault();
      try{canvas.setPointerCapture(e.pointerId);}catch{/* window listeners still receive the gesture */}
    },{signal,capture:true,passive:false});
    window.addEventListener('pointermove',e=>{if(source==='pointer'&&move(e.pointerId,e.clientX,e.clientY)&&e.cancelable)e.preventDefault();},{signal,capture:true,passive:false});
    const finishPointer=(e:PointerEvent)=>{if(source!=='pointer')return;const used=end(e.pointerId);if(!active())source=null;if(used&&e.cancelable)e.preventDefault();};
    for(const ev of ['pointerup','pointercancel'] as const)window.addEventListener(ev,finishPointer,{signal,capture:true,passive:false});
    canvas.addEventListener('lostpointercapture',finishPointer,{signal});
    canvas.addEventListener('click',e=>{if(this.suppressCanvasClick){e.preventDefault();e.stopImmediatePropagation();this.suppressCanvasClick=false;}},{capture:true,signal});
    canvas.addEventListener('dblclick',e=>{if(this.suppressCanvasClick){e.preventDefault();e.stopImmediatePropagation();}},{capture:true,signal});
  }
  private inMoveZone(x:number,y:number):boolean{
    // Lower half × left 42%; real buttons still own their hit areas.
    return x>=0&&x<=innerWidth*.42&&y>=innerHeight*.5&&y<=innerHeight;
  }
  private beginMove(id:number,x:number,y:number):void{
    this.moveId=id;this.moveOrigin={x,y};
    this.stick.style.left=x+'px';this.stick.style.top=y+'px';this.stick.hidden=false;
    this.moveRadius=Math.max(1,this.stick.offsetWidth*.37);
    this.move(x,y);
  }
  private move(clientX:number,clientY:number):void{
    const radius=this.moveRadius;
    let x=(clientX-this.moveOrigin.x)/radius,y=(clientY-this.moveOrigin.y)/radius;
    const m=Math.hypot(x,y);if(m>1){x/=m;y/=m;}if(m<.12){x=0;y=0;}
    this.state.moveAxis={x,y};this.knob.style.transform=`translate(${x*radius}px,${y*radius}px)`;
  }
  private stopMove():void{this.moveId=null;this.state.moveAxis={x:0,y:0};this.knob.style.transform='';this.stick.hidden=true;}
  private clear():void{
    this.stopMove();this.canvasPoints.clear();this.pinching=false;this.singleLookId=null;this.suppressCanvasClick=false;this.attackId=null;this.jumpHeld=false;
    this.state= createInputActions();this.state.pointer={x:.5,y:.5};
  }
  update():void{if(this.opts.mode==='world'){this.state.held.jump=this.jumpHeld||this.state.pressed.jump;this.state.pressed.jump=false;}
    if(this.diag){const label=`${this.opts.mode}/${this.phase} ${this.suspended?'locked':'active'} ${this.diagSource} n=${this.canvasPoints.size}\nmove=${this.diagMotion} dx=${Math.round(this.diagX)} dy=${Math.round(this.diagY)}`;if(this.diag.textContent!==label)this.diag.textContent=label;}
  }
  /** The two hands have independent live labels and use the same grab/release callback. */
  setHandPrompt(hand:'left'|'right',prompt:{action:'拿起'|'放下';name:string}|null):void{
    const b=this.buttons.get(hand+'-hand');if(!b)return;
    const signature=prompt?prompt.action+'|'+prompt.name:'';
    if(b.dataset.prompt===signature)return;
    b.dataset.prompt=signature;
    const name=hand==='left'?'左手':'右手';
    const action=b.querySelector('.touch-hand-action')!;
    const item=b.querySelector('.ak-relic-name')!;
    action.textContent=prompt?prompt.action+' ':'';
    item.textContent=prompt?.name??'';b.hidden=!prompt;
    b.setAttribute('aria-label',prompt?name+' '+prompt.action+' '+prompt.name:name);
  }
  /** Context HUD and generic touch key fill the same edge-triggered input. */
  requestInteract(manual=false):void{
    if(this.suspended)return;
    this.state.pressed.interact=true;this.state.pressed.useItem=true;this.state.pressed.manualInteract=manual;
  }
  setPointerLock(_locked:boolean):void{} // A touch drag replaces pointer lock.
  setLockSuspended(suspended:boolean):void{if(this.suspended===suspended)return;this.suspended=suspended;this.root.hidden=suspended;if(suspended)this.clear();}
  setPhase(phase:string):void{
    if(this.phase===phase)return;this.phase=phase;this.root.dataset.phase=phase;
    const b=this.buttons.get('interact');if(b)b.textContent=phase==='sail'?'停靠':'交互';
    if(phase==='sail'){this.state.held.attack=false;this.attackId=null;}
  }
  forceUnlock():void{this.clear();}
  dispose():void{this.clear();this.controller.abort();this.root.remove();this.diag?.remove();}
}
