import {build} from 'esbuild';
const source=String.raw
`import assert from 'node:assert/strict';
import * as THREE from 'three';
import {planChunkProps,buildPropLayer,mapDecorByKey,computePropVolumes,disposePropRenderers} from './src/services/map/decor/MapEntityDecorBase';
import './src/services/map/decor/CollectibleProps';
import {scenerySlabPieces,SLAB_VARIANTS} from './src/services/map/decor/SceneryGeometry';
import {planChunkDecals,applyDecalStamps} from './src/services/map/decor/TileDecalBase';
import {packPropVolumes,SHADOW_STRIDE} from './src/services/map/decor/PropShadows';
import {computeChunkMapsRGBA,downsampleMaterial2x} from './src/services/map/bakeCompute';
import {FRACTURE} from './src/services/map/TerrainSurfaceCatalog';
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
 const cracks=marks.filter(m=>m.decalKey==='scene_fracture');
 for(const a of cracks)for(const b of cracks)if(a!==b){
   assert.ok(Math.abs(a.cellX+a.ox-b.cellX-b.ox)+Math.abs(a.cellY+a.oy-b.cellY-b.oy)>1.34);
 }
 for(const m of marks){
   markKeys.add(m.decalKey);
   if(key==='brick'&&m.decalKey==='scene_fracture') assert.ok(m.variant&2,'Start on a continuous bed joint');
 }
 const S=128,tex=new Uint8ClampedArray(S*S*4).fill(255);
 applyDecalStamps(tex,S,-180,120,marks,seed,true);
 const altered=tex.filter((n,i)=>i%4===0&&n!==255).length/(S*S);
 assert.ok(altered<.065);maxCoverage=Math.max(maxCoverage,altered);
 decalsTotal+=marks.length;
 const slope={...ctx,surfaceHeightAt:(x,z)=>x+z};
 assert.equal(planChunkProps(slope).filter(p=>p.propKey.startsWith('scenery_')).length,0);
}
assert.equal(modelKeys.size,4);assert.equal(markKeys.size,3);
// A signed crack must cross zero after downsampling, without punching a hole in legacy maps.
const fracture=[{decalKey:'scene_fracture',cellX:10,cellY:10,ox:0,oy:0,scale:1,variant:2}];
const marks=new Uint8ClampedArray(256*256*4).fill(255);
applyDecalStamps(marks,256,0,0,fracture,417);
assert.ok(marks.every((v,i)=>i%4!==3||v===255));
marks.fill(255);
applyDecalStamps(marks,256,0,0,fracture,417,true);
for(const tex of [marks,downsampleMaterial2x(marks)]){
 let left=0,right=0;
 for(let i=0;i<tex.length;i+=4){
   const weight=(1-Math.pow((tex[i]/255+.055)/1.055,2.4))/FRACTURE.linearDrop;
   if(weight<.08)continue;
   const sd=((1-tex[i+3]/255)/weight-FRACTURE.bias)/FRACTURE.perMeter;
   assert.ok(Math.abs(sd)<.45);
   if(sd<0)left++;else right++;
 }
 assert.ok(left&&right,'Both sides of the hairline must survive filtering');
}
// Place a pipe at the centre of a lightmap pixel. The short and long edges must swap on rotation.
const pos=64.5*60/128;
const pipe=(rotY)=>computePropVolumes([{propKey:'scenery_conduit',rotY,x:pos,z:pos,y:-.025,scale:1,variant:0}],-1,1)[0];
const p=pipe(0),t=pipe(Math.PI/2);
assert.ok(p.r>p.halfDepth && t.r===p.halfDepth && t.halfDepth===p.r);
const round={x:-12,z:108,y:0,r:.5,h:1};
const mixed=packPropVolumes([round,p]);
assert.equal(mixed.length,2*SHADOW_STRIDE);
assert.equal(mixed[SHADOW_STRIDE-1],0);
assert.equal(mixed[2*SHADOW_STRIDE-1],Math.fround(p.halfDepth));
const brick=tileByKey('brick');
const query={worldSeed:417,surfaceHeightAt:()=>0,tileDefAt:()=>brick};
const bake=(vols)=>computeChunkMapsRGBA(query,-1,1,{propVolumes:packPropVolumes(vols)}).light;
const sample=(map,x,z,channel=1)=>map[((64+z)*128+64+x)*4+channel];
const base=bake([round]),long=bake([round,p]),turned=bake([round,t]);
for(const ch of [0,1]){
  assert.ok(sample(long,0,0,ch)<sample(base,0,0,ch));
  assert.equal(sample(long,5,0,ch),sample(base,5,0,ch));
}
assert.ok(sample(long,2,0)<sample(long,0,2));
assert.equal(sample(long,2,0),sample(turned,0,2));
assert.equal(sample(long,0,2),sample(turned,2,0));
assert.ok(bake([round,{...p,y:-3}]).every((v,i)=>v===base[i]),'Mount shadow must not cross cliffs');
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
try{await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'scenery-test').slice(0,1800));process.exitCode=1;}
