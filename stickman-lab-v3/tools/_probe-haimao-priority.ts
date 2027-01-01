// node tools/run.mjs _probe-haimao-priority [close|run|swap|front|cliff|far] [seconds] [fps]
import './_boot';
import assert from 'node:assert/strict';
import {createHaimao} from '../src/haimao/simulation';
import {METRES_PER_GAME_UNIT as unit,type Request} from '../src/haimao/contract';
import {seededRandom} from '../src/seededRandom';
Math.random=seededRandom(3009);
const [scenario='close',duration='22',fps='20']=(globalThis as any).__PROBE_ARGS??process.argv.slice(2);
const base={vx:0,vz:0,x:0,y:0,z:0,available:true};
const distance=scenario==='front'?18:scenario==='far'?124:scenario==='close'?7.8:18;
const req:Request={dt:1/+fps,player:{...base,x:distance*unit,viewX:-1,viewZ:0},ship:{...base,x:-3*unit,z:unit}};
if(scenario==='revive' || scenario==='dead') {
  req.player.available=false;
  req.ship.x=18*unit;
  req.ship.z=0;
}
if(scenario==='close'||scenario==='cliff'||scenario==='step'||scenario==='hop') {
  const size=80,spacing=.75*unit,x=-size*spacing/2;
  req.near={size,spacing,x,z:x,values:Float32Array.from({length:size*size},(_,i)=>{
    const pos=(x+(i%size+.5)*spacing)/unit,z=(x+(Math.floor(i/size)+.5)*spacing)/unit;
    if (scenario==='step'||scenario==='hop')return pos>=(scenario==='step'?2.25:6)?(scenario==='step'?.6:.61)*unit:0;
    return ((scenario==='close'&&pos>5&&pos<9&&Math.abs(z)<2)?1.25:scenario==='cliff'&&pos>1&&pos<6?2:0)*unit;
  })};
  req.player.y=(scenario==='close'?1.25:scenario==='step'?.6:scenario==='hop'?.61:0)*unit;
}
const boss=createHaimao(req);
let steps=0,idle=0,maxIdle=0,pHits=0,sHits=0,released=0,wrong=0,resets=0,last='',since=0;
let baseY=0,afterRevival=0,shipProjectile=false,finalDistance=Infinity;
const moves=new Set<string>();
const t0=performance.now();
for(let i=0;i<Math.round(+duration*+fps);i++) {
  const t=i/+fps;
  req.player.available=scenario!=='dead' && !(scenario==='swap'&&t>=4&&t<10) &&
    !(scenario==='revive'&&!shipProjectile);
  const p=req.player;
  if(scenario==='orbit') {
    const a=t*.8;
    p.x=unit*8.5*Math.cos(a);p.z=unit*8.5*Math.sin(a);
    p.vx=-unit*8.5*.8*Math.sin(a);p.vz=unit*8.5*.8*Math.cos(a);
  }
  if(scenario==='run') {
    const a=t*.49;
    p.x=unit*16*Math.cos(a);p.z=unit*16*Math.sin(a);
    p.vx=-unit*16*.49*Math.sin(a);p.vz=unit*16*.49*Math.cos(a);
  }
  const f=boss.advance(req);
  delete req.near;
  assert.ok(f.pose.bones.every(Number.isFinite));
  assert.equal(f.target,p.available?'player':'ship');
  moves.add(f.motion);
  if(!p.available && f.projectiles.length)shipProjectile=true;
  baseY=f.pose.baseY/unit;
  for(const s of f.signals) {
    if(s.type==='hit') {
      if(s.target==='player') {
        assert.ok(p.available);
        pHits++;
        if(t>=10)afterRevival++;
      }
      else {sHits++;if(p.available)wrong++;}
    }
    if(s.type==='release')released++;
    if(s.type==='reassemble'&&s.cause!=='impact')resets++;
  }
  const d=Math.hypot(p.x-f.pose.center.x,p.z-f.pose.center.z)/unit;
  finalDistance=d;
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
console.log(JSON.stringify({scenario,maxIdle,pHits,sHits,afterRevival,released,steps,wrong,resets,baseY,moves:[...moves],msPerSecond:Math.round((performance.now()-t0)/+duration)}));
assert.equal(wrong,0);
if(+duration>=15){
  assert.ok(maxIdle<5,'无动作超过 5 秒');
  assert.ok(released>0 || pHits>0,'未向玩家出招');
  if(scenario==='dead')assert.ok(sHits>0 && !pHits,'玩家死亡后始终未攻击舰船');
  if(scenario==='revive')assert.ok(shipProjectile && pHits>0 && !sHits,'玩家复活后旧弹道命中了船');
  if(scenario==='far') assert.ok(moves.has('jump') && pHits>0,'射程外未追上玩家');
  if(scenario==='run') assert.ok(released>0 && steps>0,'绕圈时未出远程招式');
  if(scenario==='front' && +duration===15) assert.ok(steps>=10 && finalDistance<10 && released>0,'平地追击未持续推进或没有边走边出招');
  if(scenario==='swap' && +duration>=28) {
    assert.ok(afterRevival>0,'复活后未重新命中玩家');
    assert.equal(sHits,0,'已经对玩家起手的剑气转向了舰船');
  }
  if(scenario==='step') assert.ok(!moves.has('hop')&&steps>0&&Math.abs(baseY-.6)<1e-5);
  if(scenario==='hop') assert.ok(moves.has('hop')&&Math.abs(baseY-.61)<1e-5);
}
