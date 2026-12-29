import {build} from 'esbuild';
const source=String.raw
`import assert from 'node:assert/strict';
import * as THREE from 'three';
import {planChunkProps,buildPropLayer,mapDecorByKey,computePropVolumes,disposePropRenderers} from './src/services/map/decor/MapEntityDecorBase';
import './src/services/map/decor/CollectibleProps';
import {planChunkDecals,applyDecalStamps} from './src/services/map/decor/TileDecalBase';
import {tileByKey} from './src/services/map/Tiles';
const all=['brick','cement_platform','rock_platform','platform_sand','ash_field','water','pit','grass'];
const modelKeys=new Set(),markKeys=new Set();
const geom=new Map();
let propsTotal=0,decalsTotal=0,maxCoverage=0,maxMeshes=0;
for(const key of all)for(let seed=0;seed<16;seed++){
 const ctx={seed,cx:-3,cz:2,groupKey:'foundation',blockTypes:new Uint8Array(225).fill(tileByKey(key).id),surfaceHeightAt:()=>3};
 const plan=planChunkProps(ctx),scenery=plan.filter(p=>p.propKey.startsWith('scenery_'));
 assert.deepEqual(plan,planChunkProps(ctx));assert.ok(scenery.length<=7);
 assert.deepEqual(plan.slice(plan.length-scenery.length),scenery);
 if(['water','pit','grass'].includes(key))assert.equal(scenery.length,0);
 for(const p of scenery){
   modelKeys.add(p.propKey);assert.ok(p.x>0&&p.x<60&&p.z>0&&p.z<60);
   assert.ok(mapDecorByKey(p.propKey).placement.tiles.includes(key));
   assert.equal(mapDecorByKey(p.propKey).isCollidable,false);assert.ok(p.y<3);
 }
 assert.equal(computePropVolumes(scenery,ctx.cx,ctx.cz).length,scenery.length);
 const layer=buildPropLayer(scenery);
 let meshes=0;
 layer?.traverse(o=>{
   if(!(o instanceof THREE.InstancedMesh))return;
   meshes++;assert.ok(o.geometry.getAttribute('color'));assert.ok(o.material.vertexColors);
   assert.ok(o.geometry.getAttribute('position').count<4000);
   assert.ok(o.geometry.boundingBox.max.y<.52);
   assert.equal(o.geometry.userData.decorShared,true);
   if(geom.has(o.name))assert.equal(o.geometry,geom.get(o.name));else geom.set(o.name,o.geometry);
   o.dispose();
 });
 assert.ok(meshes<=4);maxMeshes=Math.max(maxMeshes,meshes);propsTotal+=scenery.length;
 const marks=planChunkDecals(ctx);assert.deepEqual(marks,planChunkDecals(ctx));
 assert.ok(marks.every(p=>p.decalKey.startsWith('scene_')));
 if(['water','pit','grass'].includes(key))assert.equal(marks.length,0);
 for(const m of marks)markKeys.add(m.decalKey);
 const S=128,tex=new Uint8ClampedArray(S*S*4).fill(255);
 applyDecalStamps(tex,S,-180,120,marks,seed);
 const altered=tex.filter((n,i)=>i%4===0&&n!==255).length/(S*S);
 assert.ok(altered<.065);maxCoverage=Math.max(maxCoverage,altered);
 decalsTotal+=marks.length;
 const slope={...ctx,surfaceHeightAt:(x,z)=>x+z};
 assert.equal(planChunkProps(slope).filter(p=>p.propKey.startsWith('scenery_')).length,0);
}
assert.equal(modelKeys.size,4);assert.equal(markKeys.size,3);
disposePropRenderers();
console.log('PASS', {propsTotal,decalsTotal,maxCoverage,maxMeshes,modelKeys:[...modelKeys],markKeys:[...markKeys]});
`;
const bundled=await build({stdin:{contents:source,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
