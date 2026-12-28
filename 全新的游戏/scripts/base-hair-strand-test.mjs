import { build } from 'esbuild';
import { Buffer } from 'node:buffer';
const code = String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {HairStrand} from './src/services/physics/HairStrand';
import {HairStrandView} from './src/services/render/HairStrandView';
import {HallFlood} from './src/services/physics/HallFlood';
import {GardenParticleBed} from './src/services/physics/GardenParticles';
function rng(n){return ()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296;}}
const center=new THREE.Vector3(),p=new THREE.Vector3();
const env={halfWidth:25,halfDepth:15,ceiling:8,boxes:[],player:{x:999,y:0,z:999},
 air:(x,y,z,out)=>{out.set(0,0,0);return 0;},fluid:(x,y,z,out)=>{out.set(0,0,0);return 0;},soil:()=>undefined};
const hairs=Array.from({length:8},(_,i)=>new HairStrand(new THREE.Vector3(i*1.5,1,0),rng(35+i*10769)));
assert.equal(new Set(hairs.map(h=>h.restLength)).size,8);assert.equal(new Set(hairs.map(h=>h.rootRadius)).size,8);
for(let i=0;i<180;i++)for(const h of hairs)h.step(1/60,env);
for(const h of hairs){assert.ok(h.points.every((p,i)=>p.y>=h.radii[i]-.0001&&Number.isFinite(p.x)));assert.ok(h.centroid(center).y<.10);}
function stretch(h){let e=0;const ds=h.restLength/(h.points.length-1);for(let i=1;i<h.points.length;i++)e=Math.max(e,Math.abs(h.points[i].distanceTo(h.points[i-1])/ds-1));return e;}
const hair=hairs[0];const a=hair.centroid(center).clone();
const wind={...env,air:(x,y,z,out)=>{out.set(0,6,10);return .85;}};
for(let i=0;i<60;i++)hair.step(1/60,wind);
const b=hair.centroid(center).clone();assert.ok(b.z-a.z>2&&b.y-a.y>.5);assert.ok(stretch(hair)<.13);
hair.grasp(b);hair.follow(0,1.5,0);
for(let i=0;i<60;i++)hair.step(1/60,env);
const pin=hair.points.find(p=>p.distanceTo(new THREE.Vector3(0,1.5,0))<1e-5);assert.ok(pin&&hair.pinned);assert.ok(Math.min(...hair.points.map(p=>p.y))<1.2);
assert.ok(stretch(hair)<.15);hair.release();
const fluid=new HallFlood({halfWidth:25,halfDepth:15,dividers:[],doorHalf:1,cellSize:.5});
for(let x=-3;x<4;x+=.5)for(let z=-3;z<4;z+=.5)fluid.inject(x,z,.25,1.7,0);
assert.ok(fluid.sampleFluid(0,.02,0,p)>0);
const wetEnv={...env,fluid:(x,y,z,out)=>fluid.sampleFluid(x,y,z,out)};
for(let i=0;i<120;i++){fluid.update(1/60,env.air,env.player,[]);hair.step(1/60,wetEnv);}
const wetness=hair.wetness;assert.ok(wetness>.55,'real shallow water must wet the hair');assert.ok(hair.points.every(p=>Number.isFinite(p.x)));
const box={minX:-.6,maxX:.6,minY:0,maxY:.75,minZ:-.6,maxZ:.6};
const obstacle=new HairStrand(new THREE.Vector3(0,2,0),rng(582));
for(let i=0;i<90;i++)obstacle.step(1/60,{...env,boxes:[box]});
assert.ok(Math.abs(obstacle.centroid(center).x)<1.9&&obstacle.centroid(center).y<1.2);assert.ok(obstacle.points.every(p=>!(p.x>box.minX+.001&&p.x<box.maxX-.001&&p.z>box.minZ+.001&&p.z<box.maxZ-.001&&p.y<box.maxY-.001)));
const mud=new HairStrand(new THREE.Vector3(0,1,0),rng(85));
for(let i=0;i<120;i++)mud.step(1/60,{...env,soil:()=>.35,player:{x:0,y:.35,z:0}});
assert.ok(mud.points.every(p=>p.y>=.35));assert.ok(mud.dirt.some(d=>d>.1));
const bed=new GardenParticleBed({id:'t',x:0,z:0,width:3,depth:3,baseY:.5});
bed.water.fill(0);bed.water.set([0,0,0,1,0,0,20]);bed.rebuildWater();
assert.ok(bed.sampleFluid(0,bed.sampleHeight(0,0)+.02,0,p)>0);assert.ok(p.x>.8);
bed.water.fill(0);bed.water.set([.1,.1,1.6,2,-1,-3,4]);bed.rebuildWater();
assert.ok(bed.sampleFluid(.1,1.6,.1,p)>0);assert.equal(p.y,-3);
const root=new THREE.Group(),view=new HairStrandView(hair,root);
const geo=view.mesh.geometry;assert.equal(geo.attributes.position.count,(hair.points.length)*8);assert.ok(geo.attributes.normal.array.every(Number.isFinite));
assert.ok(view.mesh.material.anisotropy>.5);view.dispose();assert.equal(root.children.length,0);
console.log('Hair physics', {lengths:hairs.map(h=>h.restLength.toFixed(3)),radii:hairs.map(h=>h.rootRadius.toFixed(4)),windDz:b.z-a.z,windDy:b.y-a.y,wetness,stretch:stretch(hair),mud:Math.max(...mud.dirt)});
`;
const {outputFiles}=await build({stdin:{contents:code,resolveDir:process.cwd(),sourcefile:'base-hair-strand-test.ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));}catch(err){console.error(err.name+': '+err.message);process.exitCode=1;}
