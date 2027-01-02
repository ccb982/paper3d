// Run with node scripts/haimao-fx-test.mjs from the game root.
import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {FxRuntime} from './src/fx';
import {HaimaoEffects} from './src/boss/haimao/haimaoEffects';
import {SceneAdapter} from './src/boss/haimao/sceneAdapter';
import previous from './src/fx/studio-v6/catalog.json';
import current from './src/fx/studio-v7/catalog.json';
const camera=new THREE.PerspectiveCamera(55,16/9,.1,300);
camera.position.set(10,5,47);
camera.lookAt(10,9,-5);
camera.updateMatrixWorld();
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+' vs '+b);
const from={x:0,y:1,z:0},to={x:0,y:0,z:4};
const actor={position:{x:10,y:0,z:-5},hp:100,maxHp:100,
  footContacts:()=>[{x:9,y:1,z:-5},{x:11,y:0,z:-5}]};
const idle={time:0,steps:0,motion:'walk',stage:'walk',pose:{center:from,scatter:0,prop:null},
  target:'player',attack:null,warning:null,signals:[],projectiles:[]};
for(const fallback of [false,true]){
  const runtime=new FxRuntime({scene:new THREE.Scene()});
  if(fallback)runtime.installStudioPackage(previous);
  const adapter=new SceneAdapter({x:10,z:-5},(x,z,y)=>y>=10?10:0);
  const fx=new HaimaoEffects(runtime,adapter);
  const rows=(id)=>runtime.studio.slots.filter(s=>s.active&&(!id||s.definition.id==='haimao-'+id));
  const one=(id)=>{const a=rows(id);assert.equal(a.length,1,id);return a[0]};
  const seen=new Set();
  function draw(f,dt=.04,target='player'){
    fx.update(camera,f,actor,target);
    runtime.update(dt,camera);
    for(const row of rows())seen.add(row.definition.id);
  }
  draw(idle,.2);
  draw(idle,.18);
  assert.ok(one('descent').group.position.z<actor.position.z);
  near(one('rift').group.position.z,actor.position.z);
  assert.ok(one('quake').group.position.z<actor.position.z);
  const solar=one('eclipse');
  assert.ok(solar.group.position.z<actor.position.z&&solar.group.visible);
  const solarId=solar.id;
  const walk={...idle,time:5,steps:1};
  draw(idle,5);
  assert.equal(rows().length,1);
  draw(walk);draw(walk);
  near(one('rift').group.position.x,11);
  assert.equal(one('eclipse').id,solarId);
  const dash={...walk,warning:{from,to,radius:.46,kind:'dash',progress:.7,locked:true}};
  draw(dash);
  const sight=rows('sight')[0],beamId=sight.id,phase=sight.clock.value/sight.duration;
  assert.ok(phase>.2&&phase<.54);
  draw(dash,2);
  assert.equal(sight.id,beamId);
  near(sight.clock.value/sight.duration,phase);
  draw(dash);
  const edges=rows('sight');
  assert.equal(edges.length,2);
  near(Math.abs(edges[0].beam.from.x-edges[1].beam.from.x),8.28);
  near(one('lock').group.scale.x*one('lock').definition.rows[0].scale,4.14);
  draw(dash,.03,'ship');
  assert.equal(rows('sight').length+rows('lock').length,0);
  const sword={...walk,warning:{from,to,kind:'swordWave',radius:.3,progress:.95,locked:true}};
  draw(sword);
  assert.ok(one('focus').group.visible);
  near(one('sight').beam.to.z,31);
  const bomb={...from,vx:1,vy:2,vz:3,progress:.4,kind:'bomb',radius:1.55/3,target:'player',to,id:1};
  const high={...bomb,id:2,to:{...to,x:1,y:1.3}};
  const wave={...bomb,kind:'swordWave',id:3,vx:0,vy:0};
  draw({...walk,projectiles:[bomb,high,wave]});
  assert.equal(rows('sight').length+rows('focus').length,0);
  one('wave');
  assert.equal(rows('wake').length,2);
  assert.equal(rows('bomb').length,2);
  const landings=rows('lock');
  assert.equal(landings.length,2);
  assert.deepEqual(landings.map(s=>s.surface(0,0)).sort((a,b)=>a-b),[0,10]);
  for(const s of landings)near(s.group.scale.x*s.definition.rows[0].scale,4.65);
  draw({...walk,projectiles:[bomb]});
  one('bomb');one('lock');one('wake');
  draw(walk);
  assert.equal(rows().length,1);
  fx.clear();assert.equal(rows().length,0);
  draw(walk);one('eclipse');assert.equal(rows().length,1);
  draw({...walk,motion:'down'});assert.equal(rows('eclipse').length,0);
  draw({...walk,motion:'converge',pose:{...walk.pose,scatter:.7}});
  one('reform');
  fx.event({type:'release',kind:'swordWave',at:from});
  fx.event({type:'hit',kind:'swordWave',at:to,damage:20,target:'player'});
  fx.event({type:'explode',kind:'bombThrow',at:to,radius:bomb.radius});
  fx.defeat();
  for(const s of rows())seen.add(s.definition.id);
  for(const id of ['swing','impact','rupture','defeat'])one(id);
  fx.clear();
  assert.deepEqual(rows().map(s=>s.definition.id).sort(),['haimao-defeat','haimao-rift']);
  runtime.update(5,camera);assert.equal(rows().length,0);
  assert.deepEqual([...seen].sort(),current.manifest.groupIds.filter(id=>id.startsWith('haimao-')).sort());
  runtime.dispose();
  console.log('PASS Haimao FX',fallback?'ABI 6 fallback':'ABI 7',seen.size,'groups');
}
`;
const bundle=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
}catch(e){
  console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'haimao-fx').slice(0,1600));
  process.exitCode=1;
}
