// One read-only dynamic cloud frame, produced by RenderManager's existing lowest-layer solver.
// Editor playback, sky and world-only materials all borrow the same two GPU textures.
// The owner alone creates, advances and disposes them.
import type * as THREE from 'three';
export interface CloudNoiseFrame {current:THREE.Texture|null;previous:THREE.Texture|null;blend:number}
const EMPTY:CloudNoiseFrame={current:null,previous:null,blend:1};
let source:()=>CloudNoiseFrame=()=>EMPTY;
export function setCloudNoiseSource(provider:()=>CloudNoiseFrame){source=provider;}
export function getCloudNoiseFrame(){return source();}
export function getCloudNoiseTexture(){return getCloudNoiseFrame().current;}
export const cloudMaterialUniforms={
  uCloudCur:{value:null as THREE.Texture|null},uCloudPrev:{value:null as THREE.Texture|null},
  uCloudMix:{value:1},uHasDynamicCloud:{value:false},
};
export function syncCloudMaterialUniforms(){
  const c=getCloudNoiseFrame();
  cloudMaterialUniforms.uCloudCur.value=c.current;
  cloudMaterialUniforms.uCloudPrev.value=c.previous??c.current;
  cloudMaterialUniforms.uCloudMix.value=c.blend;
  cloudMaterialUniforms.uHasDynamicCloud.value=!!c.current;
}
// Same live alpha-density, mirrored UV and crossfade used by ABI6 studio;
// no hash, new noise texture, RGB noise channels or fallback generator.
export const CLOUD_DENSITY_GLSL=/* glsl */ `
float sharedCloudDensity(sampler2D currentMap,sampler2D previousMap,float blend,vec2 uv){
  vec2 p=.999-abs(fract(.5*uv)*2.-1.)*.998;
  float d=mix(texture2D(previousMap,p).a,texture2D(currentMap,p).a,clamp(blend,0.,1.));
  return clamp(d*1.65,0.,1.);
}
`;
