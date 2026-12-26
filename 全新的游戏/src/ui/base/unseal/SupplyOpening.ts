import * as THREE from 'three';
import { FxRuntime } from '../../../fx';
import { PackMesh } from './PackMesh';
import { UnsealRoom } from './UnsealRoom';
import './unseal.css';

type Gesture={id:number;mode:'zip'|'grab'|'turn';x:number;y:number;startX:number;startY:number;yaw:number;
  index:number;point:THREE.Vector3;offset:number};
type Phase='off'|'landing'|'ready'|'opening'|'reveal';
export type SupplyDraw={count:number;rarity:number};
const V=()=>new THREE.Vector3();
const clamp=THREE.MathUtils.clamp;
const smooth=(s:number)=>THREE.MathUtils.smoothstep(s,0,1);
const baseYaw=-.18;
const inks=[0x9de9ff,0xbf9aff,0xffb455];

/** 只借用调用方的 renderer 和时钟。无奖池、存档、物品 ID 或额外动画循环。 */
export class SupplyOpening {
  readonly pack=new PackMesh();
  readonly room=new UnsealRoom();
  readonly surface=document.createElement('div');
  private readonly fx:FxRuntime;
  private readonly trail={isActive:false,position:V(),velocity:V()};
  private readonly unregister:()=>void;
  private readonly slider:HTMLDivElement;
  private readonly action:HTMLButtonElement;
  private readonly info:HTMLElement;
  private readonly progress:HTMLElement;
  private readonly guide:HTMLElement;
  private readonly ray=new THREE.Raycaster();
  private readonly pt=V();
  private readonly prev=V();
  private readonly worldOrigin=V();
  private readonly gripGoal=V();
  private readonly velocity=V();
  private readonly target=V();
  private readonly listeners=new AbortController();
  private finger:Gesture|null=null;
  private phase:Phase='off';
  private tone=inks[0];
  private count=1;
  private elapsed=0;
  private phaseTime=0;
  private startProgress=0;
  private done:(()=>void)|null=null;
  private yaw=baseYaw;
  private tilt=0;
  private tiltSpeed=0;
  private wasFocused:HTMLElement|null=null;
  private puffed=false;
  private disposed=false;
  get active(){return this.phase!=='off'}
  constructor(private renderer:THREE.WebGLRenderer,parent:HTMLElement) {
    const {scene}=this.room;
    scene.add(this.pack.root);
    this.fx=new FxRuntime({scene,studioViewportHeight:()=>renderer.domElement.height});
    this.unregister=this.fx.registerSmokeTrail(()=>[this.trail]);
    const ui=this.surface;
    ui.className='supply-opening';
    ui.setAttribute('role','dialog');ui.setAttribute('aria-modal','true');ui.setAttribute('aria-label','物资交接');
    ui.tabIndex=-1;ui.hidden=true;
    ui.innerHTML=`
      <div class="so-head"><i></i><div><b>物资交接</b><small>SUPPLY  /  TRANSFER</small></div><span></span></div>
      <button type="button" class="so-skip" aria-label="跳过开包">跳过 <b>››</b></button>
      <div class="so-cue"><i></i><em>››</em></div>
      <div class="so-controls">
        <div class="so-instruction">拖动拉链开启物资包</div>
        <div class="so-meter"><i></i></div>
        <button class="so-auto" type="button">自动开包</button>
      </div>`;
    this.slider=ui.querySelector('.so-cue')!;
    this.action=ui.querySelector('.so-auto')!;
    this.guide=ui.querySelector('.so-instruction')!;
    this.progress=ui.querySelector('.so-meter i')!;
    this.info=ui.querySelector('.so-head span')!;
    const opts={signal:this.listeners.signal};
    ui.querySelector('.so-skip')!.addEventListener('click',()=>this.finish(),opts);
    this.action.addEventListener('click',()=>this.open(),opts);
    ui.addEventListener('pointerdown',this.down,opts);
    ui.addEventListener('pointermove',this.move,opts);
    ui.addEventListener('pointerup',this.up,opts);
    ui.addEventListener('pointercancel',this.cancel,opts);
    ui.addEventListener('lostpointercapture',this.cancel,opts);
    window.addEventListener('blur',this.cancel,opts);
    window.addEventListener('keydown',this.key,{...opts,capture:true});
    parent.appendChild(ui);
  }
  start(draw:SupplyDraw,done:()=>void){
    if(this.disposed||this.active)return;
    this.done=done;
    this.wasFocused=document.activeElement instanceof HTMLElement?document.activeElement:null;
    this.count=clamp(Math.round(draw.count),1,10);
    this.tone=inks[draw.rarity>=6?2:draw.rarity===5?1:0];
    this.pack.cloth.reset();this.pack.setRarity(this.tone);
    this.elapsed=this.phaseTime=0;this.yaw=baseYaw;this.tilt=-.075;this.tiltSpeed=0;
    this.pack.root.position.set(0,1.04,0);
    this.velocity.set(0,-1.55,0);this.target.set(0,0,0);
    this.trail.isActive=false;this.puffed=false;
    this.phase='landing';
    this.surface.hidden=false;
    this.surface.style.setProperty('--seal-light','#'+this.tone.toString(16).padStart(6,'0'));
    this.info.textContent=String(this.count).padStart(2,'0')+' 件';
    this.action.disabled=false;
    this.surface.focus({preventScroll:true});
    this.update(0);
  }
  private key=(e:KeyboardEvent)=>{
    if(!this.active||e.repeat)return;
    if(e.key==='Escape'){
      e.preventDefault();e.stopPropagation();this.finish();
    }else if((e.code==='Space'||e.key==='Enter')&&!(e.target instanceof HTMLButtonElement)){
      e.preventDefault();e.stopPropagation();this.open();
    }
  };
  open(){
    if(this.phase!=='ready'&&this.phase!=='landing')return;
    this.cancel();
    this.startProgress=this.pack.cloth.progress;
    this.phase='opening';this.phaseTime=0;
    this.action.disabled=true;
  }
  finish(){
    if(!this.active)return;
    const done=this.done;
    this.stop();done?.();
  }
  stop(){
    if(!this.active)return;
    this.cancel();this.phase='off';this.done=null;
    this.trail.isActive=false;this.fx.resetTransient();
    this.surface.hidden=true;
    this.wasFocused?.focus({preventScroll:true});this.wasFocused=null;
  }
  private cancel=()=>{
    const old=this.finger;this.finger=null;
    if(old && this.surface.hasPointerCapture(old.id))this.surface.releasePointerCapture(old.id);
    this.pack.cloth.setGrip(null);
    this.target.set(0,0,0);
    this.surface.removeAttribute('data-gesture');
  };
  private up=(e:PointerEvent)=>{
    if(this.finger?.id!==e.pointerId)return;
    this.move(e);
    const finish=this.finger?.mode==='zip' && this.pack.cloth.progress>.935;
    this.cancel();
    if(finish)this.open();
  };
  private project(v:THREE.Vector3){
    this.pack.root.localToWorld(v);v.project(this.room.camera);
    v.x=(v.x+1)*this.surface.clientWidth/2;v.y=(1-v.y)*this.surface.clientHeight/2;return v;
  }
  // 取屏幕上最近的缝线段，包体旋转或窗口改变后仍然沿真实拉链拖动。
  private zipperAt(x:number,y:number) {
    const a=this.prev,b=this.pt;let best=Infinity,fraction=0;
    this.pack.cloth.seamPoint(.035,a);this.project(a);
    for(let i=1;i<=32;i++){
      this.pack.cloth.seamPoint(.035+.93*i/32,b);this.project(b);
      const dx=b.x-a.x,dy=b.y-a.y;
      const f=clamp(((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy+.00001),0,1);
      const d=(x-a.x-f*dx)**2+(y-a.y-f*dy)**2;
      if(d<best){best=d;fraction=(i-1+f)/32}
      a.copy(b);
    }
    return fraction;
  }
  private down=(e:PointerEvent)=>{
    if(this.phase!=='ready'||this.finger||!e.isPrimary||e.button!==0||(e.target as Element).closest('button'))return;
    const bounds=this.surface.getBoundingClientRect();
    const x=e.clientX-bounds.left,y=e.clientY-bounds.top;
    const handle=this.project(this.pt.copy(this.pack.slider.position));
    const near=Math.hypot(x-handle.x,y-handle.y)<(e.pointerType==='touch'?56:40);
    this.ray.setFromCamera(new THREE.Vector2(x/bounds.width*2-1,1-y/bounds.height*2),this.room.camera);
    const hit=this.ray.intersectObject(this.pack.body,false)[0];
    const mode=near?'zip':hit?'grab':'turn';
    const index=hit?.face?.a??0;
    const point=V().fromArray(this.pack.cloth.position,index*3);
    const offset=this.pack.cloth.progress-this.zipperAt(x,y);
    this.finger={id:e.pointerId,mode,x,y,startX:this.pack.root.position.x,startY:this.pack.root.position.y,yaw:this.yaw,index,point,offset};
    this.surface.setPointerCapture(e.pointerId);this.surface.dataset.gesture=mode;
    this.target.copy(this.pack.root.position);
    this.surface.focus({preventScroll:true});e.preventDefault();
  };
  private move=(e:PointerEvent)=>{
    const f=this.finger;
    if(!f||f.id!==e.pointerId)return;
    const rect=this.surface.getBoundingClientRect();
    const x=e.clientX-rect.left,y=e.clientY-rect.top;
    if(f.mode==='zip'){
      const next=this.zipperAt(x,y);
      this.pack.cloth.setZip(next>=.99?1:next<=.01?0:next+f.offset);
      return;
    }
    const dx=(x-f.x)/Math.min(rect.width,rect.height),dy=(f.y-y)/Math.min(rect.width,rect.height);
    if(f.mode==='turn'){this.yaw=f.yaw+dx*4.1;return}
    this.target.set(clamp(f.startX+dx*2.9,-.85,.85),clamp(f.startY+dy*2.5,.025,.77),clamp(-dy,-.3,.26));
    this.gripGoal.set(clamp(dx*2,-.34,.34),clamp(dy*2,-.27,.37),clamp(-dy*1.1,-.24,.27));
    this.gripGoal.applyQuaternion(this.pack.root.quaternion.clone().invert()).add(f.point);
    this.pack.cloth.setGrip({index:f.index,x:this.gripGoal.x,y:this.gripGoal.y,z:this.gripGoal.z});
    this.tiltSpeed+=clamp(-dx*.085+dy*f.point.x*.052,-.055,.055);
  };
  private bodyStep(dt:number){
    const r=this.pack.root,p=r.position,v=this.velocity;
    const holding=this.finger?.mode==='grab';
    const oldX=v.x,oldY=v.y;
    v.x+=((this.target.x-p.x)*(holding?150:44)-v.x*(holding?21:9))*dt;
    v.z+=((this.target.z-p.z)*95-v.z*14)*dt;
    if(holding)v.y+=((this.target.y-p.y)*173-v.y*19)*dt;
    else v.y-=16*dt;
    p.addScaledVector(v,dt);
    if(p.y<0){
      p.y=0;
      if(v.y<-.62){v.y*=-.23;this.tiltSpeed+=.36}
      else v.y=0;
    }
    if(!this.finger)this.yaw+=(baseYaw-this.yaw)*(1-Math.exp(-3.8*dt));
    this.tiltSpeed+=(-62*this.tilt-8*this.tiltSpeed-.7*v.x)*dt;
    this.tilt=clamp(this.tilt+this.tiltSpeed*dt,-.18,.18);
    r.rotation.set(-.027*Math.min(p.y*4,1),this.yaw,this.tilt,'YXZ');
    this.pack.cloth.impulse(clamp((oldX-v.x)*.56,-.45,.45),clamp((oldY-v.y)*.54,-2.9,.33),.03*this.tiltSpeed*dt);
    this.pack.cloth.advance(dt);
  }
  update(delta:number){
    if(!this.active)return;
    const dt=clamp(delta,0,.066);
    this.elapsed+=dt;this.phaseTime+=dt;
    const {pack,room}=this;
    if(this.phase==='landing' && this.elapsed>.49){this.phase='ready';this.phaseTime=0}
    if(this.phase==='opening'){
      const t=this.phaseTime/(.1+.76*(1-this.startProgress));
      pack.cloth.setZip(this.startProgress+smooth(t)*(1-this.startProgress));
      if(t>=1){this.phase='reveal';this.phaseTime=0;pack.cloth.impulse(0,.68,0)}
    }
    if(this.phase==='reveal' && this.phaseTime>=1.12){this.finish();return}
    for(let left=dt;left>1e-7;left-=1/90)this.bodyStep(Math.min(1/90,left));
    const opening=pack.cloth.progress;
    const reveal=this.phase==='reveal'?this.phaseTime:0;
    const width=this.surface.clientWidth||1,height=this.surface.clientHeight||1;
    room.updateCamera(width/height,opening);
    pack.update(this.elapsed,clamp(-this.velocity.y*.26+this.tiltSpeed*.3,-1,1));
    room.shadow.position.x=pack.root.position.x;room.shadow.position.z=pack.root.position.z;
    room.shadow.rotation.z=this.yaw;
    room.shadow.material.opacity=1-Math.min(.83,pack.root.position.y*.87);
    // 从布面取实际拉头速度，由游戏现有 Studio 烟雾通道决定何时发射。
    const trail=this.trail;
    const next=pack.root.localToWorld(this.pt.copy(pack.slider.position));
    trail.velocity.subVectors(next,trail.position).multiplyScalar(1/Math.max(dt,1/120)).clampLength(0,9);
    trail.position.copy(next);
    trail.isActive=opening>.04&&opening<.99&&(this.finger?.mode==='zip'||this.phase==='opening');
    pack.cloth.seamPoint(.5,this.worldOrigin);
    pack.root.localToWorld(this.worldOrigin);
    if(reveal>.07&&!this.puffed){
      this.puffed=true;
      const {x,y,z}=this.worldOrigin;
      this.fx.spawn({kind:'pickupGlow',x,y:y+.18,z});
    }
    room.reveal(reveal,this.count,this.tone,this.worldOrigin);
    this.fx.update(dt,room.camera);
    this.renderer.render(room.scene,room.camera);
    this.surface.dataset.phase=this.phase;
    this.surface.dataset.progress=opening.toFixed(3);
    const screen=this.project(this.pt.copy(pack.slider.position));
    this.slider.style.transform='translate('+screen.x+'px,'+screen.y+'px)';
    this.progress.style.transform='scaleX('+opening+')';
    const message=opening>0?'继续向右拉开':'拖动拉链开启物资包';
    if(this.guide.textContent!==message)this.guide.textContent=message;
    this.surface.style.setProperty('--flash',String(smooth((reveal-.84)/.26)));
  }
  dispose(){
    if(this.disposed)return;
    this.disposed=true;
    this.stop();this.listeners.abort();this.unregister();this.fx.dispose();
    const materials=new Set<THREE.Material>(),textures=new Set<THREE.Texture>(),geo=new Set<THREE.BufferGeometry>();
    this.room.scene.traverse(o=>{
      if(o instanceof THREE.InstancedMesh)o.dispose();
      if(o instanceof THREE.Mesh){
        geo.add(o.geometry);
        for(const m of Array.isArray(o.material)?o.material:[o.material]){
          materials.add(m);if(m.map)textures.add(m.map);
        }
      }
    });
    for(const group of [materials,textures,geo])group.forEach(obj=>obj.dispose());
    this.room.scene.clear();this.surface.remove();
  }
}
