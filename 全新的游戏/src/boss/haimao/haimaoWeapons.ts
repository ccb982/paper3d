import * as THREE from 'three';
import { BOMB_RADIUS } from '@haimao/paper';
import type { Frame, Point } from '@haimao/contract';

type Vertex=[number,number,number];
export type WeaponAnchors={kind:'knife'|'bomb';base:Point;tip:Point};
const guardY=.123, tipY=.805;
const crystalTip:Vertex=[.022,.236,-.014];

// Flat-cut facets in the skeleton's local metres. One opaque draw per model,
// independent of the editor's translucent glows, sparks and trails.
class Facets {
  private xyz:number[]=[];
  private rgb:number[]=[];
  private ink=new THREE.Color();

  face(color:number,...v:Vertex[]){
    const {r,g,b}=this.ink.setHex(color);
    for(let j=2;j<v.length;j++){
      this.xyz.push(...v[0],...v[j-1],...v[j]);
      this.rgb.push(r,g,b,r,g,b,r,g,b);
    }
  }

  mesh(name:string){
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(this.xyz,3));
    geo.setAttribute('color',new THREE.Float32BufferAttribute(this.rgb,3));
    geo.computeBoundingSphere();
    const mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({
      side:THREE.DoubleSide,vertexColors:true,toneMapped:false
    }));
    mesh.name=name;
    mesh.visible=false;
    return mesh;
  }
}

function greatsword(){
  const g=new Facets();
  // Wrapped grip, brass ferrules and a pointed counterweight.
  function grip(y:number,r:number,tilt=0):Vertex[]{
    return Array.from({length:8},(_,i)=>{
      const a=i*Math.PI/4;
      return [r*Math.cos(a),y+tilt*Math.cos(a),r*Math.sin(a)];
    });
  }
  let prev=grip(-.181,0);
  const band=(y:number,r:number,color:number,tilt=0)=>{
    const curr=grip(y,r,tilt);
    for(let i=0;i<8;i++){
      const j=(i+1)%8;
      g.face(i%4===2?0x533629:color,prev[i],prev[j],curr[j],curr[i]);
    }
    prev=curr;
  };
  band(-.143,.037,0x31222b);band(-.131,.038,0xffb848);band(-.116,.025,0x66412b);
  for(let i=0;i<10;i++){
    band(-.104+.021*i,.023,i%2?0x311b21:0x171420,.009);
    band(-.099+.021*i,.024,0x805038,.009);
  }
  band(.102,.035,0xc97b32);band(guardY,.034,0x432b32);

  // Tapered steel, two cutting bevels and a vein that fractures along the ridge.
  const sections=[
    [guardY,.061,.033,0], [.185,.102,.036,.009], [.252,.078,.032,-.012],
    [.339,.074,.031,.006], [.405,.071,.030,-.005], [.524,.065,.027,.012],
    [.558,.064,.025,-.004], [.66,.059,.024,.006], [.722,.04,.016,-.003],
    [tipY,0,0,0]
  ];
  for(const side of [-1,1]){
    let last:Vertex[]=[];
    for(const [y,w,d,crack] of sections){
      const x=side*crack;
      const row:Vertex[]=[[-w,y,0],[-w*.93,y,d*.36*side],[-w*.69,y,d*.84*side],
        [x-w*.094,y,d*side],[x,y,d*side],[x+w*.075,y,d*side],
        [w*.66,y,d*.81*side],[w*.92,y,d*.32*side],[w,y,0]];
      const ink=[0xffd8a0,0x9d4332,0x302b39,0xff4a10,0xffcf65,0x191724,0x736078,0xff9143];
      if(last.length)for(let i=0;i<ink.length;i++)g.face(ink[i],last[i],last[i+1],row[i+1],row[i]);
      last=row;
    }
    // Two swept quillons meet in a raised cut gem on each face.
    for(const sign of [-1,1]){
      const p=(x:number,y:number,z:number):Vertex=>[sign*x,y,side*z];
      const tip=p(.183,.212,0), elbow=p(.095,.103,0),lip=p(.103,.144,.025);
      const root=p(0,.077,0),crest=p(0,.163,.054);
      g.face(0x392431,root,elbow,lip,crest);
      g.face(0x724025,elbow,tip,lip);
      g.face(0xffb542,tip,p(.107,.17,0),lip);
      g.face(0xd68d3d,lip,p(.107,.17,0),p(0,.208,.04),crest);
      g.face(0xff8230,root,crest,p(.054,.131,.047));
      g.face(0x411725,p(0,.092,.053),p(.048,.148,.052),p(0,.222,.043));
      g.face(sign===side?0xff6b10:0xffdf71,p(0,.11,.06),p(.029,.148,.059),p(0,.193,.055));
    }
  }
  return g.mesh('海猫 · 烬锋重剑');
}

function rawCrystal(){
  const g=new Facets();
  // Asymmetric shoulders, inclined secondary crystals and a broken seam of
  // honey-yellow light. The lowest point preserves the solver's palm offset.
  const amber=[0x8b4715,0xeea824,0xffda49,0xb06314,0x713613,0xd3911b];
  const ochre=[0x61310f,0xa55d15,0xcd841c,0x7a4014,0x492412,0x984b11];
  const crowns=[0xffcd32,0xffeb83,0xfff5b5,0xffbf15,0xd4831b,0xffdc4a];
  function shard(base:Vertex,tip:Vertex,r:number,rotation:number,bright:boolean){
    const ring=(i:number,h:number,width:number):Vertex=>{
      const a=i*Math.PI/3+rotation;
      return [base[0]+(tip[0]-base[0])*h+r*width*Math.cos(a),
        base[1]+(tip[1]-base[1])*h,
        base[2]+(tip[2]-base[2])*h+r*width*Math.sin(a)];
    };
    const seams=[.3,.45,.37,.55,.46,.34];
    for(let i=0;i<6;i++){
      const j=(i+1)%6,k=(i+(bright?0:2))%6;
      const low=(n:number)=>ring(n,.16,.89);
      const vein=(n:number,dy:number)=>ring(n,seams[n]+dy,1);
      const high=(n:number)=>ring(n,.74+.045*Math.sin(n*2),.8);
      const a=low(i),b=low(j),c=vein(i,0),d=vein(j,0),e=vein(i,.027),f=vein(j,.027);
      const u=high(i),v=high(j);
      g.face(0x50260c,base,a,b);
      g.face(ochre[k],a,b,d,c);
      g.face(k===4?0xffae0f:0xffee80,c,d,f,e);
      const edge:Vertex=i%2?u:[u[0]*.91+v[0]*.09,u[1]*.91+v[1]*.09,u[2]*.91+v[2]*.09];
      g.face(bright?amber[k]:ochre[(k+1)%6],e,f,v,edge);
      if(edge!==u)g.face(0xffe067,e,u,edge);
      g.face(bright?crowns[k]:amber[k],u,v,tip);
    }
  }
  shard([0,-BOMB_RADIUS,0],crystalTip,.092,.27,true);
  shard([-.036,-.09,.008],[-.154,.112,.026],.052,.44,false);
  shard([.026,-.098,.014],[.143,.157,.038],.047,1.12,true);
  shard([.004,-.096,.049],[-.023,.062,.135],.047,.81,false);
  shard([.008,-.082,-.045],[-.059,.108,-.117],.046,.32,true);
  return g.mesh('海猫 · 原石晶体');
}

export class HaimaoWeapons {
  readonly root=new THREE.Group();
  readonly sword=greatsword();
  readonly crystal=rawCrystal();
  private airborne:THREE.Mesh[]=[];
  private tip=new THREE.Vector3();
  private base=new THREE.Vector3();

  constructor(){
    this.root.add(this.sword,this.crystal);
  }

  // All placements share the held crystal's GPU data and the same local space.
  updateFlight(shots:Frame['projectiles']){
    let count=0;
    for(const p of shots){
      if(p.kind!=='bomb')continue;
      let mesh=this.airborne[count];
      if(!mesh){
        mesh=this.crystal.clone();
        this.airborne.push(mesh);
        this.root.add(mesh);
      }
      mesh.position.set(p.x,p.y,p.z);
      mesh.rotation.set(.78*p.spin,.43*p.spin,.62*p.spin);
      mesh.visible=true;
      count++;
    }
    for(let i=count;i<this.airborne.length;i++)this.airborne[i].visible=false;
  }

  anchors(camera:THREE.Camera):WeaponAnchors|undefined {
    if(this.sword.visible){
      const side=this.sword.worldToLocal(this.base.copy(camera.position)).z<0?-1:1;
      // Follow the taper just above the steel so the ridge cannot clip the light.
      const tip=this.sword.localToWorld(this.tip.set(0,tipY,side*.018));
      const base=this.sword.localToWorld(this.base.set(0,guardY+.04,side*.049));
      return {kind:'knife',base,tip};
    }
    if(this.crystal.visible){
      const tip=this.crystal.localToWorld(this.tip.fromArray(crystalTip));
      const base=this.crystal.localToWorld(this.base.set(0,.035,0));
      return {kind:'bomb',base,tip};
    }
    return undefined;
  }

  releaseInstances(){
    for(const mesh of this.airborne)mesh.removeFromParent();
    this.airborne.length=0;
  }
}
