import assert from 'node:assert/strict';
import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createNewSession} from './src/core/Session';
import {connectRelay} from './src/core/Production';
import {ShipTech,SHIP_TECH} from './src/systems/ship/ShipTech';
import {ItemManager} from './src/systems/inventory/ItemManager';
import {CraftingManager} from './src/systems/inventory/CraftingManager';
import {effectSystem} from './src/services/combat/EffectSystem';
import {queryFinalStats} from './src/services/combat/FinalStats';
import {decodeMultiFrame,buildBaseHslData,buildResidualData} from './src/vendor/player/core/ftx';
import {compositeHslResidualToRgba} from './src/fx/tex/ftxComposite';
const id='monster_cat',s=createNewSession(123);
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};
const items=new ItemManager(s,{baseAvailable:true}),tech=new ShipTech(s,items),craft=new CraftingManager(s,items,()=>true);
assert.equal(items.getArchetype(id).name,'魔爪小猫');
s.ship.techTree.push('research_l1','research_l2');
for(const mat of ['sugar','berry','herb','iron_grain','ketone','device','polyester'])items.addItem('ship',mat,100);
items.addItem('ship','raw_rock',200);
for(let i=0;i<29;i++)connectRelay(s,'0,'+i,()=>true);
assert.equal(tech.inspect(SHIP_TECH.find(n=>n.id==='research_l3')).relayLocked,true);
assert.ok(craft.inspect(id).locked);
s.ship.techTree.push('research_l3'); // old save or reward must not bypass standalone threshold
assert.ok(craft.inspect(id).locked);assert.ok(craft.printPermit(id).limit>0);assert.equal(craft.print([],id,1),false); // 尚无原件
s.ship.techTree.pop();
connectRelay(s,'0,29',()=>true);
assert.equal(tech.install('research_l3').ok,true);
s.production.weapon=4;
assert.equal(craft.inspect(id).locked,false);assert.ok(craft.printPermit(id).limit>0);
assert.equal(craft.craft(id,'ship','player',4),true);assert.equal(s.production.weapon,0);
const slot=items.getItems('player').find(i=>i.itemId===id);
const drink=()=>items.useItem('player',slot.row,slot.col);
assert.equal(drink().success,false);assert.equal(items.countItem('player',id),4);
const player={maxHp:1000,hp:100,attackPower:100,defense:2,attackSpeed:0,hpRegen:0,damageReduction:0,critRate:0,critMult:1.5,dodgeRate:0,blockRate:0,blockMult:.5,healBuffer:0,healProc:null,statBase:null,effects:null,dead:false};
items.setEffectUser(player);
assert.equal(drink().success,true);
const fx=()=>player.effects.find(e=>e.id===id);
assert.deepEqual([fx().remaining,fx().stacks,queryFinalStats(player).attackPower,player.attackSpeed,player.hpRegen],[60,1,125,30,4]);
effectSystem.tickEntity(player,10);assert.equal(player.hp,140);
assert.equal(drink().success,true);
assert.deepEqual([fx().remaining,fx().stacks,player.attackPower,player.attackSpeed,player.hpRegen],[80,2,125,45,6]);
assert.equal(drink().success,true);
assert.deepEqual([fx().remaining,fx().stacks,player.attackPower,player.attackSpeed,player.hpRegen],[110,3,125,52.5,7]);
assert.equal(items.countItem('player',id),1);
effectSystem.tickEntity(player,109);assert.equal(player.hp,903);assert.equal(fx().remaining,1);
effectSystem.tickEntity(player,5);assert.equal(player.hp,910);assert.equal(player.effects,null);
assert.deepEqual([player.attackPower,player.attackSpeed,player.hpRegen],[100,0,0]);
player.dead=true;assert.equal(drink().success,false);assert.equal(items.countItem('player',id),1);
player.dead=false;assert.equal(drink().success,true);assert.deepEqual([fx().stacks,fx().remaining],[1,60]);
effectSystem.tickEntity(player,60);assert.equal(player.hp,1000);assert.equal(player.effects,null);assert.equal(items.countItem('player',id),0);
const asset=readFileSync('public/fx/魔爪小猫.ftx3.gz');assert.ok(asset.length<100000);
const bytes=gunzipSync(asset);const decoded=decodeMultiFrame(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
assert.equal(decoded.frames.length,1);
const frame=decoded.frames[0],base=buildBaseHslData(frame,decoded.palette),res=buildResidualData(frame);
const pixels=compositeHslResidualToRgba(base.data,res.data,base.width,base.height);
let transparent=0,opaque=0,green=0,cream=0;
for(let i=0;i<pixels.length;i+=4){
 if(pixels[i+3]===0)transparent++;else{opaque++;if(pixels[i+1]>pixels[i]*1.1&&pixels[i+1]>pixels[i+2]*1.2)green++;if(pixels[i]>220&&pixels[i+1]>205&&pixels[i+2]>175)cream++;}
}
assert.ok(transparent>8000&&opaque>25000&&green>500&&cream>1000);
console.log('PASS monster_cat thresholds, crafting, 60+30 duration, diminishing flat buffs, fixed attack, healing/expiry/death, FTX', {bytes:asset.length,width:base.width,height:base.height,transparent,opaque,green,cream});
`;
const {outputFiles}=await build({stdin:{contents:source,resolveDir:process.cwd(),sourcefile:'monster-cat-test.ts'},bundle:true,platform:'node',format:'esm',write:false});
await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64')).catch(e=>{console.error(String(e.stack).replace(/data:text\/javascript;base64,[a-zA-Z0-9+/=]+/g,'monster-cat-test'));process.exitCode=1;});
