import * as THREE from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {hash2} from '../map/TerrainNoise';
import type {RasterMap} from '../map/RasterMap';
import {squall,winterSky,winterNoise} from '../render/BlizzardWeather';
import type {Visibility} from '../visibility';
import {stormNoise} from './StormNoise';
import {getCloudNoiseTexture} from './cloudNoise';

const COUNT=MOBILE_RUNTIME?30:66;
const LOW=MOBILE_RUNTIME?22:50;
const smooth=THREE.MathUtils.smoothstep;

/** Low spindrift follows the local surface. A second, much larger layer rolls
 * through the middle distance. Wind and depth are in world space, so turning
 * into the blizzard foreshortens the streaks and exposes the advancing front. */
export class BlowingSnow{
  private readonly noise=stormNoise();
  private readonly centers=new THREE.InstancedBufferAttribute(new Float32Array(COUNT*4),4).setUsage(THREE.DynamicDrawUsage);
  private readonly material=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,
    uniforms:{uSquall:squall,uSky:winterSky,uNoise:{value:this.noise},uCloud:{value:getCloudNoiseTexture()??this.noise}},
    vertexShader:`
      attribute vec4 center;
      uniform vec4 uSquall;
      varying vec2 vLocal;
      varying vec4 vLayer;
      void main(){
        float i=float(gl_InstanceID);
        float seed=fract(.618034*i+.123);
        float high=step(${LOW}.0,i);
        float t=uSquall.x;
        float travel=(t-center.w)*(7.+3.*seed);
        vec3 p=center.xyz+vec3(.925,0.,.38)*travel;
        vec4 eye=viewMatrix*vec4(p,1.);
        float d=length(p-cameraPosition);
        float across=(mat3(viewMatrix)*vec3(.925,0.,.38)).x;
        float width=mix(3.5+seed*3.,14.+6.*seed,high)*(.62+.5*abs(across));
        float h=mix(.48+seed*1.12,5.+6.*seed,high);
        vLocal=position.xy;
        float opacity=smoothstep(2.+high*6.,10.+high*10.,d)*(1.-smoothstep(24.+high*7.,33.+high*15.,d));
        vLayer=vec4(seed,high,opacity,across);
        eye.xy+=vec2(vLocal.x*width,vLocal.y*h+vLocal.x*across*h*.27);
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader:`
      uniform sampler2D uNoise,uCloud;
      uniform vec4 uSquall;
      uniform vec3 uSky;
      varying vec2 vLocal;
      varying vec4 vLayer;
      void main(){
        float high=vLayer.y, t=uSquall.x;
        vec2 uv=vLocal;
        if(vLayer.w<0.)uv.x=-uv.x;
        float a=dot(uv,uv);
        if(a>=1.||vLayer.z<.001)discard;
        vec2 p=uv*vec2(.24,.29)+vec2(vLayer.x*7.-t*.041,vLayer.x*4.+t*.027);
        vec3 n=texture2D(uNoise,p).rgb;
        vec3 f=texture2D(uNoise,p*vec2(1.4,2.6)+n.rg*.08-vec2(t*.074,0.)).rgb;
        float cloud=texture2D(uCloud,.5+.38*sin(p*4.)).a;
        float billow=dot(n,vec3(.43,.19,.07))+dot(f,vec3(.17,.09,.05))+.14*cloud;
        float mask=(1.-smoothstep(.0,1.,a))*smoothstep(.26,.8,billow-.14*uv.y);
        float opacity=vLayer.z*mask*mix(uSquall.z*.65,uSquall.y*(.85+.5*uSquall.w),high);
        vec3 base=mix(uSky,vec3(.82,.94,1.),.26+.28*billow);
        vec3 tint=base*mix(.84,1.19,billow+.12*uv.y);
        gl_FragColor=vec4(tint,opacity);
      }`,
  });
  readonly mesh:THREE.Mesh;
  private stamp=-1;
  constructor(){
    const g=new THREE.InstancedBufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3));
    g.setIndex([0,1,2,0,2,3]);
    g.setAttribute('center',this.centers);g.instanceCount=COUNT;
    this.mesh=new THREE.Mesh(g,this.material);
    this.mesh.frustumCulled=false;
    this.mesh.name='blizzard:spindrift';this.mesh.renderOrder=7;this.mesh.visible=false;
  }
  update(age:number,wind:number,vis:Visibility|null,map:RasterMap,covered:boolean){
    const lead=smooth(age,0,12)*(1-smooth(age,12,32));
    const pulse=wind*smooth(.5+.33*Math.sin(age*.86-1.2)+.17*Math.sin(age*1.91),.39,.94);
    const pressure=Math.min(1,wind*(.82+.34*pulse)+.38*lead);
    squall.value.set(age,Math.min(1,.72*lead+1.14*wind),pressure,pulse);
    winterNoise.value=this.noise;
    this.mesh.visible=!covered&&!!vis&&squall.value.y>.002;
    if(!this.mesh.visible||!vis||age-this.stamp<.13)return;
    this.stamp=age;
    this.material.uniforms.uCloud.value=getCloudNoiseTexture()??this.noise;
    for(let i=0;i<COUNT;i++){
      const k=(.618034*i+.123)%1;
      const high=i>=LOW,side=high?88:62;
      const path=age*(7+3*k);
      const wrap=(n:number,c:number)=>n-side*Math.floor((n-c)/side+.5);
      const x=wrap(hash2(i,12,7)*side+path*.925,vis.camX);
      const z=wrap(hash2(i,7,45)*side+path*.38,vis.camZ);
      const y=high?vis.camY+hash2(i,9,4)*8-2:map.surfaceHeightAtFor(x,z,Infinity)+.25+k*.54;
      this.centers.setXYZW(i,x,Number.isFinite(y)&&!map.underRoof(x,y,z)?y:-1e4,z,age);
    }
    this.centers.needsUpdate=true;
  }
  hide(){this.mesh.visible=false;squall.value.set(0,0,0,0);winterNoise.value=null;this.stamp=-1;}
  dispose(){this.hide();this.mesh.removeFromParent();this.mesh.geometry.dispose();this.material.dispose();this.noise.dispose();}
}

/** A deterministic branching frost mask drawn once, exposed only by accumulated
 * cold. The transparent centre leaves aim and warnings unobstructed. */
export function iceRim(){
  const canvas=document.createElement('canvas');
  const w=canvas.width=MOBILE_RUNTIME?768:1440,h=canvas.height=w*.625;
  const c=canvas.getContext('2d');
  if(!c)return canvas;
  c.scale(w/1440,h/900);
  let seed=0;
  const rand=()=>hash2(seed++,7,149);
  const branch=(x:number,y:number,a:number,length:number,depth:number):void=>{
    const dx=Math.cos(a)*length,dy=Math.sin(a)*length;
    c.beginPath();c.moveTo(x,y);
    c.lineTo(x+dx*.35+dy*.024,y+dy*.35-dx*.024);c.lineTo(x+dx,y+dy);
    c.lineTo(x+dx*.35-dy*.012,y+dy*.35+dx*.012);
    c.closePath();
    c.fillStyle='rgba(221,248,255,'+(.16+.46*rand())+')';c.fill();
    if(!depth)return;
    for(let i=1;i<=6;i++){
      const u=.1+i*.11;
      for(const sign of [-1,1])branch(x+dx*u,y+dy*u,a+sign*(.84+.25*rand()),length*(.58-.4*u)*(.62+.46*rand()),depth-1);
    }
  }
  const count=MOBILE_RUNTIME?40:76;
  for(let i=0;i<count;i++){
    const side=i%4,u=rand();
    const len=(42+108*rand())*(.65+Math.pow(Math.abs(2*u-1),3));
    branch(side<2?1440*side:1440*u,side<2?900*u:(side-2)*900,[0,Math.PI,1.57,-1.57][side]+rand()-.5,len,2);
  }
  canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;opacity:.86';
  return canvas;
}
