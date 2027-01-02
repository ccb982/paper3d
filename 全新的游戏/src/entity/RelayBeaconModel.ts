import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {RELAY_SIZE_SCALE} from '../config/relayGeometry';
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

// Optical material and texture family are independent. IOR is dielectric;
// the metalness workflow uses the existing base tint as the conductor F0.
export type RelaySurfaceProfile={tile:number;roughness:number;metalness:number;ior:number;repeat:number;single?:boolean};
const surface=(tile:number,roughness:number,metalness:number,ior:number,repeat:number,single=false):RelaySurfaceProfile=>({tile,roughness,metalness,ior,repeat,single});
export const RELAY_SURFACES={
  armor:surface(0,.43,.30,1.49,1,true),
  steel:surface(1,.42,.76,1.50,.85),
  copper:surface(1,.39,.85,1.50,.65),
  gold:surface(6,.38,.80,1.50,.65),
  damaged:surface(7,.78,.16,1.49,1,true),
  oxidizedSteel:surface(1,.76,.24,1.50,.85),
  agedCopper:surface(1,.72,.25,1.50,.65),
  paintedFrame:surface(0,.66,.04,1.50,1,true),
  stone:surface(2,.94,0,1.48,.80),
  carvedStone:surface(6,.90,0,1.51,.95),
  timber:surface(3,.67,.015,1.47,.86),
  lacquer:surface(3,.47,.015,1.52,.86),
  glaze:surface(4,.49,0,1.53,.72),
  crystal:surface(5,.19,.015,1.65,1,true),
  jade:surface(5,.36,.015,1.66,1,true),
  indicator:surface(0,.34,.015,1.48,1,true),
} as const;
export function relayMaterialFor(style:RelayStyle,state:RelayModelState,id:string):RelaySurfaceProfile{
  const p=RELAY_SURFACES,broken=state==='damaged';
  if(style==='tech'){
    if(/status|warning/.test(id))return p.indicator;
    if(broken){
      // Exposed salvage has paint, oxide and dust rather than a bare mirror
      // finish. The world has no reflection probe, so keep real dark recesses
      // local and let the broad coated faces respond to sky irradiance.
      if(/brace|power-cell|cable-red|wire|spindle|broken-inner/.test(id))return p.agedCopper;
      if(/shell|collar-plate|tip|debris/.test(id))return p.damaged;
      if(/foundation-sector|mast-lower|antenna-broken-housing|power-pack$|power-cable-dark/.test(id))return p.paintedFrame;
      return p.oxidizedSteel;
    }
    if(/brace|power-cell|cable-red|wire|spindle|inner/.test(id))return p.copper;
    if(/shell|collar|tip|head-cap/.test(id))return p.armor;
    return p.steel;
  }
  if(style==='arcane'){
    if(/core|shard-orbit|rune/.test(id))return p.crystal;
    if(/halo|fillet|crown|base-rune/.test(id))return p.gold;
    if(/pillar|stone/.test(id))return broken?p.stone:p.carvedStone;
    return p.stone;
  }
  if(/lantern-rib|lantern-top|lantern-bottom|finial|bell|base-detail/.test(id))return p.gold;
  if(/roof|tile|eave|debris-tile/.test(id))return p.glaze;
  if(/lantern/.test(id))return p.jade;
  if(/foundation|collar|foot|debris/.test(id))return p.stone;
  return broken?p.timber:p.lacquer;
}
// UVs are unwrapped material coordinates; the shader samples the selected
// tile with explicit derivatives. Large stone- and wood-faces repeat at a
// fixed physical texel density rather than stretching one big image.
function assignAtlasUv(geo:THREE.BufferGeometry,profile:RelaySurfaceProfile,sourceType:string,id:string){
  const uv=geo.getAttribute('uv') as THREE.BufferAttribute,pos=geo.attributes.position,normal=geo.attributes.normal;
  geo.computeBoundingBox();const b=geo.boundingBox!,span=b.getSize(new THREE.Vector3());
  const safe=(v:number,min:number,size:number)=>Math.max(0,Math.min(1,(v-min)/Math.max(.001,size)));
  const units=RELAY_SIZE_SCALE/profile.repeat;
  let hash=0;for(let i=0;i<id.length;i++)hash=Math.imul(hash,31)+id.charCodeAt(i)|0;
  const offset=(hash>>>0)%71/71;
  let normalized=true;
  for(let i=0;i<uv.count;i++)if(uv.getX(i)<-.0001||uv.getX(i)>1.0001||uv.getY(i)<-.0001||uv.getY(i)>1.0001){normalized=false;break;}
  const planar=/Box|Extrude/.test(sourceType)||!normalized;
  const data=new Float32Array(pos.count*4);
  for(let i=0;i<uv.count;i++){
    let u=uv.getX(i),v=uv.getY(i),du=Math.max(span.x,span.z),dv=span.y;
    if(planar){
      const nx=Math.abs(normal.getX(i)),ny=Math.abs(normal.getY(i)),nz=Math.abs(normal.getZ(i));
      if(ny>=nx&&ny>=nz){u=safe(pos.getX(i),b.min.x,span.x);v=safe(pos.getZ(i),b.min.z,span.z);du=span.x;dv=span.z;}
      else if(nx>=nz){u=safe(pos.getZ(i),b.min.z,span.z);v=safe(pos.getY(i),b.min.y,span.y);du=span.z;dv=span.y;}
      else{u=safe(pos.getX(i),b.min.x,span.x);v=safe(pos.getY(i),b.min.y,span.y);du=span.x;dv=span.y;}
    }else if(/Cylinder|Torus/.test(sourceType)){du*=Math.PI;dv=Math.max(dv,.25);}
    if(profile.single)uv.setXY(i,.002+.996*u,.002+.996*v);
    else uv.setXY(i,u*Math.max(.12,du*units)+offset,v*Math.max(.12,dv*units)+offset*.37);
    data.set([profile.tile,profile.roughness,profile.metalness,profile.ior],i*4);
  }
  geo.setAttribute('relaySurface',new THREE.BufferAttribute(data,4));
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
    const sourceType=geometry.type;
    const geo=geometry.index?geometry.toNonIndexed():geometry;
    if(geo!==geometry)geometry.dispose();
    assignAtlasUv(geo,relayMaterialFor(style,state,id),sourceType,id);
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
  add('foundation-core',new THREE.CylinderGeometry(.69,.91,.24,8),0x59676c,0,.04);
  for(let i=0;i<8;i++){
    const a=i*Math.PI/4+.025,b=(i+1)*Math.PI/4-.025;
    const outer=i===1?.78:i===2?.90:1.12,inner=.36;
    const wedge=panel([[inner*Math.cos(a),inner*Math.sin(a)],[outer*Math.cos(a),outer*Math.sin(a)],[outer*Math.cos(b),outer*Math.sin(b)],[inner*Math.cos(b),inner*Math.sin(b)]],.22);
    const lift=i===1?.025:i===4?.06:0;
    add('foundation-sector-'+i,wedge,i===1||i===2?0x879497:0x637680,0,.16+lift,0,-turn,0,i===1?.1:0);
  }
  // Fixed broken collar, opened on one side to reveal machinery.
  add('collar-inner',new THREE.CylinderGeometry(.51,.68,.17,8),0x8a999e,0,.36);
  for(let i=0;i<4;i++){
    const a=i*turn;if(i===1)continue;
    add('collar-plate-'+i,new THREE.BoxGeometry(.33,.13,.54),0xaebbb9,.59*Math.cos(a),.41,-.59*Math.sin(a),0,a,i===2?.12:0);
  }
  // Main shaft is actually torn open and short of its former antenna height.
  add('mast-lower',new THREE.CylinderGeometry(.31,.44,1.05,8),0x768c98,0,.99);
  add('mast-exposed',new THREE.CylinderGeometry(.205,.25,.66,8),0xa5b0b1,0,1.72);
  add('core-cap',new THREE.CylinderGeometry(.21,.24,.14,6),0x535e62,0,2.10);
  add('broken-spindle',new THREE.CylinderGeometry(.065,.09,.32,6),0xb2a287,0,2.09);
  // Three supporting rails; the fourth is ripped free. Ends have different heights.
  for(let i=0;i<4;i++){
    const a=i*turn,x=.32*Math.cos(a),z=-.32*Math.sin(a);
    if(i===1)continue;
    const h=[1.75,0,1.46,1.15][i];
    add('frame-'+i,new THREE.BoxGeometry(.10,h,.13),0x9aa9ad,x,.40+h/2,z,0,a);
    add('brace-'+i,new THREE.BoxGeometry(.22,.12,.17),0xb88a5e,x,.79,z,0,a);
  }
  // Thick torn exterior panels, with asymmetric edges instead of noisy texture.
  const jagged=[[-.17,-.70],[.17,-.70],[.17,.21],[.055,.38],[-.045,.24],[-.17,.43]] as const;
  const torn=[[-.18,-.68],[.13,-.68],[.18,-.46],[.06,-.18],[.16,.28],[-.06,.62],[-.18,.48]] as const;
  add('shell-0',panel(jagged,.15),0xc1c7c1,.48,1.10,0,0,turn,.11);
  add('shell-2',panel(torn,.14),0xbecac9,-.48,1.08,0,0,-turn,-.13);
  add('shell-3',panel([[-.17,-.54],[.18,-.54],[.17,.05],[-.01,.27],[-.17,.12]],.13),0xb3bcbc,0,.96,.49,.15,0,-.11);
  // Missing face reveals capacitor pack, heat sink, fasteners and service ports.
  add('power-pack',new THREE.BoxGeometry(.31,.64,.15),0x4e646b,0,1.22,-.34);
  add('power-pack-housing',new THREE.BoxGeometry(.26,.38,.18),0x9ba6a5,0,1.23,-.43);
  add('power-cell',new THREE.BoxGeometry(.19,.23,.075),0xc09157,0,1.23,-.54);
  for(let j=0;j<5;j++)add('heat-fin-'+j,new THREE.BoxGeometry(.29,.035,.09),0x99a8ad,0,.94+j*.09,-.56);
  // Cracked antenna detached and slumped beside the core; dark open end and
  // internal copper rods distinguish real structural failure from a recolor.
  add('antenna-broken-housing',new THREE.CylinderGeometry(.27,.29,.91,8,1,true),0x92a6ac,.61,1.72,.07,0,.14,-.43);
  add('antenna-broken-end',new THREE.CylinderGeometry(.255,.255,.06,8),0x465157,.80,2.14,.07,0,0,-.43);
  add('antenna-broken-inner',new THREE.CylinderGeometry(.09,.10,1.05,6),0xb88a5e,.59,1.75,.07,0,0,-.43);
  add('antenna-rail-loose',new THREE.BoxGeometry(.15,.76,.14),0xafbcb9,.81,1.57,.21,0,.12,-.5);
  add('tip-loose',panel([[-.14,-.13],[.14,-.13],[.15,.10],[.02,.16],[-.14,.07]],.13),0xc2c7be,.87,2.11,.07,0,0,-.5);
  // Hanging cables and copper wire ends. Geometry is baked, never simulated in the idle state.
  const v=(x:number,y:number,z:number)=>new THREE.Vector3(x,y,z);
  cable('power-cable-red',[v(.05,1.98,-.16),v(.30,1.73,-.47),v(.61,1.43,-.31),v(.60,1.69,.04)],0xc07e42,.036);
  cable('power-cable-dark',[v(-.16,1.83,-.19),v(-.31,1.50,-.51),v(-.19,1.01,-.46),v(.05,.93,-.43)],0x596a6b,.039);
  cable('loose-wire',[v(.13,1.59,-.22),v(.28,1.16,-.62),v(.24,.72,-.61),v(.39,.59,-.41)],0xc99764,.023);
  // Recognizably matching shards rest on the footprint; all are ready to be
  // associated with intact shell/antenna assemblies during the next animation pass.
  add('shell-1',panel([[-.18,-.34],[.18,-.34],[.17,.05],[-.045,.24],[-.18,.12]],.11),0xb5bfb9,.73,.40,-.36,-1.20,.38,.12);
  add('debris-panel',panel([[-.23,-.18],[.13,-.18],[.21,.02],[.07,.18],[-.19,.12]],.12),0x899c9f,-.69,.34,.43,-1.42,-.24,.10);
  add('debris-tip',new THREE.BoxGeometry(.19,.14,.38),0x9aaeb1,.40,.37,.75,.09,.73,.16);
  for(let i=0;i<4;i++){
    const a=i*turn+Math.PI/4;
    add('bolt-'+i,new THREE.CylinderGeometry(.061,.067,.065,6),CHAR,.72*Math.cos(a),.42,.72*Math.sin(a));
  }
  // Old warning stripe chipped at both ends; no painted random grain.
  add('warning-stripe-a',new THREE.BoxGeometry(.075,.25,.023),0xd6ab59,-.08,.56,-.59,0,0,-.52);
  add('warning-stripe-b',new THREE.BoxGeometry(.075,.25,.023),0xd6ab59,.08,.56,-.59,0,0,-.52);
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

// The ceramic shell is a true swept hip roof. An overlap step on each
// tile course and curved roll profile make roof tiles read as pottery, not
// floating tubes or a second printed grid. All strips in a course merge.
function chineseRoofPatch(u0:number,u1:number,t0:number,t1:number,roll:boolean,thickness:number,broken:boolean,nu=6,nt=3):THREE.BufferGeometry{
  const positions:number[]=[],uvs:number[]=[],indices:number[]=[];
  const n=(nu+1)*(nt+1);
  const point=(u:number,t:number,q:number,along:number,bottom:boolean)=>{
    const r=1.04-.84*t;
    const corner=.15*Math.pow(Math.abs(u),4)*Math.pow(1-t,2);
    const baseY=2.14+.67*Math.pow(t,1.48)+corner;
    // Tile bodies sit over the roof deck. The eave edge is slightly raised
    // and the upper course overlaps the lower one along the water flow.
    const relief=roll?(.025+.057*Math.pow(Math.sin(Math.PI*q),1.35)+.026*(1-along)):0;
    let y=baseY+relief-(bottom?thickness:0);
    if(broken)y-=.65;
    return [u*r,y,r];
  };
  for(let layer=0;layer<2;layer++)for(let j=0;j<=nt;j++)for(let i=0;i<=nu;i++){
    const q=i/nu,v=j/nt,u=THREE.MathUtils.lerp(u0,u1,q),t=THREE.MathUtils.lerp(t0,t1,v);
    positions.push(...point(u,t,q,v,layer===1));uvs.push(q,v);
  }
  for(let j=0;j<nt;j++)for(let i=0;i<nu;i++){
    const a=j*(nu+1)+i,b=a+1,c=a+nu+1,d=c+1;
    indices.push(a,b,c,b,d,c,a+n,c+n,b+n,b+n,c+n,d+n);
  }
  const edge=(a:number,b:number)=>indices.push(a,a+n,b,b,a+n,b+n);
  for(let i=0;i<nu;i++){edge(i,i+1);edge(nt*(nu+1)+i+1,nt*(nu+1)+i);}
  for(let j=0;j<nt;j++){edge((j+1)*(nu+1),j*(nu+1));edge(j*(nu+1)+nu,(j+1)*(nu+1)+nu);}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));g.setIndex(indices);g.computeVertexNormals();return g;
}

// Chinese signal shrine: grey-brick base, cinnabar joinery, jade
// lantern and four swept glazed eaves. Damaged roof has missing faces.
function createChineseParts(state:RelayModelState):RelayModelPart[]{
  const {parts,add,panel,cable}=partsBuilder('chinese',state),broken=state==='damaged';
  const stone=0x96938a,light=0xb9b5a7,wood=0x843b2e,woodLight=0xb6694b,glaze=0x526c64,gold=0xd2b16b,jade=0x9edbb3;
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
    // Broken faces have missing upper courses and a few gaps in the tiles.
    const courses=damaged?3:5,limit=courses/5;
    const transform=(g:THREE.BufferGeometry)=>{if(broken&&damaged)g.rotateZ(i===0?.065:-.065).translate(0,-.10,.06);return g;};
    add('roof-'+i,transform(chineseRoofPatch(-1,1,0,limit,false,.10,broken,12,8)),0x394c48,0,0,0,0,a);
    for(let row=0;row<courses;row++){
      const tiles:THREE.BufferGeometry[]=[];
      const t0=row/5,t1=Math.min(limit,(row+1)/5+.035);
      for(let col=0;col<9;col++){
        if(damaged&&((row===2&&(col===0||col===7))||(row===1&&col===4)))continue;
        const left=-1+2*col/9,right=-1+2*(col+1)/9;
        tiles.push(chineseRoofPatch(left+.006,right-.006,t0,t1,true,.036,broken,6,3));
      }
      const merged=mergeGeometries(tiles)!;for(const g of tiles)g.dispose();
      add('tile-'+i+'-'+row,transform(merged),row%2?0x627d70:0x59766b,0,0,0,0,a);
    }
    if(!broken){
      const v=(x:number,h:number,z:number)=>new THREE.Vector3(x*Math.cos(a)+z*Math.sin(a),h,-x*Math.sin(a)+z*Math.cos(a));
      // A hip ridge covers the seam between the adjoining swept slopes.
      cable('eave-'+i,[v(1.04,2.33,1.04),v(.80,2.41,.80),v(.52,2.58,.52),v(.20,2.83,.20)],0x667d70,.039);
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
