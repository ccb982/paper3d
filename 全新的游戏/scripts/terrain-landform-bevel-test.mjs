import { build } from 'esbuild';
const source = String.raw`
import assert from 'node:assert/strict';
import { RasterMap } from './src/services/map/RasterMap';
import { field325Corner } from './src/services/map/TerrainPresets';
import { landformForChunk } from './src/services/map/WorldLandforms';
import { BLOCKS_PER_SIDE } from './src/services/map/ChunkGenerator';
import { kindOfSide, DIR4, edgeEndAdjacentDirs, pass1Build, buildFaceTable, LANDFORM_BEVEL_MIN_DROP } from './src/services/map/FaceTable';
import { finalRuling } from './src/services/map/Refinements';
import { tileById, TILE_ROCK_PLATFORM, TILE_FLAT, TILE_CEMENT_PLATFORM, TILE_BRICK, TILE_WOOD } from './src/services/map/Tiles';
const n=BLOCKS_PER_SIDE, deny=new Set([TILE_CEMENT_PLATFORM.id,TILE_BRICK.id,TILE_WOOD.id]);
const samples={massif:0,gorge:0,mesa:0,ruins:0}, stats={massif:{arc:0,hard:0,plat:0,weld:0},gorge:{arc:0,hard:0,plat:0,weld:0},mesa:{arc:0,hard:0,plat:0,weld:0},ruins:{arc:0,hard:0,plat:0,weld:0}};
for(let rz=-4;rz<=24;rz++)for(let rx=-5;rx<=22;rx++){
 const seed=417+(rz+4)*101,cx=rx*4,cz=rz*4;
 const lr=landformForChunk(seed,cx,cz,n);
 if(!lr||field325Corner(seed,rx,rz)||!(lr.kind in samples)||samples[lr.kind]>=2)continue;
 samples[lr.kind]++;
 const raster=new RasterMap(seed), stat=stats[lr.kind];
 for(let dz=0;dz<4;dz++)for(let dx=0;dx<4;dx++)raster.ensureData(cx+dx,cz+dz);
 for(let dz=0;dz<4;dz++)for(let dx=0;dx<4;dx++){
  const x=cx+dx,z=cz+dz,src=raster.chunkSource(x,z);
  const t=pass1Build(src,x,z);
  const same=pass1Build(src,x,z);
  assert.deepEqual(same,t);
  for(let i=0;i<t.cells.length;i++){
   const bx=x*n+i%n,bz=z*n+Math.floor(i/n),c=t.cells[i],a=src.blockAt(bx,bz);
   for(let dir=0;dir<4;dir++){
    const b=src.blockAt(bx+DIR4[dir].dx,bz+DIR4[dir].dz),s=c.sides[dir];
    if(!a.landform||!b?.landform)continue;
    if(s.ruling==='weld'){assert.equal(s.kind,'weld');stat.weld++;continue;}
    if(a.h>b.h+1.49&&s.kind==='hard')stat.hard++;
    if(deny.has(a.id)||deny.has(b.id))assert.equal(s.kind,'hard','artificial cliff');
    if(s.kind==='bevel'){
     assert.ok(a.h-b.h>=LANDFORM_BEVEL_MIN_DROP);
     assert.equal(s.ruling,'cliff');
     for(const d of edgeEndAdjacentDirs(dir))assert.notEqual(finalRuling(src,bx,bz,d),'weld');
     assert.equal(kindOfSide(src,bx+DIR4[dir].dx,bz+DIR4[dir].dz,dir^1),'hard');
     assert.equal(kindOfSide(src,bx,bz,dir,()=>true),'hard');
     stat.arc++;
     if(tileById(a.id).genRole==='platform'&&tileById(b.id).genRole==='platform')stat.plat++;
    }
   }
  }
 }
 // Pass2 (real geometry-facing table) confirms opposing metadata across chunk seam.
 const x=cx+1,z=cz+1;
 const t=buildFaceTable(raster.chunkSource(x,z),x,z);
 const u=buildFaceTable(raster.chunkSource(x+1,z),x+1,z);
 for(let i=0;i<n;i++){
  const a=t.cells[i*n+n-1].sides[0],b=u.cells[i*n].sides[1];
  assert.equal(a.kind,b.oppKind);assert.equal(a.oppKind,b.kind);
 }
}
for(const [kind,s] of Object.entries(stats)){
 assert.equal(samples[kind],2);
 assert.ok(s.arc>10&&s.hard>10&&s.weld>0,kind+' '+JSON.stringify(s));
}
assert.ok(stats.massif.plat>10&&stats.gorge.plat>10,JSON.stringify(stats));
// Classic platform-to-ground geometry remains unaffected.
const legacy={blockAt:(x,z)=>x===0&&z===0?{id:TILE_ROCK_PLATFORM.id,h:2}:{id:TILE_FLAT.id,h:0}};
assert.equal(kindOfSide(legacy,0,0,0),'bevel');
console.log('PASS v2 natural bevel',stats);
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'bevel').slice(0,1800));process.exitCode=1;}