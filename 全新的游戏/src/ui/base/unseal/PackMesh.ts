import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { PackCloth, at, SIDES, COLS, VERTS } from './PackCloth';
import { fabricAtlas, endAtlas, webbingAtlas } from './Textiles';

const vec=()=>new THREE.Vector3();
const xAxis=new THREE.Vector3(1,0,0);
function surface(vertices:number,indices:number[],uv:number[],points=new Float32Array(vertices*3)){
  const geo=new THREE.BufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position',new THREE.BufferAttribute(points,3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  return geo;
}
function strip(n:number){
  const uv:number[]=[], indices:number[]=[];
  for(let i=0;i<=n;i++){
    uv.push(0,i/n,1,i/n);
    const a=i*2;
    if(i<n)indices.push(a,a+1,a+2,a+1,a+3,a+2);
  }
  return surface((n+1)*2,indices,uv);
}
function dirty(g:THREE.BufferGeometry,normal=true){
  g.attributes.position.needsUpdate=true;
  if(normal)g.computeVertexNormals();
  g.computeBoundingSphere();
}

export class PackMesh {
  readonly root=new THREE.Group();
  readonly cloth=new PackCloth();
  readonly body:THREE.Mesh;
  readonly slider=new THREE.Group();
  readonly light=new THREE.PointLight(0xffbd68,0,3,1.5);
  private readonly zip:THREE.InstancedMesh;
  private readonly liners=strip(COLS);
  private readonly inside=new THREE.MeshBasicMaterial({color:0x172126,side:THREE.DoubleSide});
  private readonly cap:THREE.BufferGeometry[]=[];
  private readonly carry:THREE.BufferGeometry[]=[];
  private readonly buckles:THREE.Group[]=[];
  private readonly p=this.cloth.position;
  private readonly matrix=new THREE.Matrix4();
  private readonly quat=new THREE.Quaternion();
  private readonly dummy=vec();
  private readonly tmp=vec();
  private readonly scale=new THREE.Vector3(1,1,1);
  private readonly glow=new THREE.Color();
  private readonly base=new THREE.Color(0x111819);
  private readonly points=Array.from({length:31},vec);
  constructor(){
    const indices:number[]=[],uv:number[]=[];
    for(let i=0;i<=COLS;i++)for(let j=0;j<=SIDES;j++){
      uv.push(i/COLS,j/SIDES);
      if(i===COLS||j===SIDES)continue;
      const a=at(i,j)/3, b=at(i+1,j)/3;
      indices.push(a,b,a+1,b,b+1,a+1);
    }
    const shell=surface(VERTS,indices,uv,this.p);
    const textile=new THREE.MeshStandardMaterial({map:fabricAtlas(),roughness:.86,side:THREE.DoubleSide});
    this.body=new THREE.Mesh(shell,textile);
    this.root.add(this.body,new THREE.Mesh(this.liners,this.inside));
    const caps=new THREE.MeshStandardMaterial({map:endAtlas(),roughness:.88,side:THREE.DoubleSide});
    const straps=new THREE.MeshStandardMaterial({map:webbingAtlas(),roughness:.82,side:THREE.DoubleSide});
    const metal=new THREE.MeshStandardMaterial({color:0x88969a,metalness:.58,roughness:.37});
    const rubber=new THREE.MeshStandardMaterial({color:0x17202a,roughness:.65});
    const pull=new THREE.MeshStandardMaterial({color:0xff601a,roughness:.55,emissive:0x4b1602});
    const bright=new THREE.MeshStandardMaterial({color:0xffe4a8,roughness:.5});
    function box(parent:THREE.Object3D,m:THREE.Material,w:number,h:number,d:number,x:number,y:number,z:number,r=.012) {
      const mesh=new THREE.Mesh(new RoundedBoxGeometry(w,h,d,2,r),m);
      mesh.position.set(x,y,z);parent.add(mesh);return mesh;
    }
    for(const i of [0,COLS]){
      const uvs=[.5,.5],idx:number[]=[];
      for(let j=0;j<=SIDES;j++){
        const k=at(i,j);
        uvs.push(.5-this.p[k+2]*.61,.5+this.p[k+1]*.77);
        idx.push(0,j+1,j===SIDES?1:j+2);
      }
      const end=surface(SIDES+2,idx,uvs);
      this.cap.push(end);
      this.root.add(new THREE.Mesh(end,caps));
      const tape=strip(30);
      this.carry.push(tape);
      this.root.add(new THREE.Mesh(tape,straps));
    }
    // 提手两端的金属方环随四处缝合点一起运动。
    for(let i=0;i<4;i++){
      const clip=new THREE.Group();
      this.root.add(clip);
      this.buckles.push(clip);
      for(const x of [-.103,.103])box(clip,metal,.029,.17,.04,x,0,0);
      for(const y of [-.079,.079])box(clip,metal,.216,.028,.04,0,y,0);
      box(clip,rubber,.153,.136,.057,0,-.084,0);
      box(clip,pull,.119,.022,.06,0,-.085,0);
    }
    this.zip=new THREE.InstancedMesh(new THREE.BoxGeometry(.038,.025,.05),metal,146);
    this.zip.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.zip.frustumCulled=false;
    this.root.add(this.zip,this.slider,this.light);
    box(this.slider,rubber,.216,.071,.182,0,.031,0,.028);
    box(this.slider,metal,.156,.038,.139,0,.075,0);
    box(this.slider,rubber,.046,.065,.097,.024,.105,.027);
    const tab=new THREE.Group();this.slider.add(tab);
    tab.position.set(.017,.111,.042);
    tab.rotation.y=.43;
    tab.rotation.x=.21;
    for(const x of [-.063,.063])box(tab,pull,.046,.038,.334,x,0,.165);
    for(const z of [.032,.326])box(tab,pull,.16,.041,.066,0,0,z);
    box(tab,pull,.175,.047,.205,0,0,.343);
    for(let i=0;i<3;i++)box(tab,i===0?bright:rubber,.116,.007,.017,0,.025,.303+i*.041).rotation.y=-.20;
    this.update(0,0);
  }

  private handle(index:number,sway:number) {
    const front=index===0,j=front?28:4,side=front?1:-1;
    const left=this.buckles[index*2],right=this.buckles[index*2+1];
    for(const [obj,i] of [[left,7],[right,25]] as const){
      obj.position.fromArray(this.p,at(i,j));
      obj.position.z+=side*.07;obj.position.y+=.032;
      obj.rotation.x=-side*.48;
    }
    const pos=this.carry[index].attributes.position;
    const pts=this.points;
    for(let i=0;i<=30;i++){
      const t=i/30;
      const curve=Math.pow(Math.max(0,Math.sin(Math.PI*t)),.69);
      const q=pts[i].lerpVectors(left.position,right.position,t);
      q.y+=.045+curve*(front?-.18+sway*.08:.49+sway*.16);
      q.z+=side*curve*(front?.285:.075)+sway*.07*curve;
      q.x+=.05*Math.sin(Math.PI*2*t);
    }
    for(let i=0;i<=30;i++){
      const q=pts[i],dir=this.tmp.subVectors(pts[Math.min(30,i+1)],pts[Math.max(0,i-1)]).normalize();
      const w=.066/Math.max(.01,Math.hypot(dir.x,dir.y));
      pos.setXYZ(2*i,q.x-dir.y*w,q.y+dir.x*w,q.z);
      pos.setXYZ(2*i+1,q.x+dir.y*w,q.y-dir.x*w,q.z);
    }
    dirty(this.carry[index]);
  }

  setRarity(color:number){
    this.light.color.setHex(color);
    this.glow.copy(this.light.color).multiplyScalar(3.2);
  }
  update(time:number,sway:number){
    dirty(this.body.geometry);
    for(let s=0;s<2;s++){
      const edge=s?COLS:0, attr=this.cap[s].attributes.position;
      const c=this.tmp.set(0,0,0);
      for(let j=0;j<=SIDES;j++){
        const k=at(edge,j);
        attr.setXYZ(j+1,this.p[k],this.p[k+1],this.p[k+2]);
        c.add(this.dummy.fromArray(this.p,k));
      }
      c.multiplyScalar(1/(SIDES+1));attr.setXYZ(0,c.x+(s?.076:-.076),c.y,c.z);
      dirty(this.cap[s]);this.handle(s,sway);
    }
    // 两排独立齿沿求解后的包唇切线排布。没有沿开合进度缩放齿距。
    let n=0;
    for(const j of [0,SIDES])for(let t=0;t<=72;t++){
      const f=COLS*t/72,i=Math.min(COLS-1,Math.floor(f));
      const v=this.dummy.fromArray(this.p,at(i,j));
      const tangent=this.tmp.fromArray(this.p,at(i+1,j)).sub(v);
      v.addScaledVector(tangent,f-i);v.y+=.013;v.z+=j===0?-.014:.014;
      this.quat.setFromUnitVectors(xAxis,tangent.normalize());
      this.zip.setMatrixAt(n++,this.matrix.compose(v,this.quat,this.scale));
    }
    this.zip.instanceMatrix.needsUpdate=true;
    const liner=this.liners.attributes.position;
    for(let i=0;i<=COLS;i++)for(let s=0;s<2;s++){
      const k=at(i,s*SIDES);
      liner.setXYZ(2*i+s,this.p[k],this.p[k+1]-.027,this.p[k+2]);
    }
    dirty(this.liners,false);
    const open=this.cloth.progress;
    const gain=Math.min(1,this.cloth.gap*3.6);
    this.cloth.seamPoint(.035+.93*open,this.slider.position);
    this.slider.children[3].rotation.x=.20+.09*Math.sin(time*3)+sway*.2;
    this.cloth.seamPoint(.08+.47*open,this.light.position);
    this.light.position.y+=.15;
    this.light.intensity=gain*(1.25+.2*Math.sin(time*11));
    this.inside.color.copy(this.base).lerp(this.glow,Math.min(1,gain*1.8));
  }
}
