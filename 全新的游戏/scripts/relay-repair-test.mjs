// node scripts/relay-repair-test.mjs — 纯内存游戏日、节点和战斗回归
import { build } from 'esbuild';
const code = String.raw`
import assert from 'node:assert/strict';
import { createNewSession } from './src/core/Session';
import { dailyWeaponLimit, connectRelay } from './src/core/Production';
import { SaveSystem } from './src/core/SaveSystem';
import { settleShipDay } from './src/systems/ship/ShipTech';
import { RelayRepair, RELAY } from './src/systems/world/RelayRepair';
import { RelayField, locateRelay } from './src/systems/world/RelayField';
import { CraftingManager } from './src/systems/inventory/CraftingManager';
import { ItemManager } from './src/systems/inventory/ItemManager';
import { PrintingOrder } from './src/minigames/printing/PrintingOrder';
import { SwarmSystem } from './src/systems/swarm/SwarmSystem';
import { eventBus } from './src/core/EventBus';
import { RasterMap } from './src/services/map/RasterMap';
import { PassTable } from './src/systems/swarm/nav/PassTable';
import { WorldSpawner } from './src/systems/spawn/WorldSpawner';
import { ENEMY_ROSTER } from './src/config/enemyRoster';
import quota from './src/config/weaponQuota.json';

let record;
globalThis.localStorage = { getItem:()=>record, setItem:(k,v)=>{record=v;} };
const session = createNewSession(777);
const ledger = session.production;
assert.equal(ledger.weapon,quota.dailyBase);
const item = new ItemManager(session,{baseAvailable:true});
const craft = new CraftingManager(session,item,next=>SaveSystem.save(next));
const printer = new PrintingOrder(session,item);
for(const id of ['iron_grain','raw_rock','device','wood']) item.addItem('ship',id,500);
assert.equal(craft.inspect('washing_machine').locked,true);
// Isolate quota transactions from the new tech/relay gates under an already researched fixture.
session.ship.techTree.push('foundry','drone_workshop','field_workshop','equipment_mid');
ledger.weapon+=2; // carried balance from a previous day
assert.equal(craft.inspect('washing_machine').max,2);
assert.equal(craft.craft('washing_machine','player','player',quota.dailyBase+1),false);
assert.equal(craft.craft('washing_machine','player','player'),true);
assert.equal(ledger.weapon,quota.dailyBase);
const failCraft = new CraftingManager(session,item,()=>false);
const backup = structuredClone(session);
assert.equal(failCraft.craft('hair_dryer','player','player'),false);
assert.deepEqual(session,backup);
assert.equal(printer.choose('washing_machine'),true);
printer.prices=[{itemId:'wood',unit:1}]; printer.quantity=1;
assert.equal(printer.pay(),'ok');
assert.equal(ledger.weapon,0);
assert.equal(craft.inspect('hair_dryer').max,0);
assert.equal(craft.inspect('kaltsit_drone').perBatch,0);
assert.ok(craft.inspect('ifrit_residual_flame').reasons.includes('武器配额不足'));
assert.equal(printer.canPrint('washing_machine'),false);
assert.equal(craft.printPermit('zuzong').limit,0);
assert.equal(craft.printPermit('cover').limit,0);
settleShipDay(session);assert.equal(ledger.weapon,0);
assert.equal(SaveSystem.load().production.weapon,0);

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
  assert.equal(dailyWeaponLimit(ledger),quota.dailyBase);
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
assert.equal(ledger.weapon,0);
const fresh = SaveSystem.load();
assert.deepEqual(fresh.production.relays,[node.id]);
assert.equal(connectRelay(fresh,node.id,()=>true),false);
settleShipDay(fresh);assert.equal(fresh.production.weapon,0);
fresh.meta.day++;settleShipDay(fresh);settleShipDay(fresh);
assert.equal(fresh.production.weapon,quota.dailyBase+quota.perRelay);
assert.equal(fresh.production.issued,quota.dailyBase+quota.perRelay);
assert.equal(connectRelay(fresh,'4,-9',()=>true),true);
fresh.meta.day++;settleShipDay(fresh);
assert.equal(fresh.production.weapon,2*quota.dailyBase+3*quota.perRelay);
const map=new RelayField(fresh,ground);map.scan(1,pos,{x:0,z:0});
assert.equal(map.nodes.find(n=>n.id===node.id)?.online,true);
const legacy = createNewSession(765);
legacy.production={utility:4,settledDay:1};legacy.meta.day=90;
SaveSystem.sanitize(legacy);settleShipDay(legacy);SaveSystem.sanitize(legacy);
assert.equal(legacy.production.weapon,quota.dailyBase);
assert.equal(legacy.production.utility,4);
assert.equal(legacy.production.settledDay,90);

// 远离基地仍有本地通行表，袭击兵只能在可达地面生成。常规攻舰额度耗尽不影响维修。
const raster = new RasterMap(777);
for(let x=-19;x<=-13;x++)for(let z=22;z<=27;z++)raster.ensureData(x,z);
const n = locateRelay(raster,777,-8,12);
assert.ok(n);
const swarm=new SwarmSystem();
swarm.ledger.total=1;swarm.ledger.kills=1;swarm.ledger.spawned=1;
const baseline=swarm.ledger.snapshot();
const spawner=new WorldSpawner({scene:{},camera:{},raster,swarm,player:{position:n},ship:{position:{x:0,z:0}},
  mobDefs:ENEMY_ROSTER.filter(d=>d.id==='rock_bug'),enemies:[],difficulty:null});
const field = new RelayField(session,raster);
const table=new PassTable();table.build(raster,n.x,n.z,28);
for (let i=0;i<RELAY.waves.length;i++){
  assert.ok(field.raid(n,i,(id,x,z,target)=>spawner.spawnRaider(id,x,z,target)));
}
for(let i=0;i<swarm.pool.count;i++){
  const p=swarm.pool,uid=p.swarmUid[i];
  assert.ok(table.reachable(p.x[i],p.z[i],n.x,n.z));
  assert.equal(swarm.raidTarget(uid),n);
  assert.equal(swarm.squads.squadOf(uid).members.size,1);
}
swarm.killAgent(0);
const uid=swarm.pool.swarmUid[0];
swarm.removeAgent(0,false);
eventBus.emit('enemy_killed',{uid,source:null,x:n.x,z:n.z});
spawner.clearRaid();
assert.equal(swarm.pool.count,0);
assert.deepEqual([...swarm.raidMembers()],[]);
assert.deepEqual(swarm.ledger.snapshot(),baseline);
swarm.dispose();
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
