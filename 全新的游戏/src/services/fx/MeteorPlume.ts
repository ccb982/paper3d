import * as THREE from 'three';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { hash2 } from '../map/TerrainNoise';
import type { MeteorStrike } from '../../systems/world/DisasterDirector';

import {getCloudNoiseTexture} from './cloudNoise';
import {stormNoise} from './StormNoise';

// All lobes, incandescent ejecta and low dust share one instanced draw. No per-particle meshes.
const MAX=MOBILE_RUNTIME?196:460;
export class MeteorPlume {
  readonly noise=stormNoise();
  private readonly geo=new THREE.InstancedBufferGeometry();
  private readonly discs=new THREE.InstancedBufferAttribute(new Float32Array(MAX*4),4).setUsage(THREE.DynamicDrawUsage);
  private readonly shade=new THREE.InstancedBufferAttribute(new Float32Array(MAX*4),4).setUsage(THREE.DynamicDrawUsage);
  private readonly details=new THREE.InstancedBufferAttribute(new Float32Array(MAX*2),2).setUsage(THREE.DynamicDrawUsage);
  private readonly mat=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,
    uniforms:{uNoise:{value:this.noise},uCloud:{value:getCloudNoiseTexture()??this.noise},uTime:{value:0}},
    vertexShader:`
      attribute vec4 disc;
      attribute vec2 detail;
      attribute vec4 tint;
      varying vec2 vLocal;
      varying vec4 vTint;
      varying vec3 vOffset;
      void main(){
        vec4 p=modelViewMatrix*vec4(disc.xyz,1.);
        vLocal=position.xy;
        vTint=tint;
        vTint.a*=smoothstep(.6,1.7,-p.z/max(disc.w,.01));
        vOffset=vec3(detail.x,disc.y*.003,detail.y);
        p.xy+=vLocal*disc.w;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`
      varying vec2 vLocal;
      varying vec4 vTint;
      varying vec3 vOffset;
      uniform sampler2D uNoise,uCloud;
      uniform float uTime;
      void main(){
        float r=length(vLocal);
        if(r>1.||vTint.a<.002)discard;
        vec2 p=vLocal*.29+vOffset.xy+vec2(.034,-.058)*uTime;
        vec3 shape=texture2D(uNoise,p).rgb;
        vec3 grit=texture2D(uNoise,p*2.32+.18*shape.rg).rgb;
        float cloud=texture2D(uCloud,.5+.46*sin(p*4.4)).a;
        float f=dot(shape,vec3(.38,.22,.09))+dot(grit,vec3(.17,.09,.05))+.15*cloud;
        float edge=r+.78*(f-.52);
        float a=(1.-smoothstep(.29,.96,edge))*(1.-smoothstep(.81,1.,r));
        float rim=smoothstep(.28,.85,edge)*max(0.,vLocal.y+.35);
        vec3 col=vTint.rgb*(.23+f*f*2.7+rim*2.2);
        if(vOffset.z>0.){
          // Curling hot lobes cool first on the outer surface. Hot gas is
          // visible through fissures in the entrained, darker debris.
          float fuel=vOffset.z;
          float heat=clamp(fuel+.8*(.52-r)+1.5*(f-.51)-.16*vLocal.y,0.,1.);
          vec3 fire=mix(vec3(.033,.014,.013),vec3(.91,.051,.002),smoothstep(.17,.54,heat));
          fire=mix(fire,vec3(1.9,.49,.012),smoothstep(.5,.79,heat));
          fire=mix(fire,vec3(2.5,1.36,.56),smoothstep(.77,.97,heat));
          col=mix(col,fire,min(1.,fuel*4.));
          a=max(a,(1.-smoothstep(.23,.87,edge))*(1.-smoothstep(.66,1.,r)));
        }
        gl_FragColor=vec4(col,a*vTint.a);
        #include <colorspace_fragment>
      }`
  });
  readonly mesh=new THREE.Mesh(this.geo,this.mat);
  private count=0;
  constructor(){
    this.geo.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3));
    this.geo.setIndex([0,1,2,0,2,3]);
    this.geo.setAttribute('disc',this.discs);
    this.geo.setAttribute('tint',this.shade);
    this.geo.setAttribute('detail',this.details);
    this.mesh.frustumCulled=false;
    this.mesh.renderOrder=6;
    this.mesh.name='meteor:ash';
  }
  begin(age:number){this.mat.uniforms.uTime.value=age;this.mat.uniforms.uCloud.value=getCloudNoiseTexture()??this.noise;this.count=0;}
  private puff(x:number,y:number,z:number,r:number,red:number,green:number,blue:number,a:number,seed:number,heat=0){
    if(a<=.004||this.count>=MAX)return;
    this.discs.setXYZW(this.count,x,y,z,r);
    this.details.setXY(this.count,seed*.173,heat);
    this.shade.setXYZW(this.count++,red,green,blue,a);
  }
  trail(p:THREE.Vector3,d:THREE.Vector3,r:number){
    const count=MOBILE_RUNTIME?7:15;
    for(let i=count;i>=0;i--){
      const u=i/count,dist=r*u*14,heat=(1-u)**2;
      this.puff(p.x+d.x*dist,p.y+d.y*dist,p.z+d.z*dist,r*(1.13+u*1.8),
        .034,.026,.023,.95*(1-u),i,heat*.93);
    }
  }
  impact(s:MeteorStrike,age:number,weight:number,detail:number){
    if(age<0||age>=118)return;
    const n=MOBILE_RUNTIME?30:64;
    // Start with a narrow plume. Wind carries old smoke sideways as it mushrooms high above the pit.
    for(let i=n-1;i>=0;i--){
      const fine=i%4===0?1:detail;
      if(fine<.01)continue;
      const f=(i+.4)/n;
      const t=(age+f*18)%18;
      const born=age-t;
      if(born<0||born>100)continue;
      const u=t/18,spin=i*2.4+t*.26;
      const y=t*(7.5-2*u),spread=2.4+u*u*24;
      const size=(6+u*22)*(.8+.4*hash2(i,8,61))*(MOBILE_RUNTIME?1.18:1);
      const a=weight*fine*(1-u**4)*(1-THREE.MathUtils.smoothstep(born,48,100));
      const hot=Math.max(0,1-born/9)*Math.exp(-t*1.35);
      const gray=.008+.029*u;
      this.puff(s.x+t*1.12+Math.cos(spin)*spread,s.y+y-.9,s.z+Math.sin(spin)*spread-t*.4,
        size*(1+.45*(1-detail)),gray,gray*.88,gray*.85,a*.95,i,hot*.76);
    }
    if(age>6.5)return;
    const t=age,scale=s.radius;
    const rise=1-Math.exp(-t*2.9),cool=Math.exp(-t*.88);
    const lobes=MOBILE_RUNTIME?15:31;
    // The cap rises, rolls outward, then darkens. An asymmetric ejecta
    // fan prevents a sphere or a planar ring silhouette.
    for(let i=0;i<lobes;i++){
      const k=hash2(i,7,34),j=hash2(i,21,38),a=i*2.4;
      const low=i%3===0;
      const r=scale*rise*(low?.93:.58)*(.43+k*.72);
      const lift=low?.2:.66+j*.59;
      const y=scale*(rise*lift+t*(.29+.57*j))+.3;
      const size=scale*(.34+.24*k)*(.48+rise+.16*t);
      const heat=(low?1.18:1.51)*cool*(.81+.4*j);
      const opacity=(i%3===0?1:detail)*(1.-THREE.MathUtils.smoothstep(t,2,6.5));
      this.puff(s.x+Math.cos(a)*r+t*1.3,s.y+y,s.z+Math.sin(a)*r,
        size,.032,.023,.018,opacity*weight*.93,81+i,heat);
    }
    if(t>4.5)return;
    const nDust=MOBILE_RUNTIME?18:36;
    for(let i=0;i<nDust;i++){
      const k=hash2(i,9,84),a=i*2.39996;
      const r=scale*(.18+(1-Math.exp(-t*1.82))*(1.85+.55*k));
      const h=.46+(.38+k)*t;
      const size=scale*(.19+.14*k+.24*t);
      const alpha=(i%3===0?1:detail)*(.9-.34*k)*(1.-t/4.5);
      this.puff(s.x+Math.sin(a)*r,s.y+h,s.z+Math.cos(a)*r,size,
        .15+.18*cool,.078+.07*cool,.047,alpha*weight,120+i);
    }
    this.puff(s.x,s.y+2,s.z,scale*(.8+1.2*t),3,1.24,.14,weight*Math.max(0,1-t*2.1),11);
  }
  end(){
    this.geo.instanceCount=this.count;
    this.mesh.visible=this.count>0;
    if(this.count)this.discs.needsUpdate=this.shade.needsUpdate=this.details.needsUpdate=true;
  }
  dispose(){this.noise.dispose();this.geo.dispose();this.mat.dispose();}
}
