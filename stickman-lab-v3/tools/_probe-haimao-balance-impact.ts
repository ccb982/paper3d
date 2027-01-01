// 游戏专项：真实骨架，站立与行走支撑受击分开验证。
import './_boot';
import assert from 'node:assert/strict';
import { createHaimao } from '../src/haimao/simulation';
import { METRES_PER_GAME_UNIT as unit, type Request } from '../src/haimao/contract';
import { seededRandom } from '../src/seededRandom';
Math.random=seededRandom(3009);
const [mode='walk',n='5']=(globalThis as any).__PROBE_ARGS??[];
const standing=mode==='stand',weak=mode==='weak'||mode==='foot';
const obs={x:0,y:0,z:0,vx:0,vz:0,available:!standing};
const req:Request={dt:0,player:{...obs,x:18*unit,viewX:-1,viewZ:0},ship:{...obs,x:7,z:7,available:false}};
const boss=createHaimao(req);
const rig=boss.advance(req).rig!;
const fps=30;
req.dt=1/fps;
let hits=0,last=-Infinity,min=Infinity,fallAt=0,fallTime=0;
for(let i=0;i<fps*16;i++){
  const world=(globalThis as any).__SQC_RISE_WORLD,ctl=world.controller;
  const [l,r]=ctl?.sensors.feet??[{fz:0},{fz:0}],load=l.fz+r.fz;
  const stance=ctl?.walkActive&&load>80?(l.fz/load>.82?'l':r.fz/load>.82?'r':'both'):'both';
  const elapsed=i/fps;
  if(hits<+n&&elapsed>=3&&elapsed-last>=.48&&(standing||stance!=='both')&&!fallAt){
    const part=rig.find(p=>p.key===(weak?(mode==='foot'?'foot_':'shin_')+stance:'spine3'))!;
    req.impulses=[{bone:part.bone,kind:'bullet',localPoint:{x:-.06,y:.04,z:.018},impulse:{x:-64,y:0,z:0}}];
    last=elapsed;hits++;
    console.log('HIT',hits,elapsed.toFixed(3),stance,part.key);
  }
  const f=boss.advance(req);delete req.impulses;
  assert.ok(f.pose.bones.every(Number.isFinite));
  if(hits)min=Math.min(min,f.pose.center.y);
  if(hits&&(f.pose.center.y<.46||f.signals.some(s=>s.type==='reassemble'&&s.cause==='fall'))&&!fallAt){fallAt=hits;fallTime=f.time;console.log('FALL',fallAt,fallTime);}
  if(fallAt&&elapsed>last+2)break;
}
boss.dispose();
console.log(JSON.stringify({mode,hits,fallAt,fallTime,min}));

if (mode==='stand'&&+n===5) assert.ok(hits===5&&fallAt===0,'双支撑五发应保持站立');
if (mode==='walk'&&+n===5) assert.ok(fallAt===4||fallAt===5,'单支撑连续普通命中应在四至五发倒地');
if (mode==='weak'&&+n===3) assert.ok(fallAt>0&&fallAt<=3,'单支撑弱点应更早倒地');
