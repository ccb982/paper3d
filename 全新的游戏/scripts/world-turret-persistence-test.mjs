import {build} from 'esbuild';import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {TurretAlly} from './src/entity/turret/TurretAlly';
import {SentinelAlly} from './src/entity/ally/SentinelAlly';
import {allySystem} from './src/systems/ally/AllySystem';
import {saveWorldStateNow,restoreWorldState} from './src/modes/world/WorldPersistence';
import {loadWorldState} from './src/core/WorldStateCache';
const saved=new Map();globalThis.localStorage={get length(){return saved.size;},key(i){return [...saved.keys()][i]??null;},getItem(k){return saved.get(k)??null;},setItem(k,v){saved.set(k,String(v));},removeItem(k){saved.delete(k);}};
const session={meta:{seed:731}},raster={exportPersistState(){return {levels:[],mapRecords:[]}}},scene=new THREE.Scene();
function stub(proto,kind,x,hp,maxHp=100){const a=Object.create(proto);Object.assign(a,{kind,slotIndex:-1,dead:hp<=0,entity:{position:{x,y:3,z:7}},stats:{hp,maxHp},stationaryBaseY:2.5,itemId:'fake',retire(){this.retired=true;allySystem.remove(this)}});return a;}
const forms=['dryer','washer','merged'];let originals=forms.map((k,i)=>stub(TurretAlly.prototype,k,i*9,33+i,100+i));for(const a of originals)allySystem.add(a);
const sentinel=stub(SentinelAlly.prototype,'sentinel',99,40);allySystem.add(sentinel);
const follower={slotIndex:0,hp:100,retire(){this.retired=true;allySystem.remove(this)}};allySystem.add(follower);
const dead=stub(TurretAlly.prototype,'dryer',77,0);allySystem.add(dead);
allySystem.suspendForTravel();assert.ok(follower.retired&&dead.retired);assert.equal(allySystem.allies.length,4);assert.ok(allySystem.allies.every(a=>a.dormant));
saveWorldStateNow(session,raster,null);let state=loadWorldState(731);assert.ok(state);assert.deepEqual(state.turrets.map(t=>t.kind),forms);assert.equal(state.turrets[2].hp,35);assert.equal(state.allies.length,1);
allySystem.clear();const spawned=[];const restoreSentinel=(x,z)=>{const a=stub(SentinelAlly.prototype,'sentinel',x,100);allySystem.add(a)};
const spawn=(kind,x,z)=>{const a=stub(TurretAlly.prototype,kind,x,100);a.entity.position.z=z;spawned.push(a);allySystem.add(a);return a};
assert.deepEqual(restoreWorldState(scene,{},[],null,state,restoreSentinel,spawn),[]);assert.deepEqual(spawned.map(t=>t.kind),forms);assert.deepEqual(spawned.map(t=>t.hp),[33,34,35]);assert.deepEqual(spawned.map(t=>t.maxHp),[100,101,102]);assert.ok(spawned.every(t=>t.dormant&&t.position.y===3&&t.position.z===7&&t.stationaryBaseY===2.5));
// Removed entities are not resurrected and old saves without the field still read.
allySystem.remove(spawned[1]);saveWorldStateNow(session,raster,null);state=loadWorldState(731);assert.deepEqual(state.turrets.map(t=>t.kind),['dryer','merged']);
allySystem.clear();const pending=restoreWorldState(scene,{},[],null,state,restoreSentinel,()=>null);assert.equal(pending.length,2);saveWorldStateNow(session,raster,null,pending);assert.equal(loadWorldState(731).turrets.length,2);
const legacy=JSON.parse(saved.get('arknights_rogue_world_731'));delete legacy.turrets;saved.set('arknights_rogue_world_731',JSON.stringify(legacy));assert.deepEqual(loadWorldState(731).turrets,[]);allySystem.clear();
console.log('World persistence: all three game prop forms, position, hp/maxHp, travel sleep, removed items, missing assets, old saves passed');
`;
const {outputFiles}=await build({stdin:{contents:code,resolveDir:process.cwd(),sourcefile:'world-turret-persistence-test.ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});try{await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));}catch(err){console.error(err.name+': '+err.message);process.exitCode=1;}
