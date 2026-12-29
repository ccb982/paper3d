import * as THREE from 'three';
import {FxRuntime,type FxStudioHandle,type FxBeamHandle} from './index';
import {DRONE_BEAM_VISUAL} from '../config/droneVisual';
import {BomberPreview} from '../services/debug/BomberPreview';
import {AmmoPreview} from '../services/debug/AmmoPreview';
import {DAWN_GROUP} from '../services/fx/FieldEffects';
import {createDawnPreviewDeck} from '../services/debug/DawnPreviewDeck';

// QA only: exact production FxRuntime in the game Three.js context (no editor renderer).
const scene=new THREE.Scene();scene.background=new THREE.Color('#101924');
const camera=new THREE.OrthographicCamera(-1.5,1.5,1.5,-1.5,.01,100);
camera.position.z=8;
const gl=new THREE.WebGLRenderer({antialias:false,alpha:false});
let dirty=true;
document.body.appendChild(gl.domElement);
gl.setPixelRatio(Math.min(devicePixelRatio,1));
function resize(){
  const w=innerWidth,h=Math.max(160,innerHeight-document.querySelector('header')!.offsetHeight);
  if(gl.domElement.width!==w||gl.domElement.height!==h)gl.setSize(w,h);
  dirty=true;
  camera.left=-camera.top*w/h;camera.right=-camera.left;camera.updateProjectionMatrix();
}
resize();addEventListener('resize',resize);
const data=new Uint8Array(32*32*4);
for(let y=0;y<32;y++)for(let x=0;x<32;x++)data[(y*32+x)*4+3]=Math.round(100+60*Math.sin(x*.3)*Math.cos(y*.4));
const testCloud=new THREE.DataTexture(data,32,32);testCloud.needsUpdate=true;testCloud.minFilter=THREE.LinearFilter;testCloud.magFilter=THREE.LinearFilter;
const fx=new FxRuntime({scene,renderer:gl,studioViewportHeight:()=>gl.domElement.height,studioCloud:()=>({current:testCloud,previous:testCloud,blend:.5})});
const menu=document.getElementById('group') as HTMLSelectElement,status=document.getElementById('status')!;
const params=new URLSearchParams(location.search);
const verify=params.has('verify')||!params.size;
const groups=fx.studioGroups;
for(const g of groups)menu.add(new Option(g.name,g.id));
menu.add(new Option("弹道对照 · 基础弹 / 箭 / 火球 / 炮台","__ammo"));
menu.add(new Option("可露希尔 · 游戏动态光效","__livebeam"));
menu.add(new Option("爆炸飞行怪 · 被击毁与落地起火","__destroyed"));
menu.add(new Option("爆炸飞行怪 · 主动引爆","__fuse"));
let passed=0,fail:string[]=[];
let shaderErrors=0;
gl.debug.onShaderError=(ctx,program,vertex,fragment)=>{
  shaderErrors++;
  status.textContent='着色器编译失败';
  console.error(ctx.getProgramInfoLog(program),ctx.getShaderInfoLog(vertex),ctx.getShaderInfoLog(fragment));
};
async function verifyAll(){
  for(const g of groups){
    const h=fx.spawn({kind:'studio',groupId:g.id,x:0,y:0,z:0,seed:123});
    const before=shaderErrors; fx.update(g.previewAt,camera);
    if((passed+fail.length)%4===0){
      status.textContent='渲染验证 '+(passed+fail.length+1)+' / '+groups.length;
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    }
    gl.render(scene,camera);
    if(h.active&&gl.info.render.calls>0&&before===shaderErrors)passed++;else fail.push(g.name);
    h.dispose();
  }
  // Two independent releases should share an additive draw, and the smoke trail must
  // use the same world-instance shader with an empty/active/expired transition.
  const originalCamera=camera.position.clone();
  camera.position.z=8;camera.top=4;camera.bottom=-4;camera.left=-5;camera.right=5;camera.updateProjectionMatrix();
  const a=fx.spawn({kind:'studio',groupId:'drone-beam',x:-.5,y:0,z:0,seed:2});
  const b=fx.spawn({kind:'studio',groupId:'drone-beam',x:.5,y:0,z:0,seed:3});
  fx.update(.25,camera);gl.render(scene,camera);
  const merged=scene.children.some(o=>o.name==='StudioMergedAdditive'&&o.visible);
  if(!merged||shaderErrors||gl.info.render.calls!==1)fail.push('merged additive');
  document.body.dataset.mergedDraws=String(gl.info.render.calls);
  a.dispose();b.dispose();
  // The actual gameplay-facing visual entry point: no combat simulation in QA.
  camera.top=6;camera.bottom=-6;camera.left=-8;camera.right=8;camera.updateProjectionMatrix();
  const live=fx.spawn({kind:'beam',start:{x:-3,y:.5,z:0},end:{x:3,y:-.4,z:-1},...DRONE_BEAM_VISUAL});
  fx.update(.12,camera);gl.render(scene,camera);
  const liveDraws=gl.info.render.calls;
  document.body.dataset.dynamicBeamDraws=String(liveDraws);
  document.body.dataset.dynamicBeamParts=String(fx.frameCost?.instances);
  if(!live.active||liveDraws!==1||fx.frameCost?.instances!==4||shaderErrors)fail.push('dynamic drone beam');
  live.setEndpoints({x:-100,y:0,z:0},{x:100,y:0,z:0});
  fx.update(.05,camera);gl.render(scene,camera);
  document.body.dataset.dynamicClippedParts=String(fx.frameCost?.instances);
  if(gl.info.render.calls!==1||!fx.frameCost?.instances||fx.frameCost.instances>2)fail.push('dynamic beam viewport crossing');
  live.setEndpoints({x:-100,y:100,z:0},{x:100,y:100,z:0});
  fx.update(.05,camera);gl.render(scene,camera);
  document.body.dataset.dynamicBeamOffscreenDraws=String(gl.info.render.calls);
  if(gl.info.render.calls!==0||!live.active)fail.push('dynamic beam culling');
  live.dispose();
  // Close perspective reproduction at a wall/delivery-free visual-only fixture.
  const closeCamera=new THREE.PerspectiveCamera(60,16/9,.1,200);
  closeCamera.position.set(0,2,4);closeCamera.lookAt(0,1,0);
  const close=fx.spawn({kind:'beam',start:{x:-2,y:1,z:0},end:{x:2,y:1,z:0},...DRONE_BEAM_VISUAL});
  fx.update(.18,closeCamera);gl.render(scene,closeCamera);
  const nearMesh=scene.children.find(o=>o.name==='StudioMergedAdditive'&&o.visible) as THREE.Mesh<THREE.InstancedBufferGeometry>|undefined;
  const nearIds=nearMesh?Array.from({length:nearMesh.geometry.instanceCount},(_,i)=>nearMesh.geometry.getAttribute('aRig').getW(i)):[];
  document.body.dataset.nearBeamParts=nearIds.join(',');
  if(!nearIds.includes(1)||!nearIds.includes(2)||!nearIds.includes(3)||!nearIds.includes(4)||gl.info.render.calls!==1)fail.push('close endpoint retention');
  close.dispose();camera.top=4;camera.bottom=-4;camera.left=-5;camera.right=5;camera.updateProjectionMatrix();
  const visual={position:{x:0,y:0,z:0},velocity:{x:5,y:0,z:0},isActive:true};
  const unregister=fx.registerSmokeTrail(()=>[visual]);
  for(let i=0;i<7;i++){visual.position.x=i*.15;fx.update(.06,camera);gl.render(scene,camera);}
  const trail=scene.children.find(o=>o.name==='StudioSmokeTrail');
  if(!trail?.visible||shaderErrors||gl.info.render.calls!==1)fail.push('studio smoke trail');
  document.body.dataset.trailDraws=String(gl.info.render.calls);
  visual.isActive=false;fx.update(2,camera);gl.render(scene,camera);
  if(trail?.visible||gl.info.render.calls!==0)fail.push('idle draw');
  document.body.dataset.idleDraws=String(gl.info.render.calls);
  unregister();
  // An offscreen attached hit must expire on the runtime clock without entity present().
  fx.configureHitEffects({shapes:[{name:'qa',outline:[{x:0,y:0},{x:1,y:0},{x:.5,y:1}],fillMode:'solid',solid:{h:.5,s:.8,l:.6,a:1},ftx:null,residualLayer:null,
    params:{distortion:{amplitude:0,frequency:1,randomRange:0},rotation:{min:0,max:0},
      expand:{xMin:.5,xMax:1,yMin:.5,yMax:1,duration:.3,easing:'linear'},spinWhileExpand:false,spinSpeed:0}}]});
  const anchor={x:1000,y:0,z:0};
  const hit=fx.spawn({kind:'hit',x:anchor.x,y:0,z:0});
  hit.setAnchor(()=>anchor);fx.update(.1,camera);gl.render(scene,camera);
  if(!hit.active||gl.info.render.calls!==0)fail.push('hit outside view');
  anchor.x=0;fx.update(.06,camera);gl.render(scene,camera);
  if(!hit.active||gl.info.render.calls!==1)fail.push('hit reentry');
  anchor.x=1000;fx.update(2,camera);gl.render(scene,camera);
  if(hit.active||gl.info.render.calls!==0)fail.push('hit offscreen expiry');
  camera.position.copy(originalCamera);camera.top=1.5;camera.bottom=-1.5;resize();
  document.body.dataset.fxQa=fail.length?'failed':'passed';
  document.body.dataset.shaderErrors=String(shaderErrors);
  status.textContent=fail.length?'失败：'+fail.join(', '):'WebGL 渲染验证 '+passed+'/'+groups.length;
}
menu.value=params.has('bomber')?(params.get('bomber')==='fuse'?'__fuse':'__destroyed'):
  params.has('droneBeam')?'__livebeam':params.has('ammo')?'__ammo':
  groups.find(g=>g.id===params.get('group'))?.id??'volume-fire-demo';
let playback:FxStudioHandle|FxBeamHandle|null;
let preview:BomberPreview|undefined;
let ammo:AmmoPreview|undefined;
const speed=document.getElementById('speed') as HTMLSelectElement;
const timeline=document.getElementById('timeline') as HTMLInputElement;
const clock=document.getElementById('clock')!;
const timing=document.getElementById('timing')!;
const floorToggle=document.getElementById('deck') as HTMLInputElement;
let deck:ReturnType<typeof createDawnPreviewDeck>|undefined;
function updateDeck(){
  const dawn=menu.value===DAWN_GROUP;
  floorToggle.parentElement!.hidden=!dawn;
  if(dawn&&!deck){deck=createDawnPreviewDeck();scene.add(deck);}
  if(deck)deck.visible=dawn&&floorToggle.checked;
  dirty=true;
}
floorToggle.onchange=updateDeck;
let previewTime=0,duration=0,shown='';
function play(){
  fx.resetTransient();previewTime=0;
  dirty=true;
  ammo?.reset();
  duration=menu.value==='__ammo'?AmmoPreview.duration:groups.find(g=>g.id===menu.value)?.duration??0;
  timeline.max=String(Math.max(0,Math.round(duration*1000)-1));
  timing.hidden=!duration;
  const dawn=menu.value===DAWN_GROUP;
  // A mid-tone background keeps the dark silhouettes and hot edges legible.
  (scene.background as THREE.Color).set(dawn?'#867362':'#101924');
  if(shown!==menu.value){
    shown=menu.value;
    updateDeck();
    resize();
  }
  const bomber=menu.value==='__destroyed'||menu.value==='__fuse';
  const top=menu.value==='__ammo'?Math.max(4.4,9.65*gl.domElement.height/gl.domElement.width):
    bomber?Math.max(4.05,3.9*gl.domElement.height/gl.domElement.width):
    dawn?Math.max(1.118,1.30*gl.domElement.height/gl.domElement.width):1.5;
  if(camera.top!==top||camera.position.y!==(bomber?1.6:0)){
    camera.top=top;camera.bottom=-top;camera.position.y=bomber?1.6:0;
    camera.lookAt(0,0,0);resize();
  }
  if(bomber){
    preview??=new BomberPreview(scene,fx);
    preview.reset(menu.value==='__fuse'?'fuse':'destroyed');
    playback=null;
    return;
  }
  preview?.reset();
  if(menu.value==='__ammo'){
    ammo??=new AmmoPreview(scene,fx);
    ammo.start();playback=null;return;
  }
  playback=menu.value==='__livebeam'
    ?fx.spawn({kind:'beam',start:{x:-1.2,y:.45,z:0},end:{x:1.2,y:-.2,z:-.3},...DRONE_BEAM_VISUAL})
    // Leave room above the impact for the three long forks, as in the clip.
    :fx.spawn({kind:'studio',groupId:menu.value,x:0,y:dawn?-.16:0,z:0,seed:123});
}
function replay(){
  if(speed.value==='0')speed.value='1';
  play();
}
function seek(ms:number){
  if(!duration||!Number.isFinite(ms))return;
  speed.value='0';play();
  previewTime=Math.max(0,Math.min(ms,Number(timeline.max)))/1000;
  if(menu.value==='__ammo'){
    const flight=Math.min(previewTime,AmmoPreview.flight);
    fx.update(flight,camera);
    ammo!.update(previewTime);
    fx.update(previewTime-flight,camera);
  }else fx.update(previewTime,camera);
}
menu.onchange=replay;
(document.getElementById('play') as HTMLButtonElement).onclick=replay;
timeline.oninput=()=>seek(timeline.valueAsNumber);
let previous=0;
function draw(now:number){
  if(!dirty&&speed.value==='0'){previous=now;return;}
  dirty=false;
  const dt=Math.min(.05,Math.max(0,(now-previous)/1000))*Number(speed.value);previous=now;previewTime+=dt;
  if(playback?.kind==='beam')playback.setEndpoints({x:-1.2,y:.45+.10*Math.sin(previewTime*3),z:0},
    {x:1.2,y:-.2+.18*Math.sin(previewTime*4),z:-.3});
  const running=playback?true:menu.value==='__ammo'?ammo!.update(dt):preview!.update(dt);
  fx.update(dt,camera);
  const hold=menu.value===DAWN_GROUP&&previewTime<duration+.42;
  if(!running||(playback&&!playback.active&&!hold))play();
  if(duration){
    timeline.value=String(Math.round(previewTime*1000));
    if(clock.textContent!==timeline.value+' ms')clock.textContent=timeline.value+' ms';
  }
  gl.render(scene,camera);
}
async function start(){
  if(verify)await verifyAll();
  play();
  if(params.has('time'))seek(Number(params.get('time'))*1000);
  if(!verify){
    status.textContent='正在准备预览…';
    fx.update(0,camera);
    await gl.compileAsync(scene,camera);
    if(!shaderErrors)status.textContent='独立预览';
  }
  previous=performance.now();
  gl.setAnimationLoop(draw);
}
void start().catch(error=>{status.textContent='预览加载失败';console.error(error);});
