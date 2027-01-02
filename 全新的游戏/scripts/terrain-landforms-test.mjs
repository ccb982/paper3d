// node scripts/terrain-landforms-test.mjs
import { build } from 'esbuild';
const source = String.raw`
import assert from 'node:assert/strict';
import { createNewSession } from './src/core/Session';
import { SaveSystem } from './src/core/SaveSystem';
import { generateChunk, registerSpecialLayout, BLOCKS_PER_SIDE, BLOCK_SIZE } from './src/services/map/ChunkGenerator';
import { setTestPreset, field325Corner } from './src/services/map/TerrainPresets';
import { landformForChunk, REGION_CHUNKS, RIVER_DATUM } from './src/services/map/WorldLandforms';
import { RasterMap } from './src/services/map/RasterMap';
import { finalRuling } from './src/services/map/Refinements';
import { resolveDockSpawn } from './src/services/ship/DockResolver';
import { PassTable } from './src/systems/swarm/nav/PassTable';
import { locateRelay, RelayField } from './src/systems/world/RelayField';
import { locateChest } from './src/systems/world/WorldChests';

let record;
globalThis.localStorage = { getItem:()=>record, setItem:(_,v)=>{record=v;} };
const session = createNewSession(417);
SaveSystem.save(session);
assert.equal(SaveSystem.load().meta.terrainVersion, 2);
delete session.meta.terrainVersion;
SaveSystem.save(session);
const old = SaveSystem.load();
const classic = new RasterMap(417,old.meta.terrainVersion ?? 1);
classic.ensureData(-8,-12);
assert.deepEqual(classic.getChunkData(-8,-12),generateChunk(417,-8,-12,1));
assert.equal(generateChunk(132540,-8,2).presetKey,'field325');
setTestPreset('lake');
assert.deepEqual(generateChunk(417,-8,-12),generateChunk(417,-8,-12,1));
setTestPreset(null);
const stable = generateChunk(417,-8,-12);
generateChunk(123,-9,-12); generateChunk(418,-7,-12);
assert.deepEqual(generateChunk(417,-8,-12),stable);
assert.ok(stable.landform||stable.presetKey==='field325');

// 改区块大小和材质的替身。首选区不可用时才换区，区块未就绪时不能抢先换点。
const ground = { siteHeightAt: () => 0,chestSiteHeightAt:()=>0 };
const a = locateRelay(ground,417,-1,3);
const first = (x,z)=>Math.floor(x/60)===Math.floor(a.x/60) && Math.floor(z/60)===Math.floor(a.z/60);
assert.equal(locateRelay({siteHeightAt:(x,z)=>first(x,z)?undefined:0},417,-1,3),null);
const b = locateRelay({siteHeightAt:(x,z)=>first(x,z)?null:8},417,-1,3);
assert.equal(b.id,a.id);
assert.equal(b.y,8);
assert.ok(!first(b.x,b.z));
assert.equal(locateChest(ground,417,-1,3).id,locateChest({siteHeightAt:()=>13,chestSiteHeightAt:()=>13},417,-1,3).id);

const span = REGION_CHUNKS * BLOCKS_PER_SIDE;
const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
const counts = {massif:0,gorge:0,mesa:0,ruins:0,river:0,karst:0,impact:0,dunes:0,lakeIsles:0,abyss:0,cave:0};
let minPeak=Infinity,maxPeak=0,cliffs=0,ramps=0,sites=0,raids=0,docks=0;
const sampleCount=Number(process.argv[2] || 5);
for (let rz=-4;rz<=24;rz++) for(let rx=-5;rx<=22;rx++) {
  const seed=417+(rz+4)*101, cx=rx*4, cz=rz*4;
  const region=landformForChunk(seed,cx,cz,BLOCKS_PER_SIDE);
  if(!region || field325Corner(seed,rx,rz)||counts[region.kind]>=sampleCount) continue;
  const kind=region.kind, tag=[kind,seed,rx,rz].join('/');
  const raster=new RasterMap(seed);
  const x0=rx*span*BLOCK_SIZE, z0=rz*span*BLOCK_SIZE;
  const xAt=i=>x0+2+(i%span)*4,zAt=i=>z0+2+Math.floor(i/span)*4;
  for(let j=3;j>=0;j--)for(let i=0;i<4;i++){
    raster.ensureData(cx+i,cz+j);
    const d=raster.getChunkData(cx+i,cz+j);
    assert.equal(d.presetKey,kind,tag);
    assert.equal(d.groupKey,raster.getChunkData(cx,cz+3).groupKey,tag);
  }
  counts[kind]++;
  const heights=[],materials=[];
  for(let i=0;i<span*span;i++){
    const x=xAt(i),z=zAt(i),h=raster.heightAt(x,z);
    const cell=region.sample(Math.floor(x/4),Math.floor(z/4));
    const caveFloor=region.deepMine && cell.surface==='caveFloor' && cell.cap!==undefined ? -42 : -6;
    assert.ok(Number.isFinite(h)&&h===cell.height && h>=(kind==='abyss'?-52:kind==='cave'?caveFloor:kind==='gorge'?-14:kind==='river'?RIVER_DATUM-2:-2) && h<=64,tag);
    heights.push(h);materials.push(cell.surface);
  }
  const top=Math.max(...heights), foot=0;
  const table=new PassTable();
  table.build(raster,x0+120,z0+120,120);
  const reaches=i=>table.reachable(xAt(foot),zAt(foot),xAt(i),zAt(i));
  const center=(region.centerZ-rz*span)*span+region.centerX-rx*span;
  for(let i=61;i<heights.length;i+=97){
    const p=resolveDockSpawn(raster,xAt(i),zAt(i));
    assert.ok(raster.canApproach(p.x,p.z),'isolated landing '+tag);
    assert.ok(table.reachable(xAt(foot),zAt(foot),p.x,p.z),'landing route '+tag);
    docks++;
  }
  for(let i=0;i<heights.length;i++){
    for(const [dir,delta] of [[0,1],[2,span]]){
      if((dir===0 && i%span===span-1) || i+delta>=heights.length)continue;
      const gap=heights[i+delta]-heights[i];
      if(gap<=0||materials[i]==='water'||materials[i+delta]==='water')continue;
      const x=xAt(i),z=zAt(i);
      const ruling=finalRuling(raster.chunkSource(Math.floor(x/60),Math.floor(z/60)),Math.floor(x/4),Math.floor(z/4),dir);
      if(gap>.6){
        const source=raster.chunkSource(Math.floor(x/60),Math.floor(z/60));
        const ramp=source.blockAt(Math.floor(x/4),Math.floor(z/4))?.rampDirs & (1<<dir);
        if(ramp){
          assert.equal(ruling,'weld',tag);
          assert.ok(table.canStep(x,z,dir===0?1:0,dir===2?1:0),tag);
          if(table.dropAt(x,z,dir===0?1:0,dir===2?1:0)>.6)
            assert.ok(table.climbAt(x,z,dir===0?1:0,dir===2?1:0),tag);
          ramps++;
          continue;
        }
        assert.equal(ruling,'cliff',tag);
        if(gap>2) {
          assert.equal(table.canStep(x,z,dir===0?1:0,dir===2?1:0),false,tag);
          cliffs++;
        }
      } else {
        assert.equal(ruling,'weld',tag);ramps++;
      }
    }
  }
  if(kind==='massif'){
    assert.ok(top>=48 && heights[center]===top,tag);
    assert.ok(reaches(center),'unreachable summit '+tag);
    minPeak=Math.min(minPeak,top);maxPeak=Math.max(maxPeak,top);
    for(let i=0;i<materials.length;i++) if(materials[i]==='trail'||materials[i]==='frost')
      assert.ok(reaches(i),'trail '+tag+' '+i);
  }
  if(kind==='mesa'){
    assert.equal(heights[center],7.5);
    assert.ok(reaches(center),'mesa '+tag);
    // 第一阶只有宽三格的主门、宽一格的后门。封住两处后不能从其他墙面上台。
    const doors = materials.flatMap((m,i)=>m==='paving'&&heights[i]===.5?[i]:[]);
    assert.equal(doors.length,4,tag);
    for(const i of doors) assert.ok(table.reachable(xAt(i),zAt(i),xAt(center),zAt(center)),tag);
    const exposed=new Set([foot]);
    for(const i of exposed) for(const [dx,dz] of dirs){
      const x=i%span+dx,z=Math.floor(i/span)+dz,j=z*span+x;
      if(x<0||z<0||x>=span||z>=span||exposed.has(j)||materials[j]==='paving'&&heights[j]<=3)continue;
      if(table.canStep(xAt(i),zAt(i),dx,dz))exposed.add(j);
    }
    assert.ok(!exposed.has(center),'wall leak '+tag);
  }
  if(kind==='ruins'){
    assert.ok(top>=12 && reaches(center),'plaza '+tag);
    const house=materials.findIndex((m,i)=>m==='timber'&&region.sample(Math.floor(xAt(i)/4),Math.floor(zAt(i)/4)).chest);
    assert.ok(house>=0 && reaches(house),'castle house '+tag);
    const c=region.sample(Math.floor(xAt(house)/4),Math.floor(zAt(house)/4));
    assert.equal(c.roofMaterial,'brick');assert.ok(c.cap>c.ceiling&&c.ceiling-c.height>=3);
  }
  if(kind==='gorge'){
    assert.ok(top>=18,tag);
    for(let i=0;i<materials.length;i++) if(materials[i]==='trail') assert.ok(reaches(i),'ledge '+tag);
    // 只沿谷底，在不借助外围平地的前提下抵达四个出口。
    const base=center;
    assert.ok(heights[base]<=(region.hasRiver?RIVER_DATUM-.5:-12),'reserved valley center '+tag);
    assert.ok(base>=0 && reaches(base),tag);
    const seen=new Set([base]), exits=new Set();
    for(const i of seen) for(const [dx,dz] of dirs){
      const x=i%span+dx,z=Math.floor(i/span)+dz,j=z*span+x;
      if(x<4||z<4||x>=span-4||z>=span-4||seen.has(j)||heights[j]>0||Math.abs(heights[j]-heights[i])>.5)continue;
      if(x===4||x===span-5)exits.add('x'+x);
      if(z===4||z===span-5)exits.add('z'+z);
      seen.add(j);
    }
    assert.equal(exits.size,4,'valley '+tag);
  }
  if(kind==='river'){assert.ok(region.hasRiver&&reaches(center),'river ford '+tag);assert.ok(materials.includes('water')&&materials.includes('turf'),tag);}
  const field = new RelayField(createNewSession(seed),raster);
  for(let dx=0;dx<2;dx++)for(let dz=0;dz<2;dz++){
    const n=locateRelay(raster,seed,rx*2+dx,rz*2+dz);
    const c=locateChest(raster,seed,rx*2+dx,rz*2+dz);
    assert.ok(n && (!c||Math.hypot(c.x-n.x,c.z-n.z)>=6),'site '+tag);
    if(c&&!['ruins','gorge','abyss','cave'].includes(kind)){const house=region.sample(Math.floor(c.x/4),Math.floor(c.z/4));assert.ok(house.chest&&house.roofMaterial==='brick','unexpected outdoor chest '+tag);}
    for(const p of [n,c].filter(Boolean)){
      assert.ok(table.reachable(xAt(foot),zAt(foot),p.x,p.z),'isolated site '+tag+' '+JSON.stringify(p));
      sites++;
    }
    const local=new PassTable();local.build(raster,n.x,n.z,28);
    for(let w=0;w<3;w++){
      let available=0;
      const ok=field.raid(n,w,(_,x,z)=>{if(!local.reachable(x,z,n.x,n.z))return false;available++;return true;});
      assert.ok(ok && available===2,'no spawning route '+tag+' '+JSON.stringify(n));
      raids++;
    }
  }
}
for(const n of Object.values(counts)) assert.equal(n,sampleCount);
registerSpecialLayout({match:()=>true,build:()=>({mode:'replace',roles:new Uint8Array(225)})});
assert.equal(generateChunk(417,-8,-12).presetKey,'special');
console.log('PASS terrain', {counts,minPeak,maxPeak,cliffs,ramps,sites,raids,docks});
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},
  loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try {
  await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
} catch(e) {
  console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain').slice(0,1300));
  process.exitCode=1;
}
