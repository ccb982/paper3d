import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {decodeMultiFrame,buildBaseHslData} from './src/vendor/player/core/ftx';
const packed=readFileSync('public/fx/土豆.ftx3.gz');assert.ok(packed.length<=50000);
const raw=gunzipSync(packed),decoded=decodeMultiFrame(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength));
const image=buildBaseHslData(decoded.frames[0],decoded.palette);
assert.ok(image&&image.width>250&&image.height>300&&image.data[3]===0);
assert.ok(image.data.filter((v,k)=>k%4===3&&v===1).length>50000);

import {createNewSession} from './src/core/Session';
import {ItemManager} from './src/systems/inventory/ItemManager';
import {CraftingManager,canPrintManufactureItem,canManufactureItem} from './src/systems/inventory/CraftingManager';
import {potatoReady,potatoAvailable,harvestPotato} from './src/systems/inventory/GardenHarvest';
import {PotatoFieldPool,POTATO} from './src/services/fx/PotatoFieldPool';
import {makeDeployArc} from './src/services/fx/DeployItemArc';
import {SwarmSystem} from './src/systems/swarm/SwarmSystem';
import {builtinStudioCatalog} from './src/fx/channels/studio/catalog';
import {FIREABLE_AMMO} from './src/modes/world/WorldConfig';
const s=createNewSession(123),i=new ItemManager(s),c=new CraftingManager(s,i);
assert.ok(potatoReady(s));assert.ok(!harvestPotato(s,i,()=>false));assert.equal(i.countItem('player','potato'),0);
assert.ok(harvestPotato(s,i,()=>true));assert.ok(!potatoReady(s));assert.ok(!harvestPotato(s,i,()=>true));
assert.equal(i.countItem('player','potato'),1);s.meta.day++;assert.ok(harvestPotato(s,i,()=>true));assert.equal(i.countItem('player','potato'),2);
s.meta.day=7;assert.equal(potatoAvailable(s),5);
assert.ok(!harvestPotato(s,i,()=>false));assert.equal(potatoAvailable(s),5);assert.equal(i.countItem('player','potato'),2);
const restored=JSON.parse(JSON.stringify(s));const im2=new ItemManager(restored);
assert.equal(potatoAvailable(restored),5);assert.ok(harvestPotato(restored,im2,()=>true));assert.equal(im2.countItem('player','potato'),7);assert.equal(potatoAvailable(restored),0);
assert.ok(!harvestPotato(restored,im2,()=>true));
restored.meta.day=40;assert.equal(potatoAvailable(restored),33);assert.ok(harvestPotato(restored,im2,()=>true));assert.equal(im2.countItem('player','potato'),40);
const fresh=createNewSession(234);fresh.meta.day=5;assert.equal(potatoAvailable(fresh),5);

assert.ok(!c.getAvailableRecipes('ship').some(r=>r.output.itemId==='potato'));assert.ok(!canPrintManufactureItem('potato'));assert.ok(!canManufactureItem('potato'));assert.ok(FIREABLE_AMMO.has('potato')&&i.isQuickSlotItem('potato'));
const p=new PotatoFieldPool(),from={x:0,y:1,z:0},to={x:10,y:0,z:0};
assert.ok(!p.cast(from,{x:50,y:0,z:0},100));assert.ok(p.cast(from,to,100));
const flight=makeDeployArc(from,{...to,y:.35}).duration;p.advance(flight);p.advance(119.99);
assert.equal(p.matureCount,0);assert.equal(p.damageAt(10,0,0),0);assert.equal(p.speedScale(10,0,0),1);
p.advance(.02);assert.equal(p.matureCount,1);assert.equal(p.damageAt(10,0,0),50);assert.equal(p.speedScale(10,0,0),.55);
assert.equal(p.damageAt(17,0,0),0);assert.equal(p.damageAt(10,7,0),0);
const actor=camp=>({camp,entity:{kind:camp},position:to,hp:100,defense:0,damageReduction:0,lifeState:'active',onTakeDamage(n){this.hp-=n}});
const e=actor('enemy'),a=actor('ally'),player=actor('player'),swarm=new SwarmSystem();
assert.ok(swarm.spawn({mobIndex:0,x:10,y:0,z:0,scale:1,attackPower:1,defense:20,hp:100,maxHp:100,meleeDamage:1,meleeRange:1,tier:2,speed:2,aggro:10,wanderSpeed:1,role:'ground',attackType:'melee'},true)>=0);
p.tickDamage(.5,[e,a,player],swarm);assert.equal(e.hp,50);assert.equal(a.hp,100);assert.equal(player.hp,100);assert.equal(swarm.pool.hp[0],50);
p.clear();assert.equal(p.count,0);assert.equal(p.damageAt(10,0,0),0);
assert.ok(builtinStudioCatalog().get('potato-vortex'));console.log('PASS garden claim, day persistence, no crafting or printing, arc and 120s timing, damage + slow, both enemy LODs, studio catalog');
`;
const r=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(r.outputFiles[0].text).toString('base64'));}catch(e){console.error(e.name+': '+e.message);process.exitCode=1;}
