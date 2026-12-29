import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {FxRuntime} from './src/fx';
import {FieldEffects,materialFx,equipFx,consumableFx,deployFx,dawnBurstScale} from './src/services/fx/FieldEffects';
import {FxFrame} from './src/fx/runtime/FxFrame';
import current from './src/fx/studio-v5/catalog.json';
import {ItemManager} from './src/systems/inventory/ItemManager';
import legacy from './src/fx/studio-v1/catalog.json';
import {createNewSession} from './src/core/Session';
import items from './src/config/items.json';

const scene=new THREE.Scene(), runtime=new FxRuntime({scene});
const camera=new THREE.PerspectiveCamera(55,1,.1,200);
// Protect the projected size using the actual published look and single track.
const dawn=current.project.groups.find(g=>g.id==='dawn-burst-demo');
const look=current.project.units.find(u=>u.id===dawn.tracks[0].unit).look;
const span=dawn.tracks[0].scale*(.6+.65*look.shape);
assert.equal(dawn.tracks.length,1);
assert.equal(look.blend,'normal');
for(const aspect of [16/9,9/16]){
  const cam=new THREE.PerspectiveCamera(50,aspect,.1,500);
  const frame=new FxFrame(cam);
  for(const distance of [3,8,14,28,60]){
    const scale=dawnBurstScale(frame,{x:0,y:0,z:-distance});
    const fraction=span*scale*cam.projectionMatrix.elements[5]/(distance*Math.min(1,aspect));
    assert.ok(fraction<=1.181,'close-range impact cropped');
    if(distance<15)assert.ok(fraction>1.17,'burst no longer fills the screen');
    if(distance>=60)assert.ok(scale>1.46*5,'long-range burst reverted to a small hit');
  }
}
camera.position.z=8;
camera.updateMatrixWorld();
let exploring=true;
const field=new FieldEffects(runtime,scene,()=>exploring), at=new THREE.Vector3();
const seen=[], origins=[], spawn=runtime.spawn.bind(runtime);
runtime.spawn=spec=>{
  const h=spawn(spec);
  if(spec.kind==='studio'&&h.active){seen.push(spec.groupId);origins.push({x:spec.x,y:spec.y,z:spec.z,handle:h});}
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
manager.onFeedback=(event,id,source,point)=>field.feedback(event,id,at,source,point);
// A camera viewing the distant target, not the player. The old pickup glow
// is not emitted by this path. Position is a fixed world snapshot.
const wide=new THREE.OrthographicCamera(-100,100,100,-100,.1,400);
wide.position.set(0,0,120);wide.updateMatrixWorld();runtime.update(.03,wide);
at.set(-30,0,0);
const target={x:40,y:1,z:0},other={x:50,y:2,z:0};
expect('wood',()=>assert.ok(manager.grantItem('wood',3,'gather',target).ok));
assert.deepEqual({x:origins.at(-1).x,y:origins.at(-1).y,z:origins.at(-1).z},{x:40,y:1.25,z:0});
expect(null,()=>assert.ok(manager.grantItem('wood',1,'gather',target).ok));
expect('wood',()=>assert.ok(manager.grantItem('wood',1,'gather',other).ok));
expect('polyester',()=>assert.ok(manager.grantItem('polyester',1,'enemy_drop',{x:45,y:1,z:0}).ok));
expect(null,()=>assert.ok(manager.grantItem('wood',1,'gather').ok));
at.set(-55,0,0);target.x=10;runtime.update(.03,wide);
assert.ok(scene.children.some(g=>g.isGroup&&g.position.x===40&&g.position.y===1.25),'world effect must not follow the player or mutable target');
runtime.update(2,wide);at.set(0,0,0);tick();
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
  expect(id==='player'?null:'fire-'+id,()=>gun.fired(b,dir));
  b.position.x=.6;
}
tick();
const trail=scene.children.find(o=>o.name==='BallisticTrails'&&o.visible);
assert.ok(trail);
assert.equal(trail.geometry.instanceCount,3);
const tint=trail.geometry.getAttribute('aTint');
assert.equal(new Set(lanes.slice(1).map((_,i)=>Array.from(tint.array.slice(i*3,i*3+3)).join())).size,3);
for(const {id,b,gun} of lanes){
  expect('hit-'+id,()=>assert.ok(gun.hit(b,b.position,id!=='player')));
  expect(null,()=>assert.ok(gun.hit(b,b.position)));
  b.position.x-=.22;
}
tick();
const vel=trail.geometry.getAttribute('aVelocity');
for(let i=0;i<3;i++)assert.ok(Math.abs(vel.getX(i)+.22)<1e-5,'tail crosses a bounce');
for(const {gun,b} of lanes)gun.recycle(b);
tick();
assert.equal(trail.geometry.instanceCount,0);
assert.equal(trail.visible,false);
const {gun,b}=lanes[0];
b.position.x=-2;expect(null,()=>gun.fired(b,dir));
b.position.x=1;tick();
assert.equal(trail.geometry.instanceCount,0,'player bullet is texture only even after flight');
expect('hit-player',()=>assert.ok(gun.hit(b,b.position)));
// A ground contact cannot consume the first direct-hit burst, including in the same tick.
const firstImpact=()=>{
  const before=seen.length;
  assert.ok(gun.hit(b,b.position,true));
  assert.deepEqual(seen.slice(before),['dawn-burst-demo']);
};
firstImpact();
expect(null,()=>assert.ok(gun.hit(b,b.position,false)));
tick();
expect('hit-player',()=>assert.ok(gun.hit(b,b.position,false)));
gun.recycle(b);
gun.fired(b,dir);
firstImpact();
tick();
expect(null,()=>assert.ok(gun.hit(b,{x:500,y:0,z:0})));
gun.recycle(b);
finish();
// The gameplay test exercises first-contact selection, including swept hits.
runtime.installStudioPackage(legacy);
gun.fired(b,dir);
expect('hit-player',()=>assert.ok(gun.hit(b,b.position,true)));
gun.recycle(b);
field.dispose();runtime.dispose();
assert.equal(scene.children.length,0);
console.log('Field FX passed:',all.length,'items, 4 shot types, Dawn hits, ricochets, pool reuse, legacy fallback and cleanup');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))}
catch(error){console.error(error.name+': '+error.message);process.exitCode=1}
