// ============================================================
// DeployPreview —— 投送落点预览（祖宗 / 城墙 / 墙 统一）
// ============================================================
// 用途：选中「祖宗 / 掩体」弹药时，在准星落点显示投放预览：
//   · circle —— 祖宗（半径圈 + 半透明底盘）
//   · rect   —— 城墙/墙（4×0.8 足迹 + 描边，随发射方向旋转）
// 纯表现：贴地摆放、不写深度、renderOrder 高于水面（与子弹/血条同档）。
// ============================================================

import * as THREE from 'three';
import {buildSize,type BuildKind} from '../../config/coverGeometry';
import {type DeployItemArc,sampleDeployArc} from './DeployItemArc';
import type {FxRuntime} from '../../fx';
import {prepareWorldTransparentMaterial} from '../render/WorldWaterClip';

// Soft round glyph, shared for every preview point. No camera-space overlay.
function makeArcDotTexture():THREE.DataTexture{
  const size=32,data=new Uint8Array(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const r=Math.hypot((x+.5-size*.5)/(size*.5),(y+.5-size*.5)/(size*.5));
    const t=Math.max(0,Math.min(1,(1-r)/.36)),i=(y*size+x)*4;
    data[i]=data[i+1]=data[i+2]=255;data[i+3]=Math.round(255*t*t*(3-2*t));
  }
  const texture=new THREE.DataTexture(data,size,size);texture.minFilter=texture.magFilter=THREE.LinearFilter;texture.needsUpdate=true;return texture;
}

function makeFlatDisc(radius: number, color: number, opacity: number): THREE.Mesh {
  const geo = new THREE.CircleGeometry(radius, 40);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false, depthTest: true,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = 19;
  return m;
}

function makeRing(radius: number, width: number, color: number): THREE.Mesh {
  const geo = new THREE.RingGeometry(Math.max(0.05, radius - width), radius, 48);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.95, depthWrite: false, depthTest: true,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = 20;
  return m;
}

export class DeployPreview {
  private readonly circleGroup = new THREE.Group();
  private readonly rectGroup = new THREE.Group();
  private readonly disc: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly rectPlane: THREE.Mesh;
  private readonly rectEdge: THREE.LineSegments;
  private readonly arcLine:THREE.Points<THREE.BufferGeometry,THREE.PointsMaterial>;
  private readonly arcPoint=new THREE.Vector3();
  private readonly ghost=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial({
    transparent:true,depthWrite:false,opacity:.19,toneMapped:false,side:THREE.DoubleSide,
  }));
  private readonly outline=new THREE.LineSegments(new THREE.EdgesGeometry(this.ghost.geometry),
    new THREE.LineBasicMaterial({transparent:true,opacity:.95,depthWrite:false,toneMapped:false}));

  constructor(scene: THREE.Scene,fx?:FxRuntime|null) {
    // 祖宗：蓝圈
    this.disc = makeFlatDisc(1.6, 0x66ccff, 0.18);
    this.ring = makeRing(1.6, 0.12, 0x8fdcff);
    this.circleGroup.add(this.disc, this.ring);
    // 掩体：白足迹 + 描边
    this.rectPlane = makeFlatDisc(0.5, 0xffffff, 0.14); // 占位（构造时替换几何）
    this.rectPlane.geometry.dispose();
    this.rectPlane.geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.rectEdge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }),
    );
    this.rectEdge.renderOrder = 20;
    this.rectGroup.add(this.rectPlane, this.rectEdge);
    const route=new THREE.BufferGeometry();
    route.setAttribute('position',new THREE.BufferAttribute(new Float32Array(25*3),3).setUsage(THREE.DynamicDrawUsage));
    const colors=new Float32Array(25*4);
    for(let i=0;i<25;i++){colors[i*4]=colors[i*4+1]=colors[i*4+2]=1;colors[i*4+3]=Math.min(1,i/4,(25-i)/3);}
    route.setAttribute('color',new THREE.BufferAttribute(colors,4));
    const dotMaterial=new THREE.PointsMaterial({color:0xffdfb0,map:makeArcDotTexture(),size:.32,sizeAttenuation:true,vertexColors:true,transparent:true,opacity:.76,depthWrite:false,depthTest:true,toneMapped:false});
    prepareWorldTransparentMaterial(dotMaterial);
    this.arcLine=new THREE.Points(route,dotMaterial);
    this.arcLine.frustumCulled=false;this.arcLine.name='DeployItemArcPreview';
    this.ghost.name='building-preview';
    this.ghost.renderOrder=19;this.outline.renderOrder=20;
    this.ghost.add(this.outline);
    scene.add(this.circleGroup,this.rectGroup,this.arcLine,this.ghost);
    this.hide();
    fx?.preparePresentation(pass=>pass.draw([this.arcLine]));
  }

  /** 祖宗落点：圆形（半径 r） */
  showCircle(x: number, y: number, z: number, r = 1.6, color = 0x8fdcff): void {
    this.ghost.visible=false;
    this.circleGroup.visible = true;
    this.rectGroup.visible = false;
    this.circleGroup.position.set(x, y, z);
    this.circleGroup.scale.setScalar(r / 1.6);
    (this.ring.material as THREE.MeshBasicMaterial).color.setHex(color);
  }

  /** 城墙/墙落点：矩形足迹（宽 w × 厚 l，随 heading 旋转；color 区分变体） */
  showRect(x: number, y: number, z: number, w: number, l: number, heading: number, color = 0xffffff): void {
    this.circleGroup.visible = false;
    this.ghost.visible=false;
    this.rectGroup.visible = true;
    this.rectGroup.position.set(x, y, z);
    this.rectGroup.rotation.y = heading;
    this.rectPlane.scale.set(w, 1, l);
    this.rectEdge.scale.set(w, 1, l);
    (this.rectPlane.material as THREE.MeshBasicMaterial).color.setHex(color);
    (this.rectEdge.material as THREE.LineBasicMaterial).color.setHex(color);
  }

  showBuilding(kind:BuildKind,position:{x:number;y:number;z:number},heading:number,color:number){
    this.hide();
    const size=buildSize[kind];
    this.ghost.visible=true;
    this.ghost.position.set(position.x,position.y+size.h/2,position.z);
    this.ghost.scale.set(size.w+.012,size.h+.012,size.d+.012);
    this.ghost.rotation.y=heading;
    this.ghost.material.color.setHex(color);this.outline.material.color.setHex(color);
  }

  showArc(arc:DeployItemArc,color=0xffdfb0){
    const a=this.arcLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    for(let i=0;i<25;i++){sampleDeployArc(arc,i/24,this.arcPoint);a.setXYZ(i,this.arcPoint.x,this.arcPoint.y,this.arcPoint.z);}
    a.needsUpdate=true;this.arcLine.material.color.setHex(color);this.arcLine.visible=true;
  }
  hideArc(){this.arcLine.visible=false;}
  hide(): void {
    this.ghost.visible=false;
    this.hideArc();
    this.circleGroup.visible = false;
    this.rectGroup.visible = false;
  }

  dispose(): void {
    this.ghost.removeFromParent();this.ghost.geometry.dispose();this.ghost.material.dispose();
    this.outline.geometry.dispose();this.outline.material.dispose();
    this.arcLine.removeFromParent();this.arcLine.geometry.dispose();this.arcLine.material.map?.dispose();this.arcLine.material.dispose();
    for (const g of [this.circleGroup, this.rectGroup]) {
      g.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const mat = (mesh as unknown as { material?: THREE.Material }).material;
        mat?.dispose?.();
      });
      g.parent?.remove(g);
    }
  }
}
