import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createNewSession} from './src/core/Session';
import {SaveSystem} from './src/core/SaveSystem';
import {ItemManager} from './src/systems/inventory/ItemManager';
import {PrintingOrder} from './src/minigames/printing/PrintingOrder';
import {ZC_RELICS,ZcSummonOrder} from './src/minigames/zc/ZcSummonOrder';
import gachaPool from './src/config/gachaPool.json';
import chestConfig from './src/config/worldChests.json';
assert.equal(chestConfig.kaltsitChance,.10);
import {ChestField,locateChest,chestRewards,openChest,CHEST_KEY} from './src/systems/world/WorldChests';
import {ChestEncounter} from './src/modes/world/ChestEncounter';
import {locateRelay} from './src/systems/world/RelayField';
import {RasterMap} from './src/services/map/RasterMap';
import {settleShipDay} from './src/systems/ship/ShipTech';
let record=null;
globalThis.localStorage={getItem:()=>record,setItem:(k,v)=>{record=v;}};
const seed=777, ground={getChunkData:()=>({presetKey:'ruins',landform:true,chestSites:new Uint8Array(225).fill(1)}),tileDefAt:()=>({genRole:'ground'}),surfaceHeightAt:()=>0,isWalkable:()=>true};
let a,b,otherSecure,secureCount=0;
for(let i=-10;i<10;i++)for(let j=-10;j<10;j++){
 const c=locateChest(ground,seed,i,j), r=locateRelay(ground,seed,i,j);
 assert.deepEqual(c,locateChest(ground,seed,i,j));assert.ok(Math.hypot(c.x-r.x,c.z-r.z)>=6);
 if(c.kind==='ordinary')a=c;else {secureCount++;otherSecure=b;b=c;}
}
assert.ok(a&&b&&otherSecure);
assert.ok(secureCount>20&&secureCount<65,'unexpected secure chest distribution: '+secureCount);
console.log('Chest generation sample',{secure:secureCount,total:400});
assert.equal(locateChest({...ground,getChunkData:()=>null},seed,0,0),null);
assert.equal(locateChest({...ground,getChunkData:()=>({presetKey:'dunes',landform:true})},seed,0,0),null);
assert.equal(locateChest({...ground,tileDefAt:()=>({genRole:'liquid'})},seed,0,0),null);
const s=createNewSession(seed),items=new ItemManager(s),save=x=>SaveSystem.save(x);
const totals=()=>Object.fromEntries(chestRewards(seed,b).map(r=>[r.itemId,r.kind==='relic'?(s.outOfRun.owned[r.itemId]??0):items.countTotal(r.itemId)]));
const mainA=chestRewards(seed,a).filter(r=>r.kind!=='material'),mainB=chestRewards(seed,b).filter(r=>r.kind!=='material');
assert.equal(mainA.length,1);assert.equal(mainA[0].kind,'item');assert.ok(gachaPool.items.some(e=>e.id===mainA[0].itemId));
assert.equal(mainB.length,1);assert.equal(mainB[0].kind,'relic');assert.ok(gachaPool.outOfRunItems.some(e=>e.id===mainB[0].itemId));
assert.ok(chestRewards(seed,a).some(r=>r.kind==='material')&&chestRewards(seed,b).some(r=>r.kind==='material'));
assert.ok(!chestRewards(seed,b).some(r=>r.itemId===CHEST_KEY||r.itemId==='priestess'));
const before=totals();
assert.equal(openChest(s,items,b,{...b,x:b.x+9},save),'out_of_range');
assert.equal(openChest(s,items,b,b,save),'locked');
assert.deepEqual(totals(),before);
assert.equal(record,null);assert.equal(b.opened,false);
s.outOfRun.owned[CHEST_KEY]=1;
assert.equal(openChest(s,items,b,b,()=>false),'save_failed');assert.deepEqual(totals(),before);
assert.equal(s.story.events[b.id],undefined);assert.equal(b.opened,false);assert.equal(s.outOfRun.owned[CHEST_KEY],1);
assert.equal(openChest(s,items,b,b,save),'opened');assert.equal(b.opened,true);
for(const r of chestRewards(seed,b))assert.equal(totals()[r.itemId],before[r.itemId]+r.count);
assert.equal(SaveSystem.load().outOfRun.owned[mainB[0].itemId],1);
assert.equal(s.outOfRun.owned[CHEST_KEY],undefined);assert.equal(SaveSystem.load().outOfRun.owned[CHEST_KEY],undefined);assert.equal(openChest(s,items,b,b,save),'already_open');
assert.equal(openChest(s,items,otherSecure,otherSecure,save),'locked');
const loaded=SaveSystem.load();loaded.meta.day+=8;settleShipDay(loaded);
const field=new ChestField(loaded,ground);field.scan(1,b);
const c=field.nodes.find(c=>c.id===b.id);assert.ok(c.opened);
field.scan(1,{x:b.x+500,y:0,z:b.z});assert.ok(!field.nodes.some(c=>c.id===b.id));
field.scan(1,b);assert.ok(field.nodes.find(c=>c.id===b.id).opened);
assert.equal(openChest(loaded,new ItemManager(loaded),{...b,opened:false},b,save),'already_open');
loaded.outOfRun.owned[CHEST_KEY]=2;
assert.equal(openChest(loaded,new ItemManager(loaded),a,a,save),'opened');assert.equal(loaded.outOfRun.owned[CHEST_KEY],2);
assert.equal(openChest(loaded,new ItemManager(loaded),otherSecure,otherSecure,save),'opened');assert.equal(loaded.outOfRun.owned[CHEST_KEY],1);assert.equal(SaveSystem.load().outOfRun.owned[CHEST_KEY],1);
// Chest items must go to the player, materials use ship-first routing.
const routing=createNewSession(seed), ri=new ItemManager(routing);
const ordinaryRewards=chestRewards(seed,a);
const changes=ordinaryRewards.map(r=>({r,player:ri.countItem('player',r.itemId),ship:ri.countItem('ship',r.itemId)}));
assert.equal(openChest(routing,ri,{...a,opened:false},a,save),'opened');
const savedRouting=new ItemManager(SaveSystem.load());
for(const {r,player,ship} of changes){
 assert.equal(ri.countItem('player',r.itemId),player+(r.kind==='item'?r.count:0));
 assert.equal(ri.countItem('ship',r.itemId),ship+(r.kind==='material'?r.count:0));
 assert.equal(savedRouting.countItem('player',r.itemId),ri.countItem('player',r.itemId));
 assert.equal(savedRouting.countItem('ship',r.itemId),ri.countItem('ship',r.itemId));
}
const playerFull=createNewSession(seed), pi=new ItemManager(playerFull);
for(const row of playerFull.inventories.player)row.fill({itemId:'wood',stackSize:1});
const shipBefore=JSON.stringify(playerFull.inventories.ship);
assert.equal(openChest(playerFull,pi,{...a,opened:false},a,save),'full');
assert.equal(playerFull.story.events[a.id],undefined);
assert.equal(JSON.stringify(playerFull.inventories.ship),shipBefore);
const shipFull=createNewSession(seed), si=new ItemManager(shipFull);
for(const row of shipFull.inventories.ship)row.fill({itemId:'unrelated_test_item',stackSize:1});
const fallback=ordinaryRewards.map(r=>({r,player:si.countItem('player',r.itemId)}));
assert.equal(openChest(shipFull,si,{...a,opened:false},a,save),'opened');
for(const {r,player} of fallback)assert.equal(si.countItem('player',r.itemId),player+r.count);
const full=createNewSession(seed);for(const layer of ['ship','player'])for(const row of full.inventories[layer])row.fill({itemId:'wood',stackSize:1});
assert.equal(openChest(full,new ItemManager(full),{...a,opened:false},a,save),'full');assert.equal(full.story.events[a.id],undefined);
full.outOfRun.owned[CHEST_KEY]=1;assert.equal(openChest(full,new ItemManager(full),{...b,opened:false},b,save),'full');assert.equal(full.outOfRun.owned[CHEST_KEY],1);assert.equal(full.story.events[b.id],undefined);assert.equal(full.outOfRun.owned[mainB[0].itemId],undefined);
// Actual encounter object, actual rendering groups, interaction prompt, authorization, dialogue and lid.
const game=createNewSession(seed),player={position:b,dead:false,controlLocked:false},scene=new THREE.Scene(),msgs=[],grants=[];
const encounter=new ChestEncounter(scene,game,ground,new ItemManager(game),{physics:null},player,m=>msgs.push(m),g=>grants.push(g));
encounter.scan(1,true);assert.match(encounter.prompt,/凯尔希遗留物资箱/);assert.equal(encounter.interact(),true);
assert.match(msgs.at(-1),/权限不足.*维维美：老女人/);assert.equal(game.story.events[b.id],undefined);
game.outOfRun.owned[CHEST_KEY]=1;assert.equal(encounter.interact(),true);
assert.match(msgs.at(-1),/已消耗 AMA-10的毛 ×1.*凯尔希曾在大地上行走多年/);assert.equal(game.outOfRun.owned[CHEST_KEY],undefined);assert.ok(grants.some(g=>g.kind==='relic'&&g.id===mainB[0].itemId));encounter.scan(1,true);
const group=scene.children.find(g=>g.name==='world-chest:'+b.id);assert.ok(group.children[1].rotation.x<-1.5);
assert.equal(group.children[3].visible,false);assert.match(encounter.prompt,/已领取/);
encounter.leave();assert.equal(scene.children.length,0);encounter.scan(1,true);assert.match(encounter.prompt,/已领取/);
encounter.dispose();assert.equal(scene.children.length,0);
// Repeatable consecutive trading: one gift every three successful paid orders, not per item.
const trade=createNewSession(seed), inventory=new ItemManager(trade), granted=[];
assert.ok(!ZC_RELICS.some(r=>r.id===CHEST_KEY));assert.ok(!gachaPool.outOfRunItems.some(r=>r.id===CHEST_KEY));
trade.story.flags.zc_summon_pending=1;assert.equal(new ZcSummonOrder(trade,inventory,()=>true).claim(CHEST_KEY),false);delete trade.story.flags.zc_summon_pending;
inventory.addItem('player','washing_machine',1);inventory.addItem('ship','wood',1000);
trade.production.quota=0;
const print=new PrintingOrder(trade,inventory,g=>granted.push(g));
assert.equal(print.canPrint('washing_machine'),true); // 已持有L3样品，无需配额、科技或节点
for(let i=1;i<=6;i++){
 assert.ok(print.choose('washing_machine'));print.quantity=1;print.prices=[{itemId:'wood',unit:1}];
 if(i===3){
   const oldWrite=globalThis.localStorage.setItem, oldError=console.error;
   console.error=(msg)=>{if(!String(msg).includes('保存失败'))oldError(msg);};
   globalThis.localStorage.setItem=()=>{throw Error('test storage failure')};
   assert.equal(print.pay(),'full');assert.equal(print.paid,2);assert.equal(trade.outOfRun.owned[CHEST_KEY],undefined);
   globalThis.localStorage.setItem=oldWrite;console.error=oldError;
 }
 assert.equal(print.pay(),i%3===0?'reward':'ok');
 assert.equal(print.paid,i);assert.equal(print.rewardProgress,i%3);assert.equal(print.rewardsEarned,Math.floor(i/3));
 assert.equal(trade.outOfRun.owned[CHEST_KEY]??0,Math.floor(i/3));
 assert.equal(SaveSystem.load().outOfRun.owned[CHEST_KEY]??0,Math.floor(i/3));
}
assert.equal(granted.filter(g=>g.id===CHEST_KEY).length,2);
assert.equal(trade.production.quota,0);
assert.equal(openChest(trade,inventory,b,b,save),'opened');assert.equal(trade.outOfRun.owned[CHEST_KEY],1);
assert.equal(openChest(trade,inventory,otherSecure,otherSecure,save),'opened');assert.equal(trade.outOfRun.owned[CHEST_KEY],undefined);
// Verify real procedural raster coordinates, no distant generation.
const raster=new RasterMap(seed);for(let x=-8;x<9;x++)for(let z=-8;z<9;z++)raster.ensureData(x,z);
let count=0;for(let x=-4;x<4;x++)for(let z=-4;z<4;z++){const n=locateChest(raster,seed,x,z);if(n){count++;assert.ok(['ground','platform'].includes(raster.tileDefAt(n.x,n.z).genRole));assert.ok(raster.isWalkable(n.x,n.z));}}
assert.ok(count>0);
console.log('World chests: deterministic world regions, both types, interaction, exactly one key consumption, repeatable paid printing, atomic full/save failure, next day/re-entry, real terrain, lid and dialogue passed.');
`;
const {outputFiles}=await build({stdin:{contents:code,resolveDir:process.cwd(),sourcefile:'world-chest-test.ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));}catch(err){console.error(err.name+': '+err.message);process.exitCode=1;}
