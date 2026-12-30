import * as THREE from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {hash2} from '../map/TerrainNoise';
import type {MeteorStrike} from '../../systems/world/DisasterDirector';

/** The plasma sheath is aligned with the flight tangent. The opaque core
 * occludes it. The head expands into a bow wave and tears into filaments. */
export function plasmaSheath(noise:THREE.Texture){
  const g=new THREE.PlaneGeometry(2,2);
  const m=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,
    uniforms:{uNoise:{value:noise},uAge:{value:0},uAxis:{value:new THREE.Vector3()}},
    vertexShader:`
      uniform vec3 uAxis;
      varying vec2 vLocal;
      void main(){
        vec3 axis=normalize(mat3(viewMatrix)*uAxis);
        vec4 p=modelViewMatrix*vec4(0.,0.,0.,1.);
        float size=length(modelMatrix[0].xyz);
        vec2 side=normalize(vec2(axis.y,-axis.x)+vec2(.0001,0.));
        float t=mix(-2.8,12.,uv.y);
        float lateral=position.x*(3.1+max(0.,t)*.23);
        p.xyz+=(axis*t+vec3(side*lateral,0.))*size;
        vLocal=vec2(lateral,t);
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`
      uniform sampler2D uNoise;
      uniform float uAge;
      varying vec2 vLocal;
      void main(){
        float t=vLocal.y, x=vLocal.x, trail=max(0.,t)/12.;
        vec2 uv=vec2(x*.24,t*.047-uAge*1.23);
        vec3 n=texture2D(uNoise,uv).rgb;
        float warp=dot(n-.5,vec3(.53,.23,.14));
        vec3 grit=texture2D(uNoise,uv*vec2(2.6,1.7)+warp*.19).rgb;
        float f=dot(grit,vec3(.46,.23,.12))+.19*n.r;
        float r=length(vec2(x,min(t,0.)))+warp*(.35+trail*3.2);
        float skin=exp(-5.6*abs(r-1.04-trail*.8));
        float haze=exp(-1.6*max(0.,r-.82));
        float flow=smoothstep(.18,.86,f+.36-.52*trail);
        float flame=(1.-smoothstep(.12,1.,trail))*smoothstep(-2.8,-1.,t);
        float body=(.46*skin+.72*haze)*flow;
        vec3 hot=mix(vec3(1.,.12,.012),vec3(1.,.92,.56),smoothstep(.33,1.05,body+skin*.31));
        gl_FragColor=vec4(hot,flame*(body+skin*.36+haze*.13));
      }`,
  });
  m.forceSinglePass=true;
  const mesh=new THREE.Mesh(g,m);
  mesh.name='meteor:bow-shock';
  mesh.frustumCulled=false;mesh.renderOrder=8;mesh.visible=false;
  return mesh;
}

/** One instanced strip draw: three-dimensional parabolas with a short history.
 * The same geometry sheds sparks in the wake on the way down. */
function ejecta(count:number){
  const g=new THREE.InstancedBufferGeometry(),v:number[]=[],idx:number[]=[];
  const steps=MOBILE_RUNTIME?5:9;
  for(let i=0;i<=steps;i++){
    v.push(-1,i/steps,0,1,i/steps,0);
    const k=i*2;
    if(i)idx.push(k-2,k-1,k,k,k-1,k+1);
  }
  g.setAttribute('position',new THREE.Float32BufferAttribute(v,3));g.setIndex(idx);
  const seeds=new Float32Array(count*4);
  for(let i=0;i<seeds.length;i++)seeds[i]=hash2(i,12,831);
  g.setAttribute('seed',new THREE.InstancedBufferAttribute(seeds,4));
  g.instanceCount=count;
  const m=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,
    uniforms:{uAge:{value:0},uRadius:{value:1},uAxis:{value:new THREE.Vector3()},uWeight:{value:1}},
    vertexShader:`
      attribute vec4 seed;
      uniform float uAge,uRadius,uWeight;
      uniform vec3 uAxis;
      varying vec3 vLight;
      void main(){
        float a=seed.x*6.283185;
        float along=position.y;
        float heavy=step(.80,seed.w);
        float alpha=uWeight;
        float width=.074+.15*seed.z+heavy*.17;
        vec3 p,velocity;
        if(uAge<0.){
          float age=fract(-uAge*(.8+seed.w)+seed.z);
          float t=max(0.,age-along*(.04+.15*seed.y));
          vec3 tangent=normalize(cross(vec3(1.,0.,0.),uAxis));
          vec3 radial=tangent*cos(a)+cross(tangent,uAxis)*sin(a);
          float r=uRadius*.24;
          p=r*(radial*(.84+t*(.8+seed.w*2.6))+uAxis*t*(5.+seed.y*9.));
          velocity=uAxis;
          width*=.71;
          alpha*=smoothstep(.0,.07,age)*(1.-smoothstep(.25,1.,age));
        }else{
          float age=uAge-seed.y*.16;
          float t=max(0.,age-along*(.045+.20*seed.w*seed.w+.09*seed.z));
          float speed=(8.+seed.z*21.)*(1.-.47*seed.y);
          velocity=vec3(cos(a)*speed,5.+seed.y*19.+heavy*6.,sin(a)*speed)*(.55+.045*uRadius);
          p=velocity*t+vec3(0.,.35-9.8*t*t,0.);
          velocity.y-=19.6*t;
          alpha*=smoothstep(0.,.035,age)*(1.-smoothstep(.61+seed.y,1.18+1.9*seed.y,age));
          alpha*=smoothstep(-.4,1.3,p.y);
        }
        vec4 eye=modelViewMatrix*vec4(p,1.);
        vec2 dir=(mat3(viewMatrix)*velocity).xy;
        vec2 side=normalize(vec2(-dir.y,dir.x)+vec2(.001,0.));
        eye.xy+=side*position.x*width*(1.-.9*along);
        vLight=vec3(position.x,along,alpha);
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader:`
      varying vec3 vLight;
      void main(){
        float x=abs(vLight.x);
        float y=vLight.y;
        float tip=smoothstep(0.,.06,y);
        float head=1.-smoothstep(.04,.32,y);
        float core=exp(-x*6.);
        float feather=exp(-x*x*4.8);
        vec3 color=mix(vec3(1.,.15,.006),vec3(1.,.93,.7),head*(.24+.76*core));
        float alpha=vLight.z*tip*(1.-y)*(.56*feather+.94*core)*(.63+.66*head);
        gl_FragColor=vec4(color,alpha);
      }`,
  });
  m.forceSinglePass=true;
  const mesh=new THREE.Mesh(g,m);
  mesh.name='meteor:ejecta';mesh.frustumCulled=false;mesh.renderOrder=9;mesh.visible=false;
  return mesh;
}

function fragments(){
  const geo=new THREE.IcosahedronGeometry(1,0);
  const p=geo.attributes.position;
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
    const r=.94+.27*Math.sin(x*9+y*4-z*3);
    p.setXYZ(i,x*r,y*r,z*r);
  }
  geo.computeVertexNormals();
  const mat=new THREE.ShaderMaterial({
    uniforms:{uSource:{value:new THREE.Vector3()},uHeat:{value:0}},
    vertexShader:`
      uniform vec3 uSource;
      uniform float uHeat;
      varying vec3 vTint;
      void main(){
        vec4 p=instanceMatrix*vec4(position,1.);
        mat3 m=mat3(instanceMatrix);
        vec3 n=normalize(m*(normal/vec3(dot(m[0],m[0]),dot(m[1],m[1]),dot(m[2],m[2]))));
        vec3 l=normalize(uSource-p.xyz);
        float diffuse=dot(n,vec3(-.52,.78,.34))*.46+.58;
        float hot=pow(max(0.,dot(n,l)),1.4);
        vTint=instanceColor*diffuse+vec3(1.,.24,.036)*hot*uHeat;
        gl_Position=projectionMatrix*modelViewMatrix*p;
      }`,
    fragmentShader:`
      varying vec3 vTint;
      void main(){
        gl_FragColor=vec4(vTint,1.);
        #include <colorspace_fragment>
      }`,
  });
  const mesh=new THREE.InstancedMesh(geo,mat,MOBILE_RUNTIME?32:96);
  mesh.name='meteor:shrapnel';mesh.frustumCulled=false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.visible=false;
  return mesh;
}
export class MeteorShock{
  readonly sparks=ejecta(MOBILE_RUNTIME?84:216);
  readonly rocks=fragments();
  readonly sheath:ReturnType<typeof plasmaSheath>;
  private readonly d=new THREE.Object3D();
  private readonly color=new THREE.Color();
  constructor(group:THREE.Group,noise:THREE.Texture){
    this.sheath=plasmaSheath(noise);
    group.add(this.sparks,this.rocks,this.sheath);
  }
  hide(){this.sheath.visible=this.sparks.visible=this.rocks.visible=false;}
  fly(p:THREE.Vector3,axis:THREE.Vector3,r:number,left:number,close:boolean){
    const mesh=this.sheath;
    mesh.visible=true;
    mesh.position.copy(p);
    mesh.scale.setScalar(r);
    mesh.material.uniforms.uAge.value=-left;
    mesh.material.uniforms.uAxis.value.copy(axis);
    if(close){
      this.sparks.visible=true;
      this.sparks.position.copy(p);
      const u=this.sparks.material.uniforms;
      u.uAxis.value.copy(axis);u.uAge.value=-left;u.uRadius.value=r/.24;u.uWeight.value=.87;
    }
  }
  impact(s:MeteorStrike,t:number,weight:number){
    this.sparks.visible=t<3.2;
    this.sparks.position.set(s.x,s.y,s.z);
    const u=this.sparks.material.uniforms;
    u.uAge.value=t;u.uRadius.value=s.radius;u.uWeight.value=weight;
    const mesh=this.rocks,d=this.d;
    mesh.material.uniforms.uSource.value.set(s.x,s.y+Math.min(9,t*8),s.z);
    mesh.material.uniforms.uHeat.value=1.6*Math.exp(-t*1.16);
    mesh.count=0;
    for(let i=0;i<mesh.instanceMatrix.count;i++){
      const k=hash2(i,1,52),v=hash2(i,9,80),spin=hash2(i,37,66);
      const a=i*2.39996,age=t-.17*k;
      if(age<=0)continue;
      const y=age*(6+v*23)-9.8*age*age;
      if(y<0)continue;
      const r=s.radius*(.1+age*(.46+1.44*k));
      const size=(.07+.64*spin**3)*Math.min(1,y)*weight;
      d.position.set(s.x+Math.cos(a)*r,s.y+y,s.z+Math.sin(a)*r);
      d.rotation.set(a+age*13*k,age*(5+3*v),a*.41+age*5);
      d.scale.set(size,size*(.48+v),size*(.63+spin));d.updateMatrix();
      mesh.setMatrixAt(mesh.count,d.matrix);
      this.color.setHex(i%5===0&&age<1.3?0xff8d2a:k>.5?0x603b31:0x393234);
      mesh.setColorAt(mesh.count++,this.color);
    }
    mesh.visible=mesh.count>0;
    if(mesh.visible)mesh.instanceMatrix.needsUpdate=mesh.instanceColor!.needsUpdate=true;
  }
  dispose(){
    for(const o of [this.sparks,this.rocks,this.sheath]){
      o.geometry.dispose();o.material.dispose();o.removeFromParent();
    }
    this.rocks.dispose();
  }
}
