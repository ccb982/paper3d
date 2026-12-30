// node scripts/plant-disaster-test.mjs
import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {PlantEnvironment} from './src/services/map/decor/PlantEnvironment';
import {PlantDamage,plantCell,PLANT_SPREAD_DELAY} from './src/services/map/decor/PlantDamage';
import {SceneFirePool} from './src/services/fx/SceneFirePool';
import {RasterMap,chunkKeyOf} from './src/services/map/RasterMap';
import {saveWorldState,loadWorldState} from './src/core/WorldStateCache';
import {mapDecorByKey,plantHeight} from './src/services/map/decor/MapEntityDecorBase';
import {updateImpactLights,meteorUniforms,bolideLight,plantShock} from './src/services/render/MeteorLighting';

const map=new RasterMap(745),scene=new THREE.Scene(),reg=new Map();
map.beginDay(1);
const veg=new PlantEnvironment(scene,map,reg),fires=new SceneFirePool();
const walls={count:0,heatRevision:0,contains:(x,y,z)=>x===135};
const step=(t)=>veg.update(t,fires,walls,null,null);
const add=(key,x,z=0,y=0,index=0)=>{
  const cx=Math.floor(x/60),cz=Math.floor(z/60),id=chunkKeyOf(cx,cz);
  const p={key,x,y,z,cx,cz,index,h:key==='young_tree'?5:1,r:.6};
  if(!reg.has(id))reg.set(id,[]);
  reg.get(id).push(p);veg.attach(p);return p;
};
assert.notEqual(plantCell(-.1,-.5),plantCell(.1,-.5));
assert.equal(plantCell(-.1,-.5),plantCell(-2,-2));
assert.ok(plantHeight(mapDecorByKey('young_tree'),{x:3,z:4,scale:1})>3.8);
const tree=add('young_tree',-3,-1),herb=add('herb_grass',6),flower=add('flower_bloom',-13),berry=add('berry_bush',15);
const rock=add('depleted_crystal',0),safe=add('young_tree',23),cliff=add('young_tree',1,2,55);
const hit={x:0,y:0,z:0,radius:10};
step(.02);
veg.blast(hit,true);
assert.equal(tree.burn,1);
assert.equal(herb.burn,1);
assert.equal(rock.burn,undefined);
assert.equal(map.plantDamage.damage(safe),0);
assert.equal(cliff.burn,0);
assert.ok(flower.burn>0&&flower.burn<1&&berry.burn>0);
assert.equal(veg.nearest(6,0,1),null);
let rewards=0;
veg.harvestable(0,0,18,()=>rewards++);
assert.equal(rewards,1); // the vertically separated plant remains unaffected
step(5.3);
assert.equal(flower.burn,1);
assert.ok(berry.burn>0&&berry.burn<1);
const before=berry.burn;
const missed=new RasterMap(745),otherReg=new Map();
missed.beginDay(1);
const remote=new PlantEnvironment(scene,missed,otherReg);
remote.blast({...hit,x:123},true,12);
const late={...berry,x:138,cx:2};
remote.attach(late);
assert.equal(late.burn,1);
const lateTree={...tree,x:110,cx:1};
remote.attach(lateTree);
assert.ok(lateTree.burn>.8&&lateTree.burn<1);
remote.dispose();
reg.clear();
const resnap=add('berry_bush',15,0,-.12,93);
assert.equal(resnap.burn,before);
assert.equal(add('young_tree',-3,-1,-3,8).burn,1);
assert.equal(add('herb_grass',-8,0,0,88).burn,1); // never previously loaded
const disk=new Map();
globalThis.localStorage={getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,v),removeItem:k=>disk.delete(k)};
const world=map.exportPersistState();
assert.ok(!('plantDamage' in world));
saveWorldState({seed:745,...world,placedObjects:[],enemyWalls:[],markers:[]});
assert.ok(![...disk.values()].some(s=>s.includes('plantDamage')));
const data=loadWorldState(745),loaded=new RasterMap(745);
assert.ok(!('plantDamage' in data));
loaded.beginDay(1);loaded.importPersistState(data);
assert.equal(loaded.plantDamage.hasDamage,false);
map.beginDay(1);
assert.equal(map.plantDamage.damage(berry),before);
assert.equal(map.plantDamage.damage(tree),1);
step(12);
assert.equal(resnap.burn,1);
const exposed=add('young_tree',118,0),warm=add('flower_bloom',124,0),covered=add('herb_grass',139,0);
map.underRoof=(x,y,z)=>x===139;
fires.ignite(128,0,0);
veg.setCold(1);
assert.equal(exposed.frost,1);
assert.equal(warm.frost,-1);assert.equal(covered.frost,-1);
assert.equal(veg.nearest(118,0,1),null);
assert.equal(veg.nearest(124,0,1),warm);
assert.equal(veg.nearest(139,0,1),covered);
veg.setCold(0);
assert.equal(veg.nearest(118,0,1),exposed);
veg.setCold(1);
veg.blast({x:118,y:20,z:0,radius:3.2});
assert.equal(exposed.burn,0);
veg.blast({x:118,y:1,z:0,radius:3.2});
assert.equal(exposed.burn,1);
veg.setCold(0);assert.equal(veg.nearest(118,0,1),null);
const direct=add('berry_bush',128),wall=add('flower_bloom',135);
walls.count=1;walls.heatRevision++;
step(.25);
assert.ok(direct.burn>0&&wall.burn>0);
assert.equal(fires.burningCount,1);
let polls=0;
const original=fires.touchActor.bind(fires);
fires.touchActor=(...args)=>{polls++;return original(...args);};
step(.25);
assert.equal(polls,0); // A static fire does not force repeated scans of intact plants.
fires.ignite(139,0,0);
step(.25);
assert.ok(polls>0&&covered.burn>0);
fires.clear();walls.count=0;walls.heatRevision++;
step(20);
assert.equal(direct.burn,1);assert.equal(wall.burn,1);
assert.equal(map.hasHarvestedAt(0,0),false);
assert.equal(map.hasCrystalCollectedAt(0,0),false);
assert.ok(!map.plantDamage.hasFlames);
map.beginDay(2);
assert.equal(map.plantDamage.hasDamage,false);
reg.clear();
const fresh=add('young_tree',-3,-1);
assert.equal(veg.nearest(-3,-1,1),fresh);
assert.equal(map.plantDamage.damage(fresh),0);
veg.dispose();
assert.equal(scene.children.length,0);
// Chain: a single ordinary fire ignites one plant, then two hops cross a
// chunk seam even after the original fire has gone away. Higher strata and
// unrelated resources do not ignite. The logical state is camera-independent.
const chainMap=new RasterMap(745),chainReg=new Map(),chainVeg=new PlantEnvironment(scene,chainMap,chainReg),chainFire=new SceneFirePool();
chainMap.beginDay(1);
const wallNone={count:0,heatRevision:0,contains:()=>false};
const chainStep=t=>chainVeg.update(t,chainFire,wallNone,null,null);
const addChain=(key,x,z=0,y=0)=>{
  const cx=Math.floor(x/60),cz=Math.floor(z/60),id=chunkKeyOf(cx,cz);
  const p={key,x,y,z,cx,cz,index:(chainReg.get(id)?.length??0),h:1.4,r:.6};
  if(!chainReg.has(id))chainReg.set(id,[]);chainReg.get(id).push(p);chainVeg.attach(p);return p;
};
const a=addChain('berry_bush',59),b=addChain('berry_bush',63),c=addChain('herb_grass',67);
const high=addChain('young_tree',63,3.5,5),distant=addChain('flower_bloom',81),mineral=addChain('depleted_crystal',64,3);
chainFire.ignite(59,0,0);chainStep(.25);chainFire.clear();
assert.ok(a.burn>0&&a.burn<1);assert.equal(b.burn,0);assert.equal(c.burn,0);
chainStep(PLANT_SPREAD_DELAY-.15);assert.equal(b.burn,0);
chainStep(.16);assert.ok(b.burn>0);assert.equal(c.burn,0);
chainStep(PLANT_SPREAD_DELAY);assert.ok(c.burn>0);assert.equal(high.burn,0);assert.equal(distant.burn,0);assert.equal(mineral.burn,undefined);
assert.equal(chainFire.burningCount,0); // no new damage-trigger entities or duplicate FX.
chainStep(20);
assert.equal(a.burn,1);assert.equal(b.burn,1);assert.equal(c.burn,1);
// Late arriving terrain uses the same burn history, not its streaming time.
const lateNeighbour=addChain('berry_bush',71);
assert.equal(lateNeighbour.burn,1);
const lateNext=addChain('flower_bloom',75);
assert.equal(lateNext.burn,1);
assert.equal(high.burn,0);assert.equal(distant.burn,0);
// A plant physically destroyed before its scheduled pulse is no longer fuel.
const cancelled=addChain('young_tree',150),cancelTarget=addChain('flower_bloom',154);
chainMap.plantDamage.ignite(cancelled);chainStep(.25);chainMap.plantDamage.shatter(cancelled);chainStep(PLANT_SPREAD_DELAY+.1);
assert.equal(chainMap.plantDamage.damage(cancelTarget),0);
// A large frame still processes chronologically due pulses and burn-outs.
const jumpA=addChain('berry_bush',180),jumpB=addChain('berry_bush',184),jumpC=addChain('flower_bloom',188);
chainFire.ignite(180,0,0);chainStep(.25);chainFire.clear();chainStep(20);
for(const p of [jumpA,jumpB,jumpC])assert.equal(chainMap.plantDamage.damage(p),1);
chainMap.beginDay(2);assert.equal(chainMap.plantDamage.hasDamage,false);
assert.equal(chainMap.plantDamage.damage(a),0);
// A special fire wall is an equivalent initial source. No extra fire entity.
const wallA=addChain('berry_bush',240),wallB=addChain('herb_grass',244);
wallNone.count=1;wallNone.heatRevision++;wallNone.contains=(x,y,z)=>x===240;
chainStep(.25);assert.ok(wallA.burn>0);assert.equal(wallB.burn,0);
wallNone.count=0;wallNone.heatRevision++;chainStep(PLANT_SPREAD_DELAY+.01);
assert.ok(wallB.burn>0);assert.equal(chainFire.burningCount,0);
// Mass ignition cannot dispatch unbounded pulses in a single frame.
const stress=new PlantDamage();for(let i=0;i<60;i++)stress.ignite({key:'young_tree',x:i*10,y:0,z:0});
let dispatched=0;stress.advance(2,()=>dispatched++);assert.equal(dispatched,24);
stress.advance(0,()=>dispatched++);assert.equal(dispatched,48);
stress.advance(0,()=>dispatched++);assert.equal(dispatched,60);
chainVeg.dispose();assert.equal(scene.children.length,0);
console.log('PASS delayed plant-to-plant fire, chunk seam, burn-out, late streaming, height gate, extinguished source and large frame');
updateImpactLights({age:1,strikes:[{...hit,at:.9}]},{distance:()=>4});
assert.equal(meteorUniforms.uSiteCount.value,1);assert.ok(bolideLight.value.w>0);assert.ok(plantShock.uBlastAge.value>=0);
updateImpactLights();
assert.equal(meteorUniforms.uSiteCount.value,0);assert.equal(bolideLight.value.w,0);assert.equal(plantShock.uBlastAge.value,-1);
console.log('PASS vegetation blast, heat, fire, shelter, freeze/thaw, streaming, no plant data in save, day reset and cleanup');
`;
const result=await build({stdin:{contents:code,loader:'ts',resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'plant-disaster-test').slice(0,1400));process.exitCode=1;}
