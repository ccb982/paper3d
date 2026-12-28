import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import {landformForChunk,REGION_CHUNKS,RIVER_DATUM} from './src/services/map/WorldLandforms';
import {generateChunk,BLOCKS_PER_SIDE,BLOCK_SIZE} from './src/services/map/ChunkGenerator';
import {RasterMap} from './src/services/map/RasterMap';
import {TILE_WATER} from './src/services/map/Tiles';
import {PassTable} from './src/systems/swarm/nav/PassTable';
import {computeWaterOnly} from './src/services/map/PatchCompute';
const span=REGION_CHUNKS*BLOCKS_PER_SIDE,stats={river:0,gorge:0,rows:0,seams:0,crossKinds:0,waterMesh:0,triangles:0};
const chosen={river:0,gorge:0};
for(let seed=417;seed<1900;seed+=101)for(let rx=-9;rx<=9;rx++)for(let rz=-4;rz<=4;rz++){
  const r=landformForChunk(seed,rx*4,rz*4,BLOCKS_PER_SIDE);
  if(!r?.hasRiver)continue;
  const k=r.kind,tag=[seed,rx,rz,k].join('/');
  assert.ok(k==='river'||k==='gorge',tag);stats[k]++;
  const x0=rx*span,z0=rz*span;
  const waterRow=(reg,z)=>Array.from({length:span},(_,i)=>reg.sample(x0+i,z)).flatMap((c,i)=>c.surface==='water'?[i]:[]);
  let previous=[],last=[],seenWet=false,ended=false;
  for(let z=z0;z<z0+span;z++){
    const row=waterRow(r,z);
    if(row.length){
      assert.ok(!ended,'river gap '+tag+' '+z);
      assert.equal(row.at(-1)-row[0]+1,row.length,'split channel '+tag);
      if(previous.length)assert.ok(row.some(i=>previous.includes(i)),'disconnected rows '+tag+' '+z);
      for(const i of row){const c=r.sample(x0+i,z);assert.ok(c.height<=RIVER_DATUM-.5&&c.height>=RIVER_DATUM-2,tag);}
      seenWet=true;stats.rows++;
    }else if(seenWet)ended=true;
    last=row;previous=row;
  }
  assert.equal(r.sample(r.centerX,r.centerZ).surface,'water',tag);
  assert.equal(r.sample(r.centerX,r.centerZ).height,RIVER_DATUM-.5,tag);
  const next=landformForChunk(seed,rx*4,(rz+1)*4,BLOCKS_PER_SIDE);
  if(next?.hasRiver){
    const near=waterRow(next,z0+span);
    assert.ok(last.length&&near.length&&last.some(i=>near.includes(i)),'region seam '+tag);
    stats.seams++;if(k!==next.kind)stats.crossKinds++;
  }
  if(chosen[k]>=3)continue;
  chosen[k]++;
  const raster=new RasterMap(seed),cx=rx*4,cz=rz*4;
  for(let j=-1;j<=4;j++)for(let i=-1;i<=4;i++)raster.ensureData(cx+i,cz+j);
  const px=(r.centerX+.5)*BLOCK_SIZE,pz=(r.centerZ+.5)*BLOCK_SIZE;
  assert.equal(raster.tileDefAt(px,pz).id,TILE_WATER.id,'actual generated water '+tag);
  assert.equal(raster.heightAt(px,pz),RIVER_DATUM-.5,tag);
  assert.equal(raster.canApproach(px,pz),true,'ford disconnected '+tag);
  const table=new PassTable();table.build(raster,x0*4+120,z0*4+120,120);
  for(const [x,z] of [[x0*4+2,pz],[(x0+span)*4-2,pz],[px,z0*4+2],[px,(z0+span)*4-2]]){
    assert.ok(table.reachable(x,z,px,pz),'existing pathfinder cannot reach ford '+tag);
  }
  const wcx=Math.floor(r.centerX/BLOCKS_PER_SIDE),wcz=Math.floor(r.centerZ/BLOCKS_PER_SIDE);
  const w=computeWaterOnly((x,z)=>raster.getChunkData(x,z),seed,wcx,wcz);
  assert.ok(w.indices.length>0&&w.vertices.length>0,'no water mesh '+tag);
  assert.ok(w.deep.some(d=>d>.3),'water has no depth '+tag);
  assert.ok(w.vertices.every(Number.isFinite),'bad water geometry '+tag);
  for(let j=1;j<w.vertices.length;j+=3)assert.ok(Math.abs(w.vertices[j]-(RIVER_DATUM-.03))<1e-5,'unexpected water surface '+tag);
  const patched=computeWaterOnly((x,z)=>raster.getChunkData(x,z),seed,wcx,wcz,new Uint8Array(3600));
  assert.ok(patched.indices.length>0,'patched water missing '+tag);
  assert.ok(Math.abs(patched.level-RIVER_DATUM)<1e-5,'patched water level '+tag+' '+patched.level);
  assert.ok([...patched.vertices].filter((_,i)=>i%3===1).every(y=>Math.abs(y-(RIVER_DATUM-.03))<1e-5),'patched vertices '+tag);
  stats.waterMesh++;stats.triangles+=w.indices.length/3;
  assert.notEqual(generateChunk(seed,wcx,wcz,1).presetKey,'river');
}
assert.ok(stats.river>50&&stats.gorge>20&&stats.seams>50&&stats.crossKinds>20);
assert.equal(stats.waterMesh,6);
console.log('PASS river terrain',stats);
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'river').slice(0,1600));process.exitCode=1;}

