import { build } from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {landformForChunk} from './src/services/map/WorldLandforms';
import {regionFor,regionNames} from './src/services/map/RegionStyle';
import {groupByKey} from './src/services/map/TileGroups';
import {generateChunk} from './src/services/map/ChunkGenerator';
import {is325Chunk} from './src/services/map/TerrainPresets';
import {routePlan} from './src/services/map/LandformRoutes';
import {regionalSites} from './src/services/map/RegionalSites';
import {buildTileRenderConfig} from './src/services/map/TileRenderConfig';
import {assembleArchitecture} from './src/services/map/decor/RegionalArchitecture';
import {deviceBatches} from './src/services/map/decor/RegionalFixtures';
import {InteriorBatch} from './src/services/map/decor/InteriorBatch';
import {RegionalEncounter} from './src/modes/world/RegionalEncounter';
import {attackInterval,queryFinalStats} from './src/services/combat/FinalStats';
import {effectSystem} from './src/services/combat/EffectSystem';
import {SceneFirePool} from './src/services/fx/SceneFirePool';

const coverage=new Set(),devices=new Set(),structures=new Set(),samples=new Set();
let mines=0,clocks=0,pits=0,courts=0;
const seed=417;
for(let rx=-10;rx<=10;rx++)for(let rz=-9;rz<=9;rz++){
  const reg=landformForChunk(seed,rx*4,rz*4,15);
  if(!reg)continue;
  const key=regionFor(reg.kind,reg.hasRiver);
  const data=routePlan(seed,rx,rz,60,reg);
  const plan=regionalSites(data.cells,60,key,seed,rx,rz,reg.kind);
  const special=i=>is325Chunk(seed,rx*4+Math.floor(i%60/15),rz*4+Math.floor(i/900),2);
  if(reg.kind==='abyss'){
    pits++;assert.equal(key,'rim');
    const lifts=[...plan.values()].filter(s=>s.kind==='pithead');
    assert.ok(lifts.length>=2&&lifts.length<=4);
    for(const d of lifts){
      const edge=data.cells[d.index+d.dx+60*d.dz];
      assert.ok(d.y-edge.height>=d.reach&&d.reach>=2&&data.access[d.index]);
      assert.ok(!data.cells[d.index].chest&&!special(d.index)&&!special(d.index+d.dx+60*d.dz));
    }
    const ore=[...plan.extras].filter(([,s])=>s.part==='ore');
    assert.equal(ore.length,7);
    for(const [i,t] of plan.extras){
      const c=data.cells[i];
      assert.ok(!special(i)&&!c.chest&&c.surface!=='trail'&&c.cap===undefined);
      if(t.part==='ore')assert.ok(data.access[i]&&c.height<-14,'unreachable ore '+[rx,rz,i]);
    }
  }
  if(reg.kind==='karst'){
    assert.equal(key,'leithanien');
    for(const d of plan.values())if(d.kind==='leithanien'){
      courts++;
      for(let u=-1;u<=1;u++)for(let v=0;v<=2;v++){
        const i=d.index+v*(d.dx+60*d.dz)+u*(d.dz-60*d.dx);
        assert.equal(data.cells[i].height,d.y);
        assert.ok(!special(i)&&plan.reserved.has(i)&&!data.cells[i].chest);
      }
    }
  }
  if(reg.deepMine){
    mines++;
    const levels={cart:-18,winch:-30,fan:-42,survey:-6};
    for(const [kind,y] of Object.entries(levels)){
      const d=[...plan.values()].find(p=>p.kind===kind);
      assert.ok(d&&d.y===y,kind);
      assert.ok(data.access[d.index],kind+' disconnected');
    }
    assert.equal(data.cells.filter(c=>c.mine?.part==='ore').length,2);
    assert.equal(data.cells.filter((c,i)=>c.height===-42&&!data.access[i]).length,0);
    for(const c of data.cells)if(c.mine)assert.ok(c.cap>=c.ceiling+5&&c.ceiling>=c.height+4);
  }
  const tag=key+'/'+reg.kind+(reg.deepMine?'/mine':'');
  if(samples.has(tag)&&structures.has(key))continue;
  samples.add(tag);
  for(let a=0;a<4;a++)for(let b=0;b<4;b++){
    const cd=generateChunk(seed,rx*4+a,rz*4+b);
    if(cd.presetKey==='field325')continue;
    assert.equal(cd.groupKey,key);
    if(!coverage.has(key)){
      const mat=buildTileRenderConfig(cd,groupByKey(key).palette);
      assert.equal(mat.regionIndex,regionNames.indexOf(key)+1);
      assert.ok(mat.base.every(Number.isFinite));
      coverage.add(key);
    }
    if(cd.building?.facades?.length){
      structures.add(key);
      const batch=assembleArchitecture(cd);
      assert.ok(batch.solid.position.length&&batch.solid.position.every(Number.isFinite));
      for(const f of cd.building.facades)if(key==='victoria'&&f.opening===5.5&&f.middle)clocks++;
    }
    for(const t of cd.regionalSites??[]){
      assert.ok(cd.building.reserved[t.index]);
      if(t.kind==='iberia'||t.kind==='kjerag')structures.add(t.kind);
      const parts=deviceBatches(t);
      for(const p of [parts.base,parts.mover]){
        assert.ok(p.solid.position.length&&p.solid.position.every(Number.isFinite));
      }
      if(t.kind==='iberia'){
        const i=(15*b+Math.floor(t.index/15))*60+15*a+t.index%15;
        for(let j=1;j<t.reach/4;j++){
          const c=data.cells[i+j*(t.dx+60*t.dz)];
          assert.equal(c.surface,'water');assert.equal(c.height,-8.5);
        }
      }
      devices.add(t.kind);
    }
  }
}
assert.equal(coverage.size,8);assert.equal(structures.size,8);
assert.equal(devices.size,13);assert.ok(devices.has('pithead'));assert.ok(mines>=10&&clocks>=4);
assert.ok(!generateChunk(417,2,1,1).regionalSites);

// Headless logic test. The atlas uses canvas. Geometry was inspected above,
// replace only its final GPU handoff. Test real streaming and prompt selection.
InteriorBatch.prototype.finish=function(){return new THREE.Group()};
const scene=new THREE.Scene(),p={x:30,y:0,z:30},hits=[],notes=[];
const e={entity:{id:42},position:{x:29,y:0,z:34},lifeState:'active',camp:'enemy',receiveImpact:i=>hits.push(i),terrainTempo:1};
let site,body=0;
const hosts=new Set(),fires=new SceneFirePool();
const levels=new Uint8Array(3600);
const world={scene,player:{position:p,hp:100,maxHp:100,attackSpeed:0},host:{
  createPropBody(){hosts.add(++body);return body},destroyGround(id){assert.ok(hosts.delete(id))}},
  entities:{fillBasesInto(out){out.length=0;out.push(e)}},swarm:{count:0,pool:{count:0}},
  raster:{getChunkData(a,b){if(!a&&!b)return {regionalSites:[site],levels}},surfaceHeightAt:()=>0,canApproach:()=>true},

  chunks:{queryPropsNear:()=>({x:39,y:0,z:30})},fires,notice:n=>notes.push(n)};
for(const kind of devices){
  const a=new RegionalEncounter(world);
  site={kind,index:112,dx:0,dz:1,y:0,reach:8};
  p.x=30;p.z=30;p.y=0;e.position.x=29;
  a.scan(.016,false);assert.equal(a.prompt,'');
  p.y=6;a.scan(.016,true);assert.equal(a.prompt,'');
  p.y=0;a.scan(.016,true);
  const d=[...a.live.values()][0];
  assert.equal(scene.children.length,1);
  if(kind==='leithanien'){
    p.x=29;p.z=31;a.scan(.6,true);assert.equal(e.terrainTempo,1.2);
    a.scan(8.1,true);assert.equal(e.terrainTempo,1);
    p.x=31;a.scan(12.1,true);a.scan(.6,true);assert.equal(e.terrainTempo,.8);
    const player=world.player;
    p.x=30;p.z=34.88;a.scan(1.7,true);
    p.x+=.6;a.scan(.5,true);a.scan(1.4,true);assert.equal(player.attackSpeed,0);
    player.airborne=true;a.scan(1.5,true);player.airborne=false;
    a.scan(1.6,true);a.scan(1,false);a.scan(2.99,true);assert.equal(player.attackSpeed,0);
    a.scan(.02,true);assert.equal(player.attackSpeed,20);assert.equal(player.effects.length,1);
    assert.equal(attackInterval(queryFinalStats(player),.9),.75);
    effectSystem.tickEntity(player,30.01);assert.equal(player.attackSpeed,0);
    a.scan(30.01,true);assert.equal(player.attackSpeed,0); // still resting
    p.z=36.5;a.scan(30,true);p.z=34.88;a.scan(3,true);assert.equal(player.attackSpeed,20);
    a.leave();a.scan(.2,true);assert.equal([...a.live.values()][0].s.rest,59.8);
    effectSystem.tickEntity(player,30.01);
  }else if(kind==='aegir'){
    a.scan(1.1,true);e.position.x+=.5;a.scan(.15,true);assert.equal(d.s.mode,1);
  }else if(kind==='siesta'){
    a.onShot({x:25,y:.5,z:30},{x:28,y:.5,z:30});
    assert.equal(d.s.armed,0);
    a.onShot({x:25,y:.5,z:30},{x:36,y:.5,z:30});
    a.scan(.02,true);assert.equal(fires.size,0);
    a.scan(1.51,true);assert.equal(fires.burningCount,5);
    fires.update(3.1,null);assert.equal(fires.burningCount,0);
    a.scan(.2,true);assert.equal(fires.burningCount,0);
  }else{
    assert.ok(a.prompt&&a.interact(),kind);
    a.scan(.2,true);
    if(kind==='pithead'){
      const bottom=d.part.position.y;assert.ok(bottom<-7&&d.heat.visible);
      a.scan(3.5,true);assert.ok(d.part.position.y>2&&d.heat.scale.y<3&&!a.interact());
      a.scan(5.4,true);assert.ok(d.part.position.y<-7&&!a.interact());
      a.scan(3,true);assert.ok(a.interact());
    }
    if(kind==='victoria')assert.ok(notes.at(-1).includes('敌军'));
    if(kind==='rim'||kind==='survey')assert.ok(notes.at(-1).includes('东'));
    if(kind==='columbia')assert.equal(hits.length,1);
    if(kind==='iberia')assert.equal(d.part.visible,true);
    if(kind==='kjerag'){
      assert.ok(a.nearHeater(30,0,30)&&!a.nearHeater(30,6,30));
      assert.equal(hosts.size,1);a.scan(6,true);assert.equal(hosts.size,0);
      a.scan(18,true);assert.equal(a.nearHeater(30,0,30),false);
    }
    if(kind==='winch'||kind==='cart'){
      a.scan(1.3,true);assert.equal(hosts.size,kind==='cart'?1:0);
      a.leave();a.scan(.3,true);assert.equal(a.interact(),false);
    }
  }
  a.dispose();assert.equal(e.terrainTempo,1);assert.equal(scene.children.length,0);assert.equal(hosts.size,0);
}
console.log('PASS regional scenes',{regions:coverage.size,architecture:structures.size,devices:devices.size,mines,pits,courts,clocks});
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',
format:'esm',loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},write:false});
try {await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'regional-test').slice(0,1000));process.exitCode=1}
