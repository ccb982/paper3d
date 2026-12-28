// Shared shaders for the small indoor garden. The particle solver is unchanged;
// both wetness and the depression/occlusion signals come from its live surfaces.
import * as THREE from 'three';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
let soil:THREE.MeshStandardMaterial|null=null;
let water:THREE.MeshPhysicalMaterial|null=null;
let drops:THREE.MeshStandardMaterial|null=null;
export const gardenWaterTime={value:0};

const smooth=(x:number)=>x*x*(3-2*x);
const fract=(x:number)=>x-Math.floor(x);
const clamp=(x:number,a=0,b=1)=>Math.max(a,Math.min(b,x));
function rand(i:number,j:number,seed:number):number{
  let h=Math.imul(i+seed,374761393)^Math.imul(j-seed,668265263);
  h=Math.imul(h^(h>>>13),1274126177);
  return ((h^(h>>>16))>>>0)/4294967296;
}
const wrap=(x:number,n:number)=>((x%n)+n)%n;
function valueNoise(u:number,v:number,n:number,seed:number):number{
  const x=u*n,y=v*n,i=Math.floor(x),j=Math.floor(y),a=smooth(fract(x)),b=smooth(fract(y));
  const r=(ix:number,iz:number)=>rand(wrap(ix,n),wrap(iz,n),seed);
  return (r(i,j)*(1-a)+r(i+1,j)*a)*(1-b)+(r(i,j+1)*(1-a)+r(i+1,j+1)*a)*b;
}
function tile(data:Uint8Array,size:number,srgb:boolean):THREE.DataTexture{
  const t=new THREE.DataTexture(data,size,size,THREE.RGBAFormat);
  t.colorSpace=srgb?THREE.SRGBColorSpace:THREE.NoColorSpace;
  t.wrapS=t.wrapT=THREE.RepeatWrapping;
  t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;
  t.generateMipmaps=true;t.anisotropy=MOBILE_RUNTIME?1:4;t.needsUpdate=true;t.userData.keep=true;
  return t;
}
function createSoilMaps(){
  const n=MOBILE_RUNTIME?128:256,height=new Float32Array(n*n),rgba=new Uint8Array(n*n*4),normal=new Uint8Array(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const u=x/n,v=y/n,k=y*n+x;
    // Unstructured, domain-warped aggregates, not Worley cell borders (which
    // make mud look like dried cracked clay or a cobblestone floor).
    const broad=valueNoise(u,v,4,37),warpX=valueNoise(u,v,9,91),warpZ=valueNoise(u,v,11,205);
    const uu=u+.07*(warpX-.5),vv=v+.065*(warpZ-.5);
    const medium=valueNoise(uu,vv,MOBILE_RUNTIME?9:17,123),fine=valueNoise(uu,vv,MOBILE_RUNTIME?16:43,117),micro=MOBILE_RUNTIME?valueNoise(u,v,20,191):valueNoise(u,v,109,191);
    const clump=smooth(clamp((medium*.65+fine*.35-.22)*1.65));
    const grain=smooth(clamp((fine*.6+micro*.4-.45)*1.9));
    height[k]=.36*clump+.18*medium+.19*grain+.12*micro+.15*broad;
    const tint=clamp(.16+.27*clump+.18*broad+.16*medium+.10*fine+.13*micro);
    const mineral=!MOBILE_RUNTIME&&rand(x,y,455)>.992?8:0;
    // Dark neutral loam with subtle organic material and mineral flecks.
    rgba[k*4]=Math.round(43+86*tint+mineral);
    rgba[k*4+1]=Math.round(34+69*tint+mineral*.78);
    rgba[k*4+2]=Math.round(26+54*tint+mineral*.53);
    rgba[k*4+3]=255;
  }
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const i=y*n+x,dx=(height[y*n+wrap(x+1,n)]-height[y*n+wrap(x-1,n)])*3.4,
      dy=(height[wrap(y+1,n)*n+x]-height[wrap(y-1,n)*n+x])*3.4,inv=1/Math.hypot(dx,dy,1);
    normal[i*4]=Math.round((-dx*inv*.5+.5)*255);
    normal[i*4+1]=Math.round((-dy*inv*.5+.5)*255);
    normal[i*4+2]=Math.round((inv*.5+.5)*255);normal[i*4+3]=255;
  }
  return {map:tile(rgba,n,true),normalMap:tile(normal,n,false)};
}
export function gardenSoilMaterial():THREE.MeshStandardMaterial{
  if(soil)return soil;
  const maps=createSoilMaps();
  soil=new THREE.MeshPhysicalMaterial({...maps,normalScale:new THREE.Vector2(MOBILE_RUNTIME?.4:.82,MOBILE_RUNTIME?.4:.82),roughness:.91,metalness:0,clearcoat:.68,clearcoatRoughness:.19,vertexColors:false});
  soil.userData.shared=true;soil.name='GardenGranularSoil';
  soil.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute vec3 aSoilInfo; varying vec3 vSoilInfo;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvSoilInfo=aSoilInfo;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vSoilInfo;')
      .replace('#include <color_fragment>',`#include <color_fragment>
        float soilWet=clamp(vSoilInfo.x,0.0,1.0);
        float soilPore=clamp(vSoilInfo.y,0.0,1.0);
        float soilAO=clamp(vSoilInfo.z,0.0,1.0);
        diffuseColor.rgb*=mix(vec3(1.12,1.08,1.04),vec3(.48,.44,.39),soilWet*.78);
        diffuseColor.rgb*=1.0-.60*soilAO;
        diffuseColor.rgb*=1.0-.10*soilPore;
      `).replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
        roughnessFactor=mix(.91,.33,soilWet*(.75+.25*soilPore));
      `).replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
        // Wet/pressed mud loses exposed grain relief and reflects as a cohesive surface.
        normal=normalize(mix(normal,nonPerturbedNormal,soilWet*(.27+.33*soilPore)));
      `).replace('#include <lights_physical_fragment>',`#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat*=pow(soilWet,1.7);
        #endif
      `);
  };
  soil.customProgramCacheKey=()=> 'garden-granular-soil-v3';
  return soil;
}
export function gardenWaterMaterial():THREE.MeshPhysicalMaterial{
  if(water)return water;
  water=new THREE.MeshPhysicalMaterial({color:0xffffff,roughness:.18,metalness:0,clearcoat:.8,clearcoatRoughness:.13,
    transparent:true,opacity:1,depthTest:true,depthWrite:false,side:THREE.FrontSide});
  water.userData.shared=true;water.name='GardenShallowParticleWater';
  water.onBeforeCompile=shader=>{
    shader.uniforms.uGardenWaterTime=gardenWaterTime;
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute float aWaterDepth; varying float vWaterDepth; varying vec2 vGardenXZ; varying vec3 vGardenPosition;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvWaterDepth=aWaterDepth; vGardenXZ=position.xz; vGardenPosition=position;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying float vWaterDepth; varying vec2 vGardenXZ; varying vec3 vGardenPosition; uniform float uGardenWaterTime;')
      .replace('#include <color_fragment>',`#include <color_fragment>
        float waterEdge=smoothstep(.005,.022,vWaterDepth);
        if(waterEdge<.025)discard;
        // Physical depth, not a uniform grey transparent sheet.
        float absorption=1.0-exp(-vWaterDepth*9.0);
        diffuseColor.rgb=mix(vec3(.13,.105,.075),vec3(.035,.060,.05),absorption);
        diffuseColor.a=waterEdge*(.10+.52*absorption);
      `)
      .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
        // Fine capillary normal detail only; the main normal is the reconstructed particle surface.
        vec2 wave=vec2(sin(vGardenXZ.x*26.0+vGardenXZ.y*13.0-uGardenWaterTime*3.2),cos(vGardenXZ.y*31.0-vGardenXZ.x*15.0+uGardenWaterTime*2.7));
        normal=normalize(normal+(viewMatrix*vec4(wave.x*.025,0.0,wave.y*.025,0.0)).xyz);
        float gardenFresnel=.02+.98*pow(1.0-clamp(dot(normal,normalize(vViewPosition)),0.0,1.0),5.0);
        diffuseColor.a=waterEdge*clamp(diffuseColor.a+gardenFresnel*.50,.0,.88);
        // Soft reflection of the actual overhead service rails in local room coordinates.
        vec3 ray=inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
        vec2 where=vGardenPosition.xz+ray.xz*((3.45-vGardenPosition.y)/max(ray.y,.1));
        float rail=1.0-smoothstep(.055,.22,min(abs(where.y+7.75),abs(where.y+2.12)));
        rail*=1.0-smoothstep(9.8,10.4,abs(where.x));
        rail*=smoothstep(.04,.3,ray.y);
        vec2 ceiling=vGardenPosition.xz+ray.xz*((12.6-vGardenPosition.y)/max(ray.y,.1));
        float strip=(1.0-smoothstep(.04,.22,abs(ceiling.y-.4)))*(1.0-smoothstep(6.5,7.1,abs(ceiling.x)));
        float gardenReflection=max(rail,strip)*waterEdge*(.16+.45*gardenFresnel);
        diffuseColor.a=max(diffuseColor.a,gardenReflection*.72);
      `)
      .replace('#include <opaque_fragment>',`outgoingLight=mix(outgoingLight,vec3(.22,.31,.34),gardenFresnel*.38);
        outgoingLight+=vec3(.50,.63,.69)*gardenReflection;
        #include <opaque_fragment>`);
  };
  water.customProgramCacheKey=()=> 'garden-shallow-water-v3';
  return water;
}
export function gardenDropsMaterial():THREE.MeshStandardMaterial{
  if(!drops){
    drops=new THREE.MeshStandardMaterial({color:0x9ab7b9,roughness:.16,metalness:.07,transparent:true,opacity:.82,depthTest:true,depthWrite:false});
    drops.userData.shared=true;
  }
  return drops;
}
