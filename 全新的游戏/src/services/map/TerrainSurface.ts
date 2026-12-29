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
  };
  vec4 readSurface(vec2 p, float layer, vec2 dx, vec2 dy) {
    return (textureGrad(uSurfaces, vec3(p,layer),dx,dy)*255.0-128.0)/127.0;
  }
  SurfaceSample terrainSurface(vec2 w, int id, float distCam) {
    SurfaceSample s = SurfaceSample(vec3(0.), vec2(0.), 0., 0.);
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
    if(fn!=${materialFnIndex('brick')} && fn!=${materialFnIndex('wood')} && fn!=${materialFnIndex('cement')} && fn!=${materialFnIndex('pit')}){
      bool organic=fn==${materialFnIndex('grass')} || fn==${materialFnIndex('mud')} || fn==${materialFnIndex('moss')};
      float amp=organic?1.03:.31;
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
    if(fn==${materialFnIndex('mud')}){
      s.wet=smoothstep(.12,.78,a.g)*structure;
      closeUp*=1.-.92*s.wet;
    }
    if(fn==${materialFnIndex('ice')}) s.wet=(1.-smoothstep(.1,.72,a.g))*structure;
    if(fn==${materialFnIndex('pit')}) s.heat=smoothstep(.23,.82,a.g)*structure;
    if(closeUp>.001) {
      // 1.34m 的独立微观层。滤掉亚像素砂砾，主层的砖缝和轮廓仍在。
      const float fine=.745;
      vec4 micro=readSurface(p*fine,style.y,dx*fine,dy*fine);
      a.r+=micro.r*.49*closeUp;
      a.ba+=micro.ba*.42*closeUp;
    }
    s.slope=(a.ba*J)*style.w*relief*.84;
    // 中远景保留图案，降低材质内部的对比度，避免和角色、道路、警示标记争抢视线。
    float strength=mix(.61,.79,relief);
    s.lch=vec3(a.r*style.z*strength, a.g*matDye(id)*.72)*structure;
    return s;
  }
  // 正交投影的梯度投回几何切面。斜坡保留几何法线，不随视角旋转纹理。
  vec3 surfaceNormal(vec3 n,vec2 slope,bool top) {
    vec3 d=top?vec3(slope.x,0.,slope.y):
      (abs(n.x)>abs(n.z)?vec3(0.,slope.y,slope.x):vec3(slope,0.));
    return normalize(n+d-n*dot(d,n));
  }
`;
