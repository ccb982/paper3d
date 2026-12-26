import * as THREE from 'three';
import type { OpeningLight } from '../GachaLight';
import { sampleLight } from './SeamLight';

function map(n:number,draw:(c:CanvasRenderingContext2D)=>void) {
  const canvas=document.createElement('canvas');canvas.width=canvas.height=n;
  draw(canvas.getContext('2d')!);
  const t=new THREE.CanvasTexture(canvas);
  t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;
  return t;
}

// 地面、印漆和定位十字使用同一块平面，推进时与包体保持视差。
function deck(){
  return map(2048,c=>{
    const g=c.createRadialGradient(501,1336,20,569,1262,658);
    g.addColorStop(0,'#fafbff');g.addColorStop(.28,'#a0a2a8');g.addColorStop(.64,'#474a4e');
    g.addColorStop(1,'#1e2021');c.fillStyle=g;c.fillRect(0,0,2048,2048);
    c.save();c.translate(1024,1024);c.rotate(.19);c.globalAlpha=.55;
    for(let x=-8;x<=8;x++)for(let y=-8;y<=8;y++){
      c.save();c.translate(x*128,y*128);c.rotate(.78);
      c.fillStyle='#dfe3e434';c.fillRect(-17,-2,34,4);c.fillRect(-2,-17,4,34);
      c.fillStyle='#0606076b';c.fillRect(-17,-1,34,2);c.fillRect(-1,-17,2,34);
      c.restore();
    }
    c.restore();
    c.translate(1024,954);c.scale(.78,.78);
    c.fillStyle='#101113cb';c.fill(new Path2D('M0 -312L268 99L0 279L-268 99Z'));
    c.fillStyle='#f6f8fa';c.strokeStyle='#f6f8fa';c.lineWidth=4;
    c.stroke(new Path2D('M-247 64L0 -313L247 64M-277 92H-201M201 92H277M-267 138H-154M154 138H267'));
    c.fill(new Path2D('M-71 -140L-60 -224H-33L-32 -198H-15V-224H15V-198H32L33 -224H60L71 -140L46 -126L84 11L142 42H-142L-84 11L-46 -126Z'));
    c.fill(new Path2D('M-154 139L0 282L154 139L134 131L0 246L-134 131ZM-99 128L0 214L99 128L70 131L0 186L-70 131Z'));
    c.fillStyle='#17181b';c.fill(new Path2D('M-86 40L-49 13L-19 -93L-29 25L-12 40ZM-55 -140L-27 -158H33L54 -140Z'));
    c.fillStyle='#fff';c.font='51px "Times New Roman", serif';c.textAlign='center';c.fillText('RHODES ISLAND',0,97,384);
    let seed=601;
    const rand=()=>(seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296;
    for(let i=0;i<5600;i++){
      const x=(rand()+rand()+rand()-1.5)*345,y=(rand()+rand()+rand()-1.5)*346;
      c.fillStyle=i%2?'#14151a3d':'#d3d5d925';
      c.fillRect(x,y,rand()*3,rand()*2);
    }
  });
}
function impactRing(){
  return map(512,c=>{
    const g=c.createRadialGradient(256,256,0,256,256,256);
    for(const [r,alpha] of [[0,0],[.58,.015],[.81,.19],[.854,.58],[.861,1],[.873,.62],[.89,.2],[1,0]]){
      g.addColorStop(r,'rgba(255,255,255,'+alpha+')');
    }
    c.fillStyle=g;c.fillRect(0,0,512,512);
  });
}

export class UnsealRoom {
  readonly scene=new THREE.Scene();
  readonly camera=new THREE.PerspectiveCamera(22,1,.08,80);
  readonly shadow=new THREE.Mesh(new THREE.PlaneGeometry(5.9,3.7),new THREE.MeshBasicMaterial({
    transparent:true,depthWrite:false,map:map(512,c=>{
      c.fillStyle='#010103';c.shadowColor='black';c.shadowBlur=16;
      c.beginPath();c.roundRect(103,108,361,254,89);c.fill();
      c.beginPath();c.roundRect(84,137,341,230,69);c.fill();
      c.lineWidth=17;c.strokeStyle='black';
      c.stroke(new Path2D('M132 312Q229 486 400 321M182 150Q236 31 352 154'));
    }),
  }));
  private readonly wave=new THREE.Mesh(new THREE.RingGeometry(.56,1,96),new THREE.MeshBasicMaterial({
    map:impactRing(),vertexColors:true,transparent:true,depthWrite:false,depthTest:false,blending:THREE.AdditiveBlending,
  }));
  private readonly specks=new THREE.Points(new THREE.BufferGeometry(),new THREE.PointsMaterial({
    size:.016,color:0xf6f7ff,transparent:true,opacity:.63,depthWrite:false,blending:THREE.AdditiveBlending,
  }));
  private readonly white=new THREE.Color(0xffffff);
  constructor(){
    const s=this.scene;
    s.background=new THREE.Color(0x1e2021);
    const floor=new THREE.Mesh(new THREE.PlaneGeometry(18,18),new THREE.MeshBasicMaterial({map:deck()}));
    floor.position.y=-.712;floor.rotation.x=-Math.PI/2;s.add(floor);
    this.shadow.position.y=-.706;this.shadow.rotation.x=-Math.PI/2;s.add(this.shadow);
    this.wave.rotation.x=-Math.PI*.5;
    const ring=this.wave.geometry;
    ring.setAttribute('color',new THREE.BufferAttribute(new Float32Array(ring.attributes.position.count*3),3));
    this.wave.renderOrder=10;this.wave.visible=false;s.add(this.wave);
    const dots=new Float32Array(96*3);
    this.specks.geometry.setAttribute('position',new THREE.BufferAttribute(dots,3).setUsage(THREE.DynamicDrawUsage));
    this.specks.frustumCulled=false;
    this.specks.renderOrder=5;s.add(this.specks);
    s.add(new THREE.HemisphereLight(0xefefff,0x83838e,1.05));
    for(const [brightness,x,y,z] of [[2.25,-3,4,3.8],[1.98,2,3,-3.6],[1.1,-4,.35,-1],[.77,4,.9,2]]){
      const lamp=new THREE.DirectionalLight(0xf3f4fc,brightness);lamp.position.set(x,y,z);s.add(lamp);
    }
  }
  updateCamera(aspect:number,time:number,reveal:number){
    const focus=THREE.MathUtils.smoothstep(time,.78,1.73);
    const kick=Math.sin(9*reveal)*Math.exp(-4*reveal);
    const cam=this.camera, d=Math.min(48,Math.max(7.63,11.7/aspect))*(1.69-.69*focus+.082*kick);
    cam.aspect=aspect;
    const angle=.805+.101*focus;
    cam.position.set(0,d*Math.sin(angle),d*Math.cos(angle));
    cam.lookAt(0,-.19-.07*focus,0);cam.updateProjectionMatrix();cam.updateMatrixWorld();
  }
  setLight(light:OpeningLight){
    const {position,color}=this.wave.geometry.attributes;
    const c=new THREE.Color();
    for(let i=0;i<position.count;i++){
      const phase=Math.atan2(position.getY(i),position.getX(i))/(2*Math.PI);
      sampleLight(c,light,phase).lerp(this.white,light==='rainbow'?.08:.28);
      color.setXYZ(i,c.r,c.g,c.b);
    }
    color.needsUpdate=true;
  }
  reveal(t:number,time:number,origin:THREE.Vector3){
    const wave=this.wave;
    wave.visible=t>0 && t<.57;
    if(wave.visible){
      const u=t/.57;
      wave.position.copy(origin);
      wave.position.y+=.075;
      wave.scale.setScalar(.41+5.3*(1-(1-u)**2));
      wave.material.opacity=(1-u*u)*Math.min(1,t*32);
    }
    const dot=this.specks.geometry.attributes.position;
    for(let i=0;i<dot.count;i++){
      const k=i*2.4, speed=.12+(i%7)*.022;
      const height=(i*5.3+time*speed)%3;
      const radius=1.09+(i*6.3%3.4);
      dot.setXYZ(i,Math.cos(k+time*.03)*radius,height-.64,Math.sin(k+time*.03)*radius*.76);
    }
    dot.needsUpdate=true;
  }
}
