// node scripts/disaster-test.mjs
import { build } from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {DisasterDirector as Director, dailyDisaster, meteorDamage, meteorHazards, meteorPoisonProfile, poisonTickDamage, meteorPosition, meteorSites, ashDensity, METEOR} from './src/systems/world/DisasterDirector';
import { ImpactHaze } from './src/services/render/ImpactHaze';
import { SunCycle } from './src/services/render/SunCycle';
import { createNewSession } from './src/core/Session';
import { eventBus } from './src/core/EventBus';
import { loadWorldState,saveWorldState } from './src/core/WorldStateCache';
import { meteorHitShip,damageShip,isShipDestroyed } from './src/systems/ship/ShipState';
import { blastTouchesShip } from './src/entity/ship/hullShape';
import { RasterMap } from './src/services/map/RasterMap';
import { chunkKeyOf } from './src/services/map/RasterMap';
import { stageCrater,syncCoarseDepth } from './src/services/map/TerrainCrater';
import * as THREE from 'three';
import {landformForChunk} from './src/services/map/WorldLandforms';

const origin={x:0,y:0,z:0},site={observer:origin,ground:(x,z)=>x<0?-34:60};
const seed=745,day=1,d=new Director(seed,day,false);
assert.ok(d.plan);
assert.equal(new Director(seed,day,true).finished,true);
assert.equal(new Director(743,day,false).finished,true);
let notices=0;
const strikes=[];
const advance=(dt,p)=>d.advance(dt,p,()=>site,()=>notices++,s=>strikes.push(s.id));
advance(200,.01);
assert.equal(notices,0);
advance(.1,.5);
assert.equal(notices,1);
const initial=meteorSites(seed,day,d.plan.count,site);
assert.deepEqual(d.strikes,initial);
const s=initial[0],position={...origin};
const g=()=>s.y-3,raw=(t,x=s.x,y=s.y-3,z=s.z,strikes=[s])=>meteorHazards(strikes,s.at+t,x,y,z,g);
const h=(...args)=>{const {scorch,poison}=raw(...args);return {scorch,poison};};
const early=meteorPoisonProfile(10),peak=meteorPoisonProfile(45),late=meteorPoisonProfile(108);
assert.ok(early.radius<peak.radius&&late.radius<peak.radius);assert.equal(peak.radius,8);
assert.ok(early.density<peak.density&&late.density<peak.density);
assert.equal(meteorPoisonProfile(118).density,0);
assert.ok(raw(10).poisonDensity<raw(45).poisonDensity&&raw(108).poisonDensity<raw(45).poisonDensity);
assert.ok(!h(10,s.x+s.radius*5).poison&&h(45,s.x+s.radius*5).poison&&!h(115,s.x+s.radius*5).poison);
assert.ok(raw(45,s.x+s.radius*6).poisonDensity<raw(45).poisonDensity);
assert.equal(raw(45,s.x,s.y-3,s.z,[s,s]).poisonDensity,raw(45).poisonDensity);
assert.ok(poisonTickDamage(100,raw(45).poisonDensity)>poisonTickDamage(100,raw(10).poisonDensity));
assert.equal(poisonTickDamage(100,raw(120).poisonDensity),0);
assert.deepEqual(h(-1),{scorch:false,poison:false});
assert.deepEqual(h(1),{scorch:true,poison:false});
assert.deepEqual(h(10),{scorch:true,poison:true});
assert.deepEqual(h(10,s.x,s.y+1),{scorch:false,poison:true});
assert.deepEqual(h(10,s.x,s.y+8),{scorch:false,poison:false});
assert.deepEqual(h(10,s.x,s.y-8),{scorch:false,poison:false});
assert.deepEqual(h(60),{scorch:false,poison:true});
assert.deepEqual(h(120),{scorch:false,poison:false});
assert.deepEqual(h(10,s.x+s.radius*2),{scorch:false,poison:false});
assert.deepEqual(h(10,s.x,s.y-3,s.z,[s,s]),{scorch:true,poison:true});
meteorPosition(s,0,position);assert.deepEqual(position,{x:s.x,y:s.y,z:s.z});
assert.equal(meteorDamage(s,s.x,s.y,s.z),METEOR.damage);
assert.equal(meteorDamage(s,s.x,s.y+30,s.z),0);
site.observer={x:700,y:100,z:700};
advance(8.9,.55);
assert.deepEqual(d.strikes,initial);
assert.equal(strikes.length,0);
advance(40,.6);
assert.equal(strikes.length,d.plan.count);
assert.equal(new Set(strikes).size,strikes.length);
assert.equal(ashDensity(d.smokeAge),1);
advance(200,.9);advance(200,1);
assert.equal(ashDensity(d.smokeAge),0);assert.equal(d.finished,true);
assert.equal(strikes.length,d.plan.count);
const sun=new SunCycle();sun.reset(12,50);
const clock=sun.secondsToChange;
const haze=new ImpactHaze();haze.strength=1;
assert.ok(haze.sun(sun.current).intensityScale<sun.current.intensityScale*.2);
assert.notEqual(haze.sky(sun.sky,1).horizon,sun.sky.horizon);
assert.equal(sun.secondsToChange,clock);assert.equal(sun.current.daylight,1);
haze.strength=0;
assert.equal(haze.sun(sun.current),sun.current);assert.equal(haze.sky(sun.sky,1),sun.sky);
let storms=0,hit=0,near=0,far=0;
for(let i=1;i<=3000;i++){
 const p=dailyDisaster(i,1);
 if(p?.kind!=='meteor')continue;
 storms++;
 const a=meteorSites(i,1,p.count,{observer:origin,ground:()=>0});
 for(const m of a){
  if(blastTouchesShip(m,origin,0))hit++;
  if(Math.hypot(m.x,m.z)<METEOR.near)near++;else far++;
 }
}
assert.ok(storms>1000&&storms<1400&&hit>0&&near>0&&far>0);
assert.ok(blastTouchesShip({x:11,y:0,z:0,radius:1},origin,Math.PI/2));
assert.ok(!blastTouchesShip({x:11,y:0,z:0,radius:1},origin,0));
assert.ok(!blastTouchesShip({x:0,y:-16,z:0,radius:8},origin,0));
const game=createNewSession(seed),ship=game.ship,alerts=[];
eventBus.on('ship_damaged',e=>alerts.push(e));
Object.assign(ship,{maxHp:1000,hp:1000,shield:180,armor:90});
assert.equal(meteorHitShip(game),500);assert.equal(ship.hp,500);assert.equal(ship.shield,180);
assert.equal(damageShip(game,100),0);assert.equal(ship.shield,80);
assert.equal(meteorHitShip(game),500);assert.ok(isShipDestroyed(game));
assert.equal(meteorHitShip(game),0);assert.equal(alerts.length,2);
ship.hp=117;assert.equal(meteorHitShip(game),117);assert.equal(ship.hp,0);
assert.deepEqual(alerts[2],{damage:117,destroyed:true});

const records=new Map();
globalThis.localStorage={getItem:k=>records.get(k)??null,setItem:(k,v)=>records.set(k,v),removeItem:k=>records.delete(k)};
const map=new RasterMap(seed);
// A single crater at a four-way seam. Coarse LOD and the raster must agree on both sides,
// including after re-applying the same depth, without allocating a new fine chunk mesh.
const seam=stageCrater(map,0,0,12,19,true);
assert.equal(seam.byChunk.size,4);
for(const g of seam.byChunk.values())map.digCells(g.cx,g.cz,g.cells);
const depth=map.levelDepthAt(0,0);
assert.ok(depth>3);
for(const [key,g] of seam.byChunk){
 const group=new THREE.Group();
 group.position.set(g.cx*60+30,0,g.cz*60+30);
 const geo=new THREE.BufferGeometry();
 const attr=new THREE.Float32BufferAttribute([-group.position.x,6,-group.position.z,0,6,0],3);
 geo.setAttribute('position',attr);group.add(new THREE.Mesh(geo));
 for(let i=0;i<2;i++){
  syncCoarseDepth(group,map,key);
  assert.ok(Math.abs(attr.getY(0)-(6-depth))<1e-5);
  assert.equal(attr.getY(1),6);
 }
}
let cave;
for(let i=-50;i<=50;i++){
 const r=landformForChunk(seed,i*4,-4,15);
 if(r?.kind==='cave'){cave=r;break;}
}
assert.ok(cave);
const x=cave.centerX,z=cave.centerZ,cx=Math.floor(x/15),cz=Math.floor(z/15);
map.ensureData(cx,cz);
const idx=(z-15*cz)*15+(x-15*cx);
const roof=stageCrater(map,x*4+.5,z*4+.5,10,16,true);
assert.ok(roof.breached.has(chunkKeyOf(cx,cz)));
for(const g of roof.byChunk.values())map.digCells(g.cx,g.cz,g.cells);
assert.equal(map.breachRoof(cx,cz,idx),false);
saveWorldState({seed,...map.exportPersistState(),placedObjects:[],enemyWalls:[],markers:[]});
const restored=loadWorldState(seed);
for(const loaded of [false,true]){
 const m=new RasterMap(seed);
 if(loaded)m.ensureData(cx,cz);
 m.importPersistState(restored);m.ensureData(cx,cz);
 assert.ok(Number.isNaN(m.getChunkData(cx,cz).caveCap[idx]));
 assert.equal(m.levelAtWorld(x*4,z*4),16);
}
console.log('PASS meteor schedule, locked coordinates, ship armor/shield and lethal hits, sky reset, persisted roof holes and ground',{storms,hit,near,far});
`;
const result=await build({stdin:{contents:code,loader:'ts',resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'disaster-test').slice(0,1200));process.exitCode=1;}
