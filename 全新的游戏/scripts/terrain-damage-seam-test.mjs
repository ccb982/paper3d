import {build} from 'esbuild';
const src=String.raw`
import assert from 'node:assert/strict';
import { RasterMap } from './src/services/map/RasterMap';
import { buildLevelOverlay, buildTopGeometry, buildWallGeometry, topFineCellsFor, setFineS, quantizePositions } from './src/services/map/FaceBuild';
import { buildFaceTable } from './src/services/map/FaceTable';
import { computeTableGeometry } from './src/services/map/PatchCompute';
import { computeIncrementalMasks } from './src/services/map/IncrementalGeometry';
import { landformForChunk } from './src/services/map/WorldLandforms';
import { chunkKeyOf } from './src/services/map/RasterMap';
const N=60;
const levels=new Map<string,Uint8Array>();
const arr=(cx:number,cz:number)=>{const k=cx+','+cz;let a=levels.get(k);if(!a){a=new Uint8Array(N*N);levels.set(k,a)}return a;};
const put=(x:number,z:number,v:number)=>{const cx=Math.floor(x/N),cz=Math.floor(z/N);arr(cx,cz)[(z-cz*N)*N+x-cx*N]=v;};
const readLevel=(x:number,z:number)=>{const cx=Math.floor(x/N),cz=Math.floor(z/N);return arr(cx,cz)[(z-cz*N)*N+x-cx*N];};
// 3 dug quadrants meeting at the undamaged fourth chunk's corner.
for(let z=-4;z<4;z++)for(let x=-4;x<4;x++)if(x>=0||z>=0)put(x,z,5);
const seam=buildLevelOverlay(arr(0,0),0,0,undefined,undefined,readLevel);
const corner=seam.depthOf(0,0);
const other=buildLevelOverlay(arr(-1,-1),-1,-1,undefined,undefined,readLevel).depthOf(0,0);
console.log('Pristine corner must remain at the original height:', {corner,other});
const map=new RasterMap(1035430296);
// Save import precedes any terrain generation; verify the shared depth field
// can read neighbouring persisted levels without loading a render chunk.
map.importPersistState({levels:[...levels].map(([key,lv])=>{const [x,z]=key.split(',').map(Number);return [chunkKeyOf(x,z),lv];})});
assert.equal(map.getChunkData(0,0),undefined);
assert.equal(map.levelAtWorld(1,1),5);
assert.equal(map.levelDepthAt(0,0),0);
assert.ok(map.levelDepthAt(1.5,1.5)>0.1);
for(let z=-2;z<=2;z++)for(let x=-2;x<=2;x++)map.ensureData(x,z);
let invalid=0,wallMismatch=0,spanMismatch=0,maxGap=0;
for(const [cx,cz,fs] of [[0,0,8],[-1,0,4],[0,-1,4],[-1,-1,8]]){
 const read=(x:number,z:number)=>map.getChunkData(x,z);
 const l=arr(cx,cz);
 const raw=computeTableGeometry(read,1035430296,cx,cz,l,null,null,readLevel,false,undefined,fs,'none');
 for(const p of raw.cells)for(const i of p.indices)if(i>=p.vertices.length/3)invalid++;
 // Full collision wall/top triangle total must match a same-resolution geometry rebuild.
 const far=computeTableGeometry(read,1035430296,cx,cz,l,null,null,readLevel,false,undefined,4,'none');
 const actual=far.cells.reduce((s,p)=>s+p.indices.length,0);
 const expected=far.top.indices.length+far.wall.indices.length;
 if(actual!==expected)wallMismatch+=Math.abs(actual-expected);
 const src=map.chunkSource(cx,cz),table=buildFaceTable(src,cx,cz);
 setFineS(fs);
 const patch=buildLevelOverlay(l,cx,cz,undefined,undefined,readLevel);
 const mask=topFineCellsFor(table,src,patch);
 const full=buildTopGeometry(table,src,patch);
 const inc=raw.top;
 assert.deepEqual(quantizePositions(full),inc.vertices16,'full/worker position bytes differ');
 assert.deepEqual(full.indices,inc.indices,'full/worker index bytes differ');
 const fullWall=buildWallGeometry(table,src,patch);
 assert.deepEqual(quantizePositions(fullWall),raw.wall.vertices16,'full/worker wall bytes differ');
 assert.deepEqual(fullWall.indices,raw.wall.indices,'full/worker wall indices differ');
 if(full.vertices.length!==inc.vertices.length||full.indices.length!==inc.indices.length)spanMismatch++;
 // Compare every adjacent top profile inside a 4m block, at the finest common nodes.
 const offsets=new Int32Array(3601);
 for(let i=0;i<3600;i++)offsets[i+1]=offsets[i]+(mask[i]?(fs+1)**2:4);
 function edge(c:number,d:number,t:number){
   const pos=full.vertices,ix=offsets[c];
   if(!mask[c]){const e=[[1,2],[0,3],[3,2],[0,1]][d];return pos[(ix+e[0])*3+1]*(1-t)+pos[(ix+e[1])*3+1]*t;}
   const n=fs+1,k=Math.round(t*fs),v=d===0?k*n+fs:d===1?k*n:d===2?fs*n+k:k;return pos[(ix+v)*3+1];
 }
 for(let z=0;z<N;z++)for(let x=0;x<N;x++)for(const d of [0,2]){
  if(d===0?(x+1)%4===0:(z+1)%4===0)continue;
  const a=z*N+x,b=a+(d===0?1:N);
  for(let k=0;k<=fs;k++)maxGap=Math.max(maxGap,Math.abs(edge(a,d,k/fs)-edge(b,d^1,k/fs)));
 }
}
// Different real landforms, irregular overlapping depths and edits crossing
// 4m boundaries. Exercise the incremental masks and pristine sharing.
const tested=new Set();
for(let cz=-20;cz<=20;cz+=4)for(let cx=-20;cx<=20;cx+=4){
 const a=landformForChunk(417,cx,cz,15);
 if(!a||!['massif','gorge','mesa','ruins','cave','abyss'].includes(a.kind)||tested.has(a.kind))continue;
 tested.add(a.kind);
 const i=Math.floor(a.centerX/15),j=Math.floor(a.centerZ/15);
 const r=new RasterMap(417);
 for(let z=-1;z<=1;z++)for(let x=-1;x<=1;x++)r.ensureData(i+x,j+z);
 const src=r.chunkSource(i,j),table=buildFaceTable(src,i,j),read=(x:number,z:number)=>r.getChunkData(x,z);
 const l=new Uint8Array(3600);
 for(let z=25;z<36;z++)for(let x=25;x<36;x++)if((x*13+z*23)%7!==0)l[z*60+x]=1+(x+z)%18;
 for(const fs of [4,8]){
  setFineS(fs);
  const patch=buildLevelOverlay(l,i,j);
  const full=buildTopGeometry(table,src,patch),fullWall=buildWallGeometry(table,src,patch);
  const g=computeTableGeometry(read,417,i,j,l,null,computeIncrementalMasks(l,i,j),undefined,false,undefined,fs,'none');
  assert.deepEqual(quantizePositions(full),g.top.vertices16,a.kind+' top bytes');
  assert.deepEqual(full.indices,g.top.indices,a.kind+' top layout');
  assert.deepEqual(quantizePositions(fullWall),g.wall.vertices16,a.kind+' wall bytes');
  assert.deepEqual(fullWall.indices,g.wall.indices,a.kind+' wall layout');
  for(const p of g.cells)for(const k of p.indices)assert.ok(k<p.vertices.length/3,a.kind+' cell index');
 }
}
console.log({invalid,wallMismatch,spanMismatch,maxGap,landforms:[...tested]});
assert.equal(corner,0,'diagonal untouched cell may not have a lowered corner');
assert.equal(other,0);
assert.equal(invalid,0,'physics indices out of bounds');
assert.equal(wallMismatch,0,'physics triangle layout must match rendered geometry');
assert.equal(spanMismatch,0,'incremental and full top layouts have diverged');
assert.ok(maxGap<1e-5,'mixed top edge has a geometric gap '+maxGap);
`;
const result=await build({stdin:{contents:src,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain-seam').slice(0,1800));process.exitCode=1;}

