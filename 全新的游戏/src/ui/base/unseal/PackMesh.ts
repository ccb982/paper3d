import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { Shell, Webbing, surface, dirty } from './PackSurface';
import { SeamLight } from './SeamLight';
import type { OpeningLight } from '../GachaLight';
import { PackCloth, at, SIDES, COLS } from './PackCloth';
import { fabricAtlas, endAtlas, webbingAtlas } from './Textiles';

const vec=()=>new THREE.Vector3();
const xAxis=new THREE.Vector3(1,0,0);
// 横跨包口的内衬截面。两侧缝在布唇上，中间向包里凹，只有里面的窄条最亮。
const liningProfile=[
  [0,0,.025],[.035,.046,.085],[.14,.105,.32],[.27,.16,.81],
  [.42,.18,1.65],[.50,.19,3.7],[.59,.18,1.55],[.77,.135,.57],[.96,.04,.095],[1,0,.02],
];
function liningSurface(){
  const w=liningProfile.length, n=w*(COLS+1), indices:number[]=[];
  for(let i=0;i<COLS;i++)for(let j=0;j<w-1;j++){
    const k=i*w+j;
    indices.push(k,k+1,k+w,k+1,k+w+1,k+w);
  }
  const g=new THREE.BufferGeometry();
  g.setIndex(indices);
  for(const name of ['position','color'])g.setAttribute(name,
    new THREE.BufferAttribute(new Float32Array(n*3),3).setUsage(THREE.DynamicDrawUsage));
  return g;
}
export class PackMesh {
  readonly root=new THREE.Group();
  readonly cloth=new PackCloth();
  readonly body:THREE.Mesh;
  readonly slider=new THREE.Group();
  private readonly tab=new THREE.Group();
  readonly light=new THREE.PointLight(0xffbd68,0,3,1.5);
  private readonly zip:THREE.InstancedMesh;
  private readonly liners=liningSurface();
  private readonly inside=new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide});
  private readonly cap:THREE.BufferGeometry[]=[];
  private readonly shell=new Shell();
  private readonly lightSheet=new SeamLight();
  private readonly carry=[0,1,2,3].map(i=>new Webbing(i));
  private readonly buckles:THREE.Mesh[]=[];
  private readonly p=this.cloth.position;
  private readonly matrix=new THREE.Matrix4();
  private readonly quat=new THREE.Quaternion();
  private readonly dummy=vec();
  private readonly tmp=vec();
  private readonly scale=new THREE.Vector3(1,1,1);
  private lightKind:OpeningLight='white';
  private readonly base=new THREE.Color(0x111819);
  constructor(){
    const fabric=fabricAtlas();
    const textile=new THREE.MeshStandardMaterial({
      map:fabric,bumpMap:fabric,bumpScale:.005,roughness:.475,side:THREE.DoubleSide,
    });
    this.body=new THREE.Mesh(this.shell.geometry,textile);
    this.root.add(this.body,new THREE.Mesh(this.liners,this.inside),this.lightSheet.mesh);
    const caps=new THREE.MeshStandardMaterial({map:endAtlas(),roughness:.42,side:THREE.DoubleSide});
    const straps=new THREE.MeshStandardMaterial({map:webbingAtlas(),color:0xbfbfc0,roughness:.55,side:THREE.DoubleSide});
    const metal=new THREE.MeshStandardMaterial({color:0xa1a1a6,metalness:.64,roughness:.37});
    const pull=new THREE.MeshStandardMaterial({color:0x92949a,metalness:.57,roughness:.36});
    for(const strap of this.carry)this.root.add(new THREE.Mesh(strap.geometry,straps));
    function box(parent:THREE.Object3D,m:THREE.Material,w:number,h:number,d:number,x:number,y:number,z:number,r=.012) {
      const mesh=new THREE.Mesh(new RoundedBoxGeometry(w,h,d,2,r),m);
      mesh.position.set(x,y,z);parent.add(mesh);return mesh;
    }
    for(const i of [0,COLS]){
      const uvs=[.5,.5],idx:number[]=[];
      // 两层过渡圆角把柔软侧片缝到包身，两端随落地挤压鼓起。
      for(let ring=0;ring<3;ring++)for(let j=0;j<=SIDES;j++){
        const k=at(i,j);
        const radius=ring===0?1:ring===1?.934:.73;
        uvs.push(.5-this.p[k+2]*.61*radius,.5+this.p[k+1]*.77*radius);
        const a=ring*(SIDES+1)+j+1,b=j===SIDES?a-SIDES:a+1;
        if(ring===2)idx.push(0,a,b);
        else idx.push(a,b,a+SIDES+1,b,b+SIDES+1,a+SIDES+1);
      }
      const end=surface(1+3*(SIDES+1),idx,uvs);
      this.cap.push(end);
      this.root.add(new THREE.Mesh(end,caps));
      const clip=new THREE.Mesh(new THREE.TorusGeometry(.057,.009,8,24),metal);
      clip.rotation.x=-.89;
      this.buckles.push(clip);
      this.root.add(clip);
    }
    this.zip=new THREE.InstancedMesh(new RoundedBoxGeometry(.023,.021,.038,1,.006),metal,188);
    this.zip.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.zip.frustumCulled=false;
    this.root.add(this.zip,this.slider,this.light);
    box(this.slider,pull,.136,.036,.111,0,.023,0);
    box(this.slider,metal,.055,.036,.048,-.019,.052,0,.008);
    const tab=this.tab;this.slider.add(tab);
    tab.position.set(-.024,.066,0);
    for(const z of [-.029,.029])box(tab,pull,.194,.019,.019,.083,0,z,.006);
    box(tab,pull,.099,.02,.066,.087,0,0,.005);
    box(tab,metal,.028,.021,.072,.184,0,0,.004);
    this.update(0,0,0);
  }

  setLight(light:OpeningLight){
    this.lightKind=light;
  }
  private updateLining(time:number){
    const {position,color}=this.liners.attributes,p=this.p;
    for(let i=0;i<=COLS;i++){
      const a=at(i,0),b=at(i,SIDES);
      const gap=Math.max(0,p[b+2]-p[a+2]-.024);
      const depth=Math.min(1,gap*1.7);
      const glow=this.lightSheet.colors[i];
      const power=Math.min(1,gap*4)*(1.18+.1*Math.sin(time*4+i*.61)+.07*Math.cos(time*6-i*.35));
      for(let j=0;j<liningProfile.length;j++){
        const [u,y,light]=liningProfile[j], k=i*liningProfile.length+j;
        position.setXYZ(k,p[a]*(1-u)+p[b]*u,p[a+1]*(1-u)+p[b+1]*u-y*depth-.008,
          p[a+2]*(1-u)+p[b+2]*u);
        const gain=light*power;
        const core=Math.max(0,gain-1.72)*.42;
        color.setXYZ(k,this.base.r+gain*glow.r+core,this.base.g+gain*glow.g+core,
          this.base.b+gain*glow.b+core);
      }
    }
    color.needsUpdate=true;
    dirty(this.liners,false);
  }
  update(time:number,sway:number,pulse:number){
    this.shell.update(this.p);
    this.lightSheet.update(this.p,this.lightKind,this.cloth.progress,time,pulse);
    for(const strap of this.carry)strap.update(this.p,sway);
    for(let s=0;s<2;s++){
      const edge=s?COLS:0, attr=this.cap[s].attributes.position;
      const c=this.tmp.set(0,0,0);
      for(let j=0;j<=SIDES;j++){
        const k=at(edge,j);
        attr.setXYZ(j+1,this.p[k],this.p[k+1],this.p[k+2]);
        c.add(this.dummy.fromArray(this.p,k));
      }
      c.multiplyScalar(1/(SIDES+1));
      const sign=s?1:-1;
      attr.setXYZ(0,c.x+sign*.165,c.y,c.z);
      for(let j=0;j<=SIDES;j++){
        const k=at(edge,j);
        const dx=this.p[k]-c.x,dy=this.p[k+1]-c.y,dz=this.p[k+2]-c.z;
        attr.setXYZ(SIDES+2+j,c.x+dx*.86+sign*.083,c.y+dy*.934,c.z+dz*.934);
        attr.setXYZ(2*SIDES+3+j,c.x+dx*.54+sign*.138,c.y+dy*.73,c.z+dz*.73);
      }
      dirty(this.cap[s]);
      const eye=this.buckles[s].position.fromArray(this.p,at(edge,26));
      eye.y+=.043;eye.z+=.035;
    }
    // 两排独立齿沿求解后的包唇切线排布。没有沿开合进度缩放齿距。
    let n=0;
    for(const j of [0,SIDES])for(let t=0;t<94;t++){
      const f=COLS*(t+(j?.75:.25))/94,i=Math.min(COLS-1,Math.floor(f));
      const v=this.dummy.fromArray(this.p,at(i,j));
      const tangent=this.tmp.fromArray(this.p,at(i+1,j)).sub(v);
      v.addScaledVector(tangent,f-i);v.y+=.011;v.z+=j===0?-.008:.008;
      this.quat.setFromUnitVectors(xAxis,tangent.normalize());
      this.zip.setMatrixAt(n++,this.matrix.compose(v,this.quat,this.scale));
    }
    this.zip.instanceMatrix.needsUpdate=true;
    this.updateLining(time);
    const open=this.cloth.progress;
    const gain=Math.min(1,this.cloth.gap*5.2);
    this.cloth.sliderPoint(open,this.slider.position);
    const end=this.tmp;
    this.cloth.sliderPoint(Math.max(0,open-.01),end);
    this.cloth.sliderPoint(Math.min(1,open+.01),this.dummy);
    this.slider.quaternion.setFromUnitVectors(xAxis,end.sub(this.dummy).normalize());
    this.tab.rotation.z=.08+.91*Math.sin(Math.PI*open)+.24*sway;
    this.tab.rotation.y=.11*sway;
    this.cloth.seamPoint(.95-.45*open,this.light.position);
    this.light.color.copy(this.lightSheet.colors[Math.round((.95-.45*open)*COLS)]);
    this.light.position.y+=.22;
    this.light.intensity=gain*(.46+.09*Math.sin(time*11)+pulse*1.2);
  }
}
