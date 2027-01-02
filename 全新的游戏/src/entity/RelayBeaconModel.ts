import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** The repaired and damaged models share named structural assemblies. Static
 * states are merged once; the same builders can provide individual parts to
 * the subsequent repair choreography without allocating meshes per node. */
export type RelayModelState = 'damaged' | 'intact';
export type RelayStyle = 'tech' | 'arcane' | 'chinese';
export const RELAY_STYLES = ['tech','arcane','chinese'] as const;
export function relayStyle(id:string):RelayStyle {
  let h=2166136261;
  for(let i=0;i<id.length;i++)h=Math.imul(h^id.charCodeAt(i),16777619);
  return RELAY_STYLES[(h>>>0)%3];
}
export interface RelayModelPart { id: string; geometry: THREE.BufferGeometry }
const DARK=0x223447, LIGHT=0xc3d6da, MID=0x687d87;
const WORN=0x87969b, CHAR=0x252b2d, STEEL=0x434e55, COPPER=0x9f6743, AMBER=0xe8a236;
const turn=Math.PI/2;

// 4x4 atlas authored by the texture editor, with a small inset to keep mip
// samples inside their own material. Geometry UVs stay stable through animation.
function atlasTile(style:RelayStyle,state:RelayModelState,id:string):number{
  const broken=state==='damaged';
  if(style==='tech'){
    if(/status|warning/.test(id))return 14;
    if(/brace|power-cell|cable-red|wire|spindle|inner/.test(id))return 2;
    if(/shell|collar|tip|head-cap/.test(id))return broken?3:0;
    if(/foundation|mast|frame|antenna|vent|power|bolt|debris/.test(id))return broken?3:1;
    return 1;
  }
  if(style==='arcane'){
    if(/core|shard-orbit|rune/.test(id))return 7;
    if(/halo|fillet|crown|base-rune/.test(id))return 6;
    return broken?5:4;
  }
  if(/roof|tile|eave/.test(id))return broken?13:8;
  if(/lantern-rib|lantern-top|lantern-bottom|finial|bell|base-detail/.test(id))return 6;
  if(/lantern/.test(id))return 11;
  if(/foundation|collar|foot|debris/.test(id))return broken?5:10;
  return broken?12:9;
}
function assignAtlasUv(geo:THREE.BufferGeometry,tile:number){
  const uv=geo.getAttribute('uv') as THREE.BufferAttribute;
  const pos=geo.getAttribute('position'),normal=geo.getAttribute('normal');
  geo.computeBoundingBox();const b=geo.boundingBox!;
  const span=b.getSize(new THREE.Vector3()),safe=(v:number,min:number,size:number)=>Math.max(0,Math.min(1,(v-min)/Math.max(.001,size)));
  // Extruded panels provide local world units rather than normalized UVs.
  let normalized=true;
  for(let i=0;i<uv.count;i++)if(uv.getX(i)<-.0001||uv.getX(i)>1.0001||uv.getY(i)<-.0001||uv.getY(i)>1.0001){normalized=false;break;}
  const tx=tile%4,ty=Math.floor(tile/4),pad=4/256,extent=1-2*pad;
  for(let i=0;i<uv.count;i++){
    let u=uv.getX(i),v=uv.getY(i);
    if(!normalized){
      const nx=Math.abs(normal.getX(i)),ny=Math.abs(normal.getY(i)),nz=Math.abs(normal.getZ(i));
      if(ny>=nx&&ny>=nz){u=safe(pos.getX(i),b.min.x,span.x);v=safe(pos.getZ(i),b.min.z,span.z);}
      else if(nx>=nz){u=safe(pos.getZ(i),b.min.z,span.z);v=safe(pos.getY(i),b.min.y,span.y);}
      else{u=safe(pos.getX(i),b.min.x,span.x);v=safe(pos.getY(i),b.min.y,span.y);}
    }
    uv.setXY(i,(tx+pad+Math.max(0,Math.min(1,u))*extent)/4,(3-ty+pad+Math.max(0,Math.min(1,v))*extent)/4);
  }
}
function partsBuilder(style:RelayStyle,state:RelayModelState){
  const parts:RelayModelPart[]=[];
  function add(id:string,geometry:THREE.BufferGeometry,color:number,x=0,y=0,z=0,rx=0,ry=0,rz=0){
    // Chamfer the larger structural boxes once at model construction. Tiny
    // bolts/tiles remain simple and all geometry is still merged at rest.
    if(geometry.type==='BoxGeometry'){
      const p=(geometry as THREE.BoxGeometry).parameters;
      const small=Math.min(p.width,p.height,p.depth),large=Math.max(p.width,p.height,p.depth);
      if(small>.08&&large>.40){
        geometry.dispose();geometry=new RoundedBoxGeometry(p.width,p.height,p.depth,1,Math.min(.035,small*.14));
      }
    }
    const geo=geometry.index?geometry.toNonIndexed():geometry;
    if(geo!==geometry)geometry.dispose();
    assignAtlasUv(geo,atlasTile(style,state,id));
    geo.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x,y,z);
    const tint=new THREE.Color(color),rgb=new Float32Array(geo.attributes.position.count*3);
    const pos=geo.attributes.position,normal=geo.attributes.normal;
    for(let i=0;i<pos.count;i++){
      const px=pos.getX(i),py=pos.getY(i),pz=pos.getZ(i),rad=Math.hypot(px,pz);
      // Baked joint/recess shading, independent of time and textures.
      const inward=rad>.09?Math.max(0,-(normal.getX(i)*px+normal.getZ(i)*pz)/rad):0;
      const contact=.12*Math.exp(-Math.max(0,py-.17)*1.8);
      const shade=1-contact-.11*inward-.035*Math.max(0,-normal.getY(i));
      rgb[i*3]=tint.r*shade;rgb[i*3+1]=tint.g*shade;rgb[i*3+2]=tint.b*shade;
    }
    geo.setAttribute('color',new THREE.BufferAttribute(rgb,3));
    parts.push({id,geometry:geo});
  }
  function panel(points:readonly (readonly [number,number])[],thickness=.10){
    const shape=new THREE.Shape();shape.moveTo(...points[0]);
    for(let i=1;i<points.length;i++)shape.lineTo(...points[i]);shape.closePath();
    const g=new THREE.ExtrudeGeometry(shape,{depth:thickness,bevelEnabled:true,bevelThickness:.012,bevelSize:.015,bevelSegments:1,steps:1});
    g.translate(0,0,-thickness/2);return g;
  }
  function cable(id:string,points:readonly THREE.Vector3[],color:number,r=.028){
    add(id,new THREE.TubeGeometry(new THREE.CatmullRomCurve3([...points]),10,r,5,false),color);
  }
  return {parts,add,panel,cable};
}

function createTechParts(state:RelayModelState):RelayModelPart[]{
  const {parts,add,panel,cable}=partsBuilder('tech',state);
  if(state==='intact'){
    add('foundation',new THREE.CylinderGeometry(.93,1.12,.28,8),DARK,0,.05);
    add('collar',new THREE.CylinderGeometry(.78,.93,.22,8),LIGHT,0,.38);
    add('mast',new THREE.CylinderGeometry(.38,.54,1.98,8),DARK,0,1.44);
    add('core-cap',new THREE.CylinderGeometry(.49,.37,.15,8),STEEL,0,2.46);
    add('head',new THREE.CylinderGeometry(.40,.48,.21,8),DARK,0,2.94);
    add('head-cap',new THREE.CylinderGeometry(.34,.4,.12,8),LIGHT,0,3.10);
    for(let i=0;i<4;i++){
      const a=i*turn,x=.55*Math.cos(a),z=-.55*Math.sin(a);
      add('shell-'+i,panel([[-.19,-.72],[.19,-.72],[.29,-.40],[.20,.51],[.11,.72],[-.11,.72],[-.20,.51],[-.29,-.40]],.16),LIGHT,x,1.30,z,0,a+turn);
      add('frame-'+i,new THREE.BoxGeometry(.12,1.82,.15),STEEL,.34*Math.cos(a),1.42,-.34*Math.sin(a),0,a);
      add('brace-'+i,new THREE.BoxGeometry(.34,.12,.22),MID,x,.78,z,0,a+turn);
      add('status-'+i,new THREE.BoxGeometry(.23,.085,.025),0x53b5a1,.65*Math.cos(a),1.60,-.65*Math.sin(a),0,a+turn);
      add('antenna-'+i,new THREE.BoxGeometry(.13,.91,.13),STEEL,.47*Math.cos(a),2.64,-.47*Math.sin(a),0,a);
      add('tip-'+i,new THREE.BoxGeometry(.23,.26,.22),LIGHT,.47*Math.cos(a),3.03,-.47*Math.sin(a),0,a);
      add('bolt-'+i,new THREE.CylinderGeometry(.067,.067,.065,6),CHAR,.72*Math.cos(a+Math.PI/4),.42,.72*Math.sin(a+Math.PI/4));
      for(let j=0;j<3;j++)add('vent-'+i+'-'+j,new THREE.BoxGeometry(.22,.043,.026),DARK,.65*Math.cos(a),.84+j*.10,-.65*Math.sin(a),0,a+turn);
    }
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

// Arcane waystone: basalt plinth, stone fingers, a faceted mineral core
// and gilded rings. Broken fingers and fractured rings occupy the same site.
function createArcaneParts(state:RelayModelState):RelayModelPart[]{
  const {parts,add,panel}=partsBuilder('arcane',state),broken=state==='damaged';
  const stone=0x3f4759,face=0x9292a9,trim=0xcbac70,deep=0x30334a,crystal=0xaf91f2;
  add('foundation',new THREE.CylinderGeometry(.94,1.13,.30,8),stone,0,.03);
  add('collar',new THREE.CylinderGeometry(.79,.94,.18,8),face,0,.40);
  add('mast',new THREE.CylinderGeometry(.29,.58,broken?.96:1.00,6),deep,0,.49+(broken?.96:1.00)/2);
  for(let i=0;i<8;i++){
    const a=i*Math.PI/4;
    add('base-rune-'+i,new THREE.BoxGeometry(.06,.12,.15),trim,.89*Math.cos(a),.39,.89*Math.sin(a),0,-a,.15);
  }
  for(let i=0;i<4;i++){
    const a=i*turn+Math.PI/4,x=Math.cos(a),z=Math.sin(a),missing=broken&&i===2;
    const h=broken?[1.04,.69,.38,1.38][i]:1.35;
    add('pillar-'+i,panel([[-.26,-h/2],[.26,-h/2],[.20,h*.14],[.10,h/2],[-.10,h*.45],[-.21,h*.12]],.28),
        i===1&&broken?stone:face,x*.48,.49+h/2,z*.48,0,-a+turn,missing?.27:0);
    if(!missing){
      add('fillet-'+i,new THREE.BoxGeometry(.09,h*.66,.08),trim,x*.68,.53+h*.43,z*.68,0,-a+turn);
      add('rune-'+i,new THREE.BoxGeometry(.17,.17,.038),broken?0x6b506c:crystal,x*.77,.52+h*.61,z*.77,0,-a+turn,Math.PI/4);
    }
    if(!broken){
      add('crown-'+i,new THREE.BoxGeometry(.16,.45,.18),trim,x*.58,1.90,z*.58,0,-a+turn,x*.28);
      add('crown-tip-'+i,new THREE.OctahedronGeometry(.17),face,x*.63,2.19,z*.63);
    } else add('shard-'+i,new THREE.TetrahedronGeometry(.20+i*.025),face,x*.79,.52,z*.79,.7+i,.46,1.2);
  }
  const gem=new THREE.OctahedronGeometry(broken?.40:.69);
  gem.scale(.83,broken?1.06:1.13,.83);
  add('core',gem,broken?0x655375:crystal,broken?.20:0,broken?1.79:2.376,broken?.09:0,broken?.45:0,Math.PI/4,broken?-.26:0);
  if(!broken){
    add('halo',new THREE.TorusGeometry(.83,.047,5,32),trim,0,2.25,0,turn);
    add('halo-upper',new THREE.TorusGeometry(.55,.037,5,24),trim,0,2.80,0,turn);
    for(let i=0;i<4;i++){
      const a=i*turn+Math.PI/4;
      add('shard-orbit-'+i,new THREE.OctahedronGeometry(.12),0xcdd1ff,.90*Math.cos(a),2.42+.09*(i%2),.90*Math.sin(a),.24,a,.15);
    }
  }else{
    add('halo',new THREE.TorusGeometry(.55,.047,5,16,Math.PI*1.22),trim,.27,1.32,.29,1.13,.5,.27);
    add('halo-upper',new THREE.TorusGeometry(.28,.043,5,12,Math.PI*.66),trim,-.68,.58,.42,1.45,.3,-.3);
  }
  return parts;
}

// Chinese signal shrine: grey-brick base, cinnabar joinery, jade
// lantern and four swept glazed eaves. Damaged roof has missing faces.
function createChineseParts(state:RelayModelState):RelayModelPart[]{
  const {parts,add,panel,cable}=partsBuilder('chinese',state),broken=state==='damaged';
  const stone=0x626663,light=0xb8b7a6,wood=0x843b2e,woodLight=0xb6694b,glaze=0x345352,gold=0xd2b16b,jade=0x9edbb3;
  add('foundation',new THREE.BoxGeometry(1.94,.32,1.94),stone,0,.04);
  add('collar',new THREE.BoxGeometry(1.66,.22,1.66),light,0,.38);
  add('mast',new THREE.BoxGeometry(.64,broken?.62:.39,.64),wood,0,.49+(broken?.62:.39)/2);
  for(let i=0;i<4;i++){
    const a=i*turn+Math.PI/4,x=.59*Math.cos(a),z=.59*Math.sin(a);
    const h=broken?[1.35,.73,1.59,1.06][i]:1.70;
    add('pillar-'+i,new THREE.BoxGeometry(.16,h,.16),i===1&&broken?0x5a3630:woodLight,x,.49+h/2,z,0,a,broken&&i===1?.20:0);
    add('foot-'+i,new THREE.BoxGeometry(.27,.18,.27),stone,x,.58,z,0,a);
    add('bracket-'+i,new THREE.BoxGeometry(.38,.14,.20),wood,x,.50+h,z,0,a);
    const v=i*turn;
    add('base-detail-'+i,new THREE.BoxGeometry(.74,.09,.035),gold,.84*Math.cos(v),.37,-.84*Math.sin(v),0,v+turn);
    if(!broken){
      add('beam-'+i,new THREE.BoxGeometry(1.12,.14,.14),woodLight,.47*Math.cos(v),2.08,-.47*Math.sin(v),0,v+turn);
      add('lattice-'+i,new THREE.BoxGeometry(.045,.69,.035),gold,.43*Math.cos(v),1.49,-.43*Math.sin(v),0,v+turn);
    }else add('debris-'+i,new THREE.BoxGeometry(.24,.12,.35),glaze,.73*Math.cos(v),.56,-.73*Math.sin(v),.09,v,.19);
  }
  add('lantern-bottom',new THREE.CylinderGeometry(.31,.38,.17,8),gold,0,broken?1.20:1.12);
  add('lantern',new THREE.CylinderGeometry(.32,.32,broken?.48:.73,8),broken?0x52665d:jade,broken?.11:0,broken?1.49:1.57,0,0,0,broken?.19:0);
  add('lantern-top',new THREE.CylinderGeometry(.39,.31,.18,8),gold,0,broken?1.81:2.02);
  for(let i=0;i<8;i++){
    const a=i*Math.PI/4;
    if(broken&&i%3===0)continue;
    add('lantern-rib-'+i,new THREE.BoxGeometry(.035,broken?.48:.73,.045),gold,.33*Math.cos(a),broken?1.49:1.57,.33*Math.sin(a),0,-a);
  }
  for(let i=0;i<4;i++){
    const a=i*turn,damaged=broken&&i!==2;
    if(broken&&i===1)continue;
    const y=broken?(i===2?1.94:1.63):2.47;
    const r=broken?(damaged?.66:.54):.56;
    const pitch=broken?(damaged?-1.23:-1.0):-1.0;
    const coords=damaged?[[-.92,-.48],[.88,-.48],[.39,.08],[-.06,.30],[-.46,.09]] as const:[[-1.02,-.50],[1.02,-.50],[.22,.54],[-.22,.54]] as const;
    add('roof-'+i,panel(coords,.125),glaze,r*Math.sin(a),y,r*Math.cos(a),pitch,a,broken&&damaged?.22:0);
    if(!broken){
      const v=(x:number,h:number,z:number)=>new THREE.Vector3(x*Math.cos(a)+z*Math.sin(a),h,-x*Math.sin(a)+z*Math.cos(a));
      for(let j=-3;j<=3;j++){
        const k=j/3;
        cable('tile-'+i+'-'+j,[v(k*.95,2.27,1.00),v(k*.66,2.40,.77),v(k*.30,2.66,.38),v(k*.19,2.81,.17)],0x526d65,.038);
      }
      cable('eave-'+i,[v(-1.05,2.35,1.04),v(-.78,2.19,1.02),v(0,2.14,1.07),v(.78,2.19,1.02),v(1.05,2.35,1.04)],glaze,.07);
      const bell=v(.82,2.05,.82);
      add('bell-'+i,new THREE.CylinderGeometry(.045,.085,.13,6),gold,bell.x,bell.y,bell.z);
    }
  }
  if(!broken){
    add('roof-collar',new THREE.CylinderGeometry(.22,.39,.20,4,1,false,Math.PI/4),glaze,0,2.80);
    add('roof-finial',new THREE.CylinderGeometry(.13,.20,.28,6),gold,0,2.98);
    add('finial-tip',new THREE.OctahedronGeometry(.10),jade,0,3.06);
  }else add('roof-finial',new THREE.CylinderGeometry(.13,.20,.26,6),gold,.68,.63,.23,0,0,1.3);
  return parts;
}

export function createRelayModelParts(state:RelayModelState,style:RelayStyle='tech'):RelayModelPart[]{
  return style==='arcane'?createArcaneParts(state):style==='chinese'?createChineseParts(state):createTechParts(state);
}

/** One cached static draw mesh per model state. */
export function buildRelayModel(state:RelayModelState,style:RelayStyle='tech'):THREE.BufferGeometry{
  const parts=createRelayModelParts(state,style);
  const geometry=mergeGeometries(parts.map(p=>p.geometry))!;
  for(const p of parts)p.geometry.dispose();
  geometry.computeBoundingBox();geometry.computeBoundingSphere();
  return geometry;
}
