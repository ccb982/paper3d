import * as THREE from 'three';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { hash2 } from '../map/TerrainNoise';
import type { MeteorStrike } from '../../systems/world/DisasterDirector';

/** One seamless noise tile shared by the sky, smoke and incandescent trail. */
function ashNoise(){
  const n=128, data=new Uint8Array(n*n*4);
  const fade=(x:number)=>x*x*(3-2*x);
  for(let c=0;c<3;c++){
    const f=8<<c,mask=f-1;
    const noise=(x:number,z:number)=>hash2(x&mask,z&mask,733+c);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const u=x*f/n,v=y*f/n,ix=Math.floor(u),iy=Math.floor(v),a=fade(u-ix),b=fade(v-iy);
      const lo=(1-a)*noise(ix,iy)+a*noise(ix+1,iy);
      const hi=(1-a)*noise(ix,iy+1)+a*noise(ix+1,iy+1);
      const i=(y*n+x)*4;
      data[i+c]=Math.round(255*(lo+(hi-lo)*b));
      data[i+3]=255;
    }
  }
  const tex=new THREE.DataTexture(data,n,n);
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  tex.magFilter=THREE.LinearFilter;
  tex.minFilter=THREE.LinearMipMapLinearFilter;
  tex.generateMipmaps=true;
  tex.needsUpdate=true;
  return tex;
}

// All lobes, incandescent ejecta and low dust share one instanced draw. No per-particle meshes.
const MAX=MOBILE_RUNTIME?116:310;
export class MeteorPlume {
  readonly noise=ashNoise();
  private readonly geo=new THREE.InstancedBufferGeometry();
  private readonly discs=new THREE.InstancedBufferAttribute(new Float32Array(MAX*4),4).setUsage(THREE.DynamicDrawUsage);
  private readonly shade=new THREE.InstancedBufferAttribute(new Float32Array(MAX*4),4).setUsage(THREE.DynamicDrawUsage);
  private readonly mat=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,
    uniforms:{uNoise:{value:this.noise},uTime:{value:0}},
    vertexShader:`
      attribute vec4 disc;
      attribute vec4 tint;
      varying vec2 vLocal;
      varying vec4 vTint;
      varying vec2 vOffset;
      void main(){
        vec4 p=modelViewMatrix*vec4(disc.xyz,1.);
        vLocal=position.xy;
        vTint=tint;
        vTint.a*=smoothstep(.6,1.7,-p.z/max(disc.w,.01));
        vOffset=vec2(float(gl_InstanceID)*.173,disc.y*.003);
        p.xy+=vLocal*disc.w;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`
      varying vec2 vLocal;
      varying vec4 vTint;
      varying vec2 vOffset;
      uniform sampler2D uNoise;
      uniform float uTime;
      void main(){
        float r=length(vLocal);
        vec2 p=vLocal*.37+vOffset+vec2(.018,-.025)*uTime;
        vec3 shape=texture2D(uNoise,p).rgb;
        vec3 grit=texture2D(uNoise,p*2.1+.1*shape.rg).rgb;
        float f=dot(shape,vec3(.41,.22,.09))+dot(grit,vec3(.15,.09,.04));
        float a=(1.-smoothstep(.20,.96,r+.68*(f-.5)))*(1.-smoothstep(.8,1.,r));
        float rim=smoothstep(.34,.85,r)*max(0.,vLocal.y+.35);
        gl_FragColor=vec4(vTint.rgb*(.42+f*1.22+rim*1.7),a*vTint.a);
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
    this.mesh.frustumCulled=false;
    this.mesh.renderOrder=6;
    this.mesh.name='meteor:ash';
  }
  begin(age:number){this.mat.uniforms.uTime.value=age;this.count=0;}
  private puff(x:number,y:number,z:number,r:number,red:number,green:number,blue:number,a:number){
    if(a<=.004||this.count>=MAX)return;
    this.discs.setXYZW(this.count,x,y,z,r);
    this.shade.setXYZW(this.count++,red,green,blue,a);
  }
  trail(p:THREE.Vector3,d:THREE.Vector3,r:number){
    const count=MOBILE_RUNTIME?7:15;
    for(let i=count;i>=0;i--){
      const u=i/count,dist=r*u*11,heat=(1-u)**2;
      this.puff(p.x+d.x*dist,p.y+d.y*dist,p.z+d.z*dist,r*(1.13+u*1.8),
        .065+heat*1.45,.035+.24*heat,.016+.02*heat,.88*(1-u));
    }
  }
  impact(s:MeteorStrike,age:number,weight:number){
    if(age<0||age>=118)return;
    const n=MOBILE_RUNTIME?24:66;
    // Start with a narrow plume. Wind carries old smoke sideways as it mushrooms high above the pit.
    for(let i=n-1;i>=0;i--){
      const f=(i+.4)/n;
      const t=(age+f*18)%18;
      const born=age-t;
      if(born<0||born>100)continue;
      const u=t/18,spin=i*2.4+t*.26;
      const y=t*(7.5-2*u),spread=2.4+u*u*24;
      const size=(6+u*22)*(.8+.4*hash2(i,8,61))*(MOBILE_RUNTIME?1.18:1);
      const a=weight*(1-u**4)*(1-THREE.MathUtils.smoothstep(born,48,100));
      const hot=Math.max(0,1-born/9)*Math.exp(-t*1.35);
      const gray=.011+.022*u;
      this.puff(s.x+t*1.12+Math.cos(spin)*spread,s.y+y-.9,s.z+Math.sin(spin)*spread-t*.4,
        size,gray+hot*.94,gray*.88+hot*.13,gray*.85,a*.93);
    }
    if(age>4)return;
    const t=age;
    // The dust front brakes quickly while fragments follow ballistic arcs.
    for(let i=0;i<(MOBILE_RUNTIME?12:28);i++){
      const angle=i*2.4,speed=hash2(i,9,84),dx=Math.sin(angle),dz=Math.cos(angle);
      const r=s.radius*(.2+(1-Math.exp(-t*1.8))*(1.15+.7*speed));
      this.puff(s.x+dx*r,s.y+.7+t*1.4,s.z+dz*r,2.1+t*2.7,.19,.101,.055,(1-t/4)*.78*weight);
      const h=(12+speed*16)*t-9*t*t;
      if(h>0)this.puff(s.x+dx*t*11,s.y+h,s.z+dz*t*11,.24+.38*speed,2.5,.41,.035,.96*weight);
    }
    this.puff(s.x,s.y+2,s.z,s.radius*(.8+1.2*t),3,1.24,.14,weight*Math.max(0,1-t*1.6));
  }
  end(){
    this.geo.instanceCount=this.count;
    this.mesh.visible=this.count>0;
    if(this.count)this.discs.needsUpdate=this.shade.needsUpdate=true;
  }
  dispose(){this.noise.dispose();this.geo.dispose();this.mat.dispose();}
}
