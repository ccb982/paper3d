import {Vector4,MathUtils} from 'three';
import type {DisasterDirector} from '../../systems/world/DisasterDirector';
import type {Visibility} from '../visibility';

// At most seven impacts. The shader receives only sites inside the visible
// landscape. Height gates keep the radiance off unrelated strata of a cliff.
const CAP=7;
export const bolideLight={value:new Vector4()};
// The 1.65 s pressure fronts cannot overlap (the minimum impact interval is 1.8 s).
export const plantShock={uBlast:{value:new Vector4()},uBlastAge:{value:-1}};
export const meteorUniforms={
  uBolide:bolideLight,
  uSites:{value:Array.from({length:CAP},()=>new Vector4())},
  uSiteAge:{value:new Float32Array(CAP)},
  uSiteCount:{value:0},
};
export function updateImpactLights(d?:DisasterDirector,vis?:Visibility){
  const u=meteorUniforms;
  u.uSiteCount.value=0;
  plantShock.uBlastAge.value=-1;
  bolideLight.value.set(0,0,0,0);
  if(!d||!vis)return;
  for(const s of d.strikes){
    const age=d.age-s.at;
    if(age< -4.2||age>145)continue;
    if(age>=0&&age<1.8){
      if(age<1.65){
        plantShock.uBlast.value.set(s.x,s.y,s.z,s.radius);
        plantShock.uBlastAge.value=age;
      }
      const flash=(1-MathUtils.smoothstep(age,.03,1.8))*(1-MathUtils.smoothstep(vis.distance(s.x,s.z),20,160));
      if(flash>bolideLight.value.w)bolideLight.value.set(s.x,s.y+4,s.z,flash);
    }
    if(age< -2.4||vis.distance(s.x,s.z)>110||u.uSiteCount.value>=CAP)continue;
    const i=u.uSiteCount.value++;
    u.uSites.value[i].set(s.x,s.y,s.z,s.radius);
    u.uSiteAge.value[i]=age;
  }
}
export const METEOR_GLSL=/* glsl */`
  uniform vec4 uSites[${CAP}];
  uniform float uSiteAge[${CAP}];
  uniform int uSiteCount;
  uniform vec4 uBolide;
  vec3 illuminateImpact(vec3 lit,vec3 p,vec3 n){
    if(uBolide.w>.001){
      vec3 l=uBolide.xyz-p;
      float power=uBolide.w*max(.08,dot(n,normalize(l+vec3(.0,.01,.0))))/(1.+.006*dot(l,l));
      lit+=vec3(1.7,.44,.065)*power*(.35+2.*lit);
    }
    for(int i=0;i<${CAP};i++){
      if(i>=uSiteCount)break;
      vec4 s=uSites[i];
      vec3 q=(p-s.xyz)/s.w;
      float r2=dot(q.xz,q.xz);
      if(r2>10.||abs(q.y)>1.4)continue;
      float t=uSiteAge[i],r=sqrt(r2);
      float vertical=1.-smoothstep(.52,1.4,abs(q.y));
      if(t<0.){
        float glow=smoothstep(-2.4,0.,t);
        lit+=vec3(.68,.113,.014)*glow*glow*vertical*(1.-smoothstep(0.,1.85,r));
        continue;
      }
      if(t<2.){
        // Arrival of the pressure wave follows the same deceleration as the dust.
        float front=.18+2.22*(1.-exp(-1.82*t));
        float pulse=exp(-9.*abs(r-front))*(1.-smoothstep(.18,1.65,t));
        lit+=vec3(2.4,.86,.18)*pulse*vertical;
      }
      if(r>1.76)continue;
      vec2 uv=p.xz+vec2(.37,-.62)*p.y;
      float stone=vnoise2(uv*.55);
      float grain=vnoise2(uv*2.4+stone*.32);
      float rough=r+.42*(stone-.5)+.19*(grain-.5);
      float charred=(1.-smoothstep(.72,1.55,rough))*vertical*(1.-smoothstep(102.,145.,t));
      lit=mix(lit,lit*vec3(.26,.17,.15)+vec3(.011,.007,.007)*grain,charred);
      float heat=(1.-smoothstep(3.,42.,t))*charred;
      float seam=1.-smoothstep(.0,.085,abs(stone+.24*grain-.64));
      float lava=seam*smoothstep(.24,.62,grain)+.16*(1.-smoothstep(.0,.94,r));
      lit+=vec3(2.2,.27,.013)*heat*lava*(.85+.15*sin(4.*t+stone*23.));
    }
    return lit;
  }
`;
