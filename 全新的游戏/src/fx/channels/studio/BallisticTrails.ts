import * as THREE from 'three';
import type { FxFrame } from '../../runtime/FxFrame';
import type { FxPoint, FxStudioSpec } from '../../core/types';

const STREAKS=10;
const vertexShader=`
  attribute vec4 aHead;
  attribute vec4 aVelocity;
  attribute vec3 aLook;
  attribute vec3 aTint;
  varying vec3 tint;
  varying vec2 along;
  varying float power;
  void main(){
    // 第一段留作发光头部。其余顶点按同一重力从当前点回溯，尾端不越过出生点。
    float u=(uv.x*16.-1.)/15.;
    float lag=max(0.,u)*min(aHead.w,aLook.z);
    vec3 pos=aHead.xyz-aVelocity.xyz*lag;
    pos.y-=.5*aVelocity.w*lag*lag;
    vec3 velocity=aVelocity.xyz+vec3(0.,aVelocity.w*lag,0.);
    vec4 eye=viewMatrix*vec4(pos,1.);
    vec2 speed=(mat3(viewMatrix)*velocity).xy;
    vec2 tangent=length(speed)>.001?normalize(speed):vec2(1.,0.);
    vec2 normal=vec2(-tangent.y,tangent.x);
    float side=uv.y*2.-1.;
    float radius=aLook.x*(1.-.78*max(0.,u));
    eye.xy+=radius*(side*normal-min(0.,u*15.)*tangent);
    gl_Position=projectionMatrix*eye;
    along=vec2(u,side);
    power=aLook.y;
    tint=aTint;
  }`;
const fragmentShader=`
  varying vec3 tint;
  varying vec2 along;
  varying float power;
  void main(){
    float x=along.x,y=along.y;
    float head=exp2(-5.*(y*y+225.*x*x));
    float trail=(1.-smoothstep(.04,1.,x))*smoothstep(-.067,0.,x);
    float core=exp2(-58.*y*y)*trail;
    float halo=exp2(-6.*y*y)*trail;
    float heat=clamp(head+core*(.88-.64*x),0.,1.);
    vec3 color=mix(tint,mix(tint,vec3(1.),.74),heat);
    if(tint.r<0.)color=mix(vec3(1.,.095,.006),vec3(1.,.72,.24),heat);
    gl_FragColor=vec4(color,power*min(1.,head+.86*core+.34*halo));
    #include <colorspace_fragment>
  }`;

/** 编辑器粒子之外的世界坐标拖尾。所有空爆和火种共用一块固定容量的条带缓冲。 */
export class BallisticTrails {
  private readonly geometry=new THREE.InstancedBufferGeometry();
  private readonly material=new THREE.ShaderMaterial({
    vertexShader,fragmentShader,transparent:true,depthWrite:false,depthTest:true,toneMapped:false,
    side:THREE.DoubleSide,blending:THREE.AdditiveBlending,
  });
  private readonly mesh=new THREE.Mesh(this.geometry,this.material);
  private readonly head:THREE.InstancedBufferAttribute;
  private readonly velocity:THREE.InstancedBufferAttribute;
  private readonly look:THREE.InstancedBufferAttribute;
  private readonly tint:THREE.InstancedBufferAttribute;

  constructor(scene:THREE.Scene,blastSlots:number,groupSlots:number){
    const strip=new THREE.PlaneGeometry(1,1,16,1);
    this.geometry.setAttribute('position',strip.attributes.position);
    this.geometry.setAttribute('uv',strip.attributes.uv);
    this.geometry.setIndex(strip.index);
    strip.dispose();
    const capacity=blastSlots*STREAKS+groupSlots;
    const attribute=(name:string,size:number)=>{
      const a=new THREE.InstancedBufferAttribute(new Float32Array(size*capacity),size);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(name,a);
      return a;
    };
    this.head=attribute('aHead',4);
    this.velocity=attribute('aVelocity',4);
    this.look=attribute('aLook',3);
    this.tint=attribute('aTint',3);
    this.material.forceSinglePass=true;
    this.mesh.frustumCulled=false;
    this.mesh.name='BallisticTrails';
    this.mesh.renderOrder=24;
    this.clear();
    scene.add(this.mesh);
  }
  get warmMesh(){return this.mesh;}
  clear(){
    this.mesh.visible=false;
    this.geometry.instanceCount=0;
  }
  private claim(frame:FxFrame,near:boolean,n:number,pixels:number){
    const start=this.geometry.instanceCount;
    if(start+n>this.head.count)return -1;
    // 细长条带实际只占包围框的小部分。
    const area=frame.area(pixels)*.045*n;
    if(!frame.claim({calls:start?0:1,instances:n,coverage:area,reads:0,volume:0},near))return -1;
    this.geometry.instanceCount+=n;
    return start;
  }
  /** One strip per live projectile. The caller clips its length at spawns and ricochets. */
  tracer(frame:FxFrame,p:FxPoint,dx:number,dy:number,dz:number,radius:number,color:THREE.Color){
    const len=Math.hypot(dx,dy,dz);
    if(len<.02||!frame.visible(p.x,p.y,p.z,len+radius))return;
    const pixels=frame.pixels(p.x,p.y,p.z,len*.5+radius);
    if(pixels<2)return;
    const i=this.claim(frame,frame.near(p.x,p.y,p.z),1,pixels);
    if(i<0)return;
    this.head.setXYZW(i,p.x,p.y,p.z,1);
    this.velocity.setXYZW(i,dx,dy,dz,0);
    this.look.setXYZ(i,radius,.83,1);
    this.tint.setXYZ(i,color.r,color.g,color.b);
  }
  cinder(frame:FxFrame,near:boolean,p:FxPoint,t:NonNullable<FxStudioSpec['trajectory']>,scale:number){
    if(t.age<=0)return;
    const span=.41;
    const length=Math.hypot(t.vx,t.vy,t.vz)*Math.min(span,t.age);
    const i=this.claim(frame,near,1,frame.pixels(p.x,p.y,p.z,length*.5+.12));
    if(i<0)return;
    this.head.setXYZW(i,p.x,p.y,p.z,t.age);
    this.velocity.setXYZW(i,t.vx,t.vy,t.vz,t.gravity);
    this.look.setXYZ(i,.16*scale,1,span);
    this.tint.setXYZ(i,-1,0,0);
  }
  /** 短命的细火星两种爆炸都有。它们在空中熄灭，只有游戏的火种能引燃地面。 */
  scatter(frame:FxFrame,near:boolean,p:FxPoint,time:number,scale:number,seed:number){
    if(time<=0||time>=.83)return;
    const first=this.claim(frame,near,STREAKS,frame.pixels(p.x,p.y,p.z,.38*scale));
    if(first<0)return;
    for(let i=0;i<STREAKS;i++){
      const angle=seed*6.283185+i*2.399963;
      const speed=scale*(1.15+.77*((i*.618+seed)%1));
      const vx=Math.cos(angle)*speed,vz=Math.sin(angle)*speed;
      const energy=(i*.37+seed)%1;
      const up=scale*(1+.83*energy),gravity=scale*5.2;
      const vy=up-gravity*time;
      const life=.61+.22*energy;
      const fade=1-THREE.MathUtils.smoothstep(time,life*.62,life);
      this.head.setXYZW(first+i,p.x+vx*time,p.y+.5*(up+vy)*time,p.z+vz*time,time);
      this.velocity.setXYZW(first+i,vx,vy,vz,gravity);
      this.look.setXYZ(first+i,scale*.021,fade,.32);
      this.tint.setXYZ(first+i,-1,0,0);
    }
  }
  flush(){
    if(!this.geometry.instanceCount)return;
    this.head.needsUpdate=this.velocity.needsUpdate=this.look.needsUpdate=this.tint.needsUpdate=true;
    this.mesh.visible=true;
  }
  dispose(){
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
