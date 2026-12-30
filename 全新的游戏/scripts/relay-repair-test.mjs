// node scripts/relay-repair-test.mjs — 纯内存游戏日、节点和战斗回归
import { build } from 'esbuild';
const code = String.raw`
import assert from 'node:assert/strict';
import { createNewSession } from './src/core/Session';
import { dailyRelayQuota, connectRelay, relayRepairsOnDay, relayQuotaBonus, nextRelayQuotaBonus } from './src/core/Production';
import { SaveSystem } from './src/core/SaveSystem';
import { settleShipDay } from './src/systems/ship/ShipTech';
import { RelayRepair, RELAY, relayRaidPlan } from './src/systems/world/RelayRepair';
import { RelayField, locateRelay } from './src/systems/world/RelayField';
import { CraftingManager } from './src/systems/inventory/CraftingManager';
import { ItemManager } from './src/systems/inventory/ItemManager';
import { PrintingOrder } from './src/minigames/printing/PrintingOrder';
import { SwarmSystem } from './src/systems/swarm/SwarmSystem';
import { CombatSystem } from './src/systems/combat/CombatSystem';
import { SentinelAlly } from './src/entity/ally/SentinelAlly';

import { eventBus } from './src/core/EventBus';
import { RasterMap } from './src/services/map/RasterMap';
import { PassTable } from './src/systems/swarm/nav/PassTable';
import { WorldSpawner } from './src/systems/spawn/WorldSpawner';
import { ENEMY_ROSTER } from './src/config/enemyRoster';
import quota from './src/config/manufactureQuota.json';
import { enemyStats, computeDifficulty, relayRosterWeight, DEFAULT_DIFFICULTY } from './src/systems/difficulty';
import { SwarmLedger } from './src/systems/swarm/SwarmLedger';
import { pickDef } from './src/systems/spawn/MobPick';

let record;
globalThis.localStorage = { getItem:()=>record, setItem:(k,v)=>{record=v;} };
const session = createNewSession(777);
const ledger = session.production;
assert.equal(ledger.quota,quota.initialQuota);assert.equal(ledger.issued,quota.initialQuota);
settleShipDay(session);assert.equal(ledger.quota,quota.initialQuota);
SaveSystem.save(session);assert.equal(SaveSystem.load().production.quota,quota.initialQuota);
ledger.quota=quota.dailyBase; // isolate the existing small-balance transaction tests
const item = new ItemManager(session,{baseAvailable:true});
const craft = new CraftingManager(session,item,next=>SaveSystem.save(next));
const printer = new PrintingOrder(session,item);
for(const id of ['iron_grain','raw_rock','device','wood']) item.addItem('ship',id,500);
assert.equal(craft.inspect('washing_machine').locked,true);
// Isolate quota transactions from the new tech/relay gates under an already researched fixture.
session.ship.techTree.push('research_l1','research_l2','research_l3');
ledger.quota+=2; // carried balance from a previous day
assert.equal(craft.inspect('washing_machine').max,2);
assert.equal(craft.craft('washing_machine','player','player',quota.dailyBase+1),false);
assert.equal(craft.craft('washing_machine','player','player'),true);
assert.equal(ledger.quota,quota.dailyBase);
const failCraft = new CraftingManager(session,item,()=>false);
const backup = structuredClone(session);
assert.equal(failCraft.craft('hair_dryer','player','player'),false);
assert.deepEqual(session,backup);
assert.equal(printer.choose('washing_machine'),true); // L3允许
printer.prices=[{itemId:'wood',unit:1}]; printer.quantity=1;
assert.equal(printer.pay(),'ok');
assert.equal(ledger.quota,quota.dailyBase);
ledger.quota=0;
assert.equal(craft.inspect('hair_dryer').max,0);
assert.equal(craft.inspect('kaltsit_drone').perBatch,0);
assert.ok(craft.inspect('ifrit_residual_flame').reasons.includes('制造配额不足'));
assert.equal(printer.canPrint('washing_machine'),true);
assert.equal(printer.choose('washing_machine'),true);
printer.quantity=1;printer.prices=[{itemId:'wood',unit:1}];
assert.equal(printer.pay(),'ok');assert.equal(ledger.quota,0);
assert.equal(craft.printPermit('zuzong').limit,0); // 无已定义等级
assert.equal(craft.printPermit('cover').limit,0);
settleShipDay(session);assert.equal(ledger.quota,0);
assert.equal(SaveSystem.load().production.quota,0);

const ground = {getChunkData:()=>({}),tileDefAt:()=>({genRole:'ground'}),surfaceHeightAt:()=>0,isWalkable:()=>true};
const node = locateRelay(ground,777,-8,12);
const pos = {x:node.x+1,y:node.y,z:node.z};
assert.deepEqual(locateRelay(ground,777,-8,12),node);
assert.equal(locateRelay({...ground,getChunkData:()=>null},777,-8,12),null);
assert.equal(locateRelay({...ground,tileDefAt:()=>({genRole:'liquid'})},777,-8,12),null);
const make = (overrides={})=>new RelayRepair(session,{
  wave:(p,i)=>{waves.push(i);return true;},clearEnemies:()=>cleared++,notify:msg=>notes.push(msg),
  save:s=>SaveSystem.save(s),...overrides,
});
let waves=[],cleared=0,notes=[];
const job = make();
const advance=(a,seconds)=>{for(let i=0;i<Math.round(seconds*20);i++)a.advance(.05,pos,true)};
const far={...pos,x:pos.x+20};
assert.equal(job.start(node,far),false);
for (const why of ['cancel','death','distance','exit']) {
  assert.equal(job.start(node,pos),true);
  assert.equal(job.elapsed,0);assert.equal(job.waves,1);
  assert.equal(job.start(node,pos),false);
  advance(job,RELAY.seconds-.05);
  assert.equal(job.busy,true);
  if(why==='cancel') job.abort();
  if(why==='death'){session.meta.deaths++;job.advance(.05,pos,true);}
  if(why==='distance')job.advance(.05,far,true);
  if(why==='exit')job.advance(.05,pos,false);
  assert.equal(job.busy,false);
  assert.equal(job.elapsed,0);
  assert.deepEqual(ledger.relays,[]);
  assert.equal(node.online,false);
  assert.equal(dailyRelayQuota(ledger),quota.dailyBase);
  assert.deepEqual(waves,[0,1,2]);waves=[];
}
assert.equal(cleared,4);
assert.equal(make({wave:()=>false}).start(node,pos),false);
const failed=make({save:()=>false});
failed.start(node,pos);advance(failed,RELAY.seconds);
assert.equal(node.online,false);
assert.deepEqual(ledger.relays,[]);
job.start(node,pos);advance(job,RELAY.seconds/2);
SaveSystem.save(session);
const mid=SaveSystem.load();
assert.deepEqual(mid.production.relays,[]);
assert.equal(new RelayRepair(mid,{}).elapsed,0);
advance(job,RELAY.seconds/2);
assert.equal(node.online,true);assert.equal(job.busy,false);
assert.equal(job.start({...node,online:false},pos),false);
assert.equal(ledger.quota,0);
const fresh = SaveSystem.load();
assert.deepEqual(fresh.production.relays,[node.id]);
assert.equal(connectRelay(fresh,node.id,()=>true),false);
settleShipDay(fresh);assert.equal(fresh.production.quota,0);
fresh.meta.day++;settleShipDay(fresh);settleShipDay(fresh);
assert.equal(fresh.production.quota,quota.dailyBase+quota.perRelay+2);
assert.equal(fresh.production.issued,quota.dailyBase+quota.perRelay+2);
assert.equal(connectRelay(fresh,'4,-9',()=>true),true);
fresh.meta.day++;settleShipDay(fresh);
assert.equal(fresh.production.quota,2*quota.dailyBase+3*quota.perRelay+4);
const map=new RelayField(fresh,ground);map.scan(1,pos,{x:0,z:0});
assert.equal(map.nodes.find(n=>n.id===node.id)?.online,true);
const legacy = createNewSession(765);
legacy.production={utility:4,settledDay:1};legacy.meta.day=90;
SaveSystem.sanitize(legacy);settleShipDay(legacy);SaveSystem.sanitize(legacy);
assert.equal(legacy.production.quota,quota.dailyBase+4);
assert.ok(!("weapon" in legacy.production)&&!("utility" in legacy.production));
assert.equal(legacy.production.settledDay,90);

// 同一天阶梯增产，并永久按每节点记录；失败与同日读档不能绕开。
const startup=createNewSession(157);
assert.equal(startup.production.quota,10);assert.equal(startup.production.issued,10);startup.production.quota=0;
SaveSystem.save(startup);const resumed=SaveSystem.load();settleShipDay(resumed);assert.equal(resumed.production.quota,0);
resumed.meta.day=2;settleShipDay(resumed);settleShipDay(resumed);assert.equal(resumed.production.quota,quota.dailyBase);
const stepped=createNewSession(999);
const beforeIssue=stepped.production.quota;
for(const [i,value] of [1,2,3,3,3].entries()){
  const key='8,'+i;
  assert.equal(nextRelayQuotaBonus(stepped.production,stepped.meta.day),value);
  assert.equal(connectRelay(stepped,key,()=>false),false);
  assert.equal(relayRepairsOnDay(stepped.production,stepped.meta.day),i);
  assert.equal(connectRelay(stepped,key,()=>true),true);
  assert.equal(relayQuotaBonus(stepped.production,key),value);
}
assert.equal(stepped.production.quota,beforeIssue);
assert.equal(dailyRelayQuota(stepped.production),quota.dailyBase+12);
const sameDay=structuredClone(stepped);SaveSystem.sanitize(sameDay);
assert.equal(relayRepairsOnDay(sameDay.production,sameDay.meta.day),5);
assert.equal(nextRelayQuotaBonus(sameDay.production,sameDay.meta.day),3);
const baseStats=enemyStats(null);
const harder=enemyStats(null,0,3);
assert.ok(Math.abs(harder.hpMul/baseStats.hpMul-1.6)<1e-8);
assert.ok(Math.abs(harder.atkMul/baseStats.atkMul-1.3)<1e-8);
assert.ok(harder.hpFloor>baseStats.hpFloor&&harder.atkFloor>baseStats.atkFloor);
sameDay.meta.day++;settleShipDay(sameDay);
assert.equal(sameDay.production.issued,quota.dailyBase+12);
assert.equal(relayRepairsOnDay(sameDay.production,sameDay.meta.day),0);
assert.equal(nextRelayQuotaBonus(sameDay.production,sameDay.meta.day),1);
assert.equal(connectRelay(sameDay,'9,1',()=>true),true);
assert.equal(dailyRelayQuota(sameDay.production),quota.dailyBase+13);
assert.equal(sameDay.production.issued,quota.dailyBase+12);
const migrated=createNewSession(1000);migrated.production.relays=['1,2','2,3'];SaveSystem.sanitize(migrated);
assert.equal(dailyRelayQuota(migrated.production),quota.dailyBase+2);
assert.equal(relayRepairsOnDay(migrated.production,migrated.meta.day),0);

// 抽卡风险与当日维修量共同决定事件编成；下一天恢复基础风险，不继承额外压力。
const raidSession=createNewSession(123);
const planCount=s=>relayRaidPlan(s).flatMap(w=>w.enemies).length;
const planTypes=s=>new Set(relayRaidPlan(s).flatMap(w=>w.enemies));
assert.equal(planCount(raidSession),6);
assert.equal(planTypes(raidSession).size,1);
raidSession.gacha.totalPulls=10;
assert.equal(planCount(raidSession),6);
assert.deepEqual([...planTypes(raidSession)],['rock_bug']);
raidSession.gacha.totalPulls=40;
assert.equal(planCount(raidSession),9);
assert.deepEqual([...planTypes(raidSession)],['rock_bug']);
raidSession.gacha.totalPulls=10;
for(let i=0;i<3;i++)assert.ok(connectRelay(raidSession,'5,'+i,()=>true));
assert.equal(planCount(raidSession),9);
assert.deepEqual([...planTypes(raidSession)],['rock_bug']);
const prior=structuredClone(raidSession);prior.meta.day++;
assert.equal(planCount(prior),6);
// Later repairs use escalating mixed waves, but never replace the opening bugs.
raidSession.gacha.totalPulls=100;
assert.equal(planCount(raidSession),18);
assert.equal(planTypes(raidSession).size,6);
assert.ok(relayRaidPlan(raidSession)[0].enemies.every(id=>id==='rock_bug'));
for(let pulls=0;pulls<=250;pulls+=10){
 const early=createNewSession(223);early.gacha.totalPulls=pulls;
 assert.ok(relayRaidPlan(early)[0].enemies.every(id=>id==='rock_bug'));
 assert.ok(planCount(early)<=18);
}
const riskInput={day:1,totalPulls:10,totalTenPulls:0,refHp:100,refAtk:10,refDef:2};
const baseProfile=computeDifficulty(riskInput);
const boosted=computeDifficulty({...riskInput,repairsToday:3});
assert.equal(boosted.dailyTotal,Math.round(59*baseProfile.countMul*1.3));
assert.ok(baseProfile.strengthMul>DEFAULT_DIFFICULTY.strengthMul);
assert.ok(baseProfile.atkMul>DEFAULT_DIFFICULTY.atkMul);
const l=new SwarmLedger();l.beginDay(baseProfile);l.setReleaseLimits(10,10);
l.noteSpawn(10);l.reportCasualty(7);l.raiseTotal(boosted.dailyTotal);
assert.equal(l.kills,7);assert.equal(l.alive,3);assert.equal(l.committed,10);assert.equal(l.remaining,0);
const snap=l.snapshot();l.seed(snap);l.raiseTotal(boosted.dailyTotal);
assert.equal(l.total,boosted.dailyTotal);assert.equal(l.committed,10);
const defs=ENEMY_ROSTER.filter(d=>d.role==='assault'&&!d.elite);
const pickCount=n=>{const acc={};let strong=0;for(let i=0;i<1000;i++)if(pickDef(defs,'assault',false,acc,m=>relayRosterWeight(m.id,n)).id==='sea_monster')strong++;return strong;};
assert.ok(pickCount(3)>pickCount(0));
console.log('node scaling', {base:6,pulls10:6,pulls40:9,threeRepairsAt10:9,lateMax:18,types:[...planTypes(raidSession)],regularBase:baseProfile.dailyTotal,regularBoosted:boosted.dailyTotal});

// 远离基地仍有本地通行表，袭击兵只能在可达地面生成。常规攻舰额度耗尽不影响维修。
const raster = new RasterMap(777);
for(let x=-19;x<=-13;x++)for(let z=22;z<=27;z++)raster.ensureData(x,z);
const n = locateRelay(raster,777,-8,12);
assert.ok(n);
const swarm=new SwarmSystem();
swarm.ledger.total=1;swarm.ledger.kills=1;swarm.ledger.spawned=1;
const baseline=swarm.ledger.snapshot();
const spawner=new WorldSpawner({scene:{},camera:{},raster,swarm,player:{position:n},ship:{position:{x:0,z:0}},
  mobDefs:ENEMY_ROSTER,enemies:[],difficulty:boosted,session:raidSession});
const field = new RelayField(raidSession,raster);
const table=new PassTable();table.build(raster,n.x,n.z,28);
for (let i=0;i<RELAY.waves.length;i++){
  assert.ok(field.raid(n,i,(id,x,z,target)=>spawner.spawnRaider(id,x,z,target)));
}
assert.equal(swarm.pool.count,planCount(raidSession));
const actualTypes=new Set();
for(let i=0;i<swarm.pool.count;i++){
  const p=swarm.pool,uid=p.swarmUid[i];
  assert.ok(table.reachable(p.x[i],p.z[i],n.x,n.z));
  const def=ENEMY_ROSTER[p.mobIndex[i]];actualTypes.add(def.id);
  const scale=enemyStats(boosted,-1,3);
  assert.equal(p.maxHp[i],Math.max(Math.round(def.hp*scale.hpMul),Math.round(scale.hpFloor)));
  const base=spawner.mobAgentStats(def);
  assert.ok(Math.abs(p.meleeDamage[i]-Math.max((base.damage+def.attackPower)*scale.atkMul,scale.atkFloor))<.01);
  assert.equal(swarm.raidTarget(uid),n);
  assert.equal(swarm.squads.squadOf(uid).members.size,1);
}
assert.deepEqual(actualTypes,planTypes(raidSession));
// A newly spawned repair raider is still a proxy. First sentinel hit must debit HP,
// emit one damage number, and carry that exact current HP through carrier promotion.
const first=swarm.nearestAgentIndex(n.x,n.z,42),firstUid=swarm.agentUid(first);
const beforeHp=swarm.pool.hp[first],expected=Math.max(1,Math.round(30-swarm.pool.defense[first]));
const floating=[],beams=[];
const combat=new CombatSystem({swarm,showAgentDamage:(x,y,z,d)=>floating.push({x,y,z,d})});
const stale={camp:'enemy',hp:999,dead:false,tierStashed:true,lifeState:'active',position:{...n}};
const port={
 findAgentTarget:(x,z,r)=>swarm.nearestAgentIndex(x,z,r),
 agentPosOf:i=>swarm.agentAlive(i)?{x:swarm.agentX(i),y:swarm.agentY(i),z:swarm.agentZ(i)}:null,
 rangedAttack(){throw Error('Stale entity incorrectly accepted');},
 rangedAgentAttack:(from,i)=>{
   const point={x:swarm.agentX(i),y:swarm.agentAimY(i),z:swarm.agentZ(i)};
   const result=combat.damageAgent(i,30);return result>0?{point}:null;
 },
 mineAttack(){throw Error('Raider must take priority over mining');}
};
const sentinel=Object.create(SentinelAlly.prototype);
Object.assign(sentinel,{entity:{position:{...n}},target:stale,relockTimer:0,attackCd:0,mineCd:0,
 agentIdx:-1,em:{querySphere:()=>[stale]},worldPort:port,
 holdStationY(){},attackCooldownElapsed:dt=>dt,playBeam:shot=>beams.push(shot)});
sentinel.think(.016);
assert.equal(swarm.pool.hp[first],beforeHp-expected);
assert.equal(floating.length,1);assert.equal(floating[0].d,expected);
assert.equal(beams.length,1);assert.equal(beams[0].point.x,swarm.agentX(first));
assert.equal(swarm.pool.forcePromote[first],1);
const shot=swarm.pool.snapshot(first);
assert.equal(shot.uid,firstUid);assert.equal(shot.hp,swarm.pool.hp[first]);
assert.equal(shot.maxHp,beforeHp);
// The new carrier receives that same snapshot, with damaged HP, not a healed copy.
if(shot.hp>0){
 const enemy={hp:shot.maxHp,maxHp:shot.maxHp,hydrate(s){this.swarmUid=s.uid;}};
 spawner.createEnemyEntity=()=>enemy;
 assert.equal(spawner.promoteAgent(shot),true);
 assert.equal(enemy.hp,shot.hp);assert.equal(enemy.maxHp,shot.maxHp);
 assert.equal(enemy.swarmUid,firstUid);
 spawner.forgetEntity(enemy);
}
console.log('Sentinel first raider hit',{beforeHp,damage:expected,afterHp:shot.hp,feedback:floating.length});

swarm.killAgent(0);
const uid=swarm.pool.swarmUid[0];
swarm.removeAgent(0,false);
eventBus.emit('enemy_killed',{uid,source:null,x:n.x,z:n.z});
spawner.clearRaid();
assert.equal(swarm.pool.count,0);
assert.deepEqual([...swarm.raidMembers()],[]);
assert.deepEqual(swarm.ledger.snapshot(),baseline);
swarm.dispose();
// 生产 WorldSpawner 刷新入口，修复后只增加当日总额，不重置已击杀数量和释放闸门。
const live=createNewSession(1001);live.gacha.totalPulls=10;
const liveSwarm=new SwarmSystem(),liveDeps={session:live,player:{position:n},worldUIManager:{setThreatLabel(){}},enemies:[],swarm:liveSwarm,difficulty:null};
const liveSpawner=new WorldSpawner(liveDeps);
liveSpawner.refreshDifficulty();const daily=liveSwarm.ledger.total;
liveSwarm.ledger.setReleaseLimits(10,10);liveSwarm.ledger.noteSpawn(10);liveSwarm.ledger.reportCasualty(10);
const liveJob=new RelayRepair(live,{wave:()=>true,clearEnemies:()=>{},notify:()=>{},save:()=>true,repaired:()=>liveSpawner.refreshDifficulty()});
assert.equal(liveJob.start({...node,id:'1,0',online:false},pos),true);advance(liveJob,RELAY.seconds);
assert.equal(liveSwarm.ledger.total,Math.round(59*liveDeps.difficulty.countMul));
assert.ok(liveSwarm.ledger.total>daily);assert.equal(liveSwarm.ledger.kills,10);assert.equal(liveSwarm.ledger.remaining,0);
const enlarged=liveSwarm.ledger.total;liveSpawner.refreshDifficulty();assert.equal(liveSwarm.ledger.total,enlarged);
live.meta.day++;liveSpawner.refreshDifficulty();assert.equal(liveSpawner.repairsToday,0);assert.equal(liveSwarm.ledger.kills,0);
liveSwarm.dispose();
console.log('PASS relay: continuous repair, last-frame failure, terrain, waves, ledger, crafting, printing, saves and daily cap');
`;
const out = await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try {
  await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
} catch(error) {
  console.error((error.stack??String(error)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'relay').slice(0,1200));
  process.exitCode=1;
}
