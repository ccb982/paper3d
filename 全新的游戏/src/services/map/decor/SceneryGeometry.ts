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
    const box=mesh.boundingBox!,size=box.getSize(new THREE.Vector3()),mid=box.getCenter(new THREE.Vector3());
    mesh.translate(-mid.x,-mid.y,-mid.z);
    // Bound the oriented cuboid circumscribed radius using the number of pieces.
    // Even the two closest angular samples are separated before physics activation.
    const maxRadius=count>=5?.24:count===4?.32:.45;
    const shrink=Math.min(1,maxRadius/(Math.hypot(size.x,size.z)*.5));
    mesh.scale(shrink,1,shrink);size.x*=shrink;size.z*=shrink;
    const c=new THREE.Color(colors[(v+i)%colors.length]),pos=mesh.getAttribute('position');
    const arr=new Float32Array(pos.count*3);
    // 深色断面、浅色断口。每块石片的下缘落灰，按自身高度计算，翻滚时随实体移动。
    for(let k=0;k<pos.count;k++){
      const y=pos.getY(k)/size.y+.5;
      const gain=.64+.36*y+(y>.6&&y<.99?.14:0)+.13*pos.getX(k)-.09*pos.getZ(k);
      arr[k*3]=c.r*gain;arr[k*3+1]=c.g*gain;arr[k*3+2]=c.b*gain;
    }
    mesh.setAttribute('color',new THREE.BufferAttribute(arr,3));mesh.computeBoundingBox();mesh.computeBoundingSphere();mesh.userData.decorShared=true;
    // Cache only unique vertices of the bevelled solid, not the triangle soup.
    const unique=new Set<string>(),hull:number[]=[];
    for(let k=0;k<pos.count;k++){
      const x=pos.getX(k),y=pos.getY(k),z=pos.getZ(k),id=[x,y,z].map(n=>n.toFixed(5)).join(',');
      if(!unique.has(id)){unique.add(id);hull.push(x,y,z);}
    }
    const a=phase+(i+(rand()-.5)*.16)*Math.PI*2/count,rad=.70+rand()*.08;
    const center=new THREE.Vector3(Math.cos(a)*rad,size.y*.5,Math.sin(a)*rad);
    pieces.push({geo:mesh,center,yaw:rand()*Math.PI*2,half:size.multiplyScalar(.5),hull:new Float32Array(hull)});
  }
  // 先排完全部碎片，再往断裂点收拢。试移时也必须为尚未移动的碎片留足间距。
  for(const piece of pieces){
    const {center,half}=piece,radius=Math.hypot(half.x,half.z);
    for(let step=0;step<7;step++){
      const x=center.x*.72,z=center.z*.72;
      if(pieces.some(p=>p!==piece&&Math.hypot(x-p.center.x,z-p.center.z)<radius+Math.hypot(p.half.x,p.half.z)+.04))break;
      center.set(x,center.y,z);
    }
  }
  slabCache.set(v,pieces);return pieces;
}
export function disposeScenerySlabPieces():void{for(const arr of slabCache.values())for(const p of arr)p.geo.dispose();slabCache.clear();}
export function buildSceneryGeometry(type:string,variant=0):THREE.BufferGeometry {
  const parts:THREE.BufferGeometry[]=[];
  const steel=0x969b98, graphite=0x494f51, rim=0x727b7d, dark=0x2d3438, brass=0xaf9056;
  const cast=0x596366, seal=0x232b30, oxide=0x796551;
  const add=(g:THREE.BufferGeometry,color:number,x:number,y:number,z:number,ry=0)=>{
    if(g.index){const src=g;g=g.toNonIndexed();src.dispose();}
    g.rotateY(ry).translate(x,y,z);
    const c=new THREE.Color(color),n=g.getAttribute('position').count,colors=new Float32Array(n*3);
    // 金属切边稍亮，底部接缝发暗。烧进共享顶点色，方向光仍由场景提供。
    const pos=g.getAttribute('position'),normal=g.getAttribute('normal');
    for(let i=0;i<n;i++){
      const ny=normal.getY(i),py=pos.getY(i);
      const shade=(ny>.45&&ny<.96?1.14:1)*(.67+.33*Math.min(1,py/.11));
      colors[i*3]=c.r*shade;colors[i*3+1]=c.g*shade;colors[i*3+2]=c.b*shade;
    }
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
    const g=new THREE.CylinderGeometry(r,r,length,12,1,false);g.rotateZ(Math.PI/2);add(g,color,x,y,z);
  };
  const fastener=(x:number,y:number,z:number)=>{
    add(new THREE.CylinderGeometry(.05,.052,.008,8),graphite,x,y,z);
    add(new THREE.CylinderGeometry(.032,.035,.018,6),steel,x,y+.01,z);
  };
  if(type==='scenery_vent'){
    bevel(1.45,.078,1.05,graphite);
    bevel(1.38,.048,.985,rim,0,.078);
    box(1.15,.01,.81,seal,0,.129,0);
    // 百叶向同一侧翻起，窄缝里露出暗槽和两根横撑。
    for(const x of [-.38,.38])box(.046,.012,.79,cast,x,.136,0);
    for(let i=0;i<7;i++){
      const slat=new THREE.BoxGeometry(1.08,.018,.084).rotateX(-.31);
      add(slat,i===6?cast:0x899292,0,.148,-.33+i*.11);
    }
    for(const x of [-.625,.625])for(const z of [-.397,.397])fastener(x,.127,z);
    box(.27,.009,.043,brass,-.385,.131,-.449);
    box(.067,.009,.043,oxide,-.195,.131,-.449);
  }else if(type==='scenery_conduit'){
    bevel(1.65,.062,.93,graphite);
    box(1.49,.018,.77,dark,0,.067,0);
    for(const x of [-.58,.58]){
      bevel(.19,.082,.84,rim,x,.062);
      fastener(x,.145,.045);
    }
    // 供回管错径，带连接法兰、密封圈、氧化的管箍和封头。
    for(const [z,r,y] of [[-.179,.11,.20],[.215,.079,.177]]){
      pipe(r,1.53,z<0?steel:rim,0,y,z);
      for(const x of [-.58,.58])pipe(r+.022,.098,cast,x,y,z);
      const join=z<0?-.21:.245;
      pipe(r+.021,.124,seal,join,y,z);
      for(const dx of [-.045,.045])pipe(r+.025,.036,z<0?rim:oxide,join+dx,y,z);
      pipe(r+.003,.047,brass,join+.123,y,z);
      for(const x of [-.771,.771])pipe(r*.79,.027,dark,x,y,z);
    }
  }else if(type==='scenery_service'){
    bevel(1.38,.07,1.21,graphite);
    bevel(1.23,.222,1.045,cast,0,.07);
    bevel(1.19,.058,1.00,seal,0,.292);
    bevel(1.25,.059,1.045,rim,0,.35);
    bevel(1.065,.026,.843,dark,0,.409);
    bevel(1.01,.02,.79,0x828b89,0,.435);
    // 低矮的检修箱盖，铰链与提手落在同一主面上。
    for(const x of [-.323,.323]){
      pipe(.042,.229,graphite,x,.436,-.421);
      pipe(.044,.096,steel,x,.436,-.421);
      box(.092,.021,.142,rim,x,.457,-.314);
    }
    bevel(.37,.01,.127,graphite,0,.455,.256);
    box(.243,.013,.039,steel,0,.472,.253);
    for(const x of [-.109,.109])box(.027,.016,.039,rim,x,.463,.253);
    for(let i=0;i<4;i++)box(.211,.007,.027,cast,-.29,.457,-.12+i*.062);
    box(.204,.006,.096,brass,.274,.459,-.198);
    box(.053,.008,.098,graphite,.324,.46,-.198);
    for(const x of [-.55,.55])for(const z of [-.434,.434])fastener(x,.410,z);
  }else{
    for(const piece of scenerySlabPieces(variant))parts.push(piece.geo.clone().rotateY(piece.yaw).translate(piece.center.x,piece.center.y,piece.center.z));
  }
  const g=mergeGeometries(parts,false)!;
  for(const part of parts)part.dispose();
  g.computeBoundingBox();g.computeBoundingSphere();
  return g;
}
