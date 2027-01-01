// Sparse snapshots (game worker) must not abort normal movement during flyover.
import './_boot';
import assert from 'node:assert/strict';
import { DashMotion } from '../src/core/chase/dashMotion';
import { createHaimao } from '../src/haimao/simulation';
import { METRES_PER_GAME_UNIT as unit, type Request } from '../src/haimao/contract';
import { seededRandom } from '../src/seededRandom';
const dt=1/480;
function run(game:boolean,kind:'run'|'turn'|'teleport'|'blocked') {
  const m=new DashMotion({x:0,z:0},0,game);
  const p={x:4,y:0,z:0,vx:0,vz:1.8,viewX:-1,viewZ:0};
  let aim=false,strike=false, turn=false;
  for(let i=0;i<12*480;i++){
    if(i%120===0) p.z+=.45; // 4.05 world metres per snapshot: normal running plus worker delay.
    if(kind==='turn' && i>=3.5*480){p.viewX=0;p.viewZ=1;turn=true;}
    if(kind==='teleport'&&i===3*480)p.z+=5;
    m.step(dt,p,()=>true,()=>kind!=='blocked',()=>0,0);
    aim ||= m.phase==='aim'; strike ||= m.phase==='strike';
    if(m.phase==='settle')break;
  }
  return {game,kind,aim,strike,turn,elapsed:m.elapsed,phase:m.phase};
}
const old=run(false,'run'), cases=[run(true,'run'),run(true,'turn'),run(true,'teleport'),run(true,'blocked')];
console.log(JSON.stringify({old,cases}));
assert.equal(old.strike,false);
assert.ok(cases[0]!.strike&&cases[1]!.strike);
assert.ok(!cases[2]!.strike&&!cases[3]!.strike);

Math.random=seededRandom(3009);
const obs={x:36*unit,y:0,z:0,vx:0,vz:7.5*unit,available:true,viewX:-1,viewZ:0};
const req:Request={dt:0,player:obs,ship:{...obs,available:false}};
const boss=createHaimao(req);
boss.advance(req); req.dt=.1;
let stages:string[]=[], last='', warning=false, strike=false;
for(let i=0;i<150;i++){
  req.player.z+=req.player.vz*.1;
  const f=boss.advance(req);
  assert.ok(f.pose.bones.every(Number.isFinite));
  if(f.stage!==last){last=f.stage;stages.push(f.stage);}
  warning ||= f.warning?.kind==='dash';
  strike ||= f.stage==='strike';
  if(strike)break;
}
boss.dispose();
console.log(JSON.stringify({stages,warning,strike}));
assert.ok(warning&&strike,'game instance must enter actual strike against a moving target');
