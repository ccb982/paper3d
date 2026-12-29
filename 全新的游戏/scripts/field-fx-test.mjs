import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {FxRuntime} from './src/fx';
import {FieldEffects,materialFx,equipFx,consumableFx,deployFx} from './src/services/fx/FieldEffects';
import {ItemManager} from './src/systems/inventory/ItemManager';
import {CombatSystem} from './src/systems/combat/CombatSystem';
import {BulletEntity} from './src/services/combat/BulletEntity';
import legacy from './src/fx/studio-v1/catalog.json';
import {createNewSession} from './src/core/Session';
import items from './src/config/items.json';

const scene=new THREE.Scene(), runtime=new FxRuntime({scene});
const camera=new THREE.PerspectiveCamera(55,1,.1,200);
camera.position.z=8;
camera.updateMatrixWorld();
let exploring=true;
const field=new FieldEffects(runtime,scene,()=>exploring), at=new THREE.Vector3();
const seen=[], spawn=runtime.spawn.bind(runtime);
runtime.spawn=spec=>{
  const h=spawn(spec);
  if(spec.kind==='studio'&&h.active)seen.push(spec.groupId);
  return h;
};
const expect=(id,action)=>{
  const start=seen.length;
  action();
  assert.deepEqual(seen.slice(start),id?['field-'+id]:[]);
};
const tick=(dt=.05)=>runtime.update(dt,camera);
const finish=()=>{tick();tick(2)};
const all=[...materialFx,...consumableFx,...equipFx,...deployFx];
assert.deepEqual(all.sort(),items.items.map(i=>i.id).sort(),'items.json coverage');
tick();
for(const id of materialFx){
  expect(id,()=>field.item('grant',id,at));
  expect(null,()=>field.item('grant',id,at));
  tick(.24);
  expect(id,()=>field.item('grant',id,at));
  finish();
}
for(const id of consumableFx){
  expect(null,()=>field.item('grant',id,at));
  expect(id,()=>field.item('use',id,at));finish();
}
for(const id of equipFx){expect(id,()=>field.equipped(id,at));finish();}
for(const id of [...deployFx,'merge']){expect(id,()=>field.deploy(id,at));finish();}
exploring=false;
expect(null,()=>field.item('use','monster_cat',at));
exploring=true;
const session=createNewSession(56), manager=new ItemManager(session);
manager.onFeedback=(event,id)=>field.item(event,id,at);
expect('wood',()=>assert.ok(manager.grantItem('wood',3,'gather').ok));
expect(null,()=>assert.ok(manager.grantItem('wood',0,'gather').ok));
const use=id=>{
  manager.grantItem(id,1,'craft');
  const cell=manager.getItems('player').find(c=>c.itemId===id);
  assert.ok(cell,id);
  return manager.useItem('player',cell.row,cell.col).success;
};
expect(null,()=>assert.equal(use('monster_cat'),false)); // buff requires an active user
expect('gummy_honey_candy',()=>assert.equal(use('gummy_honey_candy'),true));
const full=new ItemManager({...session,inventories:{base:[],ship:[],player:[]}});
full.onFeedback=()=>assert.fail('failed grant should not play');
assert.equal(full.grantItem('wood',1,'gather').ok,false);
finish();

const lanes=['player','arrow','fireball','turret'].map((id,i)=>({
  id,gun:field.gun(id),b:{position:new THREE.Vector3(-1,i-1.5,0),isActive:true}
}));
const dir={dirX:1,dirY:0,dirZ:0};
for(const {id,b,gun} of lanes){
  expect('fire-'+id,()=>gun.fired(b,dir));
  b.position.x=.6;
}
tick();
const trail=scene.children.find(o=>o.name==='BallisticTrails'&&o.visible);
assert.ok(trail);
assert.equal(trail.geometry.instanceCount,4);
const tint=trail.geometry.getAttribute('aTint');
assert.equal(new Set(lanes.map((_,i)=>Array.from(tint.array.slice(i*3,i*3+3)).join())).size,4);
for(const {id,b,gun} of lanes){
  expect('hit-'+id,()=>assert.ok(gun.hit(b,b.position,id!=='player')));
  expect(null,()=>assert.ok(gun.hit(b,b.position)));
  b.position.x-=.22;
}
tick();
const vel=trail.geometry.getAttribute('aVelocity');
for(let i=0;i<4;i++)assert.ok(Math.abs(vel.getX(i)+.22)<1e-5,'tail crosses a bounce');
for(const {gun,b} of lanes)gun.recycle(b);
tick();
assert.equal(trail.geometry.instanceCount,0);
assert.equal(trail.visible,false);
const {gun,b}=lanes[0];
b.position.x=-2;gun.fired(b,dir);
tick();
assert.equal(trail.geometry.instanceCount,0,'stale previous tail');
expect('hit-player',()=>assert.ok(gun.hit(b,b.position)));
// A ground contact cannot consume the first direct-hit burst, including in the same tick.
const firstImpact=()=>{
  const before=seen.length;
  assert.ok(gun.hit(b,b.position,true));
  assert.deepEqual(seen.slice(before),['dawn-burst-demo']);
};
firstImpact();
expect(null,()=>assert.ok(gun.hit(b,b.position,true)));
tick();
expect('hit-player',()=>assert.ok(gun.hit(b,b.position,true)));
gun.recycle(b);
gun.fired(b,dir);
firstImpact();
tick();
expect(null,()=>assert.ok(gun.hit(b,{x:500,y:0,z:0})));
gun.recycle(b);
finish();
// Check both ways of reaching an enemy. The swarm point is projected onto
// the swept path so that it doesn't drift to the end of a long frame.
const impacts=[];
const probe={
  active:true,camp:'player',entity:{rigidBody:null},clearWeakAim(){},damageAtHit:()=>1,
  hitFx:(_other,p,enemyHit)=>impacts.push({p,enemyHit}),
};
const combat=new CombatSystem({swarm:{
  count:1,hitTestSegment:()=>0,damageAgent:()=>0,agentX:()=>1,agentZ:()=>0
}});
assert.ok(combat.hitAgentOnSegment(probe,0,0,4,0,0,2));
BulletEntity.prototype.onCollision.call(probe,{camp:'enemy'},true,undefined,{x:1,y:.5,z:0});
BulletEntity.prototype.onCollision.call(probe,null,true,'ground',{x:1,y:0,z:0});
assert.deepEqual(impacts,[
  {p:{x:1,y:.5,z:0},enemyHit:true},{p:{x:1,y:.5,z:0},enemyHit:true},
  {p:{x:1,y:0,z:0},enemyHit:false},
]);
runtime.installStudioPackage(legacy);
gun.fired(b,dir);
expect('hit-player',()=>assert.ok(gun.hit(b,b.position,true)));
gun.recycle(b);
field.dispose();runtime.dispose();
assert.equal(scene.children.length,0);
console.log('Field FX passed:',all.length,'items, 4 shot types, direct and swept Dawn hits, ricochets, pool reuse, legacy fallback and cleanup');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))}
catch(error){console.error(error.name+': '+error.message);process.exitCode=1}
