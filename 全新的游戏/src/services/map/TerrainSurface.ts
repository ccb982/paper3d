import * as THREE from 'three';
import { REGIONAL_SURFACE_GLSL } from './RegionalSurface';
import { SURFACE_LAYERS, SURFACE_SIZE, materialFnIndex, regionalLayerIndex } from './TerrainSurfaceCatalog';
import { LOD_RANGES } from '../visibility';

// RG8: only signed luminance and material-specific dye/wet/heat mask.
// WebGL2 generates the filtered mip chain once. A DataArrayTexture keeps each
// material in its own repeatable layer; no legacy BA slope or close-up map.
export function makeSurfaceTexture(bytes: Uint8Array, size = SURFACE_SIZE): THREE.DataArrayTexture {
  if (bytes.length !== size*size*SURFACE_LAYERS.length*2) throw Error('地表纹理尺寸不符');
  const tex = new THREE.DataArrayTexture(bytes,size,size,SURFACE_LAYERS.length);
  tex.name = 'terrain-surfaces-rg8';
  tex.format = THREE.RGFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = size > 1;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = size > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.anisotropy = size > 1 ? 2 : 1;
  tex.needsUpdate = true;
  return tex;
}

// 与地形预热件同寿命，不挂到某一块的销毁队列。等待下载时继续显示现有的区域烘焙色。
const surfaceUniform = { value: makeSurfaceTexture(new Uint8Array(SURFACE_LAYERS.length*2).fill(128), 1) };
let loading: Promise<boolean> | undefined;
async function loadSurfaces(): Promise<boolean> {
  const response = await fetch(new URL('./terrain-surfaces.bin', import.meta.url));
  if (!response.ok) throw Error('HTTP ' + response.status);
  const data = response.body && typeof DecompressionStream !== 'undefined'
    ? new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
    : (await import('three/examples/jsm/libs/fflate.module.js')).unzlibSync(new Uint8Array(await response.arrayBuffer()));
  const texture = makeSurfaceTexture(data);
  surfaceUniform.value.dispose();
  surfaceUniform.value = texture;
  return true;
}

export function prepareTerrainSurfaces(): Promise<boolean> {
  return loading ??= loadSurfaces().catch(e => {
    console.warn('[地表] 细节层读取失败，保留低频底色', e);
    return false;
  });
}
export function terrainSurfaceUniform(): THREE.IUniform<THREE.DataArrayTexture> {
  if (typeof document !== 'undefined') void prepareTerrainSurfaces();
  return surfaceUniform;
}

// 与网格 LOD 解耦。完整特写覆盖默认跟随相机，远端的两段过渡跟随平台视距。
export const SURFACE_LOD = {
  relief: [LOD_RANGES[0]*.62, LOD_RANGES[0]],
  structure: [LOD_RANGES[1]*.75, LOD_RANGES[1]],
} as const;
const range = (r: readonly number[]) => r.map(n => n.toFixed(2)).join(', ');

export const TERRAIN_SURFACE_GLSL = /* glsl */ `
  uniform highp sampler2DArray uSurfaces;
  uniform int uRegion;
  struct SurfaceSample {
    vec3 lch;
    vec2 slope;
    float wet;
    float heat;
    float wear;
    vec3 glow;
  };
  vec2 readSurface(vec2 p, float layer, vec2 dx, vec2 dy) {
    return (textureGrad(uSurfaces, vec3(p,layer),dx,dy).rg*255.0-128.0)/127.0;
  }
  // Derivative of cubic interpolated value noise, not four height evaluations.
  // Each corner is hashed once with the terrain's existing h21; derivatives
  // are continuous at lattice edges, in world coordinates, and need no image.
  vec2 analyticHeightGradient(vec2 p) {
    vec2 i=floor(p), f=fract(p);
    // Wrap integer lattice corners, including neighbours, so the periodic
    // numerical precision guard does not produce a seam.
    float a=h21(mod(i,4096.));
    float b=h21(mod(i+vec2(1.,0.),4096.));
    float c=h21(mod(i+vec2(0.,1.),4096.));
    float d=h21(mod(i+vec2(1.),4096.));
    vec2 u=f*f*(3.-2.*f), du=6.*f*(1.-f);
    return vec2(mix(b-a,d-c,u.y)*du.x,mix(c-a,d-b,u.x)*du.y);
  }
  vec2 terrainAnalyticSlope(vec2 p,vec2 frequency,float foot,float strength) {
    // Fade before the lattice becomes sub-pixel; skip the hash work completely
    // outside the resolvable band. Constant slope amplitude, independent of scale.
    float coverage=1.-smoothstep(.26,.69,foot*max(frequency.x,frequency.y));
    if(coverage<=.001 || strength<=.001) return vec2(0.);
    vec2 gradient=analyticHeightGradient(p*frequency);
    return -gradient*(frequency/max(frequency.x,frequency.y))*strength*coverage;
  }
  // 缝宽按世界米计。对两个方向分别计算一个像素内的实际覆盖率，直角处只扣一次。
  vec2 jointCoverage(vec2 edge, vec2 pixel, float halfWidth) {
    return clamp((halfWidth-edge)/pixel+.5,0.,1.)-clamp((-halfWidth-edge)/pixel+.5,0.,1.);
  }
  ${REGIONAL_SURFACE_GLSL}
  SurfaceSample terrainSurface(vec2 w, int id, float distCam, bool wall, vec3 context) {
    SurfaceSample s = SurfaceSample(vec3(0.), vec2(0.), 0., 0., 0.,vec3(0.));
    // 在材质分支、取模和缩放之前求屏幕导数，地块交界不会选到错误的 mip。
    vec2 dx=dFdx(w), dy=dFdy(w);
    float foot=max(length(dx),length(dy));
    float structure=(1.-smoothstep(${range(SURFACE_LOD.structure)},distCam))
                   *(1.-smoothstep(.46,1.32,foot));
    int fn=matFn(id);
    if(fn<0 || structure<=0.) return s;
    vec4 style=matStyle(id);
    int coat=uRegion==0?0:int(matEmissive(id).a+.5);
    int layer=coat==0?fn:coat;
    bool water=fn==${materialFnIndex('water')};
    vec2 p=w;
    if(water) p+=vec2(.28,.17)*uTime;
    // 草丛、苔斑和积水的轮廓很容易暴露重复周期。用同一对缓慢偏移打散它们，
    // 岩层与沙脊则维持走向。J 同步变换纹理足迹和坡度，避免压缩区域闪点。
    mat2 J=mat2(1.);
    bool brick=fn==${materialFnIndex('brick')};
    bool stone=brick || fn==${materialFnIndex('cement')};
    bool wood=fn==${materialFnIndex('wood')};
    // The bare rock in a stone field has no construction joints.
    if(wall&&coat!=0&&id!=24&&id!=21)stone=false;
    vec2 edge=vec2(1.), toward=vec2(0.);
    vec2 pixel=max(abs(dx)+abs(dy),vec2(.0001));
    // Only the actual joints stop at individual blocks. Moisture and veins
    // have world coordinates so that a tide mark crosses several slabs.
    bool stoneWash=stone&&(coat==${regionalLayerIndex('quay')}||coat==${regionalLayerIndex('slate')}||
      coat==${regionalLayerIndex('limestone')}||coat==${regionalLayerIndex('nacre')});
    if(stone){
      // 先按砌法定位整板，再从图层内抽选一块并镜像。板缝不会被扰动或穿过负坐标错位。
      vec2 size=id==24?vec2(1.0,.5):vec2(4.,brick?2.:4.);
      if(coat==${regionalLayerIndex('quay')})size=vec2(2.,1.);
      if(coat==${regionalLayerIndex('slate')})size=vec2(2.,1.);
      if(coat==${regionalLayerIndex('porcelain')})size=vec2(4.,4.);
      vec2 cell=w/size;
      if(brick) cell.x+=.5*mod(floor(cell.y),2.);
      vec2 local=(fract(cell)-.5)*size;
      edge=.5*size-abs(local);
      toward=sign(local);
      if(!stoneWash){
        float h=h21(floor(cell)+13.);
        vec2 face=floor(fract(h*vec2(1.,13.))*(8./size));
        vec2 flip=2.*step(.5,fract(h*vec2(7.,41.)))-1.;
        p=(face+.5)*size+flip*local;
        if(brick)p.x-=size.x*.5*mod(face.y,2.);
        J=mat2(flip.x,0.,0.,flip.y);
        dx*=flip;dy*=flip;
      }
    }else if(wood){
      float width=1./(16.*style.x);
      float local=(fract(w.y/width)-.5)*width;
      edge.y=width*.5-abs(local);
      toward.y=sign(local);
    }
    if((!wood&&!stone||stoneWash)&&fn!=${materialFnIndex('pit')}){
      bool organic=fn==${materialFnIndex('grass')} || fn==${materialFnIndex('mud')} || fn==${materialFnIndex('moss')};
      float amp=coat!=0?.66:organic?.52:.18;
      const mat2 bend=mat2(.16,.37,.42,-.19);
      vec2 phase=bend*w, rate=amp*cos(phase);
      p+=amp*sin(phase);
      J+=mat2(rate.x,0.,0.,rate.y)*bend;
      dx=J*dx;
      dy=J*dy;
    }
    vec2 a=readSurface(p*style.x,float(layer),dx*style.x,dy*style.x);
    float relief=(1.-smoothstep(${range(SURFACE_LOD.relief)},distCam))*(1.-smoothstep(.064,.27,foot));
    vec2 jointSlope=vec2(0.);
    if(stone || wood){
      float halfWidth=wood?.0055:(brick?.013:.010);
      vec2 core=jointCoverage(edge,pixel,halfWidth);
      // 有剥落的地方，外侧断口沿烘焙的缺损宽度内缩。底部灰缝仍保持原来的宽度。
      float loss=stone?max(0.,-a.g-.27)*.126*relief:0.;
      vec2 cut=jointCoverage(edge,pixel,halfWidth+loss);
      vec2 lip=jointCoverage(edge,pixel,halfWidth+loss+(wood?.008:.017))-cut;
      float depth=wood?.48:coat==0||id==24?.79:coat==${regionalLayerIndex('porcelain')}?.34:.53;
      float gap=core.x+core.y-core.x*core.y;
      float chip=cut.x+cut.y-cut.x*cut.y-gap;
      a.r+=((lip.x+lip.y)*.205-depth*gap-.32*chip)*relief;
      // 灰缝形状有解析的横截面，直接用墙/地面的世界投影坐标求斜率。
      jointSlope=toward*lip*(wood?.62:1.16);
    }
    if(coat==0&&fn==${materialFnIndex('mud')}){
      s.wet=smoothstep(.12,.78,a.g)*structure;
    }
    if(coat==0&&fn==${materialFnIndex('ice')}) s.wet=(1.-smoothstep(.1,.72,a.g))*structure;
    if(fn==${materialFnIndex('pit')}) s.heat=smoothstep(.23,.82,a.g)*structure;
    // 板面被踩磨后会出现宽而弱的反光。G 负值标出积灰的缝和端纹，保留哑光。
    if(stone || wood) s.wear=clamp(.52+a.g*1.35+.35*a.r,0.,1.)*relief;
    // The procedural height field is independent of the baked colour sample.
    // Directional material slopes are generated in the same world projection
    // as the joints (wood fibres / rock strata / windblown sand).
    if(relief>.001){
      vec2 frequency=vec2(style.y);
      if(coat==${regionalLayerIndex('windpack')})frequency.x*=.25;
      else if(wood) frequency.x*=.18;
      else if(fn==${materialFnIndex('rock')}) frequency.x*=.45;
      else if(fn==${materialFnIndex('sand')}) frequency.x*=.28;
      float strength=style.w*.58*relief*(1.-.92*s.wet);
      vec2 q=water?w+vec2(.28,.17)*uTime:w;
      vec2 fine=terrainAnalyticSlope(q,frequency,foot,strength);
      s.slope=fine+jointSlope*style.w*relief*.84;
    }
    // 中远景保留图案，降低材质内部的对比度，避免和角色、道路、警示标记争抢视线。
    float strength=mix(.68,1.,relief);
    s.lch=vec3(a.r*style.z*strength, a.g*matDye(id)*.58)*structure;
    finishRegion(s,w,id,coat,a,foot,structure,wall,context);
    return s;
  }
  SurfaceSample terrainSurface(vec2 w,int id,float distCam,bool wall){
    return terrainSurface(w,id,distCam,wall,vec3(0.));
  }
  SurfaceSample terrainSurface(vec2 w, int id, float distCam){
    return terrainSurface(w,id,distCam,false);
  }
  // 正交投影的梯度投回几何切面。斜坡保留几何法线，不随视角旋转纹理。
  vec3 surfaceNormal(vec3 n,vec2 slope,bool top) {
    vec3 d=top?vec3(slope.x,0.,slope.y):
      (abs(n.x)>abs(n.z)?vec3(0.,slope.y,slope.x):vec3(slope,0.));
    return normalize(n+d-n*dot(d,n));
  }
`;
