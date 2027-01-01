// node tools/run.mjs _probe-haimao-priority [close|run|swap|front|cliff|far] [seconds] [fps]
import './_boot';
import assert from 'node:assert/strict';
import {createHaimao} from '../src/haimao/simulation';
import {METRES_PER_GAME_UNIT as unit,type Request} from '../src/haimao/contract';
import {seededRandom} from '../src/seededRandom';
Math.random=seededRandom(3009);
const [scenario='close',duration='22',fps='20']=(globalThis as any).__PROBE_ARGS??process.argv.slice(2);
const base={vx:0,vz:0,x:0,y:0,z:0,available:true};
const distance=scenario==='front'?18:scenario==='far'?63:scenario==='close'?7.8:18;
const req:Request={dt:1/+fps,player:{...base,x:distance*unit,viewX:-1,viewZ:0},ship:{...base,x:-3*unit,z:unit}};
if(scenario==='close'||scenario==='cliff') {
  const size=80,spacing=.75*unit,x=-size*spacing/2;
  req.near={size,spacing,x,z:x,values:Float32Array.from({length:size*size},(_,i)=>{
    const pos=(x+(i%size+.5)*spacing)/unit,z=(x+(Math.floor(i/size)+.5)*spacing)/unit;
    return ((scenario==='close'&&pos>5&&pos<9&&Math.abs(z)<2)?1.25:scenario==='cliff'&&pos>1&&pos<6?2:0)*unit;
  })};
  req.player.y=scenario==='close'?1.25*unit:0;
}
const boss=createHaimao(req);
let steps=0,idle=0,maxIdle=0,pHits=0,sHits=0,released=0,wrong=0,resets=0,last='',since=0;
const t0=performance.now();
for(let i=0;i<Math.round(+duration*+fps);i++) {
  const t=i/+fps;
  req.player.available=!(scenario==='swap'&&t>=4&&t<10);
  const p=req.player;
  if(scenario==='run') {
    const a=t*.49;
    p.x=unit*16*Math.cos(a);p.z=unit*16*Math.sin(a);
    p.vx=-unit*16*.49*Math.sin(a);p.vz=unit*16*.49*Math.cos(a);
  }
  const f=boss.advance(req);
  delete req.near;
  assert.ok(f.pose.bones.every(Number.isFinite));
  assert.equal(f.target,p.available?'player':'ship');
  for(const s of f.signals) {
    if(s.type==='hit') {
      if(s.target==='player')pHits++;
      else {sHits++;if(p.available)wrong++;}
    }
    if(s.type==='release')released++;
    if(s.type==='reassemble'&&s.cause!=='impact')resets++;
  }
  const d=Math.hypot(p.x-f.pose.center.x,p.z-f.pose.center.z)/unit;
  const state=[f.target,f.motion,f.attack,f.pose.prop?.kind].filter(Boolean).join('/');
  if(!f.attack&&['idle','wait_ready','wait_stop'].includes(f.motion)&&steps===f.steps) idle+=req.dt;
  else idle=0;
  maxIdle=Math.max(maxIdle,idle);
  if(last!==state||f.signals.length||t-since>=3) {
    console.log(t.toFixed(2),state,f.steps,'d',d.toFixed(1),f.signals.map(s=>s.type==='hit'?s.target:s.type==='reassemble'?s.cause:s.type).join(','));
    since=t;last=state;
  }
  steps=f.steps;
}
boss.dispose();
console.log(JSON.stringify({scenario,maxIdle,pHits,sHits,released,steps,wrong,resets,msPerSecond:Math.round((performance.now()-t0)/+duration)}));
assert.equal(wrong,0);
if(+duration>=15){
  assert.ok(maxIdle<5,'无动作超过 5 秒');
  assert.ok(released>0 || pHits>0,'未向玩家出招');
}
