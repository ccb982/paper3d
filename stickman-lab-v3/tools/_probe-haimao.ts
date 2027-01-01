import './_boot';
import assert from 'node:assert/strict';
import { createHaimao } from '../src/haimao/simulation';
import { METRES_PER_GAME_UNIT as unit, type Request } from '../src/haimao/contract';
import { seededRandom } from '../src/seededRandom';

Math.random = seededRandom(3009);
const [seconds='25', distance='15', angle='0', fps='30', shipAt='999', obstacle='0'] = (globalThis as any).__PROBE_ARGS ?? [];
const obs = {x:0,y:0,z:0,vx:0,vz:0,available:true};
const req:Request = {
  player:{...obs,x:+distance * unit * Math.cos(+angle),z:+distance * unit * Math.sin(+angle),viewX:-1,viewZ:0},
  ship:{...obs,x:8*unit,z:8*unit}, dt:1/+fps
};
if (+obstacle) {
  const size=96, spacing=.125, x=-size*spacing/2;
  req.near={size,spacing,x,z:x,values:Float32Array.from({length:size*size},(_,i)=>
    x+(i%size)*spacing>=1 ? +obstacle*unit : 0)};
  req.player.y=+obstacle*unit;
}
const boss = createHaimao(req);
let state='', n=0, hits=0, steps=0, resets=0;
const start = performance.now();
for (let i=0; i<+seconds * +fps; i++) {
  req.player.available=i/+fps < +shipAt;
  const frame=boss.advance(req);
  assert.ok(frame.pose.bones.every(Number.isFinite));
  assert.ok(Math.abs(frame.time - (i+1)/+fps) < 1/480 + 1e-7);
  const next = [frame.motion,frame.attack,frame.pose.prop?.kind,frame.target].join('/');
  const p=frame.pose.center;
  if (state !== next || frame.signals.length || i%Math.round(+fps*2)===0) console.log(frame.time.toFixed(2),next,frame.steps,
    ...[p.x,p.y,p.z,frame.pose.yaw].map(v=>v.toFixed(2)),frame.signals.map(s=>s.type==='reassemble'?s.cause:s.type+'-'+s.kind).join(','));
  for (const e of frame.signals) {
    if (e.type==='hit') hits++;
    if (e.type==='release') n++;
    if (e.type==='reassemble' && e.cause!=='impact') resets++;
  }
  steps=frame.steps;
  state=next;
}
boss.dispose();
console.log(JSON.stringify({hits,steps,releases:n,resets,msPerSecond:(performance.now()-start)/+seconds}));
if (seconds==='25' && distance==='15' && angle==='0' && shipAt==='999' && !+obstacle) {
  assert.ok(n>0 && hits>0 && steps>0 && !resets);
}
