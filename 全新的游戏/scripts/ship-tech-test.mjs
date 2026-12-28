// node scripts/ship-tech-test.mjs — 无窗口、无磁盘存档。
import { build } from 'esbuild';
import { Buffer } from 'node:buffer';

const source = String.raw`
import assert from 'node:assert/strict';
import { createNewSession } from './src/core/Session';
import { SaveSystem } from './src/core/SaveSystem';
import { eventBus } from './src/core/EventBus';
import { ShipTech, SHIP_TECH, settleShipDay } from './src/systems/ship/ShipTech';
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
const events = [];
eventBus.on('tech_unlock', ({nodeId}) => {
  assert.ok(JSON.parse(saved).ship.techTree.includes(nodeId));
  events.push(nodeId);
});
const fresh = fixture(), {s,items,tech,craft,print} = fresh;
const playerBefore = structuredClone(s.player);
assert.equal(tech.level, 1);
assert.equal(tech.install('unknown').ok, false);
assert.equal(tech.install('assembly').ok, false);
assert.equal(fixture(s, false).tech.install('keel').ok, false);
assert.equal(writes, 0);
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
assert.ok(craft.getAvailableRecipes('ship').some(r => r.id === 'cover'));
assert.equal(craft.inspect('cover').locked, true);
assert.equal(craft.craft('cover','player','player'), false);
assert.equal(craft.canCraft('yuandeng','player'), false);
assert.equal(tech.install('foundry').ok, true);
assert.equal(items.countTotal('cover'), 1);
assert.equal(tech.balance, 2);
assert.equal(tech.install('assembly').ok, true);
assert.equal(items.countTotal('yuandeng'), 0);
assert.equal(tech.level, 4);
assert.equal(tech.install('shield').ok, false); // 等级高也不能跳过装甲
assert.equal(tech.install('tanks').ok, false);
assert.equal(tech.install('plating').ok, true);
assert.equal(tech.install('shield').ok, true);
assert.equal(tech.install('cargo').ok, true);
assert.equal(tech.install('tanks').ok, true);
assert.equal(s.inventories.ship.length, 10);
assert.equal(s.inventories.ship[9].length, 10);
assert.notEqual(s.inventories.ship[8], s.inventories.ship[9]);
assert.deepEqual(tech.stats,{maxHp:1200, armor:8, shield:350, fuelMax:90, cargo:100});
assert.deepEqual(s.player, playerBefore);
assert.equal(writes, SHIP_TECH.length);
assert.deepEqual(events, SHIP_TECH.map(n=>n.id));
assert.equal(applyShipDamage(s,400),42);
assert.equal(s.ship.hp,1158);
settleShipDay(s);
assert.equal(s.ship.shield,0);
assert.equal(tech.balance,2);
s.ship.fuel = 1;
reviveShip(s);
assert.equal(s.ship.fuel,90);
assert.equal(s.ship.hp,1200);

// 整批支付、材料不足、满包、制造后存档错误，以及多产出按件扣款。
const before = JSON.stringify(s);
for(const n of [0,-1,1.1,NaN,Infinity,3]) assert.equal(craft.craft('cover','player','player',n),false);
assert.equal(JSON.stringify(s),before);
assert.equal(craft.inspect('cover').max,2);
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
  assert.equal(craft.craft('cover','player','player'),false);
  assert.equal(JSON.stringify(s),before);
  const third = fixture(structuredClone(s));
  third.print.paid = 2;
  assert.equal(third.print.choose('cover'),true);
  third.print.prices = [{itemId:'wood',unit:1}];
  third.print.quantity = 1;
  assert.equal(third.print.pay(),'full');
  assert.equal(third.print.paid,2);
  assert.deepEqual(third.s,s);
  const denied = fixture();
  denied.s.ship.techTree.push('keel');
  fund(denied);
  const initial = structuredClone(denied.s);
  for (const id of ['cargo','foundry','plating']) {
    assert.equal(denied.tech.install(id).ok,false);
    assert.deepEqual(denied.s,initial);
  }
  assert.equal(events.length,SHIP_TECH.length);
} finally { blocked = false; console.error=oldError; }
const output = recipes.recipes.find(r=>r.id==='cover').output;
output.count=2;
assert.equal(craft.inspect('cover').max,1);
assert.equal(craft.craft('cover','player','player',2),false);
assert.equal(craft.craft('cover','player','player'),true);
output.count=1;
assert.equal(items.countTotal('cover'),3);
assert.equal(tech.balance,0);
assert.ok(craft.inspect('cover').reasons.includes('功能配额不足'));
assert.equal(print.choose('cover'),false);
assert.equal(craft.craft('yuandeng','player','player'),false);
assert.equal(craft.craft('tumu_laojie','player','player'),true);
assert.equal(tech.balance,0);

// 换日、存档重读、旧档升级、开新局均不重放改装或发放。
const day2=fixture(SaveSystem.load());
day2.s.meta.day++;
settleShipDay(day2.s);settleShipDay(day2.s);
assert.equal(day2.s.ship.shield,350);
assert.equal(day2.tech.balance,config.utilityPerDay);
assert.equal(day2.craft.craft('yuandeng','player','player'),true);
assert.equal(day2.items.countTotal('yuandeng'),1);
assert.equal(day2.tech.balance,0);
const back=fixture(SaveSystem.load());
settleShipDay(back.s);
assert.equal(back.tech.balance,0);
assert.equal(back.tech.install('cargo').ok,false);
assert.equal(back.s.inventories.ship.length,10);
assert.equal(back.s.ship.maxHp,1200);
assert.equal(back.s.ship.armor,8);
assert.equal(back.s.ship.fuelMax,90);
assert.equal(back.items.countTotal('yuandeng'),1);
for (let i=0;i<2;i++) {
  back.s.meta.day++;
  settleShipDay(back.s);
}
assert.equal(back.tech.balance,4);

// 有偿印刷与转盘损坏只在产出成功后扣相同配额。
const order = back.print;
assert.equal(order.choose('cover'),true);
order.quantity=5;order.prices=[{itemId:'wood',unit:1}];
assert.equal(order.pay(),'invalid');
assert.equal(order.breakWheel(),'leave');
order.quantity=2;
assert.equal(order.pay(),'ok');
assert.equal(back.tech.balance,2);
assert.equal(back.items.countTotal('cover'),5);
assert.equal(order.choose('yuandeng'),true);
order.quantity=1;order.prices=[{itemId:'berry',unit:1}];
assert.equal(order.breakWheel(),'broken');
assert.equal(order.breakWheel(),'broken');
assert.equal(back.tech.balance,0);
assert.equal(back.items.countTotal('yuandeng'),2);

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
assert.deepEqual(restored.production,{utility:0,settledDay:23,weapon:2,issued:2,relays:[]});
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
const all=meshes(s.ship.techTree);
assert.equal(vertices(all),total);
assert.equal(all.children.length,2);
disposeObject(all);
console.log('PASS ship-tech: 7 upgrades, save/rollback, crafting/printing, day transitions, legacy saves, 3D modules');
`;
const {outputFiles}=await build({stdin:{contents:source,resolveDir:process.cwd(),sourcefile:'ship-tech-test.ts'},bundle:true,platform:'node',format:'esm',write:false});
try {
  await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
} catch (e) {
  console.error(String(e.stack).replace(/data:text\/javascript;base64,[a-zA-Z0-9+/=]+/g,'ship-tech'));
  process.exitCode=1;
}
