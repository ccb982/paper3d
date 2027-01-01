// node tools/run.mjs _probe-haimao-impact [bone] [impulse] [at] [distance] [fps] [end] [repeat] [yaw]
import './_boot';
import assert from 'node:assert/strict';
import { createHaimao } from '../src/haimao/simulation';
import { METRES_PER_GAME_UNIT as unit, type Request } from '../src/haimao/contract';
import { seededRandom } from '../src/seededRandom';

Math.random=seededRandom(3009);
const [key='spine3',mag='4',start='5',dist='18',rate='30',end='9',repeat='1',angle='0']=(globalThis as any).__PROBE_ARGS??[];
const obs={x:0,y:0,z:0,vx:0,vz:0,available:true}, fps=+rate;
const x=Math.cos(+angle), z=Math.sin(+angle);
const req:Request={dt:0,player:{...obs,x:+dist*x*unit,z:+dist*z*unit,viewX:-x,viewZ:-z},ship:{...obs,x:7,z:7}};
const boss=createHaimao(req);
const rig=boss.advance(req).rig!,part=rig.find(p=>p.key===key)!;
assert.ok(part);
console.log('rig',rig.length,'bone',part.bone);
req.dt=1/fps;
let n=0,steps=0,rebuild=0,min=Infinity;
const foot=part.key.startsWith('foot');
for(let i=0;i<Math.round(fps*(+end));i++) {
  if(n<+repeat && i>=Math.round((+start+.5*n)*fps)) {
    req.impulses=[{bone:part.bone,localPoint:foot?{x:.05,y:-.053,z:0}:{x:-.06,y:.04,z:.018},
      impulse:foot?{x:-.35*(+mag),y:+mag,z:.4*(+mag)}:{x:-x*(+mag),y:.25*(+mag),z:-z*(+mag)}}];
    n++;
  }
  const f=boss.advance(req);
  delete req.impulses;
  assert.ok(f.pose.bones.every(Number.isFinite));
  const {center,bones}=f.pose,b=part.bone*7;
  steps=f.steps;
  if(f.signals.some(s=>s.type==='reassemble'))rebuild++;
  if(i>=fps*(+start))min=Math.min(min,center.y);
  if(i%Math.round(fps*.5)===0 || [0,.1,.2,.3].some(t=>i+1===Math.round((+start+t)*fps)) || f.signals.length){
    console.log(f.time.toFixed(3),f.motion,f.attack??'',steps,[center.x,center.y,center.z,...bones.slice(b,b+7)].map(x=>x.toFixed(4)).join(' '),
      f.signals.map(s=>s.type==='reassemble'?s.cause:s.type).join(','));
  }
}
boss.dispose();
console.log(JSON.stringify({n,steps,rebuild,min}));
