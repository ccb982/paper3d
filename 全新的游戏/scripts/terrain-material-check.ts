import * as THREE from 'three';
import { MOBILE_RUNTIME, TERRAIN_RAW_POSITIONS } from '../src/platform/RuntimeBudget';
import { prepareTerrainSurfaces } from '../src/services/map/TerrainSurface';
import { buildTileRenderConfig } from '../src/services/map/TileRenderConfig';
import { TerrainMaterial, WallMaterial, configureTerrainMaterialStorage } from '../src/services/map/TerrainMaterial';
import { computeMaterialLowRGBA, MAT_LOW_RES } from '../src/services/map/materialLow';
import { tileById, type TileDef } from '../src/services/map/Tiles';
import { groupByKey } from '../src/services/map/TileGroups';
import { LIGHT_TUNING } from '../src/services/render/GameLights';
import { downsampleMaterial2x } from '../src/services/map/bakeCompute';
import { POS_XZ_OFF, POS_XZ_SPAN, POS_Y_OFF, POS_Y_SPAN } from '../src/services/map/FaceBuild';

const el=(key:string)=>document.getElementById(key)!;
const error=(s:string)=>{el('error').textContent+=s+'\n';};
const modes=['特写','中景','远景','掠地移动'];
const views=[...document.querySelectorAll<HTMLButtonElement>('button[data-view]')];
const renderer=new THREE.WebGLRenderer({antialias:false,alpha:false});
const gl=renderer.getContext();
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=LIGHT_TUNING.exposure;
el('field').setAttribute('href','./terrain-light-check.html'+location.search);
renderer.debug.onShaderError=(g,p,v,f)=>error([g.getProgramInfoLog(p),g.getShaderInfoLog(v),g.getShaderInfoLog(f)].join('\n'));
configureTerrainMaterialStorage(renderer.capabilities.maxFragmentUniforms, MOBILE_RUNTIME);
el('mode').textContent=(MOBILE_RUNTIME?'MOBILE':'DESKTOP')+'    /    WEBGL 2';
el('switch').textContent=MOBILE_RUNTIME?'切到桌面':'切到手机';
el('switch').setAttribute('href','?touch='+(MOBILE_RUNTIME?'0':'1'));

const white=new THREE.DataTexture(new Uint8Array([255,255,255,255]),1,1);
const light=new THREE.DataTexture(new Uint8Array([188,235,224,255]),1,1);
white.needsUpdate=light.needsUpdate=true;
function plane(wall:boolean){
  const geo=new THREE.PlaneGeometry(60,60);
  if(!wall)geo.rotateX(-Math.PI/2);
  if(!TERRAIN_RAW_POSITIONS){
    const pos=geo.getAttribute('position');
    for(let i=0;i<pos.count;i++)pos.setXYZ(i,(pos.getX(i)-POS_XZ_OFF)/POS_XZ_SPAN,
      (pos.getY(i)-POS_Y_OFF)/POS_Y_SPAN,(pos.getZ(i)-POS_XZ_OFF)/POS_XZ_SPAN);
  }
  const uv=geo.getAttribute('uv');
  for(let i=0;i<uv.count;i++)uv.setY(i,1-uv.getY(i));
  return geo;
}
const top=plane(false),side=plane(true),cam=new THREE.OrthographicCamera(-2,2,1.125,-1.125,.01,160);
const targets: [number,string,string][]=[
  [0,'夯土','压痕与碎石'],[1,'岩台','层理与断面'],[19,'风积沙','不对称沙脊'],[21,'水泥','浇筑缝与拉杆孔'],
  [16,'路砖','砂浆与缺口'],[18,'木板','木结与钉帽'],[17,'草地','新叶与干草'],[15,'苔台','露岩与苔簇'],
  [12,'泥沼','泥壳与积水'],[4,'河床','湿润卵石'],[10,'冰面','气泡与冰裂'],[24,'水纹','浅水样片'],
  [11,'积灰','炭屑与飘痕'],[2,'深坑','热裂隙'],[13,'断崖','立面投影'],[23,'洞顶','岩盖投影'],
  [3,'预留坡面','沿用夯土'],[14,'冰台','深层冰裂'],[20,'砂岩高台','层状沉积'],[22,'洞穴地面','灰岩断层'],
];
const prototype=tileById(4);
const water=Object.assign(Object.create(Object.getPrototypeOf(prototype)),prototype,{
  id:24, visual:{...prototype.visual,material:{fnId:'water'}}
}) as TileDef;
const lookup=(id:number)=>id===24?water:tileById(id);
function makeSample([id,name,desc]:typeof targets[number]){
  const blockTypes=new Uint8Array(225).fill(id);
  const region=[10,14].includes(id)?'crystal':[17,18,15,12].includes(id)?'overgrown':[11,13,16].includes(id)?'ashen':'foundation';
  const palette=groupByKey(region)?.palette;
  const cfg=buildTileRenderConfig({blockTypes},palette,lookup);
  const bytes=computeMaterialLowRGBA({worldSeed:1,surfaceHeightAt:()=>0,tileDefAt:()=>lookup(id),palette},0,0);
  const buf=MOBILE_RUNTIME?downsampleMaterial2x(bytes):bytes;
  const size=MOBILE_RUNTIME?MAT_LOW_RES/2:MAT_LOW_RES;
  const low=new THREE.DataTexture(new Uint8Array(buf.buffer),size,size);
  low.colorSpace=THREE.SRGBColorSpace;
  low.minFilter=THREE.LinearMipmapLinearFilter;low.magFilter=THREE.LinearFilter;
  low.generateMipmaps=true;low.needsUpdate=true;
  const wall=id===13;
  const mat=wall?new WallMaterial(white,light,cfg):new TerrainMaterial(white,light,low,cfg);
  const actual=id===23?(mat as TerrainMaterial).makeCaveRoofMaterial():mat;
  const mesh=new THREE.Mesh(wall?side:top,actual);
  mesh.frustumCulled=false;
  const scene=new THREE.Scene();scene.add(mesh);
  const fig=document.createElement('figure'),canvas=document.createElement('canvas'),cap=document.createElement('figcaption');
  cap.textContent=name;
  const note=document.createElement('small');note.textContent=desc;cap.append(note);
  fig.append(canvas,cap);document.querySelector('section')!.append(fig);
  return {scene,mesh,wall,canvas,ctx:canvas.getContext('2d')!,name,id};
}
let view=0,lowRes=false,crop=false,peak=false,frame=0;
const samples=targets.map(makeSample);
function draw(time=0){
  const moving=view===3,dist=[5,18,44,6][view];
  // 默认让单块随距离缩小。也可固定 4 米取景，检查同一区域缩小时丢失的细节。
  const resolution=[384,160,80,320][view];
  const span=crop?4:4*384/resolution;
  const w=Math.round((crop?resolution:384)*(lowRes?.5:1)), h=Math.round(w*9/16);
  cam.left=-span/2;cam.right=span/2;cam.top=span*9/32;cam.bottom=-cam.top;
  cam.updateProjectionMatrix();
  const height=peak?180:0;
  if(renderer.domElement.width!==w||renderer.domElement.height!==h)renderer.setSize(w,h,false);
  for(const {canvas,ctx,mesh,wall,scene,id} of samples){
    mesh.position.set(30,height,30);
    mesh.material.uniforms.uTime.value=time*.001;
    // 水泥特写带上相邻板的浇筑缝和拉杆孔。
    const focus=id===21?28.7:30;
    const target=new THREE.Vector3(focus+(moving?Math.sin(time*.00061)*5:0),height,focus);
    const normal=wall?new THREE.Vector3(0,0,1):new THREE.Vector3(0,1,0);
    cam.up.set(0,wall?1:0,wall?0:-1);
    let angle=moving?.315:1;
    cam.position.copy(target).addScaledVector(normal,dist*angle).addScaledVector(cam.up,-dist*Math.sqrt(1-angle*angle));
    cam.lookAt(target);
    renderer.render(scene,cam);
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    ctx.drawImage(renderer.domElement,0,0);
  }
  if(!moving){
    const code=gl.getError();
    if(code!==gl.NO_ERROR)error('WebGL error '+code);
    const contrasts=samples.map(({ctx})=>{
      const pixels=ctx.getImageData(0,0,w,h).data;
      let sum=0,sq=0;
      for(let i=0;i<pixels.length;i+=4){
        const y=(pixels[i]+2*pixels[i+1]+pixels[i+2])*.25;
        sum+=y;sq+=y*y;
      }
      return Math.sqrt(Math.max(0,sq/(w*h)-(sum/(w*h))**2));
    });
    const min=Math.min(...contrasts);
    el('stats').textContent=modes[view]+'  ·  '+w+' × '+h+' px / '+span.toFixed(1)+' m  ·  '+samples.length+' 块  ·  最低亮度标准差 '+min.toFixed(1);
    if(min<1) error('有样片缺少明暗层次');
  }else{
    el('stats').textContent='掠地移动  ·  '+w+' × '+h+' px / '+span.toFixed(1)+' m';
    frame=requestAnimationFrame(draw);
  }
}
function refresh(){
  cancelAnimationFrame(frame);
  views.forEach((b,i)=>b.setAttribute('aria-pressed',String(view===i)));
  el('low').setAttribute('aria-pressed',String(lowRes));el('peak').setAttribute('aria-pressed',String(peak));
  el('crop').setAttribute('aria-pressed',String(crop));
  draw();
}
prepareTerrainSurfaces().then(ready=>{
  if(!ready)error('未加载到地表数据');
  views.forEach((b,i)=>b.onclick=()=>{view=i;refresh();});
  el('low').onclick=()=>{lowRes=!lowRes;refresh();};
  el('crop').onclick=()=>{crop=!crop;refresh();};
  el('peak').onclick=()=>{peak=!peak;refresh();};
  refresh();
}).catch(e=>error(String(e)));
