// Standalone real Three/WebGL check for long-range mud transfer. No game save writes.
import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
import {existsSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
const source=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {MudFootprints} from './src/services/render/MudFootprints';
const scene = new THREE.Group();
const mud = new MudFootprints(scene);
mud.update(1,0,0,0,true,true,0);
const a=mud.mudLoad;
mud.update(1,0,0,0,true,true,0);
const b=mud.mudLoad;
assert.ok(a > 0 && b-a < a,'saturating acquisition must be nonlinear');
mud.update(18,0,0,0,true,true,0);
assert.ok(mud.mudLoad > .99);
for(let i=1;i<=1200;i++)mud.update(.01,i*.1,0,0,true,false,.05);
const saved=mud.snapshot();
assert.ok(saved.marks.length>175);
assert.ok(saved.marks.at(-1).x>115,'mud remains visible to the engine room');
assert.ok(saved.marks.at(-1).opacity>.45,'final footprint visible');
assert.ok(saved.marks.every((mark,i)=>i===0 || mark.side!==saved.marks[i-1].side));
assert.ok(saved.marks.every(mark=>Math.abs(mark.y-.008)<1e-5));
assert.ok(saved.marks[0].opacity>saved.marks.at(-1).opacity);
const before=mud.count;
for(let i=1;i<=50;i++)mud.update(.01,120+i*.1,1.0,0,false,false,0);
assert.equal(mud.count,before,'no marks in the air');
const restored=new MudFootprints(scene,saved);
assert.equal(restored.count,saved.marks.length);
assert.equal(restored.mudLoad,saved.mud);
assert.equal(restored.dirty,false);
assert.ok(restored.mesh.material.depthTest&&!restored.mesh.material.depthWrite);
assert.equal(restored.mesh.renderOrder,8);
assert.ok(mud.mesh.count===before);
const restoredCount=restored.count;
restored.dispose();mud.dispose();
assert.equal(scene.children.length,0);
console.log(JSON.stringify({nonlinear:{a,b},distance:saved.marks.at(-1).x,lastOpacity:saved.marks.at(-1).opacity,count:restoredCount,remainingMud:saved.mud}));
`;
const bundle=await build({stdin:{contents:source,loader:'ts',resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),
'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>p&&existsSync(p));
if(!chrome){console.log('No local Chromium; component logic verified, shader smoke skipped.');process.exit(0);}
const smoke=String.raw`
import * as THREE from 'three';
import {MudFootprints} from './src/services/render/MudFootprints';
const scene=new THREE.Scene(),group=new THREE.Group();scene.add(group);
scene.background=new THREE.Color(0x8899a0);
const mud=new MudFootprints(group);mud.update(15,0,0,0,true,true,0);
for(let i=1;i<=30;i++)mud.update(.03,i*.1,0,0,true,false,0);
const floor=new THREE.Mesh(new THREE.PlaneGeometry(8,8),new THREE.MeshBasicMaterial({color:0x8b9598}));
floor.rotation.x=-Math.PI/2;scene.add(floor);
const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(256,256);
const cam=new THREE.PerspectiveCamera(50,1,.1,100);cam.position.set(1.5,5,5);cam.lookAt(1.5,0,0);
renderer.render(scene,cam);
const gl=renderer.getContext(),data=new Uint8Array(256*256*4);gl.readPixels(0,0,256,256,gl.RGBA,gl.UNSIGNED_BYTE,data);
let brown=0;
for(let i=0;i<data.length;i+=4)if(data[i]>data[i+1]*1.04&&data[i]>data[i+2]*1.08)brown++;
globalThis.__mudSmoke={brown,count:mud.count,logDepth:renderer.capabilities.logarithmicDepthBuffer,reverseDepth:renderer.capabilities.reversedDepthBuffer,depthFunc:gl.getParameter(gl.DEPTH_FUNC),depthClear:gl.getParameter(gl.DEPTH_CLEAR_VALUE),glError:gl.getError(),};globalThis.__mudImage=renderer.domElement.toDataURL('image/png');
`;
const browserBundle=await build({stdin:{contents:smoke,loader:'ts',resolveDir:process.cwd()},bundle:true,platform:'browser',format:'iife',write:false,logLevel:'error'});
const browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--no-sandbox','--use-angle=swiftshader','--disable-gpu-sandbox']});
try{
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('console',m=>{if(m.type()==='error'&&/shader|webglprogram/i.test(m.text()))errors.push(m.text())});
  await page.setContent('<html><body></body></html>');
  await page.addScriptTag({content:browserBundle.outputFiles[0].text});
  const result=await page.evaluate(()=>globalThis.__mudSmoke);if(process.env.MUD_SCREENSHOT){const png=await page.evaluate(()=>globalThis.__mudImage);writeFileSync(process.env.MUD_SCREENSHOT,Buffer.from(png.split(',')[1],'base64'));}
  if(errors.length||!result||result.glError||result.brown<15)throw new Error(JSON.stringify({errors,result}));
  console.log('WebGL mud mark visibility',JSON.stringify(result));
}finally{await browser.close();}
