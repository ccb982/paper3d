import * as T from 'three';
import { MOBILE_RUNTIME, TERRAIN_RAW_POSITIONS } from '../src/platform/RuntimeBudget';
import { buildVisibility, EXPLORE_FOG } from '../src/services/visibility';
import { advanceSimClock,simNow } from '../src/services/SimClock';
import { SunCycle } from '../src/services/render/SunCycle';
import { gameLights,LIGHT_TUNING } from '../src/services/render/GameLights';
import { CloudSolver } from '../src/services/render/CloudSolver';
import * as clouds from '../src/services/fx/cloudNoise';
import { createBlizzardSnow } from '../src/services/fx/BlizzardView';
import { BlowingSnow } from '../src/services/fx/BlowingSnow';
import { winter } from '../src/services/render/BlizzardWeather';
import { blizzardAt } from '../src/systems/world/Blizzard';
import { effectSystem,type ActiveEffect } from '../src/services/combat/EffectSystem';
import { COURT } from '../src/services/map/decor/RegionalLandmarks';
import { SceneFirePool } from '../src/services/fx/SceneFirePool';
import { FxRuntime } from '../src/fx';
import { RasterMap } from '../src/services/map/RasterMap';
import { regionNames,regionLabels } from '../src/services/map/RegionStyle';
import { RegionalEncounter } from '../src/modes/world/RegionalEncounter';
import { quantizePositions,type FaceGeometry } from '../src/services/map/FaceBuild';
import { computeTableGeometry } from '../src/services/map/PatchCompute';
import { buildSnapshotFromChunks,makeSnapshotSource,computeChunkMapsRGBA } from '../src/services/map/bakeCompute';
import { assembleChunkMaps } from '../src/services/map/ChunkAppearance';
import { buildTileRenderConfig } from '../src/services/map/TileRenderConfig';
import { prepareTerrainSurfaces } from '../src/services/map/TerrainSurface';
import { TerrainMaterial,WallMaterial,updateTerrainLighting,updateWallMaterialsLighting,configureTerrainMaterialStorage } from '../src/services/map/TerrainMaterial';
import { createWaterMesh,sharedWaterMaterial } from '../src/services/map/WaterMaterial';
import { assembleArchitecture } from '../src/services/map/decor/RegionalArchitecture';
import { buildCaveCaps } from '../src/services/map/decor/CaveCap';
import { fixtureShadows,packPropVolumes } from '../src/services/map/decor/PropShadows';
import { planChunkDecals } from '../src/services/map/decor/TileDecalBase';

// A small sector of a real generated world. Controls simulate the user action,
// never change the player's map, save or installed effects.
const el=(id:string)=>document.getElementById(id)!;
const params=new URLSearchParams(location.search);
const idx=Math.max(0,regionNames.findIndex(k=>k===params.get('region')));
const region=regionNames[idx],seed=417;
const bookmarks=[[-462,322],[338,-634],[-46,342],[358,850],[46,-942],[-566,-846],[278,126],[-822,1054]];
const pit=region==='rim'&&params.get('pit')==='1';
const notes=[
 '压实黄土、铁色岩脉和木梁矿棚。勘探杆落地时扬起矿粉。',
 '浅色陶瓷涂层、深色双轨。道岔合闸后观察配重和轨火。',
 '岩孔随机起火。向下连打同一块火山岩两次，观察岩浆外溢和接触伤害。',
 '看风从雪面卷起细雪。点炉六秒后冰屏消融，驿亭仍然可用。',
 '踩键改变移动节拍，或在紫晶法阵中心站稳 3 秒，获得 30 秒攻速加成。',
 '湿岸潮线与引航灯。转灯后观察真实浅滩上的指引。',
 '珠白堤板与冷光水镜。踩板一秒后观察环波和侧向回声。',
 '旧城砖石、雨湿路面与蒸汽。敲钟后观察钟下落尘。'
];
const verbs=['压杆勘探','切轨放行','射击岩塞','点燃暖炉','踩下短键','转动引航灯','踩下感应板','敲响警钟'];
if(pit){
  bookmarks[0]=[90,1126];verbs[0]='提起矿斗';
  notes[0]='沿着轨道走到矿坑边。启动提升机，观察矿斗从下层采掘台上升。';
}
const link=(field:string,value:string)=>{const p=new URLSearchParams(location.search);p.set(field,value);return '?'+p;};
el('title').textContent=pit?'雷姆必拓 · 露天矿场':regionLabels[idx];el('description').textContent=notes[idx];
for(const [i,k] of regionNames.entries()){
  const b=document.createElement('button');b.textContent=regionLabels[i].split(' · ')[0];
  b.setAttribute('aria-pressed',String(i===idx));b.onclick=()=>location.search=link('region',k);el('region').append(b);
}
const mode=el('mode') as HTMLAnchorElement;
mode.textContent=MOBILE_RUNTIME?'桌面档':'手机档';mode.href=link('touch',MOBILE_RUNTIME?'0':'1');
const fail=(msg:unknown)=>{el('error').textContent+=String(msg)+'\n';};
const raster=new RasterMap(seed),read=(a:number,b:number)=>raster.getChunkData(a,b);
// Reopen a stable bookmark in seed 417. The map still owns the material,
// placement, elevation, heading and track length. Never manufacture a site.
function choose(){
  const [wx,wz]=bookmarks[idx],cx=Math.floor(wx/60),cz=Math.floor(wz/60);
  raster.ensureData(cx,cz);
  const cd=read(cx,cz);
  const i=Math.floor((wz-cz*60)/4)*15+Math.floor((wx-cx*60)/4);
  const t=cd?.regionalSites?.find(a=>a.kind===(pit?'pithead':region)&&a.index===i);
  if(!t)throw Error('种子 417 的地区坐标已发生变化，请更新检视点 '+region);
  const offset=t.bankPost?1.42:0;
  return {x:wx+offset*t.dz,z:wz-offset*t.dx,t};
}

const scene=new T.Scene(),camera=new T.PerspectiveCamera(43,16/9,.09,205),sun=new SunCycle();
const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:params.has('qa')});
renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=LIGHT_TUNING.exposure;
renderer.debug.onShaderError=(gl,p,v,f)=>fail([gl.getProgramInfoLog(p),gl.getShaderInfoLog(v),gl.getShaderInfoLog(f)].join('\n'));
configureTerrainMaterialStorage(renderer.capabilities.maxFragmentUniforms,MOBILE_RUNTIME);
const width=T.MathUtils.clamp(Number(params.get('width'))||(MOBILE_RUNTIME?960:1440),480,2880);
renderer.setSize(width,width*9/16,false);
const canvas=renderer.domElement;
document.querySelector('article')!.append(canvas);
gameLights.setup(scene);
gameLights.setOutdoor(true);
const solver=new CloudSolver(renderer);
solver.setHour(12);solver.reset();
for(let i=0;i<5;i++)solver.update(.48);
clouds.setCloudNoiseSource(()=>({current:solver.getCurrentTexture(),previous:solver.getPrevTexture(),blend:solver.getBlend()}));
const fx=new FxRuntime({scene,renderer,studioViewportHeight:()=>canvas.height,studioCloud:clouds.getCloudNoiseFrame});
const flakes=createBlizzardSnow(),gusts=new BlowingSnow(fx);
flakes.visible=false;scene.add(flakes);
const levels=new Map<number,number>(),lighting=new Map<number,TerrainMaterial>();
const lavaPoint={x:-50.5,z:346.5};
let dug=false,testingLava=false,refreshFloor:()=>void;
function addFaces(g:FaceGeometry,mat:T.ShaderMaterial,x:number,z:number){
  const geo=new T.BufferGeometry();
  const pos=TERRAIN_RAW_POSITIONS?g.vertices:(g.vertices16??quantizePositions(g));
  geo.setAttribute('position',new T.BufferAttribute(pos,3,!TERRAIN_RAW_POSITIONS));
  geo.setAttribute('uv',new T.BufferAttribute(g.uvs!,2,true));
  geo.setAttribute('color',new T.BufferAttribute(g.colors!,4,true));
  geo.setIndex(new T.BufferAttribute(g.indices,1));
  const mesh=new T.Mesh(geo,mat);mesh.frustumCulled=false;
  mesh.position.set(x*60+30,0,z*60+30);scene.add(mesh);return mesh;
}
function addChunk(x:number,z:number){
  const cd=read(x,z)!;
  const g=computeTableGeometry(read,seed,x,z,cd.levels,null,null,undefined,false,undefined,4,cd.blockTypes.includes(4)?'full':'none');
  const q=makeSnapshotSource(buildSnapshotFromChunks(seed,x,z,read));
  const decals=planChunkDecals({seed,cx:x,cz:z,groupKey:cd.groupKey,blockTypes:cd.blockTypes});
  const b=computeChunkMapsRGBA(q,x,z,{decals,propVolumes:packPropVolumes(fixtureShadows(cd))},MOBILE_RUNTIME);
  const m=assembleChunkMaps(b.albedo,b.light,b.low);
  const cfg=buildTileRenderConfig(cd,q.palette);
  const top=new TerrainMaterial(m.albedo,m.lightmap,m.matLow,cfg,true);
  lighting.set(x*1048576+z,top);
  let floor=addFaces(g.top,top,x,z);
  if(region==='siesta'&&x===-1&&z===5){
    refreshFloor=()=>{
      const geom=computeTableGeometry(read,seed,x,z,cd.levels,null,null,raster.levelAtWorld,false,undefined,4,'none');
      floor.removeFromParent();floor.geometry.dispose();
      floor=addFaces(geom.top,top,x,z);
    };
  }
  if(g.wall.indices.length)addFaces(g.wall,new WallMaterial(m.albedo,m.lightmap,cfg,true),x,z);
  const buildings=assembleArchitecture(cd).finish();
  if(buildings){buildings.position.set(x*60,0,z*60);scene.add(buildings);}
  const cap=buildCaveCaps(x,z,seed,cd.caveCap,top,cd.caveCeil,cd.roofMaterial);
  if(cap){cap.mesh.position.set(x*60+30,0,z*60+30);scene.add(cap.mesh);}
  if(g.water?.vertices.length){
    const water=createWaterMesh(g.water);water.position.set(x*60+30,0,z*60+30);scene.add(water);
    g.water.blockLevels?.forEach((v,k)=>levels.set(k,v));
  }
}

const target=new T.Vector3(),fires=new SceneFirePool();
const actor=(kind:string)=>({position:new T.Vector3(),camp:kind,entity:{id:kind==='player'?0:1,kind},
  lifeState:'active',dead:false,hp:360,maxHp:360,attackSpeed:0,effects:null as ActiveEffect[]|null,
  onTakeDamage(n:number){this.hp=Math.max(0,this.hp-n);this.dead=!this.hp;}});
const player=actor('player'),enemy=actor('enemy');
let distance=Number(params.get('dist'))||17,pitch=.63,yaw=0,enabled=true,paused=false,last=0,noticeUntil=0,enemyAge=0,side=-1;
let lastAction=0;
let encounter:RegionalEncounter,spot:ReturnType<typeof choose>;
const action=el('act') as HTMLButtonElement,light=el('light') as HTMLSelectElement;
light.value=params.get('hour')||'12';
function msg(text:string){el('notice').textContent=text;noticeUntil=simNow()+2;}
const focus=new T.Vector3(),probe=new T.Vector3();
let weatherAge=0,day=1,walkTime=-1;
const boot={};
function locateSnow(){
  const {x,z,t}=spot;
  if(region==='kjerag'){focus.set(351,62,853.7);return;}
  let best=-Infinity;
  for(let dz=-6;dz<=6;dz++)for(let dx=-6;dx<=6;dx++){
    const u=x+dx,v=z+dz,y=raster.surfaceHeightAt(u,v);
    if(Math.abs(y-t.y)>.38||dx*dx+dz*dz<10)continue;
    let score=-Math.hypot(dx,dz);
    for(let i=-4;i<=4;i++)for(let j=-1;j<=1;j++){
      const m=u+i,n=v+j,d=raster.tileDefAt(m,n);
      if(Math.abs(raster.surfaceHeightAt(m,n)-y)<.12&&d.id!==2&&d.id!==4&&!raster.underRoof(m,y+.1,n))score+=3;
    }
    if(score>best){best=score;focus.set(u,y,v);}
  }
}
function weather(storm:boolean,seconds=60){
  weatherAge=storm?60:0;
  raster.snow.advance(seconds,storm?blizzardAt(weatherAge).wind:0);
  el('storm').setAttribute('aria-pressed',String(storm));
  if(!storm){gusts.hide();winter.value.set(0,0,0);flakes.visible=false;}
}
function snowAction(shot:boolean){
  if(!raster.snow.hasCover(read(Math.floor(focus.x/60),Math.floor(focus.z/60))!)){
    msg('先在这里下场暴风雪');return;
  }
  target.copy(focus);target.y+=.36;distance=8.6;pitch=.77;yaw=-.32;
  if(paused){paused=false;el('pause').textContent='暂停';}
  if(!shot){
    raster.snow.forget(boot);walkTime=0;
  }else{
    const {x,y,z}=focus;
    const a={x:x-3.1,y:y+.126,z:z+.43},b={x:x+2.35,y:y+.006,z:z+1.24};
    encounter.snowContact(a,b,true);
    for(let i=0;i<3;i++){
      const hit={x:x-1.6+i*1.27,y,z:z+1.54+.18*Math.sin(i*2)};
      encounter.snowContact({...hit,y:y+1},hit,true);
    }
  }
  frame(0);
}
function reset(){
  encounter?.dispose();fires.clear();fx.resetTransient();
  weather(false,0);raster.snow.reset();walkTime=-1;
  for(const a of [player,enemy]){a.hp=360;a.dead=false;a.effects=null;a.attackSpeed=0;}
  testingLava=false;
  if(dug){read(-1,5)!.levels.fill(0);refreshFloor();dug=false;}
  el('notice').textContent='';enemyAge=0;lastAction=0;action.textContent=verbs[idx];action.disabled=false;
  const {x,z,t}=spot;
  player.position.set(x+t.dx*1.75,t.y,z+t.dz*1.75);
  const host={scene,player,raster,fires,host:{},swarm:{count:0,pool:{count:0}},notice:msg,
    entities:{fillBasesInto(out:unknown[]){out.length=0;if(enemyAge>0||testingLava)out.push(enemy);}},
    chunks:{snowLighting:(a:number,b:number)=>lighting.get(a*1048576+b),water:{blockLevelOf:(k:number)=>levels.get(k)},queryPropsNear:()=>null}};
  encounter=new RegionalEncounter(host as unknown as ConstructorParameters<typeof RegionalEncounter>[0]);
  encounter.scan(.01,true);
}
function dig(){
  if(region!=='siesta')return;
  if(paused){paused=false;el('pause').textContent='暂停';}
  if(!testingLava&&lastAction>0){reset();frame(.01);}
  const {x,z}=lavaPoint;
  target.set(x,.48,z);distance=13.7;pitch=.75;yaw=-.73;
  const y=raster.surfaceHeightAt(x,z);
  encounter.snowContact({x,y:y+1,z},{x,y,z},true);
  if(raster.digCells(-1,5,[{lx:Math.floor(x+60),lz:Math.floor(z-300)}]))refreshFloor();
  dug=testingLava=true;
  const bed=raster.surfaceHeightAt(x,z);
  player.position.set(x,bed,z);
  enemy.position.set(x+2,raster.surfaceHeightAt(x+2,z),z);
  if(!encounter.breach(x,z)&&!encounter.volcano.field.active)msg('已挖开第一层 · 再向下打一发');
  lastAction=simNow();frame(.01);
}
function activate(key=-1){
  if(paused){paused=false;el('pause').textContent='暂停';}
  if(lastAction>0&&(region!=='kjerag'||action.textContent==='重新演示')){
    reset();
    frame(.01);
  }
  side=key;
  lastAction=simNow();
  const {x,z,t}=spot;
  if(region==='kjerag'&&!encounter.prompt)encounter.scan(0,true);
  if(region==='siesta')encounter.onShot({x:x+t.dx*4,y:t.y+.68,z:z+t.dz*4},{x,y:t.y+.68,z});
  else if(region==='leithanien'||region==='aegir'){
    const u=region==='leithanien'?side*.84:0,v=key===0?COURT:.75;
    player.position.set(x+t.dx*v+t.dz*u,t.y,z+t.dz*v-t.dx*u);
    side=key;
  }else encounter.interact();
  if(region==='columbia'||region==='aegir'||region==='victoria')enemyAge=.001;
  if(region==='kjerag'){
    action.textContent=encounter.nearHeater(x,t.y,z)?'关闭暖炉':'点燃暖炉';
  }else if(region!=='leithanien'){
    action.textContent='重新演示';
  }
}
function frame(dt:number){
  const now=advanceSimClock(dt);
  const {x,z,t}=spot;
  if(enemyAge>0){
    enemyAge+=dt;
    const v=region==='columbia'?Math.max(3,12-enemyAge*6):6+Math.sin(enemyAge*2)*2;
    enemy.position.set(x+v*t.dx-t.dz,t.y,z+v*t.dz+t.dx);
  }
  sun.reset(+light.value);
  gameLights.follow(target,sun.current,sun.moon);
  updateTerrainLighting(sun.current);updateWallMaterialsLighting(sun.current);
  scene.background=new T.Color(sun.sky.horizon);scene.fog=new T.Fog(sun.sky.horizon,EXPLORE_FOG.near,EXPLORE_FOG.far);
  if(levels.size){
    sharedWaterMaterial.updateGerstner(dt);
    sharedWaterMaterial.renderDetailRT(renderer,now);
  }
  const w=sharedWaterMaterial.uniforms;
  w.uTime.value=now;w.uSunDay.value=sun.current.daylight;w.uSunDir.value.copy(sun.current.dir);
  w.uSunColor.value.setHex(sun.current.color).multiplyScalar(sun.current.intensityScale);
  camera.position.set(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(distance).add(target);
  camera.lookAt(target);camera.updateMatrixWorld();
  const vis=buildVisibility(camera);
  solver.update(dt);clouds.syncCloudMaterialUniforms();
  if(weatherAge){
    weatherAge+=dt;
    const storm=blizzardAt(60+weatherAge%43);
    if(enabled)gusts.update(weatherAge,storm.wind,vis,raster,false);
    else gusts.hide();
    winter.value.set(storm.wind,storm.snow,storm.ice);
    flakes.visible=enabled;
  }
  raster.snow.advance(dt,weatherAge?winter.value.x:0);
  if(walkTime>=0){
    const t=Math.min(1,walkTime/2.26);
    probe.set(focus.x-3.92+t*7.84,focus.y,focus.z-.79+.35*Math.sin(5.3*t));
    probe.y=raster.standingHeightAt(probe.x,probe.z,probe.y);
    if(raster.snow.walk(boot,probe,true))encounter.step(probe);
    walkTime=t===1?-1:walkTime+dt;
  }
  const depth=raster.snow.depthAt(focus.x,focus.z,focus.y);
  el('depth').textContent='第 '+day+' 天 · 观测点雪深 '+(depth*100).toFixed(1)+' 厘米';
  effectSystem.tickEntity(player as unknown as Parameters<typeof effectSystem.tickEntity>[0],dt);
  encounter.scan(dt,true);
  const field=encounter.volcano.field;
  const boost=player.effects?.find(e=>e.id==='leithanien-practice');
  el('measure').textContent=testingLava?
    '测点生命值　喷口处 '+player.hp+' / 360　两米外敌人 '+enemy.hp+' / 360　熔流 '+field.cells.size+' 格':
    boost?'攻速 +'+player.attackSpeed+'　共鸣剩余 '+Math.ceil(boost.remaining)+' 秒':'';
  fires.update(dt,enabled?fx:null,vis);
  encounter.present(dt,enabled?fx:null,vis);
  fx.update(dt,camera,vis,true);
  renderer.render(scene,camera);
  if(now>noticeUntil)el('notice').textContent='';
  if(region==='kjerag'&&!encounter.nearHeater(x,t.y,z)){
    const empty=lastAction>0&&encounter.prompt==='';
    action.textContent=empty?'重新演示':'点燃暖炉';
  }
  el('status').textContent=(MOBILE_RUNTIME?'手机档':'桌面档')+' · '+distance.toFixed(1)+' 米 · '+width+' × '+canvas.height;
}
function animate(time:number){
  if(!paused)frame(Math.min(.08,(time-last)*.001));
  last=time;requestAnimationFrame(animate);
}
function zoom(d:number){distance=T.MathUtils.clamp(d,7,pit?62:36);frame(0);}
async function main(){
  if(!await prepareTerrainSurfaces())throw Error('未能读取材质图集');
  spot=choose();
  const {x,z,t}=spot;
  const cx=Math.round(x/60),cz=Math.round(z/60);
  for(let a=cx-2;a<=cx+1;a++)for(let b=cz-2;b<=cz+1;b++)raster.ensureData(a,b);
  // A 50 m drop reveals the opposite benches well beyond a normal
  // inspection window. Include the real far wall behind the lower switchback.
  for(let a=cx-(pit?2:1);a<=cx;a++)for(let b=cz-(pit?2:1);b<=cz;b++)addChunk(a,b);
  const lead=pit?1.69:region==='leithanien'?3.69:region==='iberia'||region==='siesta'||region==='columbia'?2.8:1.25;
  const tall=region==='iberia'||region==='victoria';
  if(tall&&!params.has('dist'))distance=21;
  if(pit&&!params.has('dist'))distance=24;
  if(region==='leithanien'&&!params.has('dist'))distance=18;
  target.set(x+t.dx*lead,t.y+(pit?1.93:tall?2.12:region==='kjerag'?1.47:.81),z+t.dz*lead);
  yaw=Math.atan2(t.dx,t.dz)+(region==='siesta'||region==='iberia'||region==='columbia'?-1.03:-.58);
  if(pit){yaw+=2.86;pitch=.47;}
  if(region==='leithanien')pitch=.802;
  const original=target.clone(),angle=yaw,dist=distance,initialPitch=pitch;
  locateSnow();raster.beginDay(day);
  reset();
  el('walk').onclick=()=>snowAction(false);el('shoot').onclick=()=>snowAction(true);
  el('storm').onclick=()=>{weather(true);frame(.01);};
  el('melt').onclick=()=>{weather(false);frame(.01);};
  el('day').onclick=()=>{weather(false,0);walkTime=-1;raster.beginDay(++day);frame(.01);};
  action.onclick=()=>activate(-1);
  const extra=(id:string,label:string,click:()=>void)=>{
    const b=document.createElement('button');b.id=id;b.textContent=label;b.onclick=click;action.after(b);
  };
  if(region==='leithanien'){
    extra('practice','入阵修炼',()=>activate(0));extra('slow','踩下长键',()=>activate(1));
  }else if(region==='siesta'){
    extra('cool','推进 5 秒',()=>{for(let i=0;i<20;i++)frame(.25);});
    extra('dig','向下打一发',dig);
  }else if(region==='rim'){
    extra('pit',pit?'返回勘探站':'露天矿场',()=>location.search=link('pit',pit?'0':'1'));
    if(pit)extra('overlook','俯看矿道',()=>{target.set(92,-8,1112);pitch=1.08;yaw=.56;zoom(57);});
  }
  el('reset').onclick=()=>{target.copy(original);yaw=angle;distance=dist;pitch=initialPitch;reset();frame(0);};
  el('close').onclick=()=>zoom(9);el('far').onclick=()=>zoom(32);
  el('pause').onclick=()=>{paused=!paused;el('pause').textContent=paused?'继续':'暂停';};
  el('fx').onclick=()=>{enabled=!enabled;el('fx').setAttribute('aria-pressed',String(enabled));frame(0);};
  light.onchange=()=>frame(0);
  canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId)){yaw-=e.movementX*.012;pitch=T.MathUtils.clamp(pitch+e.movementY*.007,.37,1.4);frame(0);}};
  canvas.onwheel=e=>{e.preventDefault();zoom(distance+e.deltaY*.028);};
  frame(.02);last=performance.now();
  if(params.has('qa'))Object.assign(window,{regionCheck:{frame,activate,dig,reset,fx,spot,scene,fires,renderer,player,enemy,peek:()=>encounter,
    raster,levels,focus,snowAction,weather,camera,enable:(value:boolean)=>{enabled=value;frame(0);},
    view:(angle:number,elevation:number,d:number)=>{yaw=angle;pitch=elevation;zoom(d);},pose:()=>({yaw,pitch,distance})}});
  else requestAnimationFrame(animate);
  document.body.dataset.ready='1';
}
main().catch(e=>fail(e.stack||e));
