import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`import assert from 'node:assert/strict';
import * as THREE from 'three';
import {FxRuntime} from './src/fx';
const scene=new THREE.Scene(),fx=new FxRuntime({scene});
const camera=new THREE.PerspectiveCamera(60,2,.1,500);
const handles=Array.from({length:200},(_,i)=>fx.spawn({kind:'studio',groupId:i%2?'volume-fire-demo':'ifrit-spell-flame',x:(i%10-5)*2,y:1,z:-Math.floor(i/10),seed:i,sustain:true}));
const step=(d,dt,back=false)=>{camera.position.set(0,8,d);camera.lookAt(0,1,back?d+100:-10);camera.updateMatrixWorld(true);fx.update(dt,camera);return fx.studio.fires.stats;};
let s=step(25,.2);assert.equal(s.visible,200);assert.equal(s.worldDraws,1);
const mesh=scene.getObjectByName('SharedFireDepthSorted');assert.equal(mesh.count,200);
const mat=new THREE.Matrix4(),point=new THREE.Vector3();let previous=Infinity;
for(let i=0;i<mesh.count;i++){mesh.getMatrixAt(i,mat);const depth=-point.setFromMatrixPosition(mat).applyMatrix4(camera.matrixWorldInverse).z;assert.ok(depth<=previous+1e-5);previous=depth;}
assert.equal(s.templates.length,5);assert.ok(s.templates.every(t=>t.width===256));
s=step(70,.2);assert.equal(s.visible,200);assert.ok(s.templates.every(t=>t.width===128));
s=step(160,.2);assert.equal(s.visible,200);assert.ok(s.templates.every(t=>t.width===64));
const before=s.templates.map(t=>t.last);s=step(160,.02);assert.deepEqual(s.templates.map(t=>t.last),before);s=step(160,.13);assert.ok(s.templates.every((t,i)=>t.last>before[i]));
s=step(160,.1,true);assert.equal(s.visible,0);assert.equal(s.templates.length,0);assert.equal(s.worldDraws,0);assert.equal(fx.frameCost.instances,0);assert.ok(handles.every(h=>h.active));
s=step(25,.2);assert.equal(s.visible,200);assert.equal(s.templates.length,5);assert.ok(s.templates.every(t=>t.width===256));
handles[0].dispose();const fresh=fx.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:1,z:0,seed:12,sustain:true});handles[0].dispose();assert.ok(fresh.active);
fx.reset('studio');assert.ok(handles.every(h=>!h.active));assert.equal(fresh.active,false);assert.equal(step(25,.1).visible,0);assert.equal(fx.frameCost.instances,0);
fx.dispose();console.log('Shared fire: 200 visible placements, 5 templates, 50m+ resolution/cadence LOD, 160m still visible, frustum, idle and stale handles passed');`;
const result=await build({stdin:{contents:code,loader:'ts',resolveDir:process.cwd()},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error(e.name+': '+e.message);process.exitCode=1;}
