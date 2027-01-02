import * as THREE from 'three';
import {
  buildSkeleton, restVisualQuatOf, invQuatOf, ArmFrames, ArmSurface,
  buildFootBinding, buildSkinBinding, groupPlates, skinPositions, makePropMesh, type SkinBinding
} from '@haimao/paper';
import {METRES_PER_GAME_UNIT as unit, type Pose, type Point} from '@haimao/contract';
import {loadFtxCached} from '../../services/fx/AssetCache';
import type {FtxAsset} from '../../vendor/player/FtxAsset';
import {PlateDye, woundAt} from './plateDye';
import {createBlobShadowMaterial} from '../../services/render/RoomSurfaceMaterial';
import type { SceneAdapter } from './sceneAdapter';

type UV = {x:number;y:number;width:number;height:number};
type Skin = {binding:SkinBinding; pos:Float32Array; t:Float64Array; r:Float64Array};
type Plate = {
  mesh:THREE.Mesh;
  layers:PlateDye[];
  index:number;
  offset:THREE.Vector3;
  rest:THREE.Quaternion;
  scatter:THREE.Vector3;
  skin?:Skin;
  arm?:ArmSurface;
};

const sk=buildSkeleton();
const groups=groupPlates(sk);
const front = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2);
function crop(geometry:THREE.BufferGeometry,uv?:UV) {
  if (!uv) return;
  const attr=geometry.getAttribute('uv');
  for (let i=0;i<attr.count;i++) attr.setXY(i,uv.x+attr.getX(i)*uv.width,uv.y+attr.getY(i)*uv.height);
}

export function paperTextures() {
  return loadFtxCached('/boss/haimao/haimao.ftx3.gz',{baseFormat:'u8'});
}

/** 主场景纸片。共享绑定、足弓、手掌和握物几何，仅消费姿态缓冲区。 */
export class PaperModel {
  readonly root=new THREE.Group();
  private plates:Plate[]=[];
  private layers=new Map<string,PlateDye>();
  private hands=new ArmFrames(sk);
  private bones=sk.bodies.map(()=>{
    const p=new THREE.Vector3(), q=new THREE.Quaternion();
    return {p,q,translation:()=>p,rotation:()=>q};
  });
  private rig={sk,bodies:this.bones,body:{indexByKey:new Map(sk.bodies.map((b,i)=>[b.key,i]))}};
  private contactShadow = new THREE.Mesh(new THREE.PlaneGeometry(1.05,.72),createBlobShadowMaterial(.5));
  private sword=makePropMesh('knife');
  private bomb=makePropMesh('bomb');
  private matrix=new THREE.Matrix4();
  private v=new THREE.Vector3();
  private tip=new THREE.Vector3();
  private dir=new THREE.Vector3();
  private q=new THREE.Quaternion();
  private initialized=false;

  constructor(adapter:SceneAdapter, private readonly textures:FtxAsset) {
    this.root.name='海猫';
    this.root.visible=false;
    this.root.position.set(adapter.origin.x,0,adapter.origin.z);
    this.root.scale.setScalar(1/unit);
    for(const i of groups.plain) if(!sk.bodies[i].plateHidden) this.addPlate(i);
    for(const fp of groups.feet) {
      this.addPlate(fp.foot,buildFootBinding(sk,fp.foot,fp.arch,fp.joint,fp.ax0,fp.ax1,16,6));
    }
    if(groups.skinned.length) this.addPlate(groups.skinned[0],buildSkinBinding(sk,groups.skinned));
    this.contactShadow.rotation.x=-Math.PI/2;
    this.contactShadow.renderOrder=-1;
    this.root.add(this.contactShadow,this.sword,this.bomb);
  }

  private addPlate(i:number,binding?:SkinBinding) {
    const b=sk.bodies[i], uv=b.plateUv, name=b.part.key;
    const arm=/^(arm|hand)_[lr]$/.test(b.key)?new ArmSurface(sk,i):undefined;
    const layers=(arm?.hasWrist?[name,name+'_back']:[name]).map(key=>{
      let layer=this.layers.get(key);
      if(!layer)this.layers.set(key,layer=new PlateDye(this.textures,key));
      return layer;
    });
    const geometry=binding ? new THREE.PlaneGeometry(binding.w,binding.H,binding.cols,binding.rows)
      : arm?.geometry ?? new THREE.PlaneGeometry(b.part.bw*sk.px2m,b.part.bh*sk.px2m*(uv?.height ?? 1));
    const {data,width,height}=layers[0].pixels;
    arm?.bindPixels(data,width,height);
    crop(geometry,uv);
    const materials=layers.map(layer=>layer.material(!arm));
    const mesh=new THREE.Mesh(geometry,materials.length>1?materials:materials[0]);
    mesh.name=b.key;
    mesh.frustumCulled=!binding&&!arm;
    mesh.renderOrder=b.part.z;
    const offset=new THREE.Vector3(...b.plateOffset);
    if(uv) offset.y+=b.part.bh*sk.px2m*(uv.y+uv.height/2-.5);
    const rest=new THREE.Quaternion(...invQuatOf(restVisualQuatOf(b.restTiltRad))).multiply(front);
    const angle=i*2.39996;
    const scatter=new THREE.Vector3(Math.cos(angle),.5+.25*Math.sin(i),Math.sin(angle));
    const plate:Plate={mesh,index:i,offset,rest,arm,scatter,layers};
    if(binding) {
      const pos=new Float32Array(binding.vCount*3);
      geometry.setAttribute('position',new THREE.BufferAttribute(pos,3).setUsage(THREE.DynamicDrawUsage));
      plate.skin={binding,pos,t:new Float64Array(binding.segBody.length*3),r:new Float64Array(binding.segBody.length*9)};
    }
    this.plates.push(plate);
    this.root.add(mesh);
  }

  private skin(s:Skin) {
    const {binding:b,pos,t,r}=s;
    for(let i=0;i<b.segBody.length;i++) {
      const bone=this.bones[b.segBody[i]];
      bone.p.toArray(t,i*3);
      const e=this.matrix.makeRotationFromQuaternion(bone.q).elements;
      for(let a=0;a<3;a++) for(let c=0;c<3;c++) r[i*9+a*3+c]=e[c*4+a];
    }
    if(b.anchorSeg!==undefined && b.anchorLocal) {
      const bone=this.bones[b.segBody[b.anchorSeg]];
      this.v.fromArray(b.anchorLocal).applyQuaternion(bone.q).add(bone.p).toArray(t,(b.anchorSeg+1)*3);
    }
    skinPositions(b,t,r,pos);
  }

  wound(bone:number,point:Point) {
    const plate=this.plates.find(p=>p.index===bone||p.skin?.binding.segBody.includes(bone)||
      (p.arm?.hasWrist&&p.arm.otherIndex===bone));
    if(plate)woundAt(plate.mesh,point,plate.layers);
  }

  /** Match the local blade tip and lit fuse of makePropMesh after hand smoothing. */
  weaponTip() {
    if(this.sword.visible)return this.sword.localToWorld(this.tip.set(0,.495,0));
    if(this.bomb.visible)return this.bomb.localToWorld(this.tip.set(.028,.242,.012));
    return undefined;
  }

  update(pose:Pose,dt:number,groundY:number) {
    for(const layer of this.layers.values())layer.update(dt);
    this.root.visible=true;
    const a=this.initialized ? 1-Math.exp(-dt/.025) : 1;
    this.initialized=true;
    for(let i=0;i<this.bones.length;i++) {
      const b=this.bones[i];
      b.p.lerp(this.v.fromArray(pose.bones,i*7),a);
      b.q.slerp(this.q.fromArray(pose.bones,i*7+3).normalize(),a);
    }
    this.hands.sync(this.rig,1);
    const scatter=pose.scatter*pose.scatter*(3-2*pose.scatter);
    const {x,y,z}=pose.center;
    const floor=groundY*unit, lift=Math.max(0,y-floor-.95);
    this.contactShadow.position.set(x,floor+.008,z);
    this.contactShadow.material.uniforms.uOpacity.value=.55*(1-scatter)/(1+lift*1.6);
    for(const plate of this.plates) {
      const {mesh,index,arm,skin}=plate;
      if(skin) {
        this.skin(skin);
        mesh.geometry.getAttribute('position').needsUpdate=true;
        mesh.position.set(0,0,0);
      } else {
        const {p,q}=arm?this.hands.bones[index]:this.bones[index];
        mesh.position.copy(plate.offset).applyQuaternion(q).add(p);
        mesh.quaternion.copy(q).multiply(plate.rest);
        if(arm) arm.sync(q,this.hands.bones[arm.otherIndex].q,1,pose.grip,arm.cuff?this.hands.bones[arm.cuff.index].q:undefined);
      }
      if(scatter>0) mesh.position.addScaledVector(plate.scatter,scatter*1.35);
    }
    this.sword.visible=pose.prop?.kind==='knife';
    this.bomb.visible=pose.prop?.kind==='bomb';
    if(pose.prop) {
      const {kind,hand,reveal}=pose.prop;
      const prop=kind==='knife'?this.sword:this.bomb;
      this.hands.propAnchor(this.rig,kind,hand,prop.position);
      if(reveal<1) prop.position.y=THREE.MathUtils.lerp(pose.baseY-.45,prop.position.y,reveal*reveal*(3-2*reveal));
      if(kind==='knife') {
        const hands=this.hands.bones, index=this.rig.body.indexByKey;
        const left=hands[index.get('palm_l')!], right=hands[index.get('palm_r')!];
        this.dir.subVectors(left.p,right.p);
        const normal=this.v.set(1,0,0).applyQuaternion(right.q);
        this.dir.addScaledVector(normal,-this.dir.dot(normal)).normalize();
        const radial=this.v.subVectors(prop.position,this.bones[index.get('torso')!].p);
        radial.y=0; radial.normalize();
        if(this.dir.dot(radial)<0) this.dir.negate();
        this.dir.addScaledVector(radial,.25).normalize();
        prop.quaternion.setFromUnitVectors(this.v.set(0,1,0),this.dir);
      }
    }
  }

  dispose() {
    this.root.removeFromParent();
    for(const layer of this.layers.values())layer.dispose();
    this.layers.clear();
    this.root.traverse(node=>{
      if(node instanceof THREE.Mesh) {
        node.geometry.dispose();
        for(const m of Array.isArray(node.material)?node.material:[node.material]) m.dispose();
      }
    });
  }
}
