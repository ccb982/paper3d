import * as THREE from 'three';
import { PLAYER_BULLET_SPEED } from '../../modes/world/WorldConfig';
import type { FrameAssetSource } from '../../services/fx/AssetSource';
import type { MiniGame, MiniGameHost } from '../MiniGameTypes';
import { isMiniGameRunning, startMiniGameInstance } from '../index';
import { RabbitBody } from './RabbitBody';
import { RabbitMotion, STEP } from './RabbitMotion';
import { TrialScore, type TrialStats } from './TrialScore';
import { TrialHud } from './TrialHud';

interface Shot {
  mesh:THREE.Mesh;
  part:THREE.Object3D|null;
  to:THREE.Vector3;
  start:THREE.Vector3;
  progress:number;
  flight:number;
}

/** 与世界互斥的白场景。借用主画布和主时钟，不创建另一个渲染上下文或实体世界。 */
export class RabbitTrial implements MiniGame {
  readonly id='rabbit_dps';
  readonly title='兔头 · DPS 检测';
  readonly fullscreen=true;
  readonly scene=new THREE.Scene();
  readonly camera=new THREE.PerspectiveCamera(32,1,.1,55);
  readonly rabbit:RabbitBody;
  motion=new RabbitMotion();
  score=new TrialScore();
  private readonly listeners=new AbortController();
  private readonly ray=new THREE.Raycaster();
  private readonly ndc=new THREE.Vector2();
  private readonly point=new THREE.Vector3();
  private readonly tmp=new THREE.Vector3();
  private readonly muzzle=new THREE.Vector3();
  private readonly traces:Shot[]=[];
  private readonly line=new THREE.CylinderGeometry(.016,.002,1,8).rotateX(Math.PI/2);
  private readonly red=new THREE.MeshBasicMaterial({color:0xff4b30,toneMapped:false});
  private readonly spark=new THREE.Mesh(new THREE.RingGeometry(.84,1,36),
    new THREE.MeshBasicMaterial({color:0xff4b30,transparent:true,depthWrite:false,depthTest:false}));
  private sparkAge=1;
  private hud!:TrialHud;
  private previousParent:Node|null=null;
  private next:Node|null=null;
  private owner:HTMLElement|null=null;
  private width=0;
  private height=0;
  private pointer:number|null=null;
  private hovering=false;
  private locked=false;
  private paused=false;
  private acc=0;

  static open(renderer:THREE.WebGLRenderer,asset:FrameAssetSource,stats:()=>TrialStats,onClose:()=>void){
    if(isMiniGameRunning())return null;
    const game=new RabbitTrial(renderer,asset,stats);
    if(startMiniGameInstance(game,{onFinish:onClose,onCancel:onClose}))return game;
    game.dispose();
    return null;
  }

  private constructor(private renderer:THREE.WebGLRenderer,asset:FrameAssetSource,private stats:()=>TrialStats){
    this.scene.background=new THREE.Color(0xffffff);
    const main=new THREE.DirectionalLight(0xfff6ec,2.10);
    main.position.set(4,8,5);
    const rim=new THREE.DirectionalLight(0xe0edff,1.64);
    rim.position.set(-4,3,-5);
    this.scene.add(new THREE.HemisphereLight(0xfffcfe,0x9da8be,1.64),main,rim);
    this.spark.renderOrder=10;this.spark.visible=false;
    this.scene.add(this.spark);
    this.rabbit=new RabbitBody(this.scene,asset,3.13);
  }

  mount(root:HTMLElement,host:MiniGameHost){
    this.owner=root;
    const canvas=this.renderer.domElement;
    this.previousParent=canvas.parentNode;this.next=canvas.nextSibling;
    root.appendChild(canvas);
    const hud=this.hud=new TrialHud(root);
    const opts={signal:this.listeners.signal};
    // 世界的桌面绑定监听 window 的原生鼠标事件。不要让本次点击变成退出后的攻击。
    for(const type of ['mousedown','mousemove','click','wheel','contextmenu']){
      root.addEventListener(type,e=>{e.stopPropagation();if(type==='contextmenu')e.preventDefault()},opts);
    }
    hud.field.addEventListener('pointerdown',this.down,opts);
    hud.field.addEventListener('pointermove',this.move,opts);
    for(const type of ['pointerup','pointercancel','lostpointercapture'] as const){
      hud.field.addEventListener(type,e=>{
        if(this.pointer===e.pointerId){this.pointer=null;this.hovering=e.pointerType==='mouse'}
      },opts);
    }
    hud.field.addEventListener('pointerleave',()=>{if(this.pointer===null)this.hovering=false},opts);
    hud.lock.addEventListener('click',()=>{
      this.locked=!this.locked;this.pointer=null;
      if(this.locked)this.fire();
      this.paint();
    },opts);
    hud.pause.addEventListener('click',()=>this.setPaused(!this.paused),opts);
    hud.retry.addEventListener('click',()=>this.reset(),opts);
    hud.exit.addEventListener('click',()=>host.cancel(),opts);
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape')return;
      e.stopImmediatePropagation();
      if(e.code==='KeyR'&&!e.repeat&&!e.ctrlKey&&!e.metaKey)this.reset();
      if(e.code==='Space'&&!(e.target instanceof HTMLButtonElement)){
        e.preventDefault();
        if(!e.repeat)this.setPaused(!this.paused);
      }
    },{...opts,capture:true});
    window.addEventListener('blur',()=>this.setPaused(true),opts);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.setPaused(true)},opts);
    this.resize();this.pose(0);this.paint();
  }

  private setPaused(v:boolean){
    this.paused=v;this.pointer=null;this.hovering=false;this.paint();
  }
  private reset(){
    this.motion=new RabbitMotion();this.score=new TrialScore();
    this.locked=false;this.acc=0;
    this.clearShots();this.hud.animate(1);
    this.pose(0);this.setPaused(false);
  }
  private resize(){
    const width=this.owner!.clientWidth,height=this.owner!.clientHeight;
    if(!width||!height||(this.width===width&&this.height===height))return;
    this.width=width;this.height=height;
    this.camera.aspect=width/height;
    const d=Math.max(13.63,21.4/this.camera.aspect);
    this.camera.position.set(0,2.12+.157*d,d);
    this.camera.lookAt(0,2.12,0);
    this.camera.updateProjectionMatrix();this.camera.updateMatrixWorld();
    this.muzzle.set(0,this.camera.position.y-.57,d-1.45);
  }

  private down=(e:PointerEvent)=>{
    if(!e.isPrimary||e.button!==0||this.paused)return;
    e.preventDefault();
    this.locked=false;this.pointer=e.pointerId;
    this.hud.field.setPointerCapture(e.pointerId);
    this.move(e);
    this.fire();
  };
  private move=(e:PointerEvent)=>{
    if(!e.isPrimary||this.paused)return;
    const r=this.hud.field.getBoundingClientRect();
    this.ndc.set(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height);
    this.hovering=true;
  };

  /** 手瞄用当前姿态的真实网格命中点。命中跟随该部位，未命中沿原射线飞过。 */
  private fire(){
    if(!this.score.ready||!this.score.fire(this.stats()))return;
    let part:THREE.Object3D|null=null;
    const to=new THREE.Vector3();
    if(this.locked){
      part=this.rabbit.trunk;
      this.rabbit.target(to);
    }else{
      this.ray.setFromCamera(this.ndc,this.camera);
      const hit=this.rabbit.pick(this.ray);
      if(hit){to.copy(hit.point);part=hit.object}
      else this.ray.ray.at(19,to);
    }
    const flight=to.distanceTo(this.muzzle)/PLAYER_BULLET_SPEED;
    if(part)part.worldToLocal(to);
    const mesh=new THREE.Mesh(this.line,this.red);
    mesh.frustumCulled=false;mesh.position.copy(this.muzzle);
    this.scene.add(mesh);
    this.traces.push({mesh,part,start:this.muzzle.clone(),to,progress:0,flight});
  }

  private project(p:THREE.Vector3){
    p.project(this.camera);
    p.x=(p.x+1)*.5*this.width;p.y=(1-p.y)*.5*this.height;return p;
  }
  private hit(target:THREE.Vector3){
    const motion=this.motion;
    const result=this.score.hit(this.stats(),motion.canFall);
    this.sparkAge=0;this.spark.position.copy(target);
    if(result.knock)motion.knock(target.x<motion.x?1:-1);
    this.rabbit.flash();
    const screen=this.project(this.tmp.copy(target));
    this.hud.hit(screen.x,screen.y,result.amount,result.knock);
  }

  private advanceShots(dt:number){
    this.sparkAge+=dt;
    this.spark.visible=this.sparkAge<.23;
    if(this.spark.visible){
      this.spark.scale.setScalar(.08+.56*(1-(1-this.sparkAge/.23)**2));
      this.spark.material.opacity=.96*(1-this.sparkAge/.23);
      this.spark.quaternion.copy(this.camera.quaternion);
    }
    for(let i=this.traces.length-1;i>=0;i--){
      const s=this.traces[i];
      s.progress+=dt/s.flight;
      const point=this.point.copy(s.to);
      if(s.part)s.part.localToWorld(point);
      if(s.progress>=1){
        if(s.part)this.hit(point);
        s.mesh.removeFromParent();this.traces.splice(i,1);
      }else{
        s.mesh.position.lerpVectors(s.start,point,s.progress);
        s.mesh.lookAt(point);
        s.mesh.scale.z=Math.min(1.08,s.mesh.position.distanceTo(point));
      }
    }
  }
  private clearShots(){
    for(const s of this.traces)s.mesh.removeFromParent();
    this.traces.length=0;
    this.spark.visible=false;this.sparkAge=1;
  }

  private pose(dt:number){
    const m=this.motion;
    this.rabbit.setPosition(m.x,0,m.z);
    this.rabbit.pose(m,dt,this.camera);
    this.rabbit.root.updateMatrixWorld();
  }

  private paint(){
    const m=this.motion,p=this.project(this.point.set(m.x,-.01,m.z+.66));
    this.hud.mark(p.x,p.y);
    const aim=this.locked?this.project(this.rabbit.target(this.point)):this.point.set(
      (1+this.ndc.x)*this.width*.5,(1-this.ndc.y)*this.height*.5,0);
    this.hud.aim(aim.x,aim.y,this.locked,!this.paused&&(this.locked||this.hovering));
    this.hud.display(this.score,this.locked,this.paused,!m.canFall);
  }

  update(dt:number){
    if(!this.owner)return;
    this.resize();
    if(!this.paused){
      const elapsed=Math.max(0,Math.min(dt,.1));
      this.acc+=elapsed;
      let poseTime=0;
      while(this.acc+1e-9>=STEP){
        this.motion.step(STEP);
        this.score.step(STEP);
        this.acc-=STEP;
        // 飞行、命中和击倒共用 120 Hz 时钟。只在射击、命中和本帧最后一步求网格姿态。
        poseTime+=STEP;
        const fire=(this.locked||this.pointer!==null)&&this.score.ready;
        if(fire||this.acc+1e-9<STEP||this.traces.some(s=>s.part&&s.progress+STEP/s.flight>=1)){
          this.pose(poseTime);poseTime=0;
        }
        this.advanceShots(STEP);
        if(fire)this.fire();
      }
      this.hud.animate(elapsed);
    }
    this.paint();
  }

  render(){
    if(!this.owner)return;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene,this.camera);
  }

  dispose(){
    this.listeners.abort();
    const canvas=this.renderer.domElement;
    if(canvas.parentNode===this.owner&&this.previousParent){
      this.previousParent.insertBefore(canvas,this.next?.parentNode===this.previousParent?this.next:null);
    }
    this.owner=null;
    this.clearShots();this.rabbit.dispose();this.spark.geometry.dispose();this.spark.material.dispose();
    this.line.dispose();this.red.dispose();this.scene.clear();
    this.hud?.root.remove();
  }
}
