// node scripts/ship-tech-test.mjs — 无窗口、无磁盘存档。
import { build } from 'esbuild';
import { Buffer } from 'node:buffer';

const source = String.raw`
import assert from 'node:assert/strict';
import { createNewSession } from './src/core/Session';
import {connectRelay,quotaCost,dailyRelayQuota} from './src/core/Production';
import {shipAllySupport,shipAllySupportProgression,sessionAllySupport,resolveAllyDamage,allySupportMultiplier,allySupportStrength,resolveAllyAura,RELAY_SUPPORT_RADIUS} from './src/systems/ally/AllyProgression';
import { SaveSystem } from './src/core/SaveSystem';
import { eventBus } from './src/core/EventBus';
import { ShipTech, SHIP_TECH, SHIP_TECH_BRANCHES, shipTechBranch, settleShipDay } from './src/systems/ship/ShipTech';
import { applyShipDamage, reviveShip } from './src/systems/ship/ShipState';
import { CraftingManager } from './src/systems/inventory/CraftingManager';
import { ItemManager } from './src/systems/inventory/ItemManager';
import { PrintingOrder } from './src/minigames/printing/PrintingOrder';
import { buildShipRefits } from './src/entity/ship/ShipRefits';
import { disposeObject } from './src/entity/ship/proceduralShip';
import config from './src/config/shipTech.json';
import recipes from './src/config/craftRecipes.json';

let saved, writes = 0, blocked = false;
globalThis.localStorage = {
  getItem: () => saved,
  setItem: (k, value) => {
    if (blocked) throw new Error('storage full');
    writes++;
    saved = value;
  },
};
function fixture(s = createNewSession(37), baseAvailable = true) {
  const items = new ItemManager(s, {baseAvailable});
  const tech = new ShipTech(s, items);
  const craft = new CraftingManager(s, items, x => SaveSystem.save(x));
  const print = new PrintingOrder(s, items);
  return {s, items, tech, craft, print};
}
function fund({items}) {
  for (const id of new Set(SHIP_TECH.flatMap(n => n.cost.map(c => c.itemId)))) items.addItem('ship', id, 500);
}
// Fresh run: the four basic recipes have no technology prerequisite.
const basics=fixture();const b=basics.s;
for(const id of ['raw_rock','wood','flower','sugar','berry','herb','iron_grain','device'])basics.items.addItem('ship',id,100);
b.production.quota=0;
for(const id of ['tumu_laojie','floor_slab','sugar','gummy_honey_candy','frostnova_spicy_candy'])assert.equal(basics.craft.inspect(id).locked,false,id);
for(const id of ['tumu_laojie','sugar'])assert.equal(basics.craft.craft(id,'player','player'),true,id);
assert.equal(b.production.quota,0);
assert.equal(basics.craft.craft('gummy_honey_candy','player','player'),false);
assert.equal(basics.craft.craft('frostnova_spicy_candy','player','player'),false);
assert.equal(basics.craft.inspect('kaltsit_drone').locked,true);
b.ship.techTree.push('research_l1');
assert.equal(basics.craft.craft('kaltsit_drone','player','player'),true);
assert.equal(b.production.quota,0);
b.production.quota=2;
assert.equal(basics.craft.craft('gummy_honey_candy','player','player'),true);
assert.equal(basics.craft.craft('frostnova_spicy_candy','player','player'),true);
assert.equal(b.production.quota,0);
writes=0;
const events = [];
eventBus.on('tech_unlock', ({nodeId}) => {
  assert.ok(JSON.parse(saved).ship.techTree.includes(nodeId));
  events.push(nodeId);
});
const fresh = fixture(), {s,items,tech,craft,print} = fresh;
const playerBefore = structuredClone(s.player);
assert.equal(tech.level, 1);
assert.equal(tech.install('unknown').ok, false);
assert.equal(tech.install('research_l2').ok, false);
assert.equal(fixture(s, false).tech.install('keel').ok, false);
assert.equal(writes, 0);
assert.equal(tech.install('keel').ok,false);
for(const c of SHIP_TECH[0].cost){const missing=c.count-items.countTotal(c.itemId);if(missing>0)items.addItem('ship',c.itemId,missing);}
assert.equal(tech.install('keel').ok, true);
assert.equal(s.ship.hp, 1200);
assert.equal(items.countTotal('iron_grain'), 0);
assert.equal(tech.install('keel').ok, false);
assert.equal(tech.install('cargo').ok, false);
assert.deepEqual(events, ['keel']);
assert.equal(writes, 1);

// 材料条件足够也不能在配方解锁前生产，已有奖励物仍可保留。
fund(fresh);
items.addItem('player', 'cover', 1);
assert.equal(print.choose('cover'), false);
assert.ok(!craft.getAvailableRecipes('ship').some(r => r.id === 'cover'));
assert.equal(craft.printPermit('cover').limit,0);
assert.equal(craft.print([], 'cover', 1),false);
assert.equal(craft.craft('cover','player','player'), false);
assert.equal(craft.canCraft('yuandeng','player'), false);
assert.equal(tech.install('research_l1').ok, true);
assert.equal(items.countTotal('cover'), 1);
assert.equal(tech.balance, 12);
assert.equal(tech.install('research_l2').ok, false);
assert.equal(tech.inspect(SHIP_TECH.find(n=>n.id==='research_l2')).relayLocked,true);
assert.equal(items.countTotal('yuandeng'), 0);
assert.equal(tech.level, 2);
assert.equal(tech.install('shield').ok, false); // 等级高也不能跳过装甲
assert.equal(tech.inspect(SHIP_TECH.find(n=>n.id==='tanks')).locked,false); // fuel tree does not require cargo
assert.equal(tech.install('plating').ok, true);
assert.equal(tech.install('shield').ok, false);
assert.equal(tech.install('cargo').ok, true);
assert.equal(tech.install('tanks').ok, true);
assert.equal(craft.inspect('kaltsit_drone').locked,false);
assert.equal(craft.inspect('hair_dryer').locked,true);
assert.equal(tech.install('support_link').ok,false);
assert.equal(tech.install('drone_workshop').ok,false);
assert.equal(tech.install('research_l2').ok,false);
assert.equal(tech.install('support_array').ok,false);
assert.equal(tech.inspect(SHIP_TECH.find(n=>n.id==='research_l2')).relayLocked,true);
const issued=s.production.issued;
for(let j=0;j<10;j++)assert.equal(connectRelay(s,'0,'+j,()=>true),true);
assert.equal(tech.install('research_l2').ok,true);
assert.equal(tech.install('shield').ok,true);
assert.equal(tech.level,3);
assert.equal(tech.install('field_workshop').ok,false);
assert.equal(tech.install('support_array').ok,false);
assert.equal(craft.inspect('hair_dryer').locked,false);
assert.equal(craft.inspect('washing_machine').locked,true);
assert.equal(craft.inspect('gummy_honey_candy').locked,false);
assert.equal(craft.inspect('frostnova_spicy_candy').locked,false);
assert.equal(craft.inspect('kaltsit_drone').perBatch,0);
assert.equal(tech.install('training_lab').ok,false);
assert.equal(tech.install('stimulant_lab').ok,false);
assert.equal(craft.inspect('gummy_honey_candy').perBatch,1);
assert.equal(craft.inspect('frostnova_spicy_candy').perBatch,1);
assert.equal(tech.install('research_l5').ok,false);
for(let j=10;j<50;j++)assert.equal(connectRelay(s,'0,'+j,()=>true),true);
assert.equal(dailyRelayQuota(s.production),149);
assert.equal(s.production.issued,issued);
assert.equal(tech.install('research_l3').ok,true);
assert.equal(craft.inspect('washing_machine').perBatch,2);
assert.equal(craft.inspect('washing_machine').locked,false);
assert.equal(tech.install('research_l5').ok,false); // cannot skip L4
const at={x:0,z:0},far={x:100,z:0},ids=s.ship.techTree;
const support=shipAllySupport(ids,s.production.relays.length);
assert.ok(support.radius>35&&support.bonus>.1&&support.health>.1&&support.recovery>.25);
const initialSupport=shipAllySupport([],0);
assert.equal(initialSupport.bonus,.1);assert.equal(initialSupport.health,.1);
assert.equal(initialSupport.defense,.1);
const network=createNewSession(159);
const beforeGrowth=sessionAllySupport(network);
assert.equal(connectRelay(network,'1,1',()=>false),false);assert.equal(sessionAllySupport(network),beforeGrowth);
assert.equal(connectRelay(network,'1,1',()=>true),true);
assert.equal(connectRelay(network,'1,1',()=>true),false);
const afterGrowth=sessionAllySupport(network);assert.ok(Math.abs(afterGrowth.bonus-.105)<1e-9);
assert.ok(Math.abs(afterGrowth.health-.105)<1e-9);
network.ship.techTree.push('research_l1');
assert.ok(Math.abs(sessionAllySupport(network).bonus-.107)<1e-9);
assert.ok(Math.abs(sessionAllySupport(network).health-.105)<1e-9);
assert.equal(sessionAllySupport(structuredClone(network)).bonus,sessionAllySupport(network).bonus);
const hundred=shipAllySupportProgression(['research_l1'],100);assert.ok(Math.abs(hundred.support.bonus-.8)<1e-9);
const stats={hp:500,maxHp:500,attackPower:100,defense:2,attackSpeed:1,damageReduction:0,hpRegen:0,critRate:0,critMult:1.5,dodgeRate:0,blockRate:0,blockMult:.5};
const initialDamage=resolveAllyDamage('kaltsit_drone',100,[],far,at);
for(const [ship,relays] of [[at,[]],[null,[at]],[at,[at]]]){
 assert.equal(resolveAllyDamage('kaltsit_drone',100,[],at,ship,initialSupport,relays),initialDamage+10);
 const strength=allySupportStrength(initialSupport,at,ship,relays);
 assert.equal(resolveAllyAura(initialSupport,strength,stats).maxHp,50);
}
assert.equal(resolveAllyAura(initialSupport,allySupportStrength(initialSupport,far,at,[at]),stats),null);
assert.equal(shipAllySupport(['research_l1'],0).bonus,.1);
assert.ok(Math.abs(shipAllySupport(['research_l1'],30).bonus-.31)<1e-9);
assert.ok(Math.abs(shipAllySupport(['keel'],30).health-.28)<1e-9);
assert.equal(shipAllySupport(['cargo'],0).radius,39);
assert.equal(RELAY_SUPPORT_RADIUS,10);
for(const profile of [initialSupport,support,shipAllySupport(['cargo'],30)]){
 assert.equal(allySupportStrength(profile,{x:7,z:0},null,[at]),1);
 assert.ok(Math.abs(allySupportStrength(profile,{x:8.5,z:0},null,[at])-.5)<1e-9);
 assert.equal(allySupportStrength(profile,{x:10,z:0},null,[at]),0);
 assert.equal(allySupportStrength(profile,{x:11,z:0},null,[at]),0);
 assert.equal(allySupportStrength(profile,{x:11,z:0},at,[at]),1);
 // The further ship can provide stronger coverage than the nearer relay.
 assert.equal(allySupportStrength(profile,at,{x:20,z:0},[{x:8.5,z:0}]),1);
 assert.equal(allySupportStrength(profile,at,at,[at]),1);
}
assert.ok(shipAllySupport(['keel'],30).defense>.25);
assert.ok(shipAllySupport(['foundry'],30).bonus>.25);
assert.ok(shipAllySupport(['training_lab'],30).recovery>.25); // retired paid credit
assert.ok(shipAllySupport(['keel'],30).recovery>.25);
assert.ok(Math.abs(shipAllySupport(['keel','training_lab'],30).recovery-shipAllySupport(['training_lab'],30).recovery)<1e-9);
assert.ok(shipAllySupport(['support_link'],30).bonus>.25); // paid legacy credit preserved
for(const id of ['kaltsit_drone','zuzong','turret_washer','turret_dryer']){
 assert.equal(resolveAllyDamage(id,10,ids,far,at),resolveAllyDamage(id,10000,ids,far,at));
 assert.ok(resolveAllyDamage(id,10,ids,at,at)>resolveAllyDamage(id,10,ids,far,at));
 assert.equal(resolveAllyDamage(id,10,ids,at,null),resolveAllyDamage(id,10,ids,far,at));
}
assert.equal(resolveAllyDamage('turret_merged',10000,[],far,at),14);
assert.equal(resolveAllyDamage('turret_merged',100,[...ids,'research_l5'],far,at),65);
assert.equal(resolveAllyDamage('turret_merged',100,[...ids,'research_l5'],at,at,support),Math.round(65+100*support.bonus));
assert.equal(allySupportMultiplier(support,{x:support.radius,z:0},at),1);
assert.ok(allySupportMultiplier(support,{x:support.radius*.85,z:0},at)>1&&allySupportMultiplier(support,{x:support.radius*.85,z:0},at)<1+support.bonus);
assert.equal(resolveAllyDamage('kaltsit_drone',100,ids,at,null,support,[at]),resolveAllyDamage('kaltsit_drone',100,ids,at,at,support,[at]));
assert.ok(resolveAllyDamage('kaltsit_drone',100,ids,at,at)>resolveAllyDamage('kaltsit_drone',10,ids,at,at));

assert.equal(s.inventories.ship.length, 10);
assert.equal(s.inventories.ship[9].length, 10);
assert.notEqual(s.inventories.ship[8], s.inventories.ship[9]);
assert.deepEqual(tech.stats,{maxHp:1200, armor:8, shield:350, fuelMax:90, cargo:100});
assert.deepEqual(s.player, playerBefore);
const installedCount=s.ship.techTree.length;
assert.equal(writes,installedCount);
assert.deepEqual(events,s.ship.techTree);
assert.equal(applyShipDamage(s,400),42);
assert.equal(s.ship.hp,1158);
settleShipDay(s);
assert.equal(s.ship.shield,0);
assert.equal(tech.balance,12);
s.ship.fuel = 1;
reviveShip(s);
assert.equal(s.ship.fuel,90);
assert.equal(s.ship.hp,1200);

// 整批支付、材料不足、满包、制造后存档错误，以及多产出按件扣款。
for(const id of ['iron_grain','raw_rock','wood','device'])items.addItem('ship',id,100);
s.production.quota=2;
const before = JSON.stringify(s);
for(const n of [0,-1,1.1,NaN,Infinity,3]) assert.equal(craft.craft('yuandeng','player','player',n),false);
assert.equal(JSON.stringify(s),before);
assert.equal(craft.craft('cover','player','player'),false);
assert.equal(craft.inspect('yuandeng').max,1);
const full = fixture(structuredClone(s));
for(const row of full.s.inventories.player) row.fill({itemId:'wood',stackSize:1});
const packed = structuredClone(full.s);
assert.ok(full.craft.inspect('yuandeng').reasons.includes('背包空间不足'));
assert.equal(full.craft.craft('yuandeng','player','player'),false);
assert.deepEqual(full.s,packed);
const oldError=console.error;
try {
  console.error=()=>{};
  blocked = true;
  assert.equal(craft.craft('yuandeng','player','player'),false);
  assert.equal(JSON.stringify(s),before);
  const third = fixture(structuredClone(s));
  third.print.paid = 2;
  third.items.addItem('player','yuandeng',1);
  const printBefore=structuredClone(third.s);
  assert.equal(third.print.choose('yuandeng'),true);
  third.print.prices = [{itemId:'wood',unit:1}];
  third.print.quantity = 1;
  assert.equal(third.print.pay(),'full');
  assert.equal(third.print.paid,2);
  assert.deepEqual(third.s,printBefore);
  const denied = fixture();
  denied.s.ship.techTree.push('keel');
  fund(denied);
  const initial = structuredClone(denied.s);
  for (const id of ['cargo','research_l1','plating']) {
    assert.equal(denied.tech.install(id).ok,false);
    assert.deepEqual(denied.s,initial);
  }
  assert.equal(events.length,installedCount);
} finally { blocked = false; console.error=oldError; }
const output = recipes.recipes.find(r=>r.id==='yuandeng').output;
s.production.quota=4;
output.count=2;
assert.equal(craft.inspect('yuandeng').max,1);
assert.equal(craft.craft('yuandeng','player','player',2),false);
assert.equal(craft.craft('yuandeng','player','player'),true);
output.count=1;
assert.equal(items.countTotal('yuandeng'),2);
assert.equal(items.countTotal('cover'),1);
assert.equal(tech.balance,0);
assert.ok(craft.inspect('yuandeng').reasons.includes('制造配额不足'));
assert.equal(print.choose('cover'),false);
assert.equal(craft.craft('cover','player','player'),false);
assert.equal(craft.craft('yuandeng','player','player'),false);
assert.equal(craft.craft('tumu_laojie','player','player'),true);
assert.equal(tech.balance,0);

// 换日、存档重读、旧档升级、开新局均不重放改装或发放。
const day2=fixture(SaveSystem.load());
day2.s.meta.day++;
settleShipDay(day2.s);settleShipDay(day2.s);
assert.equal(day2.s.ship.shield,350);
assert.equal(day2.tech.balance, dailyRelayQuota(day2.s.production)+config.quotaPerDay);
assert.equal(day2.s.production.issued,151);
for(const id of ['iron_grain','device'])day2.items.addItem('ship',id,100);
assert.equal(day2.craft.craft('yuandeng','player','player'),true);
assert.equal(day2.items.countTotal('yuandeng'),3);
assert.equal(day2.tech.balance,149);
const back=fixture(SaveSystem.load());
settleShipDay(back.s);
assert.equal(back.tech.balance,149);
assert.equal(back.tech.install('cargo').ok,false);
assert.equal(back.s.inventories.ship.length,10);
assert.equal(back.s.ship.maxHp,1200);
assert.equal(back.s.ship.armor,8);
assert.equal(back.s.ship.fuelMax,90);
assert.equal(back.items.countTotal('yuandeng'),3);
for (let i=0;i<2;i++) {
  back.s.meta.day++;
  settleShipDay(back.s);
}
assert.equal(back.tech.balance,451);

// 有偿印刷只扣材料，转盘损坏赠礼不扣配额，零配额仍可印刷。
const order = back.print;
assert.equal(order.choose('cover'),false);
assert.equal(order.choose('yuandeng'),true);
order.quantity=7;order.prices=[{itemId:'wood',unit:1}];
assert.equal(order.pay(),'invalid');
assert.equal(order.breakWheel(),'leave');
order.quantity=1;
assert.equal(order.pay(),'ok');
assert.equal(back.tech.balance,451);
assert.equal(back.items.countTotal('cover'),1);
back.s.production.quota=0;
assert.equal(order.choose('yuandeng'),true);
order.quantity=1;order.prices=[{itemId:'berry',unit:1}];
assert.equal(order.breakWheel(),'broken');
assert.equal(order.breakWheel(),'broken');
assert.equal(back.tech.balance,0);
assert.equal(back.s.production.quota,0);
assert.equal(back.items.countTotal('yuandeng'),5);

const normal=fixture();
normal.items.addItem('player','tumu_laojie',1);
normal.items.addItem('player','wood',3);
for (let i=1;i<=3;i++) {
  assert.equal(normal.print.choose('tumu_laojie'),true);
  normal.print.quantity=1;
  normal.print.prices=[{itemId:'wood',unit:1}];
  assert.equal(normal.print.pay(),i===3?'reward':'ok');
}
assert.equal(SaveSystem.load().outOfRun.owned.ama10_hair,1);
assert.equal(normal.items.countTotal('tumu_laojie'),4);
assert.equal(normal.print.canPrint('ama10_hair'),false);

const legacy=createNewSession(9);
delete legacy.ship.techTree;delete legacy.production;
legacy.ship.hp=144;legacy.ship.shield=67;legacy.meta.day=23;
saved=JSON.stringify(legacy);
const restored=SaveSystem.load();
settleShipDay(restored);
assert.equal(restored.ship.hp,144);
assert.equal(restored.ship.shield,67);
assert.deepEqual(restored.ship.techTree,[]);
assert.deepEqual(restored.production,{quota:2,settledDay:23,issued:2,relays:[]});
// Two legacy balances merge exactly once, preserving zero, relay history and settlement day.
const migratedQuota=createNewSession(14);
migratedQuota.meta.day=6;
migratedQuota.production={weapon:7,utility:3,settledDay:6,issued:5,relays:['1,2'],relayRewards:{'1,2':{day:5,quota:3}}};
SaveSystem.sanitize(migratedQuota);
assert.deepEqual(migratedQuota.production,{quota:10,settledDay:6,issued:5,relays:['1,2'],relayRewards:{'1,2':{day:5,quota:3}}});
settleShipDay(migratedQuota);SaveSystem.sanitize(migratedQuota);
assert.equal(migratedQuota.production.quota,10);
migratedQuota.production.quota=0;
SaveSystem.sanitize(migratedQuota);settleShipDay(migratedQuota);
assert.equal(migratedQuota.production.quota,0);
migratedQuota.meta.day=7;settleShipDay(migratedQuota);settleShipDay(migratedQuota);
assert.equal(migratedQuota.production.quota,5);
// Costs formerly paid by either wallet now compete for the same remaining points.
const pooled=fixture();pooled.s.ship.techTree.push('research_l1','research_l2','research_l3');
fund(pooled);pooled.items.addItem('ship','sugar',10);pooled.s.production.quota=3;
assert.equal(pooled.craft.craft('yuandeng','player','player'),true);
assert.equal(pooled.s.production.quota,1);
assert.equal(pooled.craft.craft('ifrit_residual_flame','player','player'),true);
assert.equal(pooled.s.production.quota,0);
assert.equal(pooled.craft.craft('yuandeng','player','player'),false);
assert.equal(pooled.craft.craft('ifrit_residual_flame','player','player'),false);
assert.equal(fixture().s.inventories.ship.length,8);
assert.deepEqual(fixture().tech.installed,[]);

// 每个 ID 有独立实体几何。合并后只保留两次额外绘制。
const meshes = arr => buildShipRefits(arr);
const vertices = group => group.children.reduce((n,m)=>n+m.geometry.attributes.position.count,0);
let total=0;
for (const n of SHIP_TECH) {
  const g=meshes([n.id]);
  assert.ok(vertices(g)>0,n.id);
  total+=vertices(g);
  disposeObject(g);
}
const all=meshes(SHIP_TECH.map(n=>n.id));
assert.equal(vertices(all),total);
assert.equal(all.children.length,2);
disposeObject(all);
// Five grouped trees: preserve each original independent three-stage lane.
assert.deepEqual(SHIP_TECH_BRANCHES,['舰体结构','舰体防护','仓储扩容','航行补给','制造研发']);
assert.equal(SHIP_TECH.length,21);
const easy=new Set(['raw_rock','wood','iron_grain','ketone']);
const rare=new Set(['device','polyester']);
for(const n of SHIP_TECH){
 assert.ok(n.cost.some(c=>easy.has(c.itemId)&&c.count>=30),n.id);
 for(const c of n.cost){
  assert.ok(Number.isSafeInteger(c.count)&&c.count>0,n.id);
  if(rare.has(c.itemId))assert.ok(c.count>=12&&c.count<=40,n.id+' '+c.itemId);
  else assert.ok(easy.has(c.itemId)&&c.count>=20&&c.count<=400,n.id+' '+c.itemId);
 }
}

// A fresh save (even with sufficient materials) must meet the common tier gate.
// Existing installations are grandfathered; repair counts are never spent.
for(const node of SHIP_TECH){
 const f=fixture(),i=f.tech.inspect(node);
 fund(f);if(node.requires)f.s.ship.techTree.push(node.requires);
 const required=[0,5,10,15,30][i.tier-1];
 assert.equal(i.requiredRelays,required,node.id);
 if(required){
  for(let j=0;j<required-1;j++)connectRelay(f.s,'0,'+j,()=>true);
  const before=structuredClone(f.s);
  assert.equal(f.tech.install(node.id).ok,false,node.id);
  assert.deepEqual(f.s,before);
  connectRelay(f.s,'0,'+(required-1),()=>true);
 }
 const nodes=f.s.production.relays.slice(),quota=f.s.production.quota,gain=f.tech.inspect(node).quotaGain;
 assert.equal(f.tech.install(node.id).ok,true,node.id);
 assert.deepEqual(f.s.production.relays,nodes);
 assert.equal(f.s.production.quota,quota+gain);
 const old=fixture();old.s.ship.techTree.push(node.id);
 const state=old.tech.inspect(node);
 assert.equal(state.installed,true);
 assert.equal(state.locked,false);
}

for(const branch of SHIP_TECH_BRANCHES){
 const branchNodes=shipTechBranch(branch);
 assert.equal(branchNodes.length,branch==='制造研发'?5:4,branch);
 const b=fixture(),p0=structuredClone(b.s.player);
 for(let j=0;j<30;j++)connectRelay(b.s,'0,'+j,()=>true);
 for(const n of branchNodes){
  for(const c of n.cost)b.items.addItem('ship',c.itemId,c.count);
  assert.equal(b.tech.install(n.id).ok,true,branch+' '+n.id);
 }
 assert.equal(b.tech.branchLevel(branch),branch==='制造研发'?5:4);
 assert.equal(b.s.ship.techTree.length,branchNodes.length);
 assert.ok(b.s.ship.techTree.every(id=>branchNodes.some(n=>n.id===id)));
 assert.deepEqual(b.s.player,p0);
 for(const n of SHIP_TECH.filter(n=>n.branch!==branch&&n.requires===null))assert.equal(b.tech.inspect(n).locked,false);
}
const migration=createNewSession(91);
delete migration.ship.techTreeVersion;migration.ship.techTree=['support_link','field_workshop','advanced_sync','assembly'];
const pre={...migration.ship,techTree:undefined,techTreeVersion:undefined};const ledger=structuredClone(migration.production);
SaveSystem.sanitize(migration);SaveSystem.sanitize(migration);
assert.ok(['drone_workshop','support_array','support_network','training_lab','stimulant_lab','equipment_mid','support_mid'].every(id=>migration.ship.techTree.includes(id)));
assert.equal(new Set(migration.ship.techTree).size,migration.ship.techTree.length);
assert.deepEqual({...migration.ship,techTree:undefined,techTreeVersion:undefined},pre);
assert.deepEqual(migration.production,ledger);
assert.ok(['research_l1','research_l2','research_l3','research_l4','research_l5'].every(id=>migration.ship.techTree.includes(id)));
const research=fixture(), expected=[['sugar','tumu_laojie','floor_slab','gummy_honey_candy','frostnova_spicy_candy'],['kaltsit_drone','shu_jie_xx'],['hair_dryer','yuandeng','ifrit_residual_flame'],['washing_machine','yusheng_mengmengxiang','monster_cat'],[],[]];
const route=shipTechBranch('制造研发');
assert.equal(route.length,5);
for(let level=0;level<=5;level++){
 if(level){
   for(const c of route[level-1].cost)research.items.addItem('ship',c.itemId,500);
   for(let j=research.s.production.relays.length;j<[0,5,10,15,30][level-1];j++)connectRelay(research.s,'0,'+j,()=>true);
   assert.equal(research.tech.install(route[level-1].id).ok,true);
 }
 for(let grade=0;grade<=5;grade++)for(const recipe of expected[grade]){
   assert.equal(research.craft.inspect(recipe).researchLevel,grade,recipe);
   assert.equal(research.craft.inspect(recipe).locked,grade>level || (recipe==='monster_cat' && research.s.production.relays.length<15),recipe);
   assert.equal(research.craft.printPermit(recipe).locked,false,recipe);
   assert.equal(research.craft.printPermit(recipe).prohibited,grade>=4,recipe);
 }
}
assert.deepEqual(route[3].recipes,[]);assert.deepEqual(route[4].recipes,[]);
research.s.production.quota=0;
research.items.addItem('ship','wood',10);
for(const id of ['washing_machine','yusheng_mengmengxiang','monster_cat']){
 assert.equal(research.items.addItem('player',id,1),true);
 assert.equal(research.print.availableItems.some(i=>i.id===id),true);
 assert.ok(research.craft.printPermit(id).limit>0);
 assert.equal(research.print.choose(id),true);
 research.print.quantity=1;research.print.prices=[{itemId:'wood',unit:1}];
 const qty=research.items.accessibleCount(id);
 const wood=research.items.accessibleCount('wood');
 assert.equal(research.print.pay(),id==='monster_cat'?'reward':'ok');
 assert.equal(research.items.accessibleCount(id),qty+1);
 assert.equal(research.items.accessibleCount('wood'),wood-1);
 assert.equal(research.s.production.quota,0);
}
// L4/L5 are currently empty, but the same production gate uses the actual configured grade.
assert.equal(research.craft.printPermit('zuzong').prohibited,true);
assert.ok(research.craft.printPermit('hair_dryer').limit>0);
assert.equal(research.craft.printPermit('zuzong').limit,0);
assert.equal(research.craft.printPermit('cover').limit,0);
// New run, no research, no repaired relays, no quota: copied reward items
// are independent of the actual manufacturing progression.
const earlyPrint=fixture();
earlyPrint.s.production.quota=0;
earlyPrint.items.addItem('player','wood',12);
for(const id of ['washing_machine','yusheng_mengmengxiang','monster_cat']){
 assert.equal(earlyPrint.craft.inspect(id).locked,true);
 assert.equal(earlyPrint.print.canPrint(id),false); // no template
 assert.equal(earlyPrint.items.addItem('player',id,1),true);
 assert.equal(earlyPrint.print.choose(id),true);
 earlyPrint.print.quantity=1;earlyPrint.print.prices=[{itemId:'wood',unit:1}];
 assert.equal(earlyPrint.print.pay(),id==='monster_cat'?'reward':'ok');
 assert.equal(earlyPrint.items.accessibleCount(id),2);
 assert.equal(earlyPrint.craft.inspect(id).locked,true);
}
assert.equal(earlyPrint.s.ship.techTree.length,0);
assert.equal(earlyPrint.s.production.relays.length,0);
assert.equal(earlyPrint.s.production.quota,0);
assert.equal(earlyPrint.print.choose('monster_cat'),true);
earlyPrint.print.quantity=1;earlyPrint.print.prices=[{itemId:'berry',unit:1}];
assert.equal(earlyPrint.print.breakWheel(),'broken');
assert.equal(earlyPrint.items.accessibleCount('monster_cat'),3);
assert.equal(earlyPrint.s.production.quota,0);
console.log('PASS L0 defaults / five serial research nodes / L4 and L5 reserved / print parity / legacy migration');
console.log('PASS ship-tech: progression upgrades, localized support, fixed damage, relay gates, late scaling, save/rollback, crafting/printing, day transitions, legacy saves, 3D modules');
`;
const {outputFiles}=await build({stdin:{contents:source,resolveDir:process.cwd(),sourcefile:'ship-tech-test.ts'},bundle:true,platform:'node',format:'esm',write:false});
try {
  await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
} catch (e) {
  console.error(String(e.stack).replace(/data:text\/javascript;base64,[a-zA-Z0-9+/=]+/g,'ship-tech'));
  process.exitCode=1;
}
