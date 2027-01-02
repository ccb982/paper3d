// node scripts/regional-terrain-fx-test.mjs
// Verify the link between real terrain data, the released Studio catalogue
// and game events independently of WebGL frame rate and culling.
import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {RegionalTerrainFx} from './src/services/fx/RegionalTerrainFx';
import {RegionalEncounter} from './src/modes/world/RegionalEncounter';
import {InteriorBatch} from './src/services/map/decor/InteriorBatch';
import {squall} from './src/services/render/BlizzardWeather';
import {advanceSimClock} from './src/services/SimClock';
import {ventOffset} from './src/services/map/RegionalFinish';
import {RasterMap} from './src/services/map/RasterMap';
import {SceneFirePool} from './src/services/fx/SceneFirePool';
import {generateChunk} from './src/services/map/ChunkGenerator';
import {regionNames} from './src/services/map/RegionStyle';
import {buildTileRenderConfig} from './src/services/map/TileRenderConfig';
import {groupByKey} from './src/services/map/TileGroups';
import {worldBlockKey} from './src/services/map/WaterSurface';
import {fixtureShadows} from './src/services/map/decor/PropShadows';
import catalog from './src/fx/studio-v7/catalog.json';

const registered=new Set(catalog.project.groups.filter(g=>g.id.startsWith('terrain-')).map(g=>g.id));
const found=new Set(), played=[],handles=new Set();
const fx={spawn(s){
  assert.equal(s.kind,'studio');
  assert.ok(registered.has(s.groupId),s.groupId);
  assert.ok([s.x,s.y,s.z,s.scale,s.seed].every(Number.isFinite));
  const name=s.groupId.slice(8);
  found.add(s.groupId);played.push({name,...s});
  const h={active:true,sustain:s.sustain,setPosition(){},dispose(){this.active=false;handles.delete(h)}};
  handles.add(h);return h;
}};
const vis={intersectsSphere:()=>true},hidden={intersectsSphere:()=>false};
let key='siesta',level=0,roof=false,loaded=true,ice=false,patched=false,clock=0;
const cd={landform:true,groupKey:key,blockTypes:new Uint8Array(225),finishHints:new Uint16Array(225),levels:new Uint8Array(3600)};
const map={worldSeed:417,getChunkData:(a,b)=>loaded&&a===-1&&b===-1?cd:undefined,underRoof:()=>roof,
  surfaceHeightAt:()=>level,iceLevel:()=>ice?3:undefined,isLevelPatched:()=>patched,tileDefAt:()=>({id:cd.blockTypes[112]})};
const point={x:-30,y:0,z:-30};
const env=new RegionalTerrainFx(map,()=>3);
function age(dt){clock+=dt;advanceSimClock(dt);for(const h of handles)if(!h.sustain)h.dispose();}
function show(dt=.5,camera=vis){age(dt);env.present(dt,fx,camera,point,[]);}
function wipe(){env.clear();assert.equal(handles.size,0);played.length=0;}
function select(k,id,hint=0){
  wipe();cd.groupKey=k;cd.blockTypes.fill(id);cd.finishHints.fill(hint);
}
select('siesta',13);cd.finishHints[112]=0x5b00;
show();show(2);
const vent=played.find(r=>r.name==='siesta-simmer');
assert.ok(vent);
assert.equal(vent.x,-30+ventOffset(0x5b));assert.equal(vent.z,-30+ventOffset(5));
assert.ok(played.some(r=>r.name==='siesta-fume'&&r.x===vent.x&&r.z===vent.z));
patched=true;show();assert.equal(handles.size,0);patched=false;
select('kjerag',14,1);show();
assert.ok(played.some(r=>r.name==='kjerag-snow'));assert.ok(handles.size<=6);
point.x+=1.6;show();env.powder(point);assert.ok(played.some(r=>r.name==='kjerag-step'));
squall.value.y=.74;show();assert.equal(handles.size,0);squall.value.y=0;show();
assert.ok(handles.size>0);roof=true;show();assert.equal(handles.size,0);roof=false;
show();show(.5,hidden);assert.equal(handles.size,0);
loaded=false;show();assert.equal(handles.size,0);loaded=true;
select('rim',17);show();show(2);assert.ok(played.some(r=>r.name==='rim-leaves'));
select('rim',19);show();show(2);assert.ok(played.some(r=>r.name==='rim-dust'));
select('iberia',4,16);ice=true;show();show(2);assert.equal(played.length,0);
ice=false;show();show(2);assert.ok(played.some(r=>r.name==='iberia-spray'&&r.y>3));
select('aegir',4);show();show(2);assert.ok(played.some(r=>r.name==='aegir-air'&&r.y<3));
level=4;show();show(2);assert.equal(handles.size,0);level=0;
wipe();

// The site selection, collision timing and fire propagation run without a
// renderer. Only replace the GPU handoff and record the real spawn requests.
InteriorBatch.prototype.finish=function(){return new THREE.Group()};
const scene=new THREE.Scene(),p={x:30,y:0,z:30},foe={position:{x:29,y:0,z:34},
  entity:{id:3},lifeState:'active',camp:'enemy',terrainTempo:1};
let site,ground=0,cut=Infinity;const fires=[];
const w={scene,player:{position:p},swarm:{count:0,pool:{count:0}},notice(){},
  host:{createPropBody(){return ++ground},destroyGround(){--ground}},
  entities:{fillBasesInto(out){out.length=0;out.push(foe)}},
  raster:{...map,getChunkData:(x,z)=>!x&&!z?{regionalSites:[site],levels:cd.levels}:undefined,
    surfaceHeightAt:(x,z)=>z>=cut?-5:0,canApproach:()=>true},
  chunks:{queryPropsNear:()=>null,water:{blockLevelOf:k=>k===worldBlockKey(7,8)?.28:undefined}},
  fires:{ignite(...args){fires.push(args)}}};
for(const kind of [...regionNames,'leithanien','siesta','pithead']){
  site={index:112,kind,dx:0,dz:1,y:0,reach:8};
  const a=new RegionalEncounter(w);
  const tick=dt=>{age(dt);a.scan(dt,true);a.present(dt,fx,vis);};
  p.x=30;p.z=30;foe.position.x=29;played.length=0;fires.length=0;
  tick(.01);
  if(kind==='siesta'){
    if(found.has('terrain-siesta-eruption'))cut=35;
    const target={x:30,y:.54,z:30};
    a.onShot({...target,x:27},target);a.onShot({...target,x:27},target);
    for(let i=0;i<7;i++)tick(.2);
    assert.equal(fires.length,0);
    assert.equal(played.filter(r=>r.name==='siesta-pressure').length,1);
    assert.equal(played.filter(r=>r.name==='siesta-fault').length,cut===35?3:5);
    tick(.2);
    assert.equal(played.filter(r=>r.name==='siesta-eruption').length,1);
    assert.equal(fires.length,cut===35?3:5);
    assert.ok(fires.every(f=>f[2]<cut&&f[6]===3));
    tick(3.1);assert.equal(played.at(-1).name,'siesta-cooling');
  }else if(kind==='aegir'){
    tick(1.01);foe.position.x+=.6;tick(.15);tick(1);tick(.99);
    assert.equal(played.filter(r=>r.name==='aegir-scan').length,3);
    assert.equal(played.filter(r=>r.name==='aegir-echo').length,1);
  }else if(kind==='leithanien'){
    const fast=!found.has('terrain-leithanien-fast');
    p.x=fast?29:31;p.z=31;tick(.53);
    assert.equal(foe.terrainTempo,fast?1.2:.8);
    tick(.71);
    assert.equal(played.filter(r=>r.name==='leithanien-'+(fast?'fast':'slow')).length,fast?2:1);
    p.x=30;p.z=34.88;tick(.28);
    assert.ok(played.some(r=>r.name==='leithanien-focus'&&r.space==='upright'));
    tick(2.74);assert.ok(played.some(r=>r.name==='leithanien-concord'&&r.space==='ground'));
  }else{
    tick(1.7);assert.ok(a.interact(),kind);tick(.24);
    if(kind==='pithead'){
      tick(3.63);assert.ok(played.some(r=>r.name==='rim-hoist'&&r.y>3));
      tick(.4);assert.equal(played.filter(r=>r.name==='rim-hoist').length,1);
    }
    if(kind==='kjerag'){
      assert.equal(ground,1);tick(5.64);assert.equal(ground,1);
      tick(.2);assert.equal(ground,0);tick(1.5);
      assert.equal(played.filter(r=>r.name==='kjerag-thaw').length,1);
    }
    if(kind==='iberia'){
      assert.ok(played.some(r=>r.name==='iberia-guide'));
      cut=33;tick(.4);assert.ok(![...a.live.values()][0].part.visible);cut=Infinity;
    }
  }
  a.leave();assert.equal(ground,0);assert.equal(handles.size,0);assert.equal(scene.children.length,0);
  a.dispose();
}
{
  const raster=new RasterMap(417),pool=new SceneFirePool();
  for(let cx=-2;cx<1;cx++)for(let cz=4;cz<=6;cz++)raster.ensureData(cx,cz);
  const a=new RegionalEncounter({...w,raster,fires:pool});
  p.x=-50.5;p.y=0;p.z=346.5;played.length=0;
  const tick=()=>{age(.125);a.scan(.125,true);a.effects.present(.125,fx,vis,p,a.live.values());pool.update(.125,null);};
  tick();
  raster.digCells(-1,5,[{lx:9,lz:46,layers:2}]);assert.ok(a.breach(p.x,p.z));
  for(let i=0;i<32;i++)tick();
  assert.ok(played.some(r=>r.name==='siesta-lava'&&r.space==='upright'));
  const spark=played.find(r=>r.name==='siesta-kindle');
  assert.ok(spark&&spark.space==='ground'&&pool.touchActor(spark.x,spark.y,spark.z)===1);
  a.dispose();pool.clear();assert.equal(handles.size,0);
}
assert.deepEqual([...found].sort(),[...registered].sort());
const places=[[-462,322],[338,-634],[-46,342],[358,850],[46,-942],[-566,-846],[278,126],[-822,1054]];
let vents=0;
for(const [j,[x,z]] of places.entries()){
  const a=Math.floor(x/60),b=Math.floor(z/60),data=generateChunk(417,a,b);
  assert.equal(data.groupKey,regionNames[j]);assert.ok(data.finishHints);
  const tex=buildTileRenderConfig(data,groupByKey(data.groupKey).palette).tileIds;
  assert.equal(tex.image.data.length,225*4);
  for(let i=0;i<225;i++){
    const id=data.blockTypes[i],v=data.finishHints[i]>>8;
    assert.equal(tex.image.data[i*4],id);
    assert.equal(tex.image.data[i*4+3],v);
    if(!v)continue;
    assert.equal(data.groupKey,'siesta');assert.ok(!data.building?.reserved[i]);
    vents++;
  }
  const shadows=fixtureShadows(data);assert.ok(shadows.length);
  assert.ok(shadows.every(o=>Object.values(o).every(Number.isFinite)));
}
assert.ok(vents>0);
console.log('PASS regional terrain and Studio triggers',{groups:found.size,bookmarks:places.length,vents});
`;
const out=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',
  format:'esm',loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},write:false});
try {await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain-fx-test').slice(0,1200));process.exitCode=1}
