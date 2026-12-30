import * as THREE from 'three';
import { SURFACE_LAYERS, SURFACE_SIZE, materialFnIndex } from './TerrainSurfaceCatalog';
import { LOD_RANGES } from '../visibility';

// 色彩由区域调色板与材质表决定。RGBA 是线性数据，BA 为沿纹理轴的坡度。
// 每种材质占一层，Repeat 和 mip 链都不会把另一类地块的颜色卷入边界。
export function makeSurfaceTexture(bytes: Uint8Array, size = SURFACE_SIZE): THREE.CompressedArrayTexture {
  const mips = [];
  let offset = 0;
  for (let n = size; n >= 1; n >>= 1) {
    const end = offset + n*n*SURFACE_LAYERS.length*4;
    mips.push({ data: bytes.subarray(offset, end), width: n, height: n });
    offset = end;
  }
  if (bytes.length !== offset) throw Error('地表纹理尺寸不符');
  // Three r185 的 DataArrayTexture 只上传第 0 级。CompressedArrayTexture 的 RGBA
  // 路径会逐级调用 texSubImage3D，使用普通 RGBA8，不需要 GPU 压缩格式扩展。
  const tex = new THREE.CompressedArrayTexture(mips, size, size, SURFACE_LAYERS.length,
    THREE.RGBAFormat as THREE.CompressedPixelFormat, THREE.UnsignedByteType);
  tex.name = 'terrain-surfaces';
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = size > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.anisotropy = size > 1 ? 2 : 1;
  tex.needsUpdate = true;
  return tex;
}

// 与地形预热件同寿命，不挂到某一块的销毁队列。等待下载时继续显示现有的区域烘焙色。
const surfaceUniform = { value: makeSurfaceTexture(new Uint8Array(SURFACE_LAYERS.length*4).fill(128), 1) };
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
export function terrainSurfaceUniform(): THREE.IUniform<THREE.CompressedArrayTexture> {
  if (typeof document !== 'undefined') void prepareTerrainSurfaces();
  return surfaceUniform;
}

// 与网格 LOD 解耦。完整特写覆盖默认跟随相机，远端的两段过渡跟随平台视距。
export const SURFACE_LOD = {
  close: [8, 14], relief: [LOD_RANGES[0]*.62, LOD_RANGES[0]],
  structure: [LOD_RANGES[1]*.75, LOD_RANGES[1]],
} as const;
const range = (r: readonly number[]) => r.map(n => n.toFixed(2)).join(', ');

export const TERRAIN_SURFACE_GLSL = /* glsl */ `
  uniform highp sampler2DArray uSurfaces;
  struct SurfaceSample {
    vec3 lch;
    vec2 slope;
    float wet;
    float heat;
    float wear;
  };
  vec4 readSurface(vec2 p, float layer, vec2 dx, vec2 dy) {
    return (textureGrad(uSurfaces, vec3(p,layer),dx,dy)*255.0-128.0)/127.0;
  }
  // 缝宽按世界米计。对两个方向分别计算一个像素内的实际覆盖率，直角处只扣一次。
  vec2 jointCoverage(vec2 edge, vec2 pixel, float halfWidth) {
    return clamp((halfWidth-edge)/pixel+.5,0.,1.)-clamp((-halfWidth-edge)/pixel+.5,0.,1.);
  }
  SurfaceSample terrainSurface(vec2 w, int id, float distCam) {
    SurfaceSample s = SurfaceSample(vec3(0.), vec2(0.), 0., 0., 0.);
    // 在材质分支、取模和缩放之前求屏幕导数，地块交界不会选到错误的 mip。
    vec2 dx=dFdx(w), dy=dFdy(w);
    float foot=max(length(dx),length(dy));
    float structure=(1.-smoothstep(${range(SURFACE_LOD.structure)},distCam))
                   *(1.-smoothstep(.46,1.32,foot));
    int fn=matFn(id);
    if(fn<0 || structure<=0.) return s;
    vec4 style=matStyle(id);
    bool water=fn==${materialFnIndex('water')};
    vec2 p=w;
    if(water) p+=vec2(.28,.17)*uTime;
    // 草丛、苔斑和积水的轮廓很容易暴露重复周期。用同一对缓慢偏移打散它们，
    // 岩层与沙脊则维持走向。J 同步变换纹理足迹和坡度，避免压缩区域闪点。
    mat2 J=mat2(1.);
    bool brick=fn==${materialFnIndex('brick')};
    bool stone=brick || fn==${materialFnIndex('cement')};
    bool wood=fn==${materialFnIndex('wood')};
    vec2 edge=vec2(1.), toward=vec2(0.);
    vec2 pixel=max(abs(dx)+abs(dy),vec2(.0001));
    if(stone){
      // 先按砌法定位整板，再从图层内抽选一块并镜像。板缝不会被扰动或穿过负坐标错位。
      vec2 size=id==24?vec2(1.0,.5):vec2(4.,brick?2.:4.);
      vec2 cell=w/size;
      if(brick) cell.x+=.5*mod(floor(cell.y),2.);
      vec2 local=(fract(cell)-.5)*size;
      edge=.5*size-abs(local);
      toward=sign(local);
      float h=h21(floor(cell)+13.);
      vec2 face=floor(fract(h*vec2(1.,13.))*(8./size));
      vec2 flip=2.*step(.5,fract(h*vec2(7.,41.)))-1.;
      p=(face+.5)*size+flip*local;
      if(brick)p.x-=size.x*.5*mod(face.y,2.);
      J=mat2(flip.x,0.,0.,flip.y);
      dx*=flip;dy*=flip;
    }else if(wood){
      float width=1./(16.*style.x);
      float local=(fract(w.y/width)-.5)*width;
      edge.y=width*.5-abs(local);
      toward.y=sign(local);
    }else if(fn!=${materialFnIndex('pit')}){
      bool organic=fn==${materialFnIndex('grass')} || fn==${materialFnIndex('mud')} || fn==${materialFnIndex('moss')};
      float amp=organic?.52:.18;
      const mat2 bend=mat2(.16,.37,.42,-.19);
      vec2 phase=bend*w, rate=amp*cos(phase);
      p+=amp*sin(phase);
      J+=mat2(rate.x,0.,0.,rate.y)*bend;
      dx=J*dx;
      dy=J*dy;
    }
    vec4 a=readSurface(p*style.x,float(fn),dx*style.x,dy*style.x);
    float relief=(1.-smoothstep(${range(SURFACE_LOD.relief)},distCam))*(1.-smoothstep(.064,.27,foot));
    float closeUp=(1.-smoothstep(${range(SURFACE_LOD.close)},distCam))*(1.-smoothstep(.018,.080,foot));
    if(stone || wood){
      float halfWidth=wood?.0055:(brick?.013:.010);
      vec2 core=jointCoverage(edge,pixel,halfWidth);
      // 有剥落的地方，外侧断口沿烘焙的缺损宽度内缩。底部灰缝仍保持原来的宽度。
      float loss=stone?max(0.,-a.g-.27)*.126*relief:0.;
      vec2 cut=jointCoverage(edge,pixel,halfWidth+loss);
      vec2 lip=jointCoverage(edge,pixel,halfWidth+loss+(wood?.008:.017))-cut;
      float depth=wood?.48:.79;
      float gap=core.x+core.y-core.x*core.y;
      float chip=cut.x+cut.y-cut.x*cut.y-gap;
      a.r+=((lip.x+lip.y)*.205-depth*gap-.32*chip)*relief;
      // 坡度先转回贴图轴，最后随 BA 一起投回几何切面。
      a.ba+=J*(toward*lip)*(wood?.62:1.16);
    }
    if(fn==${materialFnIndex('mud')}){
      s.wet=smoothstep(.12,.78,a.g)*structure;
      closeUp*=1.-.92*s.wet;
    }
    if(fn==${materialFnIndex('ice')}) s.wet=(1.-smoothstep(.1,.72,a.g))*structure;
    if(fn==${materialFnIndex('pit')}) s.heat=smoothstep(.23,.82,a.g)*structure;
    // 板面被踩磨后会出现宽而弱的反光。G 负值标出积灰的缝和端纹，保留哑光。
    if(stone || wood) s.wear=clamp(.52+a.g*1.35+.35*a.r,0.,1.)*relief;
    if(closeUp>.001) {
      // 高频主要影响掠光，不能盖过原有的明度结构。板缝和水洼内压低颗粒。
      const float fine=.745;
      vec4 micro=readSurface(p*fine,style.y,dx*fine,dy*fine);
      if(stone || wood) closeUp*=smoothstep(-.72,-.08,a.r);
      a.r+=micro.r*(wood?1.08:.69)*closeUp;
      a.ba+=micro.ba*1.46*closeUp;
    }
    s.slope=(a.ba*J)*style.w*relief*.84;
    // 中远景保留图案，降低材质内部的对比度，避免和角色、道路、警示标记争抢视线。
    float strength=mix(.68,1.,relief);
    s.lch=vec3(a.r*style.z*strength, a.g*matDye(id)*.58)*structure;
    return s;
  }
  // 正交投影的梯度投回几何切面。斜坡保留几何法线，不随视角旋转纹理。
  vec3 surfaceNormal(vec3 n,vec2 slope,bool top) {
    vec3 d=top?vec3(slope.x,0.,slope.y):
      (abs(n.x)>abs(n.z)?vec3(0.,slope.y,slope.x):vec3(slope,0.));
    return normalize(n+d-n*dot(d,n));
  }
`;
