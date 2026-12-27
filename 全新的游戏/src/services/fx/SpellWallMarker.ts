import * as THREE from 'three';
import type {FxFrame} from '../../fx/runtime/FxFrame';
import {persistentFxDistance,persistentFxFade,PERSISTENT_FX_MAX_DISTANCE} from '../../fx/runtime/FxFrame';
const MAX=192;
const pos=new THREE.Vector3(),scale=new THREE.Vector3(),q=new THREE.Quaternion(),groundQ=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-Math.PI/2),axis=new THREE.Vector3(0,1,0),m=new THREE.Matrix4(),color=new THREE.Color();
export class SpellWallMarker {
  private readonly texture:THREE.CanvasTexture;
  private readonly mesh:THREE.InstancedMesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
  private count=0;
  private coverage=0;
  private near=false;
  constructor(scene:THREE.Scene){
    const cvs=document.createElement('canvas');cvs.width=128;cvs.height=64;
    const c=cvs.getContext('2d')!;c.strokeStyle='#ffbd81';c.lineWidth=2;
    c.beginPath();c.moveTo(0,8);c.lineTo(128,8);c.moveTo(0,56);c.lineTo(128,56);c.stroke();
    c.strokeStyle='#e9857d';c.lineWidth=1.4;
    c.beginPath();c.moveTo(52,32);c.lineTo(64,24);c.lineTo(76,32);c.lineTo(64,40);c.closePath();c.stroke();
    c.beginPath();c.moveTo(2,8);c.lineTo(13,15);c.moveTo(126,56);c.lineTo(115,49);c.stroke();
    this.texture=new THREE.CanvasTexture(cvs);this.texture.colorSpace=THREE.SRGBColorSpace;
    this.mesh=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({
      map:this.texture,color:0xffffff,transparent:true,opacity:.7,blending:THREE.AdditiveBlending,depthWrite:false,toneMapped:false,polygonOffset:true,polygonOffsetFactor:-2,
    }),MAX);
    this.mesh.count=0;this.mesh.visible=false;this.mesh.frustumCulled=false;scene.add(this.mesh);
  }
  begin(){this.count=0;this.coverage=0;this.near=false;}
  add(frame:FxFrame,x:number,y:number,z:number,heading:number,width:number,depth:number,strength:number){
    const distance=persistentFxDistance(frame.view,x,y,z);
    if(this.count>=MAX||distance>=PERSISTENT_FX_MAX_DISTANCE||!frame.visible(x,y,z,Math.hypot(width,depth)*.5))return;
    const a=strength*persistentFxFade(distance);if(a<.01)return;
    pos.set(x,y+.045,z);scale.set(width,depth,1);q.setFromAxisAngle(axis,heading).multiply(groundQ);m.compose(pos,q,scale);
    this.mesh.setMatrixAt(this.count,m);color.setRGB(a,a,a);this.mesh.setColorAt(this.count,color);
    this.count++;this.coverage+=frame.area(frame.pixels(x,y,z,Math.hypot(width,depth)*.5));this.near||=distance<=50;
  }
  end(frame:FxFrame){
    if(!this.count||!frame.claim({calls:1,instances:this.count,coverage:this.coverage,reads:this.coverage,volume:0},this.near)){this.hide();return;}
    this.mesh.count=this.count;this.mesh.visible=true;this.mesh.instanceMatrix.needsUpdate=true;if(this.mesh.instanceColor)this.mesh.instanceColor.needsUpdate=true;
  }
  hide(){this.mesh.count=0;this.mesh.visible=false;}
  dispose(){this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();this.texture.dispose();}
}
