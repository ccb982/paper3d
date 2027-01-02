import * as T from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {simNow} from '../SimClock';
import {LAVA,type LavaCell,type LavaField} from './LavaField';

// One dynamic batch for every active pool. The terrain is sampled only when
// a tongue first reaches it, or a shot changes one of the local bed samples.
const steps=MOBILE_RUNTIME?2:4,side=steps+1,verts=side*side,stride=8;
const vertexShader=`
#include <fog_pars_vertex>
attribute vec3 melt;
attribute vec2 flow;
varying vec3 vMelt;
varying vec4 vField;
void main(){
  vField=vec4(position.xz,flow);
  vMelt=melt;
  vec4 mvPosition=modelViewMatrix*vec4(position,1.);
  gl_Position=projectionMatrix*mvPosition;
  #include <fog_vertex>
}`;
const fragmentShader=`
#include <fog_pars_fragment>
uniform float clock;
varying vec3 vMelt;
varying vec4 vField;
float hash(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.11369,.13787));
  q+=dot(q,q.yzx+19.19);
  return fract((q.x+q.y)*q.z);
}
float noise2(vec2 p){
  vec2 i=floor(p),u=fract(p);
  u=u*u*(3.-2.*u);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),
             mix(hash(i+vec2(0,1)),hash(i+1.),u.x),u.y);
}
// Distance between competing irregular plates. Slow deformation breaks up
// straight edges. Fine dark flakes trail the fast, incandescent core.
float plates(vec2 p){
  vec2 i=floor(p),f=fract(p);
  vec2 near=vec2(9.);
  for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++){
    vec2 g=vec2(float(x),float(y));
    vec2 d=g+.12+.76*vec2(hash(i+g),hash(i+g+12.81))-f;
    float q=dot(d,d);
    near=vec2(min(q,near.x),min(near.y,max(q,near.x)));
  }
  return sqrt(near.y)-sqrt(near.x);
}
void main(){
  vec2 p=vField.xy;
  float t=clock;
  float grain=noise2(p*13.24);
  float cover=vMelt.x+.135*(noise2(p*3.84)-.5)+.07*(grain-.5);
  if(cover<${LAVA.edge})discard;
  float heat=vMelt.y,volume=vMelt.z;
  mat2 r=mat2(.84,-.54,.54,.84);
  // Two overlapping advection intervals avoid unbounded UV stretching.
  float a=fract(t*.28),b=fract(t*.28+.5);
  vec2 drift=.86*vField.zw;
  vec2 uv=r*p;
  float field=mix(noise2((uv-drift*(a-.5))*2.2),noise2((uv-drift*(b-.5))*2.2),abs(2.*a-1.));
  float fold=noise2(p*1.04+vec2(.09,-.071)*t+.63*field);
  vec2 warp=vec2(field,fold)+.094*grain;
  float scale=1.48-.43*smoothstep(.04,.31,volume);
  float edge=plates(uv*1.36+warp*.74+.28*drift*sin(t*.93));
  float channel=1.-smoothstep(.007,.165,edge*scale);
  float crust=noise2(uv*6.86+2.7*warp);
  float surge=.035*sin(t*3.9+fold*7.+field*5.);
  float shell=.6*field+.31*fold+.19*crust+.066*grain+surge;
  float core=smoothstep(.46,.79,shell+channel*.19+.16*heat+.13*volume-.123);
  float front=smoothstep(.46,.78,cover);
  float glow=clamp(.05+.84*core+.33*channel+.14*grain,0.,1.)*(.65+.35*front);
  vec3 rock=mix(vec3(.017,.011,.016),vec3(.119,.078,.079),crust*grain+.21*field);
  vec3 warm=mix(vec3(.155,.012,.008),vec3(1.13,.061,.003),smoothstep(.04,.53,glow));
  warm=mix(warm,vec3(1.91,.427,.012),smoothstep(.51,.91,glow));
  warm+=vec3(.42,.51,.118)*smoothstep(.86,1.,glow)*(.52+.48*heat);
  float molten=smoothstep(${LAVA.hot}-.04,.57,heat+.075*(grain-.5)+.041*channel);
  vec3 col=mix(rock,warm,molten*mix(.52,1.,smoothstep(.12,.6,glow)));
  col+=vec3(.46,.033,.004)*channel*smoothstep(.15,.43,heat);
  gl_FragColor=vec4(col,1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;
type Floor={bed:number;levels:number;heights:Float32Array};
export class LavaSurface{
  readonly mesh:T.Mesh<T.BufferGeometry,T.ShaderMaterial>;
  private buffer=new T.InterleavedBuffer(new Float32Array(LAVA.cap*verts*stride),stride).setUsage(T.DynamicDrawUsage);
  private revision=-1;
  private terrain=new WeakMap<LavaCell,Floor>();
  constructor(private field:LavaField,private scene:T.Scene){
    const g=new T.BufferGeometry(),indices=new Uint16Array(LAVA.cap*steps*steps*6);
    let at=0;
    for(let i=0;i<LAVA.cap;i++)for(let v=0;v<steps;v++)for(let u=0;u<steps;u++){
      const n=i*verts+v*side+u;
      indices[at++]=n;indices[at++]=n+side;indices[at++]=n+side+1;
      indices[at++]=n;indices[at++]=n+side+1;indices[at++]=n+1;
    }
    g.setIndex(new T.BufferAttribute(indices,1));
    g.setAttribute('position',new T.InterleavedBufferAttribute(this.buffer,3,0));
    g.setAttribute('melt',new T.InterleavedBufferAttribute(this.buffer,3,3));
    g.setAttribute('flow',new T.InterleavedBufferAttribute(this.buffer,2,6));
    const mat=new T.ShaderMaterial({fog:true,uniforms:{...T.UniformsUtils.clone(T.UniformsLib.fog),clock:{value:0}},
      vertexShader,fragmentShader,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
    this.mesh=new T.Mesh(g,mat);this.mesh.name='汐斯塔 · 流动熔岩';
    g.boundingSphere=new T.Sphere();
  }
  private floor(a:LavaCell){
    const map=this.field.map;
    let levels=0;
    for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)levels+=map.levelAtWorld(a.x+i,a.z+j);
    let entry=this.terrain.get(a);
    if(entry&&entry.bed===a.bed&&entry.levels===levels)return entry.heights;
    const heights=entry?.heights??new Float32Array(verts);
    for(let j=0;j<=steps;j++)for(let i=0;i<=steps;i++){
      const y=map.surfaceHeightAt(a.x+.001+.998*i/steps,a.z+.001+.998*j/steps);
      heights[j*side+i]=Math.abs(y-a.bed)<1.26?y:a.bed;
    }
    this.terrain.set(a,{levels,bed:a.bed,heights});
    return heights;
  }
  private write(a:LavaCell,n:number){
    const f=this.field,heights=this.floor(a),data=this.buffer.array;
    let i=n*verts*stride;
    for(let j=0;j<=steps;j++)for(let k=0;k<=steps;k++){
      const u=k/steps,v=j/steps,du=Math.abs(u-.5),dv=Math.abs(v-.5);
      const bx=a.x+Math.sign(u-.5),bz=a.z+Math.sign(v-.5);
      const b=f.cell(bx,a.z),c=f.cell(a.x,bz),d=f.cell(bx,bz);
      const w=(1-du)*(1-dv),s=du*(1-dv),t=(1-du)*dv,q=du*dv;
      const fill=w*a.fill+s*(b?.fill??0)+t*(c?.fill??0)+q*(d?.fill??0);
      const heat=(w*a.heat*a.fill+s*(b?.heat??0)*(b?.fill??0)+t*(c?.heat??0)*(c?.fill??0)+
        q*(d?.heat??0)*(d?.fill??0))/Math.max(.0001,fill);
      const h=w*a.volume+s*(b?.volume??0)+t*(c?.volume??0)+q*(d?.volume??0);
      data[i++]=a.x+u;data[i++]=heights[j*side+k]+.017+h;data[i++]=a.z+v;
      data[i++]=fill;data[i++]=heat;data[i++]=h;
      data[i++]=w*a.vx+s*(b?.vx??0)+t*(c?.vx??0)+q*(d?.vx??0);
      data[i++]=w*a.vz+s*(b?.vz??0)+t*(c?.vz??0)+q*(d?.vz??0);
    }
  }
  update(){
    const {mesh,field}=this;
    mesh.material.uniforms.clock.value=simNow();
    if(field.revision===this.revision)return;
    this.revision=field.revision;
    let n=0;
    const bounds=mesh.geometry.boundingSphere!;
    bounds.makeEmpty();
    const p=new T.Vector3();
    for(const a of field.cells.values()){
      if(a.fill<LAVA.edge)continue;
      this.write(a,n++);
      bounds.expandByPoint(p.set(a.x+.5,a.bed,a.z+.5));
    }
    if(!n){this.hide();return;}
    bounds.radius+=2.6;
    this.buffer.clearUpdateRanges();this.buffer.addUpdateRange(0,n*verts*stride);
    this.buffer.needsUpdate=true;
    mesh.geometry.setDrawRange(0,n*steps*steps*6);
    if(!mesh.parent)this.scene.add(mesh);
  }
  hide(){this.mesh.removeFromParent();}
  dispose(){this.hide();this.mesh.geometry.dispose();this.mesh.material.dispose();}
}
