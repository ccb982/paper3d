import * as THREE from 'three';
import {FxRuntime,type FxStudioHandle,type FxBeamHandle} from './index';
import {DRONE_BEAM_VISUAL} from '../config/droneVisual';
import {BomberPreview} from '../services/debug/BomberPreview';

// QA only: exact production FxRuntime in the game Three.js context (no editor renderer).
const scene=new THREE.Scene();scene.background=new THREE.Color('#101924');
const camera=new THREE.OrthographicCamera(-1.5,1.5,1.5,-1.5,.01,100);
camera.position.z=8;
const gl=new THREE.WebGLRenderer({antialias:false,alpha:false});
document.body.appendChild(gl.domElement);
gl.setPixelRatio(Math.min(devicePixelRatio,1));
function resize(){
  const w=innerWidth,h=Math.max(160,innerHeight-document.querySelector('header')!.offsetHeight);
  gl.setSize(w,h);
  camera.left=-camera.top*w/h;camera.right=-camera.left;camera.updateProjectionMatrix();
}
resize();addEventListener('resize',resize);
const data=new Uint8Array(32*32*4);
for(let y=0;y<32;y++)for(let x=0;x<32;x++)data[(y*32+x)*4+3]=Math.round(100+60*Math.sin(x*.3)*Math.cos(y*.4));
const testCloud=new THREE.DataTexture(data,32,32);testCloud.needsUpdate=true;testCloud.minFilter=THREE.LinearFilter;testCloud.magFilter=THREE.LinearFilter;
const fx=new FxRuntime({scene,renderer:gl,studioViewportHeight:()=>gl.domElement.height,studioCloud:()=>({current:testCloud,previous:testCloud,blend:.5})});
const menu=document.getElementById('group') as HTMLSelectElement,status=document.getElementById('status')!;
for(const g of fx.studioGroups)menu.add(new Option(g.name,g.id));
menu.add(new Option("可露希尔 · 游戏动态光效","__livebeam"));
menu.add(new Option("爆炸飞行怪 · 被击毁与落地起火","__destroyed"));
menu.add(new Option("爆炸飞行怪 · 主动引爆","__fuse"));
let passed=0,fail:string[]=[];
let shaderErrors=0;
gl.debug.onShaderError=()=>{shaderErrors++};
for(const g of fx.studioGroups){
  const h=fx.spawn({kind:'studio',groupId:g.id,x:0,y:0,z:0,seed:123});
  const before=shaderErrors; fx.update(.32,camera);gl.render(scene,camera);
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
status.textContent=fail.length?'失败：'+fail.join(', '):'WebGL 渲染验证 '+passed+'/'+fx.studioGroups.length;
const params=new URLSearchParams(location.search);
menu.value=params.has('bomber')?(params.get('bomber')==='fuse'?'__fuse':'__destroyed'):
  params.has('droneBeam')?'__livebeam':'volume-fire-demo';
let playback:FxStudioHandle|FxBeamHandle|null;
let preview:BomberPreview|undefined;
const speed=document.getElementById('speed') as HTMLSelectElement;
let previewTime=0;
function play(){
  fx.resetTransient();previewTime=0;
  const bomber=menu.value==='__destroyed'||menu.value==='__fuse';
  const top=bomber?Math.max(4.05,3.9*gl.domElement.height/gl.domElement.width):1.5;
  if(camera.top!==top){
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
  playback=menu.value==='__livebeam'
    ?fx.spawn({kind:'beam',start:{x:-1.2,y:.45,z:0},end:{x:1.2,y:-.2,z:-.3},...DRONE_BEAM_VISUAL})
    :fx.spawn({kind:'studio',groupId:menu.value,x:0,y:0,z:0});
}
play();menu.onchange=play;(document.getElementById('play') as HTMLButtonElement).onclick=play;
let previous=performance.now();
gl.setAnimationLoop(now=>{
  const dt=Math.min(.05,Math.max(0,(now-previous)/1000))*Number(speed.value);previous=now;previewTime+=dt;
  if(playback?.kind==='beam')playback.setEndpoints({x:-1.2,y:.45+.10*Math.sin(previewTime*3),z:0},
    {x:1.2,y:-.2+.18*Math.sin(previewTime*4),z:-.3});
  const running=playback?true:preview!.update(dt);
  fx.update(dt,camera);
  if(!running||(playback&&!playback.active))play();
  gl.render(scene,camera);
});
