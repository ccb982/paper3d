import {build} from 'esbuild';import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';import * as THREE from 'three';
import {EntityBase} from './src/entity/EntityBase';import {EntityManager} from './src/entity/EntityManager';import {CoverEntity} from './src/entity/CoverEntity';import {TurretAlly} from './src/entity/turret/TurretAlly';import {SentinelAlly} from './src/entity/ally/SentinelAlly';
import {allySystem} from './src/systems/ally/AllySystem';import {saveWorldStateNow,restoreWorldState} from './src/modes/world/WorldPersistence';import {registerWorldPlacementFactories} from './src/modes/world/PlacementFactories';import {loadWorldState} from './src/core/WorldStateCache';
const saved=new Map();globalThis.localStorage={get length(){return saved.size;},key(i){return [...saved.keys()][i]??null;},getItem(k){return saved.get(k)??null;},setItem(k,v){saved.set(k,String(v));},removeItem(k){saved.delete(k);}};
const raster={exportPersistState(){return {levels:[],mapRecords:[]}},insert(){},remove(){},clear(){}},session={meta:{seed:731}},scene=new THREE.Scene();let id=0;
function stub(em,proto,kind,x,hp,maxHp=100){const a=Object.create(proto);Object.assign(a,{kind,slotIndex:-1,_life:'active',dead:hp<=0,entity:{id:++id,position:{x,y:3,z:7}},stats:{hp,maxHp},stationaryBaseY:2.5,itemId:'fake',retire(){this.retired=true;this._life='retiring';em.unregister(this);allySystem.remove(this)}});em.register(a);return a;}
const em=new EntityManager(null,raster),forms=['dryer','washer','merged'];const originals=forms.map((k,i)=>stub(em,TurretAlly.prototype,k,i*9,33+i,100+i));for(const a of originals)allySystem.add(a);
const sentinel=stub(em,SentinelAlly.prototype,'sentinel',99,40);allySystem.add(sentinel);
const wall=stub(em,CoverEntity.prototype,'wall',-10,66,120);Object.assign(wall,{owner:'player',variant:'wall',heading:.7,baseMaxHp:110});
const follower=stub(em,EntityBase.prototype,'drone',-20,30);follower.slotIndex=0;allySystem.add(follower);
const dead=stub(em,TurretAlly.prototype,'dryer',77,0);allySystem.add(dead);
// Registry automatically includes all active placed objects, not ordinary entities.
assert.equal(em.mapPlacements.snapshot().length,5);
allySystem.suspendForTravel();assert.ok(follower.retired&&dead.retired);assert.equal(allySystem.allies.length,4);assert.ok(allySystem.allies.every(a=>a.dormant));
// Hiding/stashing a placed object is not retirement.
wall._tierStashed=true;em.unregister(wall);assert.equal(em.mapPlacements.snapshot().length,5);
saveWorldStateNow(session,raster,null,em);let state=loadWorldState(731);assert.ok(state);assert.equal(state.placedObjects.length,5);
let raw=JSON.parse(saved.get('arknights_rogue_world_731'));assert.equal(raw.v,3);assert.equal(raw.walls,undefined);assert.equal(raw.allies,undefined);assert.equal(raw.turrets,undefined);
const em2=new EntityManager(null,raster);allySystem.clear();const spawned=[];
const spawnSentinel=(x,z)=>{const a=stub(em2,SentinelAlly.prototype,'sentinel',x,100);allySystem.add(a);return a};
const spawnTurret=(kind,x,z)=>{const a=stub(em2,TurretAlly.prototype,kind,x,100);spawned.push(a);allySystem.add(a);return a};
registerWorldPlacementFactories(em2,scene,[],spawnSentinel,spawnTurret);
// Pure persistence fixture uses no WebGL/physics; the wall adapter has the same public restoration contract.
em2.mapPlacements.registerFactory('wall',r=>{const w=stub(em2,CoverEntity.prototype,'wall',r.x,100);Object.assign(w,{owner:'player',variant:r.data.variant,heading:r.data.heading,baseMaxHp:r.data.baseMaxHp});return w});
let dormant=restoreWorldState(scene,em2,null,state);assert.equal(dormant.length,4);assert.equal(spawned.length,0);assert.equal(allySystem.count,0);assert.deepEqual(em2.mapPlacements.snapshot().map(r=>r.type),['wall']);
// Far-away player/ship, and flying above a saved object, do not instantiate any ally.
assert.equal(em2.mapPlacements.restoreNearby(dormant,[{x:1000,y:3,z:7},{x:0,y:80,z:7}],10),dormant);
saveWorldStateNow(session,raster,null,em2,dormant);assert.equal(loadWorldState(731).placedObjects.length,5);
// Player only visits dryer; ship stationed near washer can activate it independently.
dormant=em2.mapPlacements.restoreNearby(dormant,[{x:0,y:3,z:7},{x:1000,y:3,z:7}],4);assert.equal(dormant.length,3);assert.deepEqual(spawned.map(t=>t.kind),['dryer']);
dormant=em2.mapPlacements.restoreNearby(dormant,[{x:1000,y:3,z:7},{x:9,y:3,z:7}],4);assert.equal(dormant.length,2);assert.deepEqual(spawned.map(t=>t.kind),['dryer','washer']);
dormant=em2.mapPlacements.restoreNearby(dormant,[{x:18,y:3,z:7}],4);assert.equal(dormant.length,1);
assert.deepEqual(spawned.map(t=>t.kind),forms);assert.deepEqual(spawned.map(t=>t.hp),[33,34,35]);assert.deepEqual(spawned.map(t=>t.maxHp),[100,101,102]);assert.ok(spawned.every(t=>!t.dormant&&t.position.y===3&&t.position.z===7&&t.stationaryBaseY===2.5));
dormant=em2.mapPlacements.restoreNearby(dormant,[{x:99,y:3,z:7}],4);assert.equal(dormant.length,0);assert.equal(allySystem.count,4);
assert.equal(em2.mapPlacements.restoreNearby(dormant,[{x:0,y:3,z:7}],10).length,0);assert.equal(allySystem.count,4);
const w2=em2.mapPlacements.snapshot().find(r=>r.type==='wall');assert.equal(w2.hp,66);assert.equal(w2.maxHp,120);assert.equal(w2.data.heading,.7);
// Recalled object removed from registry and not resurrected.
spawned[1].retire();saveWorldStateNow(session,raster,null,em2);assert.equal(loadWorldState(731).placedObjects.length,4);
// Newly introduced kind works without a branch in the cache or persistence coordinator.
class FutureProp extends EntityBase{get mapPlacementType(){return 'future-decoration';}mapPlacementDetails(){return {color:'gold'};}}
const future=stub(em2,FutureProp.prototype,'future-decoration',4,12,20);saveWorldStateNow(session,raster,null,em2);state=loadWorldState(731);assert.ok(state.placedObjects.some(r=>r.type==='future-decoration'));
const em3=new EntityManager(null,raster);const pending=restoreWorldState(scene,em3,null,state);assert.equal(pending.length,5);saveWorldStateNow(session,raster,null,em3,pending);assert.equal(loadWorldState(731).placedObjects.length,5);
em3.mapPlacements.registerFactory('future-decoration',r=>stub(em3,FutureProp.prototype,r.type,r.x,100));const rec=pending.find(r=>r.type==='future-decoration');assert.deepEqual(em3.mapPlacements.restore([rec]),[]);assert.equal(em3.mapPlacements.snapshot()[0].hp,12);
// Old format migrates all kinds; canonical empty v3 prevents legacy resurrection.
const legacy={v:2,seed:731,levels:[],mapRecords:[],markers:[],walls:[{x:1,y:2,z:3,variant:'wall',heading:0,hp:40,owner:'player'},{x:5,y:0,z:6,variant:'cover',heading:0,hp:30,owner:'enemy'}],enemyWalls:[],allies:[{kind:'sentinel',x:0,y:0,z:0,hp:10,itemId:'zuzong'},{kind:'drone',x:1,y:0,z:0,hp:10,itemId:'drone'}],turrets:[{kind:'merged',x:9,y:0,z:0,hp:10,maxHp:15,stationaryBaseY:0}]};saved.set('arknights_rogue_world_731',JSON.stringify(legacy));state=loadWorldState(731);assert.deepEqual(state.placedObjects.map(r=>r.type),['wall','sentinel','turret']);assert.equal(state.enemyWalls.length,1);
saved.set('arknights_rogue_world_731',JSON.stringify({...legacy,v:3,placedObjects:[]}));assert.deepEqual(loadWorldState(731).placedObjects,[]);
// Actual EntityBase constructor/retirement: a new non-combat decoration opts in once.
class NewDecoration extends EntityBase{get mapPlacementType(){return 'new-decoration';}createRenderer(){return null;}mapPlacementDetails(){return {texture:'flower'};}}
const em4=new EntityManager(null,raster);const decoration=new NewDecoration(em4,{kind:'decoration',x:1,y:2,z:3});decoration.hp=8;decoration.maxHp=10;
assert.equal(em4.mapPlacements.snapshot()[0].type,'new-decoration');decoration.tierStash();assert.equal(em4.mapPlacements.snapshot().length,1);decoration.tierRestore();assert.equal(em4.mapPlacements.snapshot().length,1);decoration.retire('despawned');assert.equal(em4.mapPlacements.snapshot().length,0);
// Relocation returns every non-wall object to records; do not allocate a
// new copy or lose HP until a player/ship reaches the original location.
const em5=new EntityManager(null,raster);const active=stub(em5,TurretAlly.prototype,'merged',55,17,120);allySystem.add(active);
em5.mapPlacements.registerFactory('turret',r=>{const t=stub(em5,TurretAlly.prototype,r.data.variant,r.x,100);allySystem.add(t);return t});
const suspended=em5.mapPlacements.suspendNonWalls(e=>allySystem.remove(e));assert.equal(suspended.length,1);assert.equal(suspended[0].hp,17);assert.equal(em5.mapPlacements.snapshot().length,0);
assert.equal(em5.mapPlacements.restoreNearby(suspended,[{x:0,y:3,z:7}],10),suspended);assert.equal(em5.mapPlacements.snapshot().length,0);
assert.equal(em5.mapPlacements.restoreNearby(suspended,[{x:55,y:3,z:7}],10).length,0);assert.equal(em5.mapPlacements.snapshot()[0].hp,17);
allySystem.clear();console.log('Unified placement registry: automatic registration, wall/three forms/sentinel, travel and LOD, new type, pending restore, retirement, legacy migration and no duplicate records passed');
`;
const {outputFiles}=await build({stdin:{contents:code,resolveDir:process.cwd(),sourcefile:'world-turret-persistence-test.ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});try{await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));}catch(err){console.error(err.name+': '+err.message);process.exitCode=1;}
