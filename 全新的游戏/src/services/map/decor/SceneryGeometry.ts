// Low-profile set dressing: original geometry, matte vertex colors, no texture or shader allocation.
import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const SLAB_VARIANTS=6;
export interface SlabPiece{geo:THREE.BufferGeometry;center:THREE.Vector3;yaw:number;half:THREE.Vector3;hull:Float32Array}
const slabCache=new Map<number,readonly SlabPiece[]>();
/** Shared pieces drive both the merged distant geometry and real local fragments. */
export function scenerySlabPieces(variant:number):readonly SlabPiece[]{
  const v=((variant%SLAB_VARIANTS)+SLAB_VARIANTS)%SLAB_VARIANTS;
  const cached=slabCache.get(v);if(cached)return cached;
  let seed=(v+1)*917513;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const count=2+v%5,pieces:SlabPiece[]=[],phase=rand()*Math.PI*2;
  const colors=[0x928c7e,0xa09b8f,0x77796f,0x999284,0x8c8c81];
  for(let i=0;i<count;i++){
    const sides=4+Math.floor(rand()*3),w=(.43+rand()*.44)*(i===0?1.32:1),d=.35+rand()*.35,h=.065+rand()*.11;
    const poly=new THREE.Shape();
    for(let k=0;k<sides;k++){
      const a=(k+(rand()-.5)*.25)*2*Math.PI/sides,r=.76+rand()*.24;
      const x=Math.cos(a)*w*.5*r,z=Math.sin(a)*d*.5*r;
      if(k===0)poly.moveTo(x,z);else poly.lineTo(x,z);
    }
    poly.closePath();const b=Math.min(.018,h*.16);
    const mesh=new THREE.ExtrudeGeometry(poly,{depth:h-2*b,bevelEnabled:true,bevelThickness:b,bevelSize:b,bevelSegments:1,steps:1,curveSegments:1});
    mesh.rotateX(-Math.PI/2);mesh.computeBoundingBox();
    const box=mesh.boundingBox!,size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());
    mesh.translate(-center.x,-center.y,-center.z);
    // Bound the oriented cuboid circumscribed radius using the number of pieces.
    // Even the two closest angular samples are separated before physics activation.
    const maxRadius=count>=5?.24:count===4?.32:.45;
    const shrink=Math.min(1,maxRadius/(Math.hypot(size.x,size.z)*.5));
    mesh.scale(shrink,1,shrink);size.x*=shrink;size.z*=shrink;
    const c=new THREE.Color(colors[(v+i)%colors.length]),n=mesh.getAttribute('position').count,arr=new Float32Array(n*3);
    for(let k=0;k<n;k++)c.toArray(arr,k*3);
    mesh.setAttribute('color',new THREE.BufferAttribute(arr,3));mesh.computeBoundingBox();mesh.computeBoundingSphere();mesh.userData.decorShared=true;
    // Cache only unique vertices of the bevelled solid, not the triangle soup.
    const pos=mesh.getAttribute('position'),unique=new Set<string>(),hull:number[]=[];
    for(let k=0;k<pos.count;k++){
      const x=pos.getX(k),y=pos.getY(k),z=pos.getZ(k),id=[x,y,z].map(n=>n.toFixed(5)).join(',');
      if(!unique.has(id)){unique.add(id);hull.push(x,y,z);}
    }
    const a=phase+(i+(rand()-.5)*.16)*Math.PI*2/count,rad=.70+rand()*.08;
    pieces.push({geo:mesh,center:new THREE.Vector3(Math.cos(a)*rad,size.y*.5,Math.sin(a)*rad),yaw:rand()*Math.PI*2,half:size.multiplyScalar(.5),hull:new Float32Array(hull)});
  }
  slabCache.set(v,pieces);return pieces;
}
export function disposeScenerySlabPieces():void{for(const arr of slabCache.values())for(const p of arr)p.geo.dispose();slabCache.clear();}
export function buildSceneryGeometry(type:string,variant=0):THREE.BufferGeometry {
  const parts:THREE.BufferGeometry[]=[];
  const steel=0x8c989a, graphite=0x414b4d, rim=0x646e70, dark=0x30393b, brass=0xa18a52;
  const add=(g:THREE.BufferGeometry,color:number,x:number,y:number,z:number,ry=0)=>{
    if(g.index){const src=g;g=g.toNonIndexed();src.dispose();}
    g.rotateY(ry).translate(x,y,z);
    const c=new THREE.Color(color),n=g.getAttribute('position').count,colors=new Float32Array(n*3);
    for(let i=0;i<n;i++)c.toArray(colors,i*3);
    g.setAttribute('color',new THREE.BufferAttribute(colors,3));parts.push(g);
  };
  const box=(w:number,h:number,d:number,color:number,x=0,y=h/2,z=0,ry=0)=>add(new THREE.BoxGeometry(w,h,d),color,x,y,z,ry);
  const bevel=(w:number,h:number,d:number,color:number,x=0,y=0,z=0,ry=0)=>{
    const b=Math.min(.035,h*.20,w*.15,d*.15);
    const shape=new THREE.Shape();
    shape.moveTo(-w/2+b,-d/2+b);shape.lineTo(w/2-b,-d/2+b);shape.lineTo(w/2-b,d/2-b);
    shape.lineTo(-w/2+b,d/2-b);shape.closePath();
    const g=new THREE.ExtrudeGeometry(shape,{depth:Math.max(.001,h-2*b),bevelEnabled:true,bevelThickness:b,bevelSize:b,bevelSegments:1,steps:1,curveSegments:1});
    g.rotateX(-Math.PI/2);add(g,color,x,y+b,z,ry);
  };
  const pipe=(r:number,length:number,color:number,x:number,y:number,z:number)=>{
    const g=new THREE.CylinderGeometry(r,r,length,8,1,false);g.rotateZ(Math.PI/2);add(g,color,x,y,z);
  };
  if(type==='scenery_vent'){
    bevel(1.45,.10,1.05,rim);
    box(1.24,.028,.84,dark,0,.095,0);
    for(let i=0;i<6;i++)bevel(1.14,.065,.085,steel,0,.105,-.34+i*.135);
    for(const x of [-.63,.63])for(const z of [-.41,.41])box(.075,.035,.075,graphite,x,.118,z);
    box(.22,.023,.05,brass,-.40,.125,-.48);
  }else if(type==='scenery_conduit'){
    bevel(1.65,.065,.93,graphite);
    for(const x of [-.56,.56])bevel(.21,.11,.78,rim,x,.065,0);
    for(const z of [-.23,.23]){
      pipe(.115,1.50,steel,0,.195,z);
      for(const x of [-.61,.61])pipe(.14,.14,graphite,x,.195,z);
      pipe(.14,.12,rim,0,.195,z);
    }
    bevel(.40,.12,.38,steel,-.60,.06,.0);
    box(.12,.025,.17,brass,-.60,.186,0);
  }else if(type==='scenery_service'){
    bevel(1.38,.07,1.21,graphite);
    bevel(1.18,.28,1.01,rim,0,.07,0);
    bevel(1.09,.07,.94,steel,0,.35,0);
    bevel(.91,.04,.69,0x596467,0,.42,0);
    for(const x of [-.35,.35])box(.065,.035,.48,graphite,x,.445,0);
    box(.18,.02,.08,brass,.18,.46,-.25);
    for(let z=-.23;z<=.24;z+=.115)box(.08,.008,.04,0x9ca5a3,-.13,.466,z);
  }else{
    for(const piece of scenerySlabPieces(variant))parts.push(piece.geo.clone().rotateY(piece.yaw).translate(piece.center.x,piece.center.y,piece.center.z));
  }
  const g=mergeGeometries(parts,false)!;
  for(const part of parts)part.dispose();
  g.computeBoundingBox();g.computeBoundingSphere();
  return g;
}
