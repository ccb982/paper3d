import './_boot';
import assert from 'node:assert/strict';
import {createHaimao} from '../src/haimao/simulation';
import {METRES_PER_GAME_UNIT as u,type HeightPatch,type Request} from '../src/haimao/contract';
import {seededRandom} from '../src/seededRandom';
Math.random=seededRandom(3009);
const scenario=(globalThis as any).__PROBE_ARGS?.[0]??'walk';
const size=96,spacing=.5*u,x=-size*spacing/2;
function patch(edge:number):HeightPatch{
 return {size,spacing,x,z:x,referenceY:0,values:Float32Array.from({length:size*size},(_,i)=>
  (x+(i%size+.5)*spacing)>=edge*u?6*u:0)};
}
let edge=scenario==='spawn'?1:8;
const obs={x:14*u,y:6*u,z:0,vx:0,vz:0,available:true,viewX:-1,viewZ:0};
const req:Request={dt:0,player:obs,ship:{...obs,available:false},near:patch(edge)};
const boss=createHaimao(req);let f=boss.advance(req);
let min=Infinity,stages=new Set<string>();let rebuilds=0;
function check(){
 const x=f.pose.center.x/u;
 const grounded=f.pose.center.y-f.pose.baseY<1.4&&!['air','approach','strike','brake'].includes(f.stage);
 if(grounded){
  min=Math.min(min,Math.abs(x-edge));
  assert.ok(Math.abs(x-edge)>=5-1e-4,'wall band violation '+JSON.stringify({x,edge,stage:f.stage}));
 }
 assert.ok(f.pose.bones.every(Number.isFinite));stages.add(f.stage);
 rebuilds+=f.signals.filter(s=>s.type==='reassemble').length;
}
check();delete req.near;req.dt=.05;
for(let i=0;i<(scenario==='walk'?140:30);i++){
 if(scenario==='change'&&i===10){edge=1;req.near=patch(edge);}
 f=boss.advance(req);delete req.near;check();
}
boss.dispose();
console.log('PASS real Haimao wall clearance',{scenario,min,stages:[...stages],steps:f.steps,rebuilds,center:f.pose.center.x/u});
