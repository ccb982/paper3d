import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** The repaired and damaged models share named structural assemblies. Static
 * states are merged once; the same builders can provide individual parts to
 * the subsequent repair choreography without allocating meshes per node. */
export type RelayModelState = 'damaged' | 'intact';
export interface RelayModelPart { id: string; geometry: THREE.BufferGeometry }
const DARK=0x223447, LIGHT=0xc3d6da, MID=0x687d87;
const WORN=0x87969b, CHAR=0x252b2d, STEEL=0x434e55, COPPER=0x9f6743, AMBER=0xe8a236;
const turn=Math.PI/2;

function partsBuilder(){
  const parts:RelayModelPart[]=[];
  function add(id:string,geometry:THREE.BufferGeometry,color:number,x=0,y=0,z=0,rx=0,ry=0,rz=0){
    const geo=geometry.index?geometry.toNonIndexed():geometry;
    if(geo!==geometry)geometry.dispose();
    geo.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x,y,z);
    const tint=new THREE.Color(color),rgb=new Float32Array(geo.attributes.position.count*3);
    for(let i=0;i<rgb.length;i+=3)tint.toArray(rgb,i);
    geo.setAttribute('color',new THREE.BufferAttribute(rgb,3));
    parts.push({id,geometry:geo});
  }
  function panel(points:readonly (readonly [number,number])[],thickness=.10){
    const shape=new THREE.Shape();shape.moveTo(...points[0]);
    for(let i=1;i<points.length;i++)shape.lineTo(...points[i]);shape.closePath();
    const g=new THREE.ExtrudeGeometry(shape,{depth:thickness,bevelEnabled:false,steps:1});
    g.translate(0,0,-thickness/2);return g;
  }
  function cable(id:string,points:readonly THREE.Vector3[],color:number,r=.028){
    add(id,new THREE.TubeGeometry(new THREE.CatmullRomCurve3([...points]),10,r,5,false),color);
  }
  return {parts,add,panel,cable};
}

export function createRelayModelParts(state:RelayModelState):RelayModelPart[]{
  const {parts,add,panel,cable}=partsBuilder();
  if(state==='intact'){
    add('foundation',new THREE.CylinderGeometry(.86,1.12,.5,8),DARK,0,.08);
    add('collar',new THREE.CylinderGeometry(.7,.8,.2,8),LIGHT,0,.39);
    add('mast',new THREE.CylinderGeometry(.31,.48,2.55,8),DARK,0,1.65);
    for(let i=0;i<4;i++){
      const a=i*turn,x=.51*Math.cos(a),z=-.51*Math.sin(a);
      add('shell-'+i,new THREE.BoxGeometry(.34,1.7,.28),LIGHT,x,1.32,z,0,a);
      add('status-'+i,new THREE.BoxGeometry(.4,.2,.33),AMBER,x,1.87,z,0,a);
      add('antenna-'+i,new THREE.BoxGeometry(.19,1.2,.17),DARK,.5*Math.cos(a),2.47,-.5*Math.sin(a),0,a);
      add('tip-'+i,new THREE.BoxGeometry(.23,.28,.22),LIGHT,.5*Math.cos(a),3.02,-.5*Math.sin(a),0,a);
    }
    add('head',new THREE.CylinderGeometry(.44,.32,.14,8),LIGHT,0,2.94);
    return parts;
  }

  // Cracked octagonal concrete/metal footing. The missing slice exposes the
  // lower frame; broad irregular seams read cleanly from the game camera.
  add('foundation-core',new THREE.CylinderGeometry(.69,.91,.24,8),CHAR,0,.04);
  for(let i=0;i<8;i++){
    const a=i*Math.PI/4+.025,b=(i+1)*Math.PI/4-.025;
    const outer=i===1?.78:i===2?.90:1.12,inner=.36;
    const wedge=panel([[inner*Math.cos(a),inner*Math.sin(a)],[outer*Math.cos(a),outer*Math.sin(a)],[outer*Math.cos(b),outer*Math.sin(b)],[inner*Math.cos(b),inner*Math.sin(b)]],.22);
    const lift=i===1?.025:i===4?.06:0;
    add('foundation-sector-'+i,wedge,i===1||i===2?STEEL:0x34434a,0,.16+lift,0,-turn,0,i===1?.1:0);
  }
  // Fixed broken collar, opened on one side to reveal machinery.
  add('collar-inner',new THREE.CylinderGeometry(.51,.68,.17,8),STEEL,0,.36);
  for(let i=0;i<4;i++){
    const a=i*turn;if(i===1)continue;
    add('collar-plate-'+i,new THREE.BoxGeometry(.33,.13,.54),WORN,.59*Math.cos(a),.41,-.59*Math.sin(a),0,a,i===2?.12:0);
  }
  // Main shaft is actually torn open and short of its former antenna height.
  add('mast-lower',new THREE.CylinderGeometry(.31,.44,1.05,8),DARK,0,.99);
  add('mast-exposed',new THREE.CylinderGeometry(.205,.25,.66,8),STEEL,0,1.72);
  add('core-cap',new THREE.CylinderGeometry(.21,.24,.14,6),CHAR,0,2.10);
  add('broken-spindle',new THREE.CylinderGeometry(.065,.09,.32,6),MID,0,2.09);
  // Three supporting rails; the fourth is ripped free. Ends have different heights.
  for(let i=0;i<4;i++){
    const a=i*turn,x=.32*Math.cos(a),z=-.32*Math.sin(a);
    if(i===1)continue;
    const h=[1.75,0,1.46,1.15][i];
    add('frame-'+i,new THREE.BoxGeometry(.10,h,.13),STEEL,x,.40+h/2,z,0,a);
    add('brace-'+i,new THREE.BoxGeometry(.22,.12,.17),COPPER,x,.79,z,0,a);
  }
  // Thick torn exterior panels, with asymmetric edges instead of noisy texture.
  const jagged=[[-.17,-.70],[.17,-.70],[.17,.21],[.055,.38],[-.045,.24],[-.17,.43]] as const;
  const torn=[[-.18,-.68],[.13,-.68],[.18,-.46],[.06,-.18],[.16,.28],[-.06,.62],[-.18,.48]] as const;
  add('shell-0',panel(jagged,.15),WORN,.48,1.10,0,0,turn,.11);
  add('shell-2',panel(torn,.14),0xa4aca9,-.48,1.08,0,0,-turn,-.13);
  add('shell-3',panel([[-.17,-.54],[.18,-.54],[.17,.05],[-.01,.27],[-.17,.12]],.13),WORN,0,.96,.49,.15,0,-.11);
  // Missing face reveals capacitor pack, heat sink, fasteners and service ports.
  add('power-pack',new THREE.BoxGeometry(.31,.64,.15),CHAR,0,1.22,-.34);
  add('power-pack-housing',new THREE.BoxGeometry(.26,.38,.18),STEEL,0,1.23,-.43);
  add('power-cell',new THREE.BoxGeometry(.19,.23,.075),COPPER,0,1.23,-.54);
  for(let j=0;j<5;j++)add('heat-fin-'+j,new THREE.BoxGeometry(.29,.035,.09),MID,0,.94+j*.09,-.56);
  // Cracked antenna detached and slumped beside the core; dark open end and
  // internal copper rods distinguish real structural failure from a recolor.
  add('antenna-broken-housing',new THREE.CylinderGeometry(.27,.29,.91,8,1,true),DARK,.61,1.72,.07,0,.14,-.43);
  add('antenna-broken-end',new THREE.CylinderGeometry(.255,.255,.06,8),CHAR,.80,2.14,.07,0,0,-.43);
  add('antenna-broken-inner',new THREE.CylinderGeometry(.09,.10,1.05,6),COPPER,.59,1.75,.07,0,0,-.43);
  add('antenna-rail-loose',new THREE.BoxGeometry(.15,.76,.14),WORN,.81,1.57,.21,0,.12,-.5);
  add('tip-loose',panel([[-.14,-.13],[.14,-.13],[.15,.10],[.02,.16],[-.14,.07]],.13),WORN,.87,2.11,.07,0,0,-.5);
  // Hanging cables and copper wire ends. Geometry is baked, never simulated in the idle state.
  const v=(x:number,y:number,z:number)=>new THREE.Vector3(x,y,z);
  cable('power-cable-red',[v(.05,1.98,-.16),v(.30,1.73,-.47),v(.61,1.43,-.31),v(.60,1.69,.04)],COPPER,.036);
  cable('power-cable-dark',[v(-.16,1.83,-.19),v(-.31,1.50,-.51),v(-.19,1.01,-.46),v(.05,.93,-.43)],CHAR,.039);
  cable('loose-wire',[v(.13,1.59,-.22),v(.28,1.16,-.62),v(.24,.72,-.61),v(.39,.59,-.41)],COPPER,.023);
  // Recognizably matching shards rest on the footprint; all are ready to be
  // associated with intact shell/antenna assemblies during the next animation pass.
  add('shell-1',panel([[-.18,-.34],[.18,-.34],[.17,.05],[-.045,.24],[-.18,.12]],.11),WORN,.73,.40,-.36,-1.20,.38,.12);
  add('debris-panel',panel([[-.23,-.18],[.13,-.18],[.21,.02],[.07,.18],[-.19,.12]],.12),STEEL,-.69,.34,.43,-1.42,-.24,.10);
  add('debris-tip',new THREE.BoxGeometry(.19,.14,.38),MID,.40,.37,.75,.09,.73,.16);
  for(let i=0;i<4;i++){
    const a=i*turn+Math.PI/4;
    add('bolt-'+i,new THREE.CylinderGeometry(.061,.067,.065,6),CHAR,.72*Math.cos(a),.42,.72*Math.sin(a));
  }
  // Old warning stripe chipped at both ends; no painted random grain.
  add('warning-stripe-a',new THREE.BoxGeometry(.075,.25,.023),0xa77c43,-.08,.56,-.59,0,0,-.52);
  add('warning-stripe-b',new THREE.BoxGeometry(.075,.25,.023),0xa77c43,.08,.56,-.59,0,0,-.52);
  return parts;
}

/** One cached static draw mesh per model state. */
export function buildRelayModel(state:RelayModelState):THREE.BufferGeometry{
  const parts=createRelayModelParts(state);
  const geometry=mergeGeometries(parts.map(p=>p.geometry))!;
  for(const p of parts)p.geometry.dispose();
  geometry.computeBoundingBox();geometry.computeBoundingSphere();
  return geometry;
}
