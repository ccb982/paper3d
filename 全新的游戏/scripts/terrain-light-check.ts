import * as THREE from 'three';
import { MOBILE_RUNTIME, TERRAIN_RAW_POSITIONS } from '../src/platform/RuntimeBudget';
import { EXPLORE_FOG } from '../src/services/visibility';
import { SunCycle } from '../src/services/render/SunCycle';
import { LIGHT_TUNING } from '../src/services/render/GameLights';
import { RasterMap } from '../src/services/map/RasterMap';
import { landformForChunk } from '../src/services/map/WorldLandforms';
import { quantizePositions, type FaceGeometry } from '../src/services/map/FaceBuild';
import { computeTableGeometry } from '../src/services/map/PatchCompute';
import { buildSnapshotFromChunks, makeSnapshotSource, computeChunkMapsRGBA } from '../src/services/map/bakeCompute';
import { assembleChunkMaps } from '../src/services/map/ChunkAppearance';
import { buildTileRenderConfig } from '../src/services/map/TileRenderConfig';
import {planChunkProps,buildPropLayer,computePropVolumes} from '../src/services/map/decor/MapEntityDecorBase';
import {packPropVolumes} from '../src/services/map/decor/PropShadows';
import {buildCementPlinthsFromTiles} from '../src/services/map/decor/CementPlinth';
import '../src/services/map/decor/CollectibleProps';
import {planChunkDecals} from '../src/services/map/decor/TileDecalBase';
import { prepareTerrainSurfaces } from '../src/services/map/TerrainSurface';
import { TerrainMaterial, WallMaterial, updateTerrainLighting, updateWallMaterialsLighting, configureTerrainMaterialStorage } from '../src/services/map/TerrainMaterial';

const el=(id:string)=>document.getElementById(id)!;
const fail=(e:unknown)=>{el('error').textContent+=String(e)+'\n';};
const select=el('place') as HTMLSelectElement;
const params=new URLSearchParams(location.search);
const place=params.get('place');
if(place&&[...select.options].some(o=>o.value===place))select.value=place;
const buttons=[...document.querySelectorAll<HTMLButtonElement>('button[data-hour]')];
const seed=417, raster=new RasterMap(seed), sun=new SunCycle();
const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera(44,16/9,.1,220);
const renderer=new THREE.WebGLRenderer({antialias:false});
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=LIGHT_TUNING.exposure;
renderer.debug.onShaderError=(gl,p,v,f)=>fail([gl.getProgramInfoLog(p),gl.getShaderInfoLog(v),gl.getShaderInfoLog(f)].join('\n'));
configureTerrainMaterialStorage(renderer.capabilities.maxFragmentUniforms,MOBILE_RUNTIME);
document.querySelector('article')!.append(renderer.domElement);
el('samples').setAttribute('href','./terrain-material-check.html'+location.search);
function updateModeLink(){
  const next=new URLSearchParams(params);
  next.set('place',select.value);
  next.set('touch',MOBILE_RUNTIME?'0':'1');
  el('mode').setAttribute('href','?'+next);
}
el('mode').textContent=MOBILE_RUNTIME?'切到桌面':'切到手机';
const target=new THREE.Vector3(),release:(()=>void)[]=[];
const hemi=new THREE.HemisphereLight(LIGHT_TUNING.outdoorSky,LIGHT_TUNING.outdoorGround,LIGHT_TUNING.outdoorIntensity);
const direct=new THREE.DirectionalLight(LIGHT_TUNING.sunColor,LIGHT_TUNING.sunIntensity);
let decorations:{key:string;x:number;y:number;z:number}[]=[];
let hour=12,distance=38,yaw=.61,half=false,ready=false;
const read=(x:number,z:number)=>raster.getChunkData(x,z);
function addFaces(g:FaceGeometry, mat:THREE.ShaderMaterial,x:number,z:number){
  const geo=new THREE.BufferGeometry();
  const positions=TERRAIN_RAW_POSITIONS?g.vertices:(g.vertices16??quantizePositions(g));
  geo.setAttribute('position',new THREE.BufferAttribute(positions,3,!TERRAIN_RAW_POSITIONS));
  geo.setAttribute('uv',new THREE.BufferAttribute(g.uvs!,2,true));
  geo.setAttribute('color',new THREE.BufferAttribute(g.colors!,4,true));
  geo.setIndex(new THREE.BufferAttribute(g.indices,1));
  const mesh=new THREE.Mesh(geo,mat);mesh.frustumCulled=false;
  mesh.position.set(x*60+30,0,z*60+30);scene.add(mesh);
  release.push(()=>{geo.dispose();mat.dispose();});
}
function render(){
  if(!ready)return;
  sun.reset(hour);
  updateTerrainLighting(sun.current);
  updateWallMaterialsLighting(sun.current);
  direct.color.setHex(sun.current.color);direct.intensity=LIGHT_TUNING.sunIntensity*sun.current.intensityScale;
  direct.position.copy(target).addScaledVector(new THREE.Vector3(sun.current.dir.x,sun.current.dir.y,sun.current.dir.z),90);
  direct.target.position.copy(target);hemi.intensity=LIGHT_TUNING.outdoorIntensity*(.55+.45*sun.current.daylight);
  scene.background=new THREE.Color(sun.sky.horizon);
  scene.fog=new THREE.Fog(sun.sky.horizon,EXPLORE_FOG.near,EXPLORE_FOG.far);
  const pitch=select.value==='gorge'?1.06:select.value==='massif'?1.16:.91;
  const focus=target.clone();
  if(select.value==='gorge')focus.y+=Math.min(7,Math.max(0,distance-10)*.28);
  camera.position.set(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(distance).add(focus);
  camera.lookAt(focus);
  const width=(MOBILE_RUNTIME?1120:1536)/(half?2:1);
  if(renderer.domElement.width!==width)renderer.setSize(width,width*9/16,false);
  renderer.render(scene,camera);
  const code=renderer.getContext().getError();if(code)fail('WebGL '+code);
  buttons.forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.hour)===hour)));
  el('res').setAttribute('aria-pressed',String(half));
  el('status').textContent=(MOBILE_RUNTIME?'手机模式':'桌面模式')+'  ·  '+width+' × '+width*9/16+'  ·  世界种子 '+seed+'  ·  镜头距中心 '+distance.toFixed(0)+' m';
}
function findSite(kind:string){
  for(let i=-20;i<=20;i+=4)for(let j=-20;j<=20;j+=4){
    const region=landformForChunk(seed,i,j,15);
    if(region?.kind===kind)return region;
  }
  throw Error('没有找到地形 '+kind);
}
async function build(){
  ready=false;select.disabled=true;
  updateModeLink();
  el('status').textContent='正在烘焙地表与阴影…';
  scene.clear();release.splice(0).forEach(dispose=>dispose());scene.add(hemi,direct,direct.target);decorations=[];
  const region=findSite(select.value);
  const cx=Math.round(region.centerX/15),cz=Math.round(region.centerZ/15);
  // 山顶与谷底相差数十米。俯视时视线会越过山脊，需多画一圈真实地表。
  const radius=select.value==='massif'?2:1;
  for(let i=-radius-1;i<=radius;i++)for(let j=-radius-1;j<=radius;j++)raster.ensureData(cx+i,cz+j);
  const tx=region.centerX*4+2,tz=region.centerZ*4+2;
  target.set(tx,raster.surfaceHeightAt(tx,tz),tz);
  distance=select.value==='massif'?28:35;
  for(let x=cx-radius;x<cx+radius;x++)for(let z=cz-radius;z<cz+radius;z++){
    await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    const g=computeTableGeometry(read,seed,x,z,raster.levelsOf(x,z),null,null,undefined,false,undefined,4,'none');
    const q=makeSnapshotSource(buildSnapshotFromChunks(seed,x,z,read));
    const block=read(x,z)!;
    const plan={seed,cx:x,cz:z,groupKey:block.groupKey,blockTypes:block.blockTypes};
    const props=planChunkProps({...plan,surfaceHeightAt:(wx,wz)=>raster.surfaceHeightAt(wx,wz)}).filter(p=>p.propKey.startsWith('scenery_'));
    const decals=planChunkDecals(plan);
    const plinth=buildCementPlinthsFromTiles(raster.cementPlinthTilesOf(x,z));
    if(plinth){
      plinth.mesh.position.set(x*60,0,z*60);
      scene.add(plinth.mesh);
      release.push(()=>plinth.mesh.dispose());
    }
    const layer=buildPropLayer(props);
    if(layer){
      layer.position.set(x*60,0,z*60);scene.add(layer);
      layer.traverse(o=>{if(o instanceof THREE.InstancedMesh)release.push(()=>o.dispose());});
      for(const p of props)decorations.push({key:p.propKey,x:x*60+p.x,y:p.y,z:z*60+p.z});
    }
    const propVolumes=packPropVolumes(computePropVolumes(props,x,z));
    const b=computeChunkMapsRGBA(q,x,z,{decals,propVolumes},MOBILE_RUNTIME);
    const maps=assembleChunkMaps(b.albedo,b.light,b.low);
    const cfg=buildTileRenderConfig(read(x,z)!,q.palette);
    addFaces(g.top,new TerrainMaterial(maps.albedo,maps.lightmap,maps.matLow,cfg,true),x,z);
    addFaces(g.wall,new WallMaterial(maps.albedo,maps.lightmap,cfg,true),x,z);
    release.push(()=>{cfg.tileIds.dispose();maps.albedo.dispose();maps.matLow.dispose();maps.lightmap.dispose();});
  }
  if(params.has('scenery')&&decorations.length){
    const closest=decorations.filter(p=>p.key!=='scenery_slab').sort((a,b)=>Math.hypot(a.x-target.x,a.z-target.z)-Math.hypot(b.x-target.x,b.z-target.z))[0]??decorations[0];
    target.set(closest.x,closest.y,closest.z);distance=16;
  }
  document.body.dataset.scenery=JSON.stringify(decorations.map(p=>p.key));
  select.disabled=false;ready=true;render();
}
buttons.forEach(b=>b.onclick=()=>{hour=Number(b.dataset.hour);render();});
el('res').onclick=()=>{half=!half;render();};
select.onchange=()=>build().catch(fail);
const canvas=renderer.domElement;
canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId);
canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId)){yaw-=e.movementX*.012;render();}};
function zoom(delta:number){
  distance=THREE.MathUtils.clamp(distance+delta,6,select.value==='massif'?32:49);
  render();
}
el('closer').onclick=()=>zoom(-10);
el('farther').onclick=()=>zoom(10);
canvas.onwheel=e=>{e.preventDefault();zoom(e.deltaY*.035);};
prepareTerrainSurfaces().then(ok=>{if(!ok)fail('地表数据未加载');return build();}).catch(fail);
