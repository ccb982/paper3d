import * as T from 'three';
import {groundSnow,squall} from '../render/BlizzardWeather';
import {regionalLayerIndex} from './TerrainSurfaceCatalog';
import {SNOW} from './SnowField';
import type {TerrainMaterial} from './TerrainMaterial';

// The near sheet owns real displaced triangles. It borrows the parent terrain's
// lightmap, sky, sun and filtered RG array. No particle pass or screen decal.
export function makeSnowMaterial(top:TerrainMaterial,x:number,z:number){
  const u=top.uniforms;
  return new T.ShaderMaterial({
    name:'windpack',fog:true,side:T.DoubleSide,
    uniforms:{
      ...T.UniformsUtils.clone(T.UniformsLib.fog),
      uSurfaces:u.uSurfaces,uLightmap:u.uLightmap,uMatLow:u.uMatLow,
      uAmbientColor:u.uAmbientColor,uSunColor:u.uSunColor,uSunDir:u.uSunDir,uSunDay:u.uSunDay,
      uChunk:{value:new T.Vector2(x,z)},uGroundSnow:groundSnow,uSquall:squall,
      uSnowLayer:{value:new T.Vector2()},
    },
    vertexShader:`
      attribute vec4 snow;
      attribute vec2 cutSlope;
      varying vec2 vCut;
      uniform vec2 uSnowLayer;
      uniform vec4 uGroundSnow;
      varying vec3 vPos;
      varying vec3 vSnow;
      #include <common>
      #include <fog_pars_vertex>
      void main(){
        float fresh=min(${SNOW.maxDepth},(snow.y+uSnowLayer.x)*snow.x);
        float mark=sign(snow.z)*max(0.,abs(snow.z)-max(0.,uSnowLayer.y-snow.w));
        float depth=clamp(fresh-mark,0.,fresh*1.22);
        float range=length(position.xz-uGroundSnow.xy);
        float fade=1.-smoothstep(uGroundSnow.z*.73,uGroundSnow.z,range);
        vPos=position;
        // A millimetric separation is enough to keep the last film from
        // fighting the packed terrain when floating-point positions are off.
        vPos.y+=depth*fade+.0025;
        vSnow=vec3(depth*fade,(fresh-depth)*fade,snow.x);
        vCut=cutSlope*clamp((abs(mark)+.001)/(abs(snow.z)+.001),0.,1.);
        vec4 mvPosition=viewMatrix*vec4(vPos,1.);
        gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader:`
      varying vec2 vCut;
      uniform highp sampler2DArray uSurfaces;
      uniform sampler2D uLightmap,uMatLow;
      uniform vec3 uSunColor,uAmbientColor,uSunDir;
      uniform vec2 uChunk;
      uniform float uSunDay;
      uniform vec4 uSquall;
      varying vec3 vPos,vSnow;
      #include <common>
      #include <fog_pars_fragment>
      void main(){
        vec2 p=vPos.xz;
        vec2 uv=clamp((p-uChunk)/60.,0.,1.);
        vec3 lm=texture2D(uLightmap,uv).rgb;
        vec3 ground=texture2D(uMatLow,uv).rgb;
        vec2 w=vec2(dot(p,vec2(.925,.38)),dot(p,vec2(-.38,.925)));
        // Wind-cut ridges follow one prevailing wind. Fine grains and broad
        // folds are in world metres and never restart at block boundaries.
        vec2 veil=texture(uSurfaces,vec3(w*vec2(.054,.092),${regionalLayerIndex('windpack')}.0)).rg-.5;
        vec2 grain=texture(uSurfaces,vec3((p.yx-p*.43)*.49,${regionalLayerIndex('glacier')}.0)).rg-.5;
        float depth=vSnow.x;
        float packed=smoothstep(.003,.084,vSnow.y);
        float edge=.002+.003*max(0.,grain.x+veil.x+.4);
        float thick=smoothstep(edge,.092,depth+.068*veil.x+.015*grain.x);
        vec3 N=normalize(cross(dFdx(vPos),dFdy(vPos)));
        vec3 viewDir=normalize(cameraPosition-vPos);
        vec3 L=normalize(uSunDir);
        // Keep the small facets of loose windpack quiet, but let the sides
        // of a footprint catch light and cast blue occlusion in the hollow.
        vec3 soft=normalize(vec3(vCut.x,1.,vCut.y));
        float slopes=smoothstep(.02,.24,length(vCut));
        N=normalize(mix(soft,N,mix(.68,.085,max(slopes,packed))));
        float ridge=smoothstep(.25,1.29,vSnow.z+.41*veil.y+.23*veil.x);
        float glint=pow(max(0.,dot(N,normalize(L+viewDir))),38.);
        float side=1.-smoothstep(.2,.94,N.y);
        float grainLight=.43*veil.x+.21*grain.x+.085*grain.y;
        float fine=fract(52.982*fract(dot(floor(p*61.),vec2(.06711,.005837))));
        float nearGrain=1.-smoothstep(.007,.032,max(length(dFdx(p)),length(dFdy(p))));
        grainLight+=nearGrain*(fine-.5)*.084;
        float puff=0.;
        if(uSquall.z>.02){
          float gust=texture(uSurfaces,vec3(w*vec2(.032,.19)-vec2(uSquall.x*.157,0.),${regionalLayerIndex('windpack')}.0)).r;
          puff=uSquall.z*.085*gust;
        }
        vec3 powder=mix(vec3(.261,.441,.642),vec3(.849,.91,.957),ridge);
        powder*=1.+grainLight+puff;
        vec3 substrate=mix(ground*vec3(.83,.94,1.07),vec3(.34,.55,.72),.16);
        vec3 base=mix(substrate,powder,thick);
        base=mix(base,vec3(.146,.285,.451),.53*packed+.215*side);
        base*=1.+.147*smoothstep(.002,.016,-vSnow.y);
        float ao=(.37+.63*lm.g)*(1.-.34*packed-.12*side);
        float direct=mix(lm.r,max(.27,lm.r),uSunDay);
        direct*=clamp(.94+(dot(N,L)-L.y)*.89,.38,1.29)*(1.-.17*packed);
        vec3 lit=base*(uAmbientColor*ao+uSunColor*direct);
        lit+=uSunColor*lm.r*glint*(.036+.058*packed)*(.86+.4*grain.y);
        lit+=uAmbientColor*vec3(.09,.154,.203)*thick*(1.-max(0.,dot(N,viewDir)));
        if(depth<.0019)discard;
        gl_FragColor=vec4(lit,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }
    `,
  });
}