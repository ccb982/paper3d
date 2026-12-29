import {build} from 'esbuild';
const source=String.raw
`import assert from 'node:assert/strict';
import * as THREE from 'three';
import {planChunkProps,buildPropLayer,mapDecorByKey,computePropVolumes,disposePropRenderers} from './src/services/map/decor/MapEntityDecorBase';
import './src/services/map/decor/CollectibleProps';
import {scenerySlabPieces,SLAB_VARIANTS} from './src/services/map/decor/SceneryGeometry';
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
   const def=mapDecorByKey(p.propKey);
   assert.equal(def.isCollidable,true);assert.ok(p.y<3);
   const bodies=[];
   const id=def.createCollider({createPropBody:(x,y,z,r,h,rect)=>{bodies.push({x,y,z,r,h,rect});return 1;}},p,ctx.cx,ctx.cz);
   if(p.propKey==='scenery_slab'){assert.equal(id,null);assert.equal(bodies.length,0);}
   else {assert.equal(id,1);assert.equal(bodies.length,1);
     const b=bodies[0];assert.ok(b.rect.hz>0&&b.r>0&&b.h>0);
     assert.equal(b.rect.yaw,p.rotY);assert.ok(b.y>p.y);
     assert.ok(Math.abs(b.x-(ctx.cx*60+p.x))<.1&&Math.abs(b.z-(ctx.cz*60+p.z))<.1);
   }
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
 assert.ok(meshes<=7);maxMeshes=Math.max(maxMeshes,meshes);propsTotal+=scenery.length;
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
assert.equal(new Set(Array.from({length:SLAB_VARIANTS},(_,v)=>scenerySlabPieces(v).length)).size,5);
for(let v=0;v<SLAB_VARIANTS;v++){
 const pieces=scenerySlabPieces(v);assert.equal(pieces,scenerySlabPieces(v));
 assert.ok(pieces.length>=2&&pieces.length<=6);
 for(const p of pieces){assert.ok(p.geo.getAttribute('color'));assert.ok(p.half.y>0&&p.half.y<.12);assert.ok(p.hull.length>=12&&p.hull.length%3===0&&p.hull.length<p.geo.getAttribute("position").count*3);}
 for(let a=0;a<pieces.length;a++)for(let b=a+1;b<pieces.length;b++){
  const x=pieces[a],y=pieces[b],dist=Math.hypot(x.center.x-y.center.x,x.center.z-y.center.z);
  assert.ok(dist>Math.hypot(x.half.x,x.half.z)+Math.hypot(y.half.x,y.half.z)+.015,'No initial collider overlap');
 }
}
disposePropRenderers();
console.log('PASS', {propsTotal,decalsTotal,maxCoverage,maxMeshes,modelKeys:[...modelKeys],markKeys:[...markKeys]});
`;
const bundled=await build({stdin:{contents:source,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
