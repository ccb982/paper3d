import * as THREE from 'three';
// Shared world-only transparency program adapter. Same program in dry and wet frames.
const MASK_GLSL = `uniform sampler2D uWorldWaterDepth;
uniform vec2 uWorldWaterSize;
uniform float uWorldWaterSide;
void worldWaterClip(){
  if(uWorldWaterSide==0.)return;
  vec2 uv=gl_FragCoord.xy/uWorldWaterSize;
  #if __VERSION__ >= 300
    float surface=texture(uWorldWaterDepth,uv).r;
  #else
    float surface=texture2D(uWorldWaterDepth,uv).r;
  #endif
  // Empty depth texels contain 1. Only actual water pixels split the fragments.
  bool behind=surface<1. && gl_FragCoord.z>surface+0.00000012;
  if((uWorldWaterSide<0. && !behind)||(uWorldWaterSide>0. && behind))discard;
}
`;
const MAIN=/void\s+main\s*\(\s*(?:void\s*)?\)\s*\{/;
const patched=new WeakSet<THREE.Material>();
export const depth={value:null as THREE.DepthTexture|null};
export const size={value:new THREE.Vector2(1,1)};
export const side={value:0};
export function prepareWorldTransparentMaterial(material:THREE.Material){
    if(!material.transparent||!material.depthTest||material.depthWrite)return;
    if(patched.has(material))return;
    patched.add(material);
    const original=material.onBeforeCompile,originalKey=material.customProgramCacheKey;
    material.onBeforeCompile=function(shader,renderer){
      original.call(this,shader,renderer);
      if(!MAIN.test(shader.fragmentShader))throw new Error('[water] fragment main required for world transparency');
      // Insertion before main preserves #version and precision declarations.
      shader.fragmentShader=shader.fragmentShader.replace(MAIN,m=>MASK_GLSL+m+'\nworldWaterClip();\n');
      shader.uniforms.uWorldWaterDepth=depth;
      shader.uniforms.uWorldWaterSize=size;
      shader.uniforms.uWorldWaterSide=side;
    };
    // A single reusable shader variant per existing material program, not per
    // phase, position, item, frame or water state. Preserve prior shader hooks.
    material.customProgramCacheKey=function(){
      return originalKey.call(this)+'|'+original.toString()+'|world-water-split-v1';
    };
    material.needsUpdate=true;
  }

