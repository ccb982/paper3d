import * as THREE from 'three';
import {FxRuntime,type FxStudioHandle} from './index';

// QA only: exact production FxRuntime in the game Three.js context (no editor renderer).
const scene=new THREE.Scene();scene.background=new THREE.Color('#101924');
const camera=new THREE.OrthographicCamera(-1.5,1.5,1.5,-1.5,.01,100);
camera.position.z=8;
const gl=new THREE.WebGLRenderer({antialias:false,alpha:false});
document.body.appendChild(gl.domElement);
gl.setPixelRatio(Math.min(devicePixelRatio,1));
function resize(){const w=innerWidth,h=Math.max(160,innerHeight-66);gl.setSize(w,h);camera.left=-1.5*w/h;camera.right=1.5*w/h;camera.updateProjectionMatrix();}
resize();addEventListener('resize',resize);
const data=new Uint8Array(32*32*4);
for(let y=0;y<32;y++)for(let x=0;x<32;x++)data[(y*32+x)*4+3]=Math.round(100+60*Math.sin(x*.3)*Math.cos(y*.4));
const testCloud=new THREE.DataTexture(data,32,32);testCloud.needsUpdate=true;testCloud.minFilter=THREE.LinearFilter;testCloud.magFilter=THREE.LinearFilter;
const fx=new FxRuntime({scene,studioViewportHeight:()=>gl.domElement.height,studioCloud:()=>({current:testCloud,previous:testCloud,blend:.5})});
const menu=document.getElementById('group') as HTMLSelectElement,status=document.getElementById('status')!;
for(const g of fx.studioGroups)menu.add(new Option(g.name,g.id));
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
status.textContent=fail.length?'失败：'+fail.join(', '):'七组 WebGL 渲染验证 '+passed+'/7';
menu.value='volume-fire-demo';
let playback:FxStudioHandle;
function play(){fx.reset('studio');playback=fx.spawn({kind:'studio',groupId:menu.value,x:0,y:0,z:0});}
play();menu.onchange=play;(document.getElementById('play') as HTMLButtonElement).onclick=play;
let previous=performance.now();
gl.setAnimationLoop(now=>{fx.update(Math.min(.05,(now-previous)/1000),camera);previous=now;if(!playback.active)play();gl.render(scene,camera);});
