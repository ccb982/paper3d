import * as THREE from 'three';
import type { OpeningLight } from '../GachaLight';
import { sampleLight } from './SeamLight';

// 包口闪光向外推开一圈薄雾。噪声沿方向采样，扩张时同一团雾始终跟着波前。
const fragmentShader=`
  uniform float age;
  varying vec2 point;
  varying vec3 tint;

  float hash(vec2 p){
    vec3 v=fract(p.xyx*vec3(.1031,.1030,.0973));
    v+=dot(v,v.yzx+33.33);
    return fract((v.x+v.y)*v.z);
  }
  float noise2D(vec2 p){
    vec2 i=floor(p),f=fract(p);
    f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
               mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.)),f.x),f.y);
  }
  void main(){
    float r=length(point);
    vec2 dir=point/r;
    float cloud=noise2D(dir*5.5);
    float detail=noise2D(dir*15.+.38*age);
    float d=1.-r+.018*(cloud-.5)+.008*(detail-.5);
    // 外沿窄而柔，雾光向内散开。各段宽度和透光度不同，共用同一道波前。
    float mist=noise2D(dir*34.+vec2(d*6.,d*4.-age));
    float density=.60*cloud+.30*detail+.1*mist;
    float strength=smoothstep(.16,.83,density);
    float width=mix(.035,.080+.041*cloud,smoothstep(-.03,.035,d));
    float edge=d/(.024+fwidth(r));
    float tail=(d-.028)/width;
    float rim=exp2(-edge*edge);
    float wake=exp2(-tail*tail);
    float light=(.32*rim+(.22+.77*strength)*wake)*smoothstep(.08,.32,density);
    float fade=smoothstep(0.,.1,age)*(1.-smoothstep(.22,.46,age)*.53)
               *(1.-smoothstep(.50,1.,age));
    // 让右下方的包身仍然透得出来。
    float shade=1.-.48*smoothstep(.22,.42,age)*smoothstep(-.6,.82,dir.x-dir.y*.75);
    // 波峰与雾尾都用星级色，亮度只由强度控制。白芯留给拉链开口。
    gl_FragColor=vec4(tint,min(1.,light*fade*shade));
    #include <colorspace_fragment>
  }`;

export class UnsealWave {
  readonly mesh=new THREE.Mesh(new THREE.RingGeometry(.64,1.10,96),new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,depthTest:false,blending:THREE.AdditiveBlending,vertexColors:true,
    uniforms:{age:{value:0}},
    vertexShader:`
      varying vec2 point;
      varying vec3 tint;
      void main(){
        point=position.xy;
        tint=color;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader,
  }));

  constructor(){
    const {geometry}=this.mesh;
    geometry.setAttribute('color',new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count*3),3));
    // 略向镜头倾斜，让波沿包口摊开，前半弧从提带上掠过。
    this.mesh.rotation.x=-Math.PI*.5-.30;
    this.mesh.renderOrder=10;
    this.mesh.visible=false;
  }
  setLight(light:OpeningLight){
    const {position,color}=this.mesh.geometry.attributes;
    const c=new THREE.Color();
    for(let i=0;i<position.count;i++){
      const phase=Math.atan2(position.getY(i),position.getX(i))/(2*Math.PI);
      sampleLight(c,light,phase);
      color.setXYZ(i,c.r,c.g,c.b);
    }
    color.needsUpdate=true;
  }
  update(t:number,origin:THREE.Vector3){
    const wave=this.mesh,u=t/.40;
    wave.visible=u>0 && u<1;
    if(!wave.visible)return;
    wave.position.copy(origin);
    wave.position.y+=.14;
    // 开口约 0.1 秒时扫过包身，随后迅速冲到画面两侧，在边缘减速消散。
    const spread=1-(1-Math.min(1,t/.135))**2;
    const push=THREE.MathUtils.smoothstep(t,.095,.185);
    const drift=THREE.MathUtils.smoothstep(u,.4,1);
    wave.scale.setScalar(.37+1.30*spread+1.73*push+.47*drift);
    wave.material.uniforms.age.value=u;
  }
}
