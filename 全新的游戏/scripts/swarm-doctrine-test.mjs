// node scripts/swarm-doctrine-test.mjs
// 定向边界测试。常规兵力与真实地形走 swarm-role-audit.mjs。
import {build} from 'esbuild';

const code=String.raw`
import assert from 'node:assert/strict';
import { ENEMY_ROSTER as roster } from './src/config/enemyRoster';
import { pickDef } from './src/systems/spawn/MobPick';
import { SwarmLedger } from './src/systems/swarm/SwarmLedger';
import { SwarmData } from './src/systems/swarm/data/SwarmData';
import { FormationMovement, crossfireCost, supportPosition } from './src/systems/swarm/engine/FormationMovement';
import { EngineBridge } from './src/systems/swarm/engine/EngineBridge';
import { SquadNavigator } from './src/systems/swarm/SquadNavigator';
import { aliveRoleInSector, fillTargetOf } from './src/systems/swarm/data/CombatTargets';
import { WorldSpawner } from './src/systems/spawn/WorldSpawner';

const ship={x:0,z:0}, project=(x,z)=>({x,z}), distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const def=id=>roster.find(d=>d.id===id);
const one=(kind,id,x=60,z=0)=>({
  id,x,z,alive:1,full:1,hpRatio:1,role:def(kind).isAir?'flyer':def(kind).canBuild?'engineer':
  def(kind).role==='ranged'?'ranged':'melee',
  doctrine:def(kind).tactics.engine,suicide:def(kind).suicide,elite:def(kind).elite,
  singleton:def(kind).squadMode==='singleton'
});

// 单体首领只有显式投放入口。名册缺失时不能拿精英填普通空位。
{
  const giant=def('rock_giant'),acc={};
  const spawner=new WorldSpawner({mobDefs:[giant]});
  assert.equal(spawner.pickMob(),undefined);
  for(const elite of [true,false]) assert.equal(pickDef([giant],'assault',elite,acc),undefined);
  assert.equal(pickDef([def('laojie')],'assault',false,acc),undefined);
  assert.equal(pickDef(roster,'assault',true,acc).id,'laojie');
  assert.equal(pickDef(roster,'logistics',false,acc).id,'sarkaz_swordsman');
  const ledger=new SwarmLedger(), data=new SwarmData({ledger,squads:{all:()=>[]}});
  ledger.beginDay({dailyTotal:5});
  let allow=false, granted=0;
  data.attachSpawnPorts({builder:()=>false,mob:(_x,_z,r,elite)=>{
    if(elite&&!allow)return false;
    if(elite)granted++;
    ledger.noteSpawn();
    return true;
  }});
  data.postureP=.5;
  assert.equal(data.spawnRole('melee',0,0),false);
  ledger.setReleaseLimits(4,4);
  assert.ok(data.spawnRole('melee',0,0));
  assert.equal(ledger.eliteDeployed,false);
  allow=true;
  assert.ok(data.spawnRole('melee',0,0));
  const daily=JSON.parse(JSON.stringify(ledger.snapshot()));
  ledger.clear();ledger.seed(daily);data.battlePosture='assault';
  assert.equal(ledger.canSpawn(),false);ledger.setReleaseLimits(5,5);
  assert.ok(data.spawnRole('melee',0,0));
  assert.equal(granted,1);
  assert.equal(ledger.committed,3);
  ledger.beginDay({dailyTotal:5});ledger.setReleaseLimits(2,5);
  assert.ok(data.spawnRole('melee',0,0));
  assert.equal(granted,2);
  delete daily.eliteDeployed;ledger.seed(daily);
  assert.equal(ledger.eliteDeployed,false);
}

// 兵力计数与管理器分类一致，空中远程、后勤、施工兵不串编。
{
  const rows=['defense','defense','logistics','ranged','ranged','assault'].map((type,id)=>({
    type,id,builders:id===0,singleton:id===5,leaderUid:id,members:new Map([[id,{x:id,z:0}]])
  }));
  const deps={squads:{all:()=>rows},sectorOf:()=>1,isAir:id=>id===4};
  assert.deepEqual(['engineer','melee','ranged','flyer'].map(r=>aliveRoleInSector(deps,r,1)),[1,3,1,1]);
  assert.equal(fillTargetOf(deps,'flyer',1).x,4);
  assert.equal(fillTargetOf(deps,'ranged',1).x,3);
}

// 同向起步的突击队分两侧。目标锁定，过点或受阻后直接转入总攻，不反复绕圈。
{
  const left=one('rock_bug',1),right=one('laojie',2),press=one('sea_monster',3),
    shield=one('shield_guard',4),reserve=one('sarkaz_swordsman',5);
  let queries=0;
  const form=new FormationMovement({canReachBatch:(_id,pts)=>{queries++;return pts.map(()=>true)}});
  const rows=new Map([left,right,press,shield,reserve].map(r=>[r.id,r]));
  const next=(from,now=0,assault=false)=>form.next({from,now,ship,player:ship,project,assault,line:[{x:50,z:0}]});
  form.sync(rows,false);
  assert.ok(next(press).x<press.x);
  assert.ok(next(shield).x<50);
  assert.ok(next(reserve).x>50);
  assert.equal(next({...press,x:22,hpRatio:.18},1).mission,'withdraw');
  assert.ok(next({...press,x:22,hpRatio:.18},2).x>22);
  assert.equal(next({...press,x:22,hpRatio:.5},3).mission,'press');
  assert.equal(next({...shield,hpRatio:.1},3).mission,'screen');
  form.sync(rows,true);
  const a=next(left,4,true), b=next(right,4,true);
  assert.ok(a.z*b.z<0&&Math.abs(b.z)>Math.abs(a.z));
  const before=queries;
  assert.equal(next(left,5,true),a);
  assert.equal(queries,before);
  assert.equal(next({...left,x:a.x,z:a.z},6,true),null);
  assert.equal(next(left,7,true),null);
  assert.equal(next(right,19,true),null);
  assert.equal(next(reserve,4,true),null);
  const sealed=new FormationMovement({canReachBatch:(_id,pts)=>pts.map(()=>false)});
  sealed.sync(rows,true);
  assert.equal(sealed.next({from:left,ship,player:ship,project,now:0,assault:true,line:[]}),null);
}

{
  const ward=one('reunion',1,67), shield=one('shield_guard',2,78),
    bug=one('rock_bug',3,66), reserve=one('sarkaz_swordsman',4,72),
    caster=one('war_caster',5,74), bomber=one('bomber',6,68);
  const rows=new Map([ward,shield,bug,reserve,caster,bomber].map(r=>[r.id,r]));
  let blocked=false;
  const bridge=new EngineBridge({player:()=>ship,ship:()=>ship,squads:()=>[...rows.values()],
    canReach:id=>!blocked||id!==2,underAttack:id=>id===1});
  bridge.pos.setPlayer(0,0);bridge.wave1Sent=true;
  let orders=bridge.tacticalPlan(0,rows);
  assert.equal(orders.get(2).kind,'protect');
  assert.equal(bridge.supportOf.get(1),4);
  assert.ok(!orders.has(6)&&orders.has(5));
  assert.ok(distance(orders.get(5).target,ship)<55);
  blocked=true;
  assert.notEqual(bridge.pickMelee(ward,rows,new Set()),2);
  assert.ok(crossfireCost(ship,48,0,{x:40,z:0})>crossfireCost(ship,0,48,{x:40,z:0}));
  const dst=supportPosition(ward,ship,{x:81,z:0},55,project);
  assert.ok(distance(dst,ship)<=55&&distance(dst,ward)<=55);
  const nav=new SquadNavigator(),squad={suicide:true,leaderUid:1,members:new Map([[1,{x:1,z:0}]])};
  const state={notBefore:0,until:0,order:{target:{x:1,z:0},mission:'breach'}};
  assert.equal(nav.movement(2,true,2.45,0,squad,state,0).dx,-1);
  state.order.mission=undefined;
  assert.equal(nav.movement(2,true,2.45,0,squad,state,0),null);
}
console.log('Squad doctrine checks passed');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try {
  await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
} catch(error) {
  console.error((error.stack??String(error)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'doctrine').slice(0,1000));
  process.exitCode=1;
}
