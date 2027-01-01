// node tools/run.mjs _probe-haimao-terrain [floor|roof|slope]
import './_boot';
import assert from 'node:assert/strict';
import {createHaimao} from '../src/haimao/simulation';
import {METRES_PER_GAME_UNIT as unit,type Request} from '../src/haimao/contract';
import {seededRandom} from '../src/seededRandom';
Math.random=seededRandom(3009);
const [scenario='floor']=(globalThis as any).__PROBE_ARGS??[];
const size=80,spacing=.5*unit,x=-size*spacing/2;
const ground=(p:number)=>scenario==='slope'?-18+.16*p:-18;
const base=scenario==='roof'?17:-18;
const values=Float32Array.from({length:size*size},(_,i)=>ground((x+(i%size+.5)*spacing)/unit)*unit);
const obs={x:0,y:base*unit,z:0,vx:0,vz:0,available:true};
const req:Request={dt:0,player:{...obs,x:18*unit,viewX:-1,viewZ:0},ship:{...obs,x:-20*unit},near:{size,spacing,x,z:x,values,referenceY:base*unit}};
if(scenario!=='slope'){
  req.near!.roof=new Float32Array(size*size).fill(17*unit);
  req.near!.ceiling=new Float32Array(size*size).fill(15*unit);
}
const boss=createHaimao(req);
const start=boss.advance(req);
assert.ok(Math.abs(start.pose.baseY/unit-base)<.1);
delete req.near;
req.dt=1/20;
let f=start;
for(let i=0;i<(scenario==='slope'?160:40);i++){
 f=boss.advance(req);assert.ok(f.pose.bones.every(Number.isFinite));
 assert.ok(Number.isFinite(f.pose.center.y));
 if(scenario!=='slope')assert.ok(Math.abs(f.pose.baseY/unit-base)<.1,'drift from selected layer');
}
assert.ok(f.pose.center.y>f.pose.baseY+.4);
if(scenario==='slope')assert.ok(f.pose.baseY>start.pose.baseY,'slope height did not update');
console.log('PASS integrated Haimao support',scenario,{baseY:f.pose.baseY/unit,comY:f.pose.center.y/unit,steps:f.steps});
boss.dispose();
