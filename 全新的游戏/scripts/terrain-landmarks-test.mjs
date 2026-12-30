import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {is325Chunk,field325Corner,seedHas325} from './src/services/map/TerrainPresets';
import {LAND_WEIGHTS,pickLandform,riverColumn} from './src/services/map/LandformDistribution';
import {landformForChunk} from './src/services/map/WorldLandforms';
import {generateChunk} from './src/services/map/ChunkGenerator';
import {RasterMap} from './src/services/map/RasterMap';
import {PassTable} from './src/systems/swarm/nav/PassTable';
import {locateChest} from './src/systems/world/WorldChests';
import {chestSiteHeight} from './src/services/map/ExplorationTerrain';
import {buildCaveCaps,caveUndersideY} from './src/services/map/decor/CaveCap';
import {coarseTerrainSnapshot} from './src/services/map/CoarsePatch';
import {shipGroundSupport} from './src/services/ship/DockResolver';
import {TILE_CAVE_PLATFORM} from './src/services/map/Tiles';
assert.equal(Object.values(LAND_WEIGHTS).reduce((a,b)=>a+b,0),100);
let quotaSamples=0;
for(const seed of [417,777,1188,777777]){
 for(const [ax,az] of [[0,0],[-2,-1],[3,-4]]){
   let count=0,coords=[];
   for(let cz=az*40;cz<(az+1)*40;cz++)for(let cx=ax*40;cx<(ax+1)*40;cx++)if(is325Chunk(seed,cx,cz,2)){
    count++;coords.push([cx,cz]);
    assert.equal(generateChunk(seed,cx,cz,2).presetKey,'field325');
   }
   assert.equal(count,52);
   for(const [x,z] of coords)for(const [a,b] of coords)if(x!==a||z!==b)assert.ok(Math.max(Math.abs(x-a),Math.abs(z-b))>=4);
   quotaSamples+=count;
 }
}
let actual=0;
for(let cz=0;cz<40;cz++)for(let cx=0;cx<40;cx++){
 const d=generateChunk(417,cx,cz,2);
 if(d.presetKey==='field325')actual++;
 else assert.ok(d.landform,'325 reserve hid real terrain');
}
assert.equal(actual,52);
assert.equal(generateChunk(132540,13,-5,2).presetKey,'field325');
const distribution={},dry={};
for(let rx=-200;rx<200;rx++)for(let rz=-200;rz<200;rz++){
 const k=pickLandform(417,rx,rz);distribution[k]=(distribution[k]??0)+1;
 if(!riverColumn(417,rx))dry[k]=(dry[k]??0)+1;
}
const sum=Object.values(dry).reduce((a,b)=>a+b,0);
for(const [k,v] of Object.entries(LAND_WEIGHTS))assert.ok(Math.abs(dry[k]/sum*100-v)<.65,k);
const targets={cave:0,abyss:0,gorge:0,ruins:0,dunes:0,river:0},boxes={cave:0,abyss:0,gorge:0,ruins:0},special=0;
let secure=0,total=0,caveRegions=0,realMeshes=0,gorgeRegions=0;
for(let seed=417;seed<1230;seed+=101)for(let rx=-7;rx<=7;rx++)for(let rz=-7;rz<=7;rz++){
 const region=landformForChunk(seed,rx*4,rz*4,15);if(!region)continue;
 const k=region.kind;
 if(k==='gorge'&&!region.hasRiver){
   gorgeRegions++;
   const n=60,x0=rx*n,z0=rz*n;
   const cells=Array.from({length:n*n},(_,i)=>region.sample(x0+i%n,z0+Math.floor(i/n)));
   const center=(region.centerZ-z0)*n+region.centerX-x0;
   assert.ok(cells[center].height<=-12,'gorge no negative floor');
   const reachable=new Set([center]);
   for(const i of reachable)for(const j of [i%n>0?i-1:-1,i%n<n-1?i+1:-1,i>=n?i-n:-1,i<(n-1)*n?i+n:-1]){
     if(j<0||reachable.has(j)||Math.abs(cells[i].height-cells[j].height)>.5)continue;
     reachable.add(j);
   }
   const exits=new Set();
   for(const i of reachable){
     if(i%n===0)exits.add('W');if(i%n===n-1)exits.add('E');
     if(Math.floor(i/n)===0)exits.add('N');if(Math.floor(i/n)===n-1)exits.add('S');
   }
   assert.ok(exits.size>=2,'dry gorge routes blocked '+[seed,rx,rz,exits.size]);
 }
 if(k==='cave'){
   caveRegions++;
   const n=60,x0=rx*n,z0=rz*n;
   const cells=Array.from({length:n*n},(_,i)=>region.sample(x0+i%n,z0+Math.floor(i/n)));
   const center=(region.centerZ-z0)*n+region.centerX-x0;
   assert.equal(cells[center].height,-6);
   assert.ok(cells.filter(c=>c.cap!==undefined).length>180,'not a chamber complex');
   const reachable=new Set([center]);
   for(const i of reachable)for(const j of [i%n>0?i-1:-1,i%n<n-1?i+1:-1,i>=n?i-n:-1,i<(n-1)*n?i+n:-1]){
     if(j<0||reachable.has(j)||Math.abs(cells[i].height-cells[j].height)>.5)continue;
     reachable.add(j);
   }
   const entries=new Set();
   for(const i of reachable)if(cells[i].surface==='caveFloor'&&cells[i].cap===undefined){
     if(i%n<4)entries.add('W');if(i%n>=n-4)entries.add('E');
     if(Math.floor(i/n)<4)entries.add('N');if(Math.floor(i/n)>=n-4)entries.add('S');
   }
   assert.ok(entries.size>=2,'missing real exits '+[seed,rx,rz,entries.size]);
   for(const [i,c] of cells.entries())if(c.cap!==undefined){
     assert.ok(c.ceiling-c.height>=3.5&&c.cap-c.ceiling>=5,'bad clearance/thickness');
     assert.ok(reachable.has(i),'isolated cave floor '+[seed,rx,rz,i%60,Math.floor(i/60),c.height,JSON.stringify(c)]);
   }
 }
 if(!(k in targets)||targets[k]>=9)continue;
 targets[k]++;
 const raster=new RasterMap(seed),cx=rx*4,cz=rz*4;
 for(let j=0;j<4;j++)for(let i=0;i<4;i++)raster.ensureData(cx+i,cz+j);
 const found=[];
 for(let dz=0;dz<2;dz++)for(let dx=0;dx<2;dx++){
   const c=locateChest(raster,seed,rx*2+dx,rz*2+dz);
   if(!c)continue;
   if(!(k in boxes)){const house=region.sample(Math.floor(c.x/4),Math.floor(c.z/4));assert.ok(house.chest&&house.roofMaterial==='brick','chest outside house '+k);}
   assert.equal(chestSiteHeight(raster,c.x,c.z),c.y);
   assert.equal(c.id,'world_chest:'+c.rx+','+c.rz);
   assert.deepEqual(locateChest(raster,seed,c.rx,c.rz),c);
   if(k==='cave'){assert.ok(c.y<=-4);assert.ok(raster.surfaceHeightAtFor(c.x,c.z,Infinity)-c.y>10);}
   if(k==='abyss')assert.ok(c.y<-34);
   if(k==='gorge')assert.ok(c.y<=-6);
   found.push(c);if(k in boxes)boxes[k]++;total++;if(c.kind==='kaltsit')secure++;
 }
 if(k in boxes)assert.ok(found.length>0,k+' lacks chest area '+[seed,rx,rz]);
 if(k==='cave'&&realMeshes<3){
   const x=region.centerX*4+2,z=region.centerZ*4+2,mx=Math.floor(x/60),mz=Math.floor(z/60),d=raster.getChunkData(mx,mz);
   const roof=buildCaveCaps(mx,mz,seed,d.caveCap,new THREE.MeshBasicMaterial(),d.caveCeil);
   assert.ok(roof?.physics.indices.length>0);
   const vi=(Math.floor(z/4)-mz*15)*15+Math.floor(x/4)-mx*15;
   const floor=raster.heightAt(x,z),upper=raster.surfaceHeightAtFor(x,z,Infinity);
   assert.ok(floor===-6&&upper===d.caveCap[vi]&&shipGroundSupport(raster,x,z,0).center===upper);
   assert.ok(caveUndersideY(upper,x,z,seed,d.caveCeil[vi])-floor>=3.2);
   const coarse=coarseTerrainSnapshot(d),li=(Math.floor(z)-mz*60)*60+Math.floor(x)-mx*60;
   assert.equal(coarse.heights[li],upper);assert.equal(coarse.blockTypes[vi],TILE_CAVE_PLATFORM.id);
   assert.equal(d.heights[li],floor);
   assert.ok(roof.mesh.geometry.boundingSphere.radius>10);
   const tab=new PassTable();tab.build(raster,rx*240+120,rz*240+120,120);
   for(const c of found)assert.ok(tab.reachable(rx*240+2,rz*240+2,c.x,c.z),'chest no real route');
   realMeshes++;
 }
}
assert.ok(caveRegions>100&&realMeshes===3&&secure>0&&secure<total);
console.log('PASS 325 exact quota and distributions',{quotaSamples,actual,percent:actual/1600*100,distribution});
console.log('PASS cave structures and landmark chest placements',{caveRegions,gorgeRegions,realMeshes,targets,boxes,secure,total});
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'landmark').slice(0,1600));process.exitCode=1;}

