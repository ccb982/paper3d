import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import {landformForChunk,REGION_CHUNKS} from './src/services/map/WorldLandforms';
import {EXTRA_LANDFORM_NAMES} from './src/services/map/ExtraLandforms';
import {generateChunk,BLOCKS_PER_SIDE,BLOCK_SIZE} from './src/services/map/ChunkGenerator';
import {RasterMap} from './src/services/map/RasterMap';
import {PassTable} from './src/systems/swarm/nav/PassTable';
import {TILE_WATER} from './src/services/map/Tiles';
import {computeWaterOnly,computeTableGeometry} from './src/services/map/PatchCompute';
import {POS_Y_OFF,POS_Y_SPAN} from './src/services/map/FaceBuild';
import {ItemBase} from './src/entity/ItemBase';
import {EntityManager} from './src/entity/EntityManager';
const n=REGION_CHUNKS*BLOCKS_PER_SIDE, stats=Object.fromEntries(Object.keys(EXTRA_LANDFORM_NAMES).map(k=>[k,{regions:0,highest:0,minCoverage:1,meshes:0,waterTriangles:0,clearExits:0}]));
const neigh=(i)=>[i%n>0?i-1:-1,i%n<n-1?i+1:-1,i>=n?i-n:-1,i<(n-1)*n?i+n:-1].filter(j=>j>=0);
function flood(cells,start,valid){
 const seen=new Set([start]);
 for(const i of seen)for(const j of neigh(i))if(!seen.has(j)&&valid(i,j))seen.add(j);
 return seen;
}
function components(cells,match){
 const seen=new Set();let count=0;
 for(let i=0;i<cells.length;i++)if(!seen.has(i)&&match(cells[i])){
   const group=flood(cells,i,(_,j)=>match(cells[j]));for(const j of group)seen.add(j);
   if(group.size>=2)count++;
 }
 return count;
}
for(let seed=417;seed<=1124;seed+=101)for(let rz=-5;rz<=5;rz++)for(let rx=-5;rx<=5;rx++){
 const cx=rx*4,cz=rz*4,reg=landformForChunk(seed,cx,cz,BLOCKS_PER_SIDE);
 if(!reg||!(reg.kind in stats))continue;
 const kind=reg.kind,st=stats[kind],tag=[kind,seed,rx,rz].join('/');
 assert.equal(reg.hasRiver,false,tag);
 const x0=rx*n,z0=rz*n;
 const cells=Array.from({length:n*n},(_,i)=>reg.sample(x0+i%n,z0+Math.floor(i/n)));
 const center=(reg.centerZ-z0)*n+reg.centerX-x0;
 if(kind==='abyss')assert.ok(cells[center].height<=-44&&cells[center].height>=-52,tag);else assert.equal(cells[center].height,0,tag);
 const reachable=flood(cells,center,(i,j)=>Math.abs(cells[i].height-cells[j].height)<=.5);
 const exits=new Set();
 for(const i of reachable){
  if(i%n===3)exits.add('W');
  if(i%n===n-4)exits.add('E');
  if(Math.floor(i/n)===3)exits.add('N');
  if(Math.floor(i/n)===n-4)exits.add('S');
 }
 assert.ok(exits.size>=2,'no two approaches '+tag);
 st.regions++;st.clearExits+=exits.size;
 const top=Math.max(...cells.map(c=>c.height));
 st.highest=Math.max(st.highest,top);
 st.minCoverage=Math.min(st.minCoverage,reachable.size/(n*n));
 if(kind==='karst')assert.ok(top>=12&&components(cells,c=>c.height>=6)>=8,'not a stone forest '+tag);
 if(kind==='impact')assert.ok(top>=15&&cells.filter(c=>c.height>=6).length>=250,'missing crater rim '+tag);
 if(kind==='dunes')assert.ok(top>=4&&top<=9&&components(cells,c=>c.height>=3)>=4,'not a dune field '+tag);
 if(kind==='abyss'){assert.ok(cells.filter(c=>c.height<-30).length>=150 && Math.min(...cells.map(c=>c.height))<=-44,tag);assert.ok(cells.every(c=>c.surface!=='water'),tag);}
 if(kind==='lakeIsles'){
   const water=cells.filter(c=>c.surface==='water');
   assert.ok(water.length>=500&&water.some(c=>c.height===-2)&&water.some(c=>c.height===-.5),'lake has no shallows/depth '+tag);
   assert.ok(cells.some(c=>c.height>0&&c.surface==='turf'),tag);
 }
 // Material and shape are deterministic across chunk calls and independent load order.
 if(st.meshes>=3)continue;
 const raster=new RasterMap(seed);
 for(let dz=-1;dz<=4;dz++)for(let dx=-1;dx<=4;dx++)raster.ensureData(cx+dx,cz+dz);
 const table=new PassTable();table.build(raster,x0*4+120,z0*4+120,120);
 const xAt=i=>(x0+i%n+.5)*4,zAt=i=>(z0+Math.floor(i/n)+.5)*4;
 let passed=0;
 for(const i of reachable)if(i%n===3||i%n===n-4||Math.floor(i/n)===3||Math.floor(i/n)===n-4){
   if(table.reachable(xAt(center),zAt(center),xAt(i),zAt(i)))passed++;
 }
 assert.ok(passed>=4,'production navigation '+tag);
 // Choose the chunk with most high relief (or water in the lake) to exercise the actual render mesher.
 const score=(dx,dz)=>{
  let sum=0;
  for(let z=0;z<15;z++)for(let x=0;x<15;x++){
    const c=cells[(dz*15+z)*n+dx*15+x];
    sum+=kind==='lakeIsles'?(c.surface==='water'?1:0):kind==='abyss'?-c.height:c.height;
  }return sum;
 };
 let best=[0,0],max=-1;
 for(let dz=0;dz<4;dz++)for(let dx=0;dx<4;dx++){
  const val=score(dx,dz);if(val>max){max=val;best=[dx,dz];}
 }
 const [dx,dz]=best,mx=cx+dx,mz=cz+dz,read=(x,z)=>raster.getChunkData(x,z);
 const raw=generateChunk(seed,mx,mz);
 assert.equal(raw.presetKey,kind,tag);assert.deepEqual(generateChunk(seed,mx,mz),raw,tag);
 const g=computeTableGeometry(read,seed,mx,mz,new Uint8Array(3600),null,null,undefined,false,undefined,4,'none');
 assert.ok(g.top.indices.length>0&&g.top.vertices16.length>0,'no land mesh '+tag);
 if(kind==='lakeIsles'){
   const water=computeWaterOnly(read,seed,mx,mz);
   assert.ok(water.indices.length>0&&water.vertices.every(Number.isFinite)&&water.deep.some(d=>d>.3),'no real water '+tag);
   st.waterTriangles+=water.indices.length/3;
   const i=cells.findIndex(c=>c.surface==='water');
   assert.equal(raster.tileDefAt(xAt(i),zAt(i)).id,TILE_WATER.id,tag);
 }
 if(kind==='abyss'){
   for(const part of [g.top,g.wall]){
     for(let i=1;i<part.vertices.length;i+=3){
       const y=part.vertices[i], q=part.vertices16[i]/65535*POS_Y_SPAN+POS_Y_OFF;
       assert.ok(Math.abs(y-q)<=POS_Y_SPAN/65535+.00002,'render quantization clipped abyss '+tag);
     }
   }
   assert.ok(g.cells.some(c=>c.vertices.some((v,i)=>i%3===1&&v<-35)), 'missing deep physics mesh '+tag);
   // A fully dug chunk is bounded by the 255 layer limit. GPU uses the same
   // quantizer as ordinary and instanced meshes, at near and far tessellation.
   const levels=new Uint8Array(3600).fill(255);
   const deep=computeTableGeometry(read,seed,mx,mz,levels,null,null,()=>255,false,undefined,4,'none');
   assert.ok(deep.topBounds.minY<-65&&deep.topBounds.minY>=POS_Y_OFF,'max-depth range '+tag+' '+JSON.stringify(deep.topBounds));
   for(let i=1;i<deep.top.vertices.length;i+=3){
     const y=deep.top.vertices[i],q=deep.top.vertices16[i]/65535*POS_Y_SPAN+POS_Y_OFF;
     assert.ok(Math.abs(y-q)<=POS_Y_SPAN/65535+.00002,'deep dig clipped '+tag);
   }
   const px=xAt(center),pz=zAt(center),ground=raster.surfaceHeightAt(px,pz);
   assert.ok(ground<-40);
   let removed=false;
   const item={entity:{position:{x:px,y:ground+.2,z:pz}},em:new EntityManager(null,raster),dispose(){removed=true}};
   ItemBase.prototype.onUpdate.call(item,0);
   assert.equal(removed,false,'valid abyss loot vanished');
   item.entity.position.y=ground-21;ItemBase.prototype.onUpdate.call(item,0);
   assert.equal(removed,true,'fallen-through loot retained');
 }
 st.meshes++;
}
for(const [kind,st] of Object.entries(stats)){
 assert.ok(st.regions>=40&&st.meshes===3,kind+' '+JSON.stringify(st));
}
console.log('PASS extra landforms',stats);
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain').slice(0,1600));process.exitCode=1;}

