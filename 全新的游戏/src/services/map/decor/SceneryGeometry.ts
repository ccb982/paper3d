// Low-profile set dressing: original geometry, matte vertex colors, no texture or shader allocation.
import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export function buildSceneryGeometry(type:string):THREE.BufferGeometry {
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
    // Isolated collapsed stone plates: a few large facets, not dozens of pebbles.
    bevel(1.31,.18,.75,0x928c7e,-.16,0,.02,.17);
    bevel(.87,.14,.65,0xa09b8f,.30,.13,-.12,-.26);
    bevel(.56,.12,.44,0x77796f,.51,0,.35,.48);
    bevel(.43,.085,.32,0x999284,-.60,0,-.36,-.33);
  }
  const g=mergeGeometries(parts,false)!;
  for(const part of parts)part.dispose();
  g.computeBoundingBox();g.computeBoundingSphere();
  return g;
}
