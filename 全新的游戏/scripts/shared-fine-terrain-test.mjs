import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { RasterMap } from './src/services/map/RasterMap';
import { landformForChunk } from './src/services/map/WorldLandforms';
import { buildFaceTable } from './src/services/map/FaceTable';
import { topYView, topFineCells, setFineS, toU16, POS_Y_OFF, POS_Y_SPAN, buildTopGeometry } from './src/services/map/FaceBuild';
import { fineTopProfile,sampleFineTop } from './src/services/map/FineTopProfile';
import { computeTableGeometry } from './src/services/map/PatchCompute';
import { sharedFineTemplate,makeSharedFineMesh,updateSharedFineMesh } from './src/services/map/SharedFineMesh';
import { computeIncrementalMasks } from './src/services/map/IncrementalGeometry';
const reports=[];
const gpuBytes=g=>g.vertices16.byteLength+g.uvs.byteLength+g.colors.byteLength+g.indices.byteLength;
function inspect(g){
 const d=g.sharedFine;if(!d)return {before:gpuBytes(g),after:gpuBytes(g),count:0};
 const template=sharedFineTemplate(d.kind,d.fineS);
 assert.equal(template.index.count*d.ids.length+d.regular.indices.length,g.indices.length,'triangle count conserved');
 assert.equal(d.params.length,d.ids.length*16);
 const mesh=makeSharedFineMesh(d,new THREE.MeshBasicMaterial());
 const mesh2=makeSharedFineMesh(d,new THREE.MeshBasicMaterial());
 assert.equal(mesh.geometry,mesh2.geometry,'actual shared reference');
 assert.equal(mesh.geometry,template);
 assert.equal(mesh.count,d.ids.length);
 assert.ok(mesh.boundingSphere.radius>40,'bounds '+mesh.boundingSphere.radius);
 mesh.dispose();assert.equal(mesh2.geometry,template);mesh2.dispose();
 return {before:gpuBytes(g),after:gpuBytes(d.regular)+d.params.byteLength,count:d.ids.length};
}
const kinds=new Set();
for(let cx=-20;cx<=20;cx+=4)for(let cz=-20;cz<=20;cz+=4){
 const a=landformForChunk(417,cx,cz,15);
 if(!a||!['massif','gorge','mesa','ruins'].includes(a.kind)||kinds.has(a.kind))continue;
 kinds.add(a.kind);
 const x=Math.floor(a.centerX/15),z=Math.floor(a.centerZ/15);
 const raster=new RasterMap(417);
 for(let dz=-2;dz<=2;dz++)for(let dx=-2;dx<=2;dx++)raster.ensureData(x+dx,z+dz);
 const src=raster.chunkSource(x,z),table=buildFaceTable(src,x,z),read=(cx,cz)=>raster.getChunkData(cx,cz);
 const fine=topFineCells(table,src),levels=new Uint8Array(3600);
 for(const fs of [4,8]){
  setFineS(fs);
  // Canonical formula matches the original (still used by side walls and physics height queries).
  for(let cell=0;cell<3600;cell++)if(fine[cell]){
   const lx=cell%60,lz=Math.floor(cell/60),bx=x*15+(lx>>2),bz=z*15+(lz>>2);
   const p=fineTopProfile(table,src,lx,lz);
   for(let j=0;j<=fs;j++)for(let i=0;i<=fs;i++){
    const u=i/fs,v=j/fs,old=topYView(table,src,bx,bz,x*60+lx+u,z*60+lz+v);
    assert.ok(Math.abs(old-sampleFineTop(p,u,v))<1e-8,a.kind+' formula '+[lx,lz,i,j,old,sampleFineTop(p,u,v)]);
   }
  }
  const orig=computeTableGeometry(read,417,x,z,levels,null,null,undefined,false,undefined,fs,'none');
  const t=inspect(orig.top),w=inspect(orig.wall);
  assert.ok(t.count>0,a.kind+' no fine instances '+x+' '+z);
  const ids=orig.top.sharedFine.ids;
  const target=ids[Math.floor(ids.length/2)];
  const patched=levels.slice();patched[target]=4;
  const masks=computeIncrementalMasks(patched,x,z);
  const g=computeTableGeometry(read,417,x,z,patched,null,masks,undefined,false,undefined,fs,'none');
  assert.ok(!g.top.sharedFine?.ids.includes(target),'dug cell still instanced');
  assert.ok(g.top.sharedFine?.ids.includes(ids[0])||Math.abs(ids[0]-target)<62,'unrelated cell lost');
  const pt=inspect(g.top),pw=inspect(g.wall);
  // A patch can turn previously coarse neighbours into neutral fine halo cells.
  // Total instances may rise. The invariant is that the modified cell leaves and unaffected originals stay.
  const remained=new Set(g.top.sharedFine?.ids??[]);
  for(const id of ids)if(!masks.top[id])assert.ok(remained.has(id),'unaffected fine cell lost '+a.kind+' '+id);
  assert.ok(pt.count>0,'all shared cells lost '+a.kind);
  reports.push({kind:a.kind,fs,top:t,wall:w,dug:target,afterDig:pt.count});
 }
}
assert.equal(kinds.size,4);
console.log(JSON.stringify(reports,null,2));
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'shared').slice(0,1400));process.exitCode=1;}
