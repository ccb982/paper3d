import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {createRelayModelParts,type RelayStyle,type RelayModelState} from './RelayBeaconModel';

type Motion='rotor'|'jitter'|'core'|'halo'|'orbit'|'lantern'|'bell';
type Moving={geometry:THREE.BufferGeometry;pivot:THREE.Vector3;motion:Motion;phase:number};
export interface RelayIdleModel{body:THREE.BufferGeometry;moving:Moving[]}
type Rule={match:RegExp;motion:Motion;pivot?:THREE.Vector3};
const v=(x:number,y:number,z:number)=>new THREE.Vector3(x,y,z);
function rules(style:RelayStyle,state:RelayModelState):Rule[]{
  if(style==='tech')return state==='intact'?
    [{match:/^(antenna-|tip-|head$|head-cap$)/,motion:'rotor',pivot:v(0,2.65,0)}]:
    [{match:/^(antenna-broken-|antenna-rail-loose|tip-loose)/,motion:'jitter',pivot:v(.48,1.35,.04)}];
  if(style==='arcane')return [
    {match:/^core$/,motion:state==='intact'?'core':'jitter'},
    {match:/^halo$/,motion:'halo',pivot:state==='intact'?v(0,2.25,0):undefined},
    {match:/^halo-upper$/,motion:'halo',pivot:state==='intact'?v(0,2.8,0):undefined},
    {match:/^shard-orbit-/,motion:'orbit',pivot:v(0,2.42,0)}
  ];
  return [{match:/^lantern($|-)/,motion:'lantern',pivot:v(0,state==='intact'?2.10:1.87,0)},
    ...Array.from({length:4},(_,i)=>({match:new RegExp('^bell-'+i+'$'),motion:'bell' as const})),
    ...(state==='damaged'?[{match:/^roof-finial$/,motion:'jitter' as const}]:[])];
}
/** Cached geometry; nearby towers split only visible mechanical parts, not
 * all repair pieces. Far towers keep the single original static mesh. */
export function buildRelayIdleModel(style:RelayStyle,state:RelayModelState):RelayIdleModel{
  const parts=createRelayModelParts(state,style),remaining=new Set(parts),moving:Moving[]=[];
  for(const rule of rules(style,state)){
    const found=[...remaining].filter(p=>rule.match.test(p.id));
    if(!found.length)continue;
    for(const p of found)remaining.delete(p);
    const geo=mergeGeometries(found.map(p=>p.geometry))!;
    geo.computeBoundingBox();
    const pivot=rule.pivot??geo.boundingBox!.getCenter(new THREE.Vector3());
    geo.translate(-pivot.x,-pivot.y,-pivot.z);geo.computeBoundingSphere();
    moving.push({geometry:geo,pivot,motion:rule.motion,phase:moving.length*1.7});
  }
  const body=mergeGeometries([...remaining].map(p=>p.geometry))!;
  body.computeBoundingBox();body.computeBoundingSphere();
  for(const p of parts)p.geometry.dispose();
  return {body,moving};
}
export function disposeRelayIdleModel(model:RelayIdleModel){
  model.body.dispose();for(const part of model.moving)part.geometry.dispose();
}
export class RelayIdleMotion{
  readonly group=new THREE.Group();
  private pieces:{mesh:THREE.Mesh;part:Moving}[];
  constructor(readonly model:RelayIdleModel,material:THREE.Material,readonly online:boolean){
    this.group.name='relay-idle-motion';
    this.pieces=model.moving.map(part=>{
      const mesh=new THREE.Mesh(part.geometry,material);mesh.position.copy(part.pivot);this.group.add(mesh);return {mesh,part};
    });
  }
  update(t:number){
    for(const {mesh,part} of this.pieces){
      const q=t+part.phase,wave=Math.sin(q*2);
      mesh.position.copy(part.pivot);
      mesh.rotation.set(0,0,0);
      switch(part.motion){
        case 'rotor':mesh.rotation.y=q*.55;break;
        case 'jitter':mesh.rotation.z=Math.sin(q*5)*.035+Math.sin(q*13)*.008;mesh.rotation.x=wave*.025;break;
        case 'core':mesh.rotation.y=q*.72;mesh.position.y+=wave*.065;break;
        case 'halo':mesh.rotation.y=this.online?q*(part.phase?-.36:.4):Math.sin(q*1.8)*.08;mesh.rotation.x=wave*(this.online?.12:.035);mesh.position.y+=wave*.025;break;
        case 'orbit':mesh.rotation.y=-q*.68;mesh.position.y+=wave*.08;break;
        case 'lantern':mesh.rotation.z=wave*(this.online?.055:.095);mesh.rotation.x=Math.cos(q*1.45)*.026;break;
        case 'bell':mesh.rotation.z=Math.sin(q*2.7)*.13;break;
      }
    }
  }
  dispose(){this.group.removeFromParent();this.group.clear();}
}

