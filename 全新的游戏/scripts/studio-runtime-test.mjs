import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {FxRuntime} from './src/fx';
import {DRONE_BEAM_VISUAL} from './src/config/droneVisual';
import data from './src/fx/studio-v7/catalog.json';
import priorEclipse from './src/fx/studio-v6/catalog.json';
import priorGrain from './src/fx/studio-v3/catalog.json';
import priorField from './src/fx/studio-v4/catalog.json';
import priorVolume from './src/fx/studio-v5/catalog.json';
import dawn from './src/fx/studio-v2/catalog.json';
import previous from './src/fx/studio-v1/catalog.json';
const legacy=new FxRuntime({scene:new THREE.Scene()});
assert.throws(()=>legacy.installStudioPackage({...data,manifest:{...data.manifest,
  requiredFeatures:data.manifest.requiredFeatures.filter(f=>f!=='shared-cloud-grain'),
}}),/undeclared shared-cloud-grain/);
legacy.installStudioPackage(priorField);
assert.deepEqual(legacy.studioGroups.map(g=>g.id),priorField.manifest.groupIds);
const fallbackField=legacy.spawn({kind:'studio',groupId:'support-zone',x:0,y:0,z:0,sustain:true,space:'ground',groundSurface:()=>0});
assert.ok(fallbackField.active);fallbackField.dispose();
assert.throws(()=>legacy.installStudioPackage({...data,manifest:{...data.manifest,requiredFeatures:data.manifest.requiredFeatures.filter(f=>f!=='field-ring')}}),/undeclared field-ring/);
assert.throws(()=>legacy.installStudioPackage({...data,manifest:{...data.manifest,requiredFeatures:data.manifest.requiredFeatures.filter(f=>f!=='field-volume')}}),/undeclared field-volume/);
legacy.installStudioPackage(priorEclipse);
assert.deepEqual(legacy.studioGroups.map(g=>g.id),priorEclipse.manifest.groupIds);
assert.throws(()=>legacy.installStudioPackage({...data,manifest:{...data.manifest,requiredFeatures:data.manifest.requiredFeatures.filter(f=>f!=='eclipse')}}),/undeclared eclipse/);
assert.throws(()=>legacy.installStudioPackage({...data,manifest:{...data.manifest,runtimeAbi:6,coreHash:priorEclipse.manifest.coreHash}}),/incompatible/);
for (const group of priorEclipse.project.groups) assert.deepEqual(data.project.groups.find(g=>g.id===group.id),group);
legacy.installStudioPackage(priorVolume);
const oldFlat=legacy.spawn({kind:'studio',groupId:'support-zone',x:0,y:0,z:0,sustain:true,space:'ground',groundSurface:()=>0});
assert.ok(oldFlat.active);oldFlat.dispose();
legacy.installStudioPackage(priorGrain);
assert.deepEqual(legacy.studioGroups.map(g=>g.id),priorGrain.manifest.groupIds);
legacy.installStudioPackage(dawn);
assert.deepEqual(legacy.studioGroups.map(g=>g.id),dawn.manifest.groupIds);
for(const key of ['groups','units']){
  const id=key==='groups'?'dawn-burst-demo':'dawn-burst';
  assert.deepEqual(data.project[key].find(x=>x.id===id),dawn.project[key].find(x=>x.id===id));
}
assert.throws(()=>legacy.installStudioPackage({...data,manifest:{...data.manifest,
  runtimeAbi:dawn.manifest.runtimeAbi,coreHash:dawn.manifest.coreHash,requiredFeatures:dawn.manifest.requiredFeatures,
}}),/undeclared field-forms/);
legacy.installStudioPackage(previous);
assert.deepEqual(legacy.studioGroups.map(g=>g.id),previous.manifest.groupIds);
for(const id of ['disaster-meteor-entry','disaster-meteor-impact','disaster-meteor-plume','disaster-meteor-poison','disaster-blizzard-drift']){
  const h=legacy.spawn({kind:'studio',groupId:id,x:0,y:0,z:0,sustain:id!=='disaster-meteor-impact',elapsed:.3});
  assert.ok(h.active,id+' legacy catalog fallback');h.setAngle?.(45);h.dispose();
}
assert.throws(()=>legacy.installStudioPackage({...data,manifest:{...data.manifest,
  runtimeAbi:previous.manifest.runtimeAbi,coreHash:previous.manifest.coreHash,requiredFeatures:previous.manifest.requiredFeatures,
}}),/undeclared dawn-burst/);
legacy.dispose();
const fireCloud=data.project.units.find(u=>u.id==='fire-cloud-smoke');
const oldSmoke=data.project.units.find(u=>u.id==='smoke');
assert.deepEqual(fireCloud.look,{...oldSmoke.look,color:'#b0a69e',count:8,width:.63,shape:.68,opacity:.88,power:1.25,smokeDensity:2.4,smokeRise:2.6});
assert.equal(data.project.groups.find(g=>g.id==='volume-fire-demo').tracks.find(t=>t.unit==='fire-cloud-smoke').unit,fireCloud.id);
for(const g of data.project.groups.filter(g=>g.id.startsWith('disaster-')))for(const t of g.tracks.filter(t=>t.unit==='fire-cloud-smoke'))assert.ok(Object.keys(t.overrides).every(k=>k==='color'),g.id);
const toxic=data.project.groups.find(g=>g.id==='disaster-meteor-poison');assert.ok(toxic.tracks.every(t=>t.unit===fireCloud.id&&/^#[0-9a-f]{6}$/i.test(t.overrides.color)));
const scene=new THREE.Scene(),runtime=new FxRuntime({scene});
const groups=runtime.studioGroups;
assert.deepEqual(groups.map(g=>g.id),data.manifest.groupIds);
for(const id of ['bomber-explosion','bomber-embers','dawn-burst-demo'])assert.ok(groups.some(g=>g.id===id),id);
const camera=new THREE.PerspectiveCamera(55,1,.1,100);
camera.position.set(0,0,10);
for(const group of groups){
  const h=runtime.spawn({kind:'studio',groupId:group.id,x:0,y:0,z:0,seed:17});
  assert.equal(h.active,true,group.id);
  runtime.update(group.previewAt,camera);
  let n=0;scene.traverse(o=>{if(o.isMesh&&o.visible&&o.parent.visible&&o.geometry.instanceCount>0)n++});
  assert.ok(n>0,group.id);
  runtime.update(20,camera);
  assert.equal(h.active,false);
}
const h=runtime.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:0,z:0,seed:17});
const first=scene.children[0];
runtime.reset('studio');
assert.equal(h.active,false);
const next=runtime.spawn({kind:'studio',groupId:'volume-fire-demo',x:1,y:0,z:0,seed:17});
assert.equal(next.active,true);assert.equal(scene.children[0],first);
h.dispose();assert.equal(next.active,true,'old handle must not kill reused slot');
assert.throws(()=>runtime.installStudioPackage({...data,manifest:{...data.manifest,runtimeAbi:data.manifest.runtimeAbi+1}}));
assert.throws(()=>runtime.installStudioPackage({...data,manifest:{...data.manifest,requiredFeatures:['unavailable-feature']}}));
assert.equal(runtime.studioGroups.length,groups.length);
runtime.installStudioPackage(data);assert.equal(next.active,true,'package install must not interrupt active releases');
const zip=fs.readFileSync('../另起的绘画网页/vfx-store/releases/studio-v7-'+data.manifest.revision.slice(0,12)+'.vfx.zip');
runtime.installStudioZip(zip);assert.equal(runtime.studioGroups.length,groups.length);
assert.throws(()=>runtime.installStudioZip(new Uint8Array(24)));
assert.throws(()=>runtime.installStudioPackage({...data,project:{...data.project,version:99}}));
assert.equal(next.active,true,'failed install must preserve running release');
next.setPosition(2,3,4);assert.equal(first.position.x,2);
h.setPosition(99,99,99);assert.equal(first.position.x,2,'stale handle must not move reused slot');

const handles=Array.from({length:30},()=>runtime.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:0,z:0}));
assert.ok(handles.filter(x=>x.active).length<handles.length);
runtime.reset('studio');assert.ok(handles.every(x=>!x.active));
// Instance visibility is independent from lifetime; full quality is protected within 50m.
const lodCamera=new THREE.PerspectiveCamera(60,1,.1,500);
lodCamera.position.set(0,0,10);lodCamera.lookAt(0,0,0);
const lod=runtime.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:0,z:0,seed:7});
runtime.update(.25,lodCamera);
const activeGroup=scene.children.find(g=>g.visible);
const activeMaterial=()=>activeGroup.children.find(m=>m.visible).material;
assert.equal(activeMaterial().uniforms.uLite.value,false,'near uses full');
assert.equal(activeMaterial().uniforms.uClock.value,.25);
lod.setPosition(0,0,-39);runtime.update(0,lodCamera);
assert.equal(activeMaterial().uniforms.uLite.value,false,'49m uses full regardless of pixel size');
lod.setPosition(0,0,-150);runtime.update(.10,lodCamera);
assert.equal(activeGroup.visible,true,'distant but visible');
assert.equal(activeMaterial().uniforms.uLite.value,true,'far uses lite');
assert.ok(Math.abs(activeMaterial().uniforms.uClock.value-.35)<1e-8,'LOD does not restart timeline');
lod.setPosition(1000,0,0);runtime.update(.25,lodCamera);
assert.equal(activeGroup.visible,false,'outside view no draw');assert.equal(lod.active,true);
lod.setPosition(0,0,0);runtime.update(.10,lodCamera);
assert.equal(activeGroup.visible,true);assert.ok(Math.abs(activeMaterial().uniforms.uClock.value-.70)<1e-8,'culled time still advances');
lod.setPosition(1000,0,0);runtime.update(10,lodCamera);
assert.equal(lod.active,false,'offscreen expires');

// Regression: hidden releases consume no visible-frame budget and no GPU buffer writes.
const hidden=Array.from({length:3},(_,i)=>runtime.spawn({kind:'studio',groupId:'lunar',x:1000+i,y:0,z:0,quality:'mobile'}));
runtime.update(.2,lodCamera);
assert.ok(hidden.every(h=>h.active));
assert.equal(runtime.frameCost.calls,0);
const newcomer=runtime.spawn({kind:'studio',groupId:'drone-beam',x:0,y:0,z:0,quality:'mobile'});
runtime.update(.15,lodCamera);
assert.ok(newcomer.active);
assert.equal(runtime.frameCost.calls,1,'hidden releases cannot prevent a visible beam');
runtime.resetTransient();
const costAt=(scale)=>{
  runtime.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:0,z:0,quality:'mobile',scale});
  runtime.update(.3,lodCamera);const cost=runtime.frameCost.coverage;runtime.resetTransient();return cost;
};
assert.ok(costAt(2)>costAt(.2),'projected-size cost must react to instance scale');
const beams=Array.from({length:6},(_,i)=>runtime.spawn({kind:'studio',groupId:'drone-beam',x:i*.3,y:0,z:0,quality:'mobile',seed:i}));
runtime.update(.25,lodCamera);
const merged=scene.children.filter(o=>o.name==='StudioMergedAdditive'&&o.visible);
assert.equal(merged.length,1);assert.equal(merged[0].geometry.instanceCount,24);
runtime.resetTransient();assert.ok(merged.every(m=>!m.visible&&m.geometry.instanceCount===0));
// Gameplay-facing visual API uses the released package, with changing 3-D
// visual endpoints, one draw, shared shader, and independent endpoint billboards.
const from={x:-2,y:0,z:0},to={x:2,y:0,z:0};
const saturated=Array.from({length:24},()=>runtime.spawn({kind:'studio',groupId:'lunar',x:0,y:0,z:0}));
assert.ok(saturated.every(h=>h.active));
const reserved=runtime.spawn({kind:'beam',start:from,end:to});
assert.ok(reserved.active,'generic VFX cannot consume reserved visual leases');
runtime.resetTransient();
const priorityBeam=runtime.spawn({kind:'beam',start:from,end:to});
let ancillaryRan=0,secondaryGranted=true;
const unregisterPressure=runtime.registerWorldPresentation((_dt,_camera,frame)=>{
  ancillaryRan++;secondaryGranted=frame.claim({calls:48,instances:48,coverage:1,reads:1,volume:0});
});
runtime.update(.1,lodCamera);
assert.equal(ancillaryRan,1);assert.equal(secondaryGranted,false);
assert.ok(priorityBeam.active&&scene.children.some(o=>o.name==='StudioMergedAdditive'&&o.visible),'critical beam cannot be starved by secondary presentation');
unregisterPressure();runtime.resetTransient();
const liveBeam=runtime.spawn({kind:'beam',start:from,end:to,...DRONE_BEAM_VISUAL});
assert.ok(liveBeam.active);
runtime.update(.12,lodCamera);
const liveMesh=()=>scene.children.find(o=>o.name==='StudioMergedAdditive'&&o.visible);
let mesh=liveMesh();
assert.ok(mesh);assert.equal(mesh.geometry.instanceCount,4);
assert.equal(runtime.frameCost.calls,1);
const rig=mesh.geometry.getAttribute('aRig'),world=mesh.geometry.getAttribute('aWorldOrigin');
const indexFor=kind=>Array.from({length:mesh.geometry.instanceCount},(_,i)=>i).find(i=>rig.getW(i)===kind);
const endpoint=kind=>{const i=indexFor(kind);return [world.getX(i),world.getY(i),world.getZ(i)];};
assert.deepEqual(endpoint(1),[-2,0,0]);assert.deepEqual(endpoint(4),[2,0,0]);
const pose=mesh.geometry.getAttribute('aPose'),dims=mesh.geometry.getAttribute('aRig2');
const visualDiameter=kind=>{const i=indexFor(kind);return 2*pose.getZ(i)*dims.getW(i);};
for(const [kind,diameter] of [[1,DRONE_BEAM_VISUAL.originSize],[2,DRONE_BEAM_VISUAL.width],[3,DRONE_BEAM_VISUAL.width],[4,DRONE_BEAM_VISUAL.hitSize]]){
  assert.ok(Math.abs(visualDiameter(kind)-diameter)<1e-5,'game visual override reaches package instance attributes');
}
const material=mesh.material;
liveBeam.setEndpoints({x:-1,y:.5,z:1},{x:3,y:1,z:-2});
runtime.update(.05,lodCamera);
mesh=liveMesh();assert.equal(mesh.material,material,'visual endpoint updates reuse shader material');
assert.deepEqual(endpoint(1),[-1,.5,1]);assert.deepEqual(endpoint(4),[3,1,-2]);
liveBeam.setEndpoints({x:-100,y:0,z:0},{x:100,y:0,z:0});
runtime.update(.05,lodCamera);
mesh=liveMesh();assert.ok(mesh);assert.ok(mesh.geometry.instanceCount>=1&&mesh.geometry.instanceCount<=2,'both offscreen caps absent, connecting strip remains');
assert.ok(Array.from({length:mesh.geometry.instanceCount},(_,i)=>mesh.geometry.getAttribute('aRig').getW(i)).every(k=>k===2||k===3));
const r=mesh.geometry.getAttribute('aRig2');
const spanScale=mesh.geometry.getAttribute('aPose').getZ(0);
assert.ok(r.getX(0)*spanScale>90&&r.getY(0)*spanScale>90&&r.getZ(0)*spanScale<20
  &&Math.abs((r.getX(0)+r.getY(0))*spanScale-200)<1e-3,'clipped strip preserves absolute source/target distance in world units');
liveBeam.setEndpoints({x:-100,y:100,z:0},{x:100,y:100,z:0});
runtime.update(.05,lodCamera);assert.equal(runtime.frameCost.calls,0);
assert.ok(liveBeam.active);
runtime.update(.35,lodCamera);assert.equal(liveBeam.active,false,'authored animation remapped to original lease duration');
const old=runtime.spawn({kind:'beam',start:from,end:to});runtime.reset('beam');assert.equal(old.active,false);
const current=runtime.spawn({kind:'beam',start:from,end:to});
old.setEndpoints({x:999,y:0,z:0},{x:1000,y:0,z:0});
runtime.reset('studio');assert.ok(current.active,'group reset does not terminate the dynamic beam channel');
runtime.update(.1,lodCamera);assert.equal(runtime.frameCost.calls,1);
runtime.reset('beam');assert.equal(current.active,false);assert.equal(runtime.spawn({kind:'beam',start:{x:NaN,y:0,z:0},end:to}).active,false);
const visual={isActive:false,position:{x:0,y:0,z:0},velocity:{x:5,y:0,z:0}};
const unregister=runtime.registerSmokeTrail(()=>[visual]);
runtime.update(.1,lodCamera);
const trail=scene.children.find(o=>o.name==='StudioSmokeTrail');
assert.equal(trail.visible,false);assert.equal(trail.geometry.instanceCount,0);
visual.isActive=true;
for(let i=0;i<8;i++)runtime.update(.06,lodCamera);
assert.ok(trail.visible&&trail.geometry.instanceCount>0&&trail.geometry.instanceCount<256);
assert.equal(runtime.frameCost.calls,1);
visual.isActive=false;
runtime.update(2,lodCamera);
assert.equal(trail.visible,false);assert.equal(trail.geometry.instanceCount,0);assert.equal(runtime.frameCost.calls,0);
unregister();
// Regression: 1080p near-game cameras previously dropped both end glows.
for (const z of [4,6,8,10,14,30,45,49]) {
  const nearScene=new THREE.Scene(),nearFx=new FxRuntime({scene:nearScene,studioViewportHeight:()=>1080});
  const nearCam=new THREE.PerspectiveCamera(60,16/9,.1,200);
  nearCam.position.set(0,2,z);nearCam.lookAt(0,1,0);
  nearFx.spawn({kind:'beam',start:{x:-2,y:1,z:0},end:{x:2,y:1,z:0},...DRONE_BEAM_VISUAL});
  nearFx.update(.18,nearCam);
  const m=nearScene.children.find(o=>o.name==='StudioMergedAdditive'&&o.visible);
  assert.ok(m,'near visual draw');
  const ids=Array.from({length:m.geometry.instanceCount},(_,i)=>m.geometry.getAttribute('aRig').getW(i));
  assert.deepEqual(ids.sort(),[1,2,3,4],'all authored near components at camera distance '+z);
  assert.equal(m.material.uniforms.uLite.value,false);
  assert.equal(nearFx.frameCost.calls,1,'full near quality in one batch');
  nearFx.dispose();
}
// A depleted budget cannot suppress a visible near group, but still limits the far group.
const pressureScene=new THREE.Scene(),pressureFx=new FxRuntime({scene:pressureScene});
const stopPressure=pressureFx.registerWorldPresentation((_dt,_cam,frame)=>frame.claim({calls:48,instances:256,coverage:5,reads:12,volume:12}));
const nearGroup=pressureFx.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:0,z:-39,scale:.1});
const farGroup=pressureFx.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:0,z:-65,scale:.1});
pressureFx.update(.3,lodCamera);
assert.ok(nearGroup.active&&farGroup.active);
assert.ok(pressureScene.children.some(g=>g.isGroup&&g.position.z===-39&&g.visible));
assert.ok(!pressureScene.children.some(g=>g.isGroup&&g.position.z===-65&&g.visible));
assert.ok(pressureFx.frameCost.calls>48,'near cost is accounted, not hidden');
stopPressure();pressureFx.dispose();
assert.equal(runtime.spawn({kind:'studio',groupId:'missing',x:0,y:0,z:0}).active,false);
runtime.dispose();assert.equal(scene.children.length,0);
console.log('Studio FxRuntime: all released groups, pooled reuse, stale handles, version fallback, budget, culling, scale, cross-release batching, trail idle, dynamic drone visual priority, near endpoint retention, clipped span and cleanup passed');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try { await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64')); } catch (error) { console.error(error.name+': '+error.message);process.exitCode=1; }
