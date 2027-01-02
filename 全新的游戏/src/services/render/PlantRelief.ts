import * as THREE from 'three';
import {terrainAmbient} from '../map/TerrainMaterial';

// One world lighting feed, independent of the number of plants/chunks.
// No new scene lights or draw calls.
export const plantReliefLight={
  uPlantLightDir:{value:new THREE.Vector3(.48,.76,.43).normalize()},
  uPlantLightLevel:{value:1},
  uPlantAmbientLevel:{value:1},
};
const ambientLuma=(c:THREE.Color)=>c.r*.2126+c.g*.7152+c.b*.0722;
const clearDayAmbient=ambientLuma(terrainAmbient(1));
export function updatePlantReliefLight(sun:{dir:{x:number;y:number;z:number};daylight:number;intensityScale:number},moon?:{dir:{x:number;y:number;z:number};intensityScale:number}){
  const s=Math.max(0,sun.intensityScale),m=Math.max(0,moon?.intensityScale??0);
  plantReliefLight.uPlantAmbientLevel.value=Math.sqrt(Math.max(.02,ambientLuma(terrainAmbient(sun.daylight))/clearDayAmbient));
  // A single dominant source; dawn/dusk follows the existing time system.
  const light=moon&&sun.daylight<.16&&m>.002?moon:sun;
  plantReliefLight.uPlantLightDir.value.set(light.dir.x,light.dir.y,light.dir.z).normalize();
  plantReliefLight.uPlantLightLevel.value=light===moon?Math.min(.40,m*1.4):Math.min(1.25,s);
}

/** A one-time, alpha-aware colour denoise for the vegetation atlas only.
 * Keep the silhouette, strong painted contours and colour regions; soften
 * isolated texel-scale grain without adding a GPU texture or sampler. */
export function softenPlantAlbedo(src:Uint8ClampedArray,width:number,height:number):Uint8ClampedArray {
  const out=new Uint8ClampedArray(src);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4;if(src[i+3]<128)continue;
    let r=0,g=0,b=0,w=0;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      const xx=x+dx,yy=y+dy;if(xx<0||xx>=width||yy<0||yy>=height)continue;
      const j=(yy*width+xx)*4;if(src[j+3]<128)continue;
      const delta=Math.abs(src[j]-src[i])+Math.abs(src[j+1]-src[i+1])+Math.abs(src[j+2]-src[i+2]);
      const edge=1-Math.min(1,delta/135);
      const q=(dx===0?2:1)*(dy===0?2:1)*edge*edge;
      r+=src[j]*q;g+=src[j+1]*q;b+=src[j+2]*q;w+=q;
    }
    out[i]=Math.round(src[i]*.28+.72*r/w);
    out[i+1]=Math.round(src[i+1]*.28+.72*g/w);
    out[i+2]=Math.round(src[i+2]*.28+.72*b/w);
  }
  return out;
}

/** FTX residual B is a signed lightness proxy. Reconstruct broad relief from
 * derivatives on the deformed geometry, and light it from the actual viewer
 * position. No baked normal map, extra sampler or per-instance light. */
export const PLANT_RELIEF_GLSL=/* glsl */`
  uniform highp sampler2DArray uPlantResidual;
  uniform vec3 uPlantLightDir;
  uniform float uPlantLightLevel,uPlantAmbientLevel,uPlantReliefStrength,uPlantSheen;
  varying vec2 vPlantLight;
  varying vec3 vPlantWorld;
  float plantIrradiance(){return .46*uPlantAmbientLevel*clamp(vPlantLight.y,0.,1.)+.54*uPlantLightLevel*clamp(vPlantLight.x,0.,1.);}
  vec3 plantReliefColor(vec4 color,vec2 uv,float frame,float dist){
    // Baked ground visibility and AO are instance constants. Keep the
    // ambient term in deep shade; all direct/sheen terms vanish in occlusion.
    float direct=clamp(vPlantLight.x,0.,1.);
    float irradiance=plantIrradiance();
    vec3 shaded=color.rgb*irradiance;
    float near=1.-smoothstep(23.,46.,dist);
    vec2 dx=dFdx(uv),dy=dFdy(uv);
    vec2 size=vec2(textureSize(uPlantResidual,0).xy);
    float footprint=max(length(dx*size),length(dy*size));
    float detail=near*(1.-smoothstep(2.2,7.5,footprint));
    if(detail<=.001 || uPlantReliefStrength<=.001 || uPlantLightLevel<=.001 || direct<=.001)return shaded;
    // Suppress high-frequency normal chatter, not the leaf silhouette.
    // A minimum three-texel footprint keeps larger veins and folds.
    float prefilter=max(1.,3.2/max(footprint,.001));
    float h=textureGrad(uPlantResidual,vec3(uv,frame),dx*prefilter,dy*prefilter).r-128./255.;
    float coverage=smoothstep(.56,.93,color.a)*(1.-smoothstep(.075,.49,fwidth(color.a)));
    vec3 px=dFdx(vPlantWorld),py=dFdy(vPlantWorld);
    vec3 area=cross(px,py);
    float areaLen=length(area);
    if(areaLen<1.e-8)return shaded;
    vec3 n=area/areaLen;
    vec3 axisX=cross(py,n),axisY=cross(n,px);
    vec3 grad=(axisX*dFdx(h)+axisY*dFdy(h))/areaLen*uPlantReliefStrength*sqrt(max(1.,footprint));
    grad*=min(1.,.68/max(length(grad),.0001))*coverage;
    vec3 bumped=normalize(n-grad);
    vec3 toView=cameraPosition-vPlantWorld,V=toView/max(length(toView),.0001);
    float facing=dot(n,V)>=0.?1.:-1.;
    n*=facing;bumped*=facing;
    vec3 L=uPlantLightDir,Hs=L+V,H=Hs/max(length(Hs),.0001);
    // Soft diffuse relief is secondary; broad leaf-wax reflection is primary.
    // The half-vector tracks the camera and sun/moon, not UV or a noise phase.
    float diffuse=abs(dot(bumped,L))-abs(dot(n,L));
    float nl=max(dot(bumped,L),0.);
    float ndh=max(dot(bumped,H),0.);
    float nv=max(dot(bumped,V),0.);
    float grazing=1.-nv;
    float fresnel=.60+.40*grazing*grazing;
    float ndh3=ndh*ndh*ndh;
    float lobe=ndh3*ndh3*ndh3*.72+ndh3*.28;
    float spec=lobe*fresnel*smoothstep(0.,.32,nl)*uPlantSheen;
    float amount=detail*coverage*uPlantLightLevel*direct;
    vec3 base=shaded+color.rgb*diffuse*.38*amount;
    return clamp(base+vec3(.88,.95,.79)*spec*amount,0.,1.);
  }
`;
