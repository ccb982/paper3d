import * as THREE from 'three';
import { buildRelayModel, relayStyle, RELAY_STYLES, type RelayStyle } from './RelayBeaconModel';
import {RELAY_SIZE_SCALE as SIZE} from '../config/relayGeometry';
import {loadRelayMaterialAtlas} from './RelayMaterialAtlas';
import { RelayAssembly } from './RelayAssembly';
import {RelayIdleMotion,buildRelayIdleModel,disposeRelayIdleModel} from './RelayIdleModel';
import type {FxRuntime,FxStudioHandle} from '../fx';
import type {FxFrame} from '../fx/runtime/FxFrame';
import {TIER_PROMOTE_DIST,TIER_DEMOTE_DIST} from '../services/visibility';
import {MOBILE_RUNTIME} from '../platform/RuntimeBudget';
import type { RelayNode } from '../systems/world/RelayRepair';
import type {EntityManager} from './EntityManager';
import {FixedSiteBody,type SiteBox} from './FixedSiteBody';

// The pedestal and antenna housing are solid. The animated floating signal is not.
const RELAY_BOXES:readonly SiteBox[]=[
  {x:0,y:.16,z:0,hx:.98,hy:.33,hz:.98}, // octagonal foot, top .49
  {x:0,y:1.825,z:0,hx:.62,hy:1.335,hz:.62}, // column and antenna, top 3.16
];

// The damaged mast is genuinely shorter; keep collision aligned with the model.
const DAMAGED_TOP=2.25;
export const RELAY_DAMAGED_TOP=DAMAGED_TOP*SIZE;
const DAMAGED_BOXES:readonly SiteBox[]=[
  {x:0,y:.16,z:0,hx:.98,hy:.33,hz:.98},
  {x:0,y:1.37,z:0,hx:.49,hy:DAMAGED_TOP-1.37,hz:.49},
  {x:.68,y:1.71,z:.07,hx:.31,hy:.54,hz:.29}, // detached, leaning antenna housing
];

const CHINESE_INTACT:readonly SiteBox[]=[
  RELAY_BOXES[0],{x:0,y:1.30,z:0,hx:.61,hy:.81,hz:.61},
  {x:0,y:2.42,z:0,hx:.94,hy:.32,hz:.94},
  {x:0,y:2.95,z:0,hx:.20,hy:.21,hz:.20},
];
const CHINESE_DAMAGED:readonly SiteBox[]=[
  DAMAGED_BOXES[0],{x:0,y:1.30,z:0,hx:.53,hy:.95,hz:.53},
  {x:0,y:1.92,z:-.35,hx:.70,hy:.30,hz:.50},
];
const ARCANE_DAMAGED:readonly SiteBox[]=[
  DAMAGED_BOXES[0],{x:0,y:1.31,z:0,hx:.49,hy:.82,hz:.49},
  {x:.40,y:1.05,z:.40,hx:.24,hy:.56,hz:.24},
];
const scaledBoxes=(boxes:readonly SiteBox[])=>boxes.map(b=>({x:b.x*SIZE,y:b.y*SIZE,z:b.z*SIZE,hx:b.hx*SIZE,hy:b.hy*SIZE,hz:b.hz*SIZE}));
const SCALE_BOXES=new Map(RELAY_STYLES.map(style=>[style,{
  intact:scaledBoxes(style==='chinese'?CHINESE_INTACT:RELAY_BOXES),
  damaged:scaledBoxes(style==='chinese'?CHINESE_DAMAGED:style==='arcane'?ARCANE_DAMAGED:DAMAGED_BOXES)
}]));
export function relayCollisionBoxes(style:RelayStyle,online:boolean):readonly SiteBox[]{
  return SCALE_BOXES.get(style)![online?'intact':'damaged'];
}
export function relaySupportTop(style:RelayStyle,online:boolean):number {
  return Math.max(...relayCollisionBoxes(style,online).filter(b=>Math.abs(b.x)<=b.hx&&Math.abs(b.z)<=b.hz).map(b=>b.y+b.hy));
}
export type RelayVisualRepair={node:RelayNode;progress:number;ready:boolean};
/** Keep the standard PBR shader and the actual game's sun/sky. A small
 * node-local diffuse response correction compensates for low ambient
 * irradiance; no emissive glow, extra lights, texture reads or render pass. */
function nodeSurface(roughness:number,metalness:number,exposure:number){
  const material=new THREE.MeshPhysicalMaterial({vertexColors:true,roughness,metalness,ior:1.5,color:new THREE.Color().setScalar(exposure)});
  const tuning={value:new THREE.Vector2(.35,1.65)};
  material.userData.nodeLightTuning=tuning;
  material.onBeforeCompile=shader=>{
    shader.uniforms.nodeLightTuning=tuning;
    shader.vertexShader='attribute vec4 relaySurface; varying vec4 vRelaySurface;\n'+shader.vertexShader
      .replace('#include <uv_vertex>','#include <uv_vertex>\nvRelaySurface=relaySurface;');
    const prelude=`
      uniform vec2 nodeLightTuning;
      varying vec4 vRelaySurface;
      // Atlas slice selection is independent from base colour / optical response.
      // Derivatives use continuous material coordinates, not fract, to avoid
      // mip seams when a face repeats across tiles.
      vec4 sampleRelayTile(sampler2D atlas,vec2 uv,vec4 neutral){
        float index=floor(vRelaySurface.x+.5);
        vec2 grid=vec2(4.,2.),cell=vec2(mod(index,4.),1.-floor(index/4.));
        vec2 factor=vec2(248./256.)/grid;
        vec2 q=(cell+vec2(4./256.)+fract(uv)*vec2(248./256.))/grid;
        vec2 dx=dFdx(uv)*factor,dy=dFdy(uv)*factor;
        // Limit the filter footprint to the tile's wrap gutter. Once the
        // surface becomes subpixel, converge to a neutral material instead
        // of sampling an unrelated adjacent material.
        float footprint=max(length(dx*vec2(1024.,512.)),length(dy*vec2(1024.,512.)));
        float clampGrad=min(1.,8./max(1.,footprint));
        vec4 texel=textureGrad(atlas,q,dx*clampGrad,dy*clampGrad);
        return mix(texel,neutral,smoothstep(10.,34.,footprint));
      }
    `;
    const map=THREE.ShaderChunk.map_fragment.replace('texture2D( map, vMapUv )','sampleRelayTile( map, vMapUv, vec4(.70,.70,.70,1.) )');
    const normal=THREE.ShaderChunk.normal_fragment_maps.split('texture2D( normalMap, vNormalMapUv )').join('sampleRelayTile( normalMap, vNormalMapUv, vec4(.5,.5,1.,1.) )')
      .replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * mix(.38,1.0,vRelaySurface.y);');
    const physical=THREE.ShaderChunk.lights_physical_fragment.replace('material.ior = ior;','material.ior = vRelaySurface.w;');
    shader.fragmentShader=prelude+shader.fragmentShader
      .replace('#include <map_fragment>',map)
      .replace('#include <normal_fragment_maps>',normal)
      .replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\nroughnessFactor = vRelaySurface.y;')
      .replace('#include <metalnessmap_fragment>','#include <metalnessmap_fragment>\nmetalnessFactor = vRelaySurface.z;')
      .replace('#include <lights_physical_fragment>',physical)
      .replace('#include <color_fragment>',`#include <color_fragment>
        float nodeLuma=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
        diffuseColor.rgb*=1.0+nodeLightTuning.x*(1.0-smoothstep(.035,.42,nodeLuma));`)
      .replace('#include <lights_fragment_end>',`#include <lights_fragment_end>
        reflectedLight.indirectDiffuse*=nodeLightTuning.y;`);
  };
  material.customProgramCacheKey=()=> 'relay-shared-tiles-physical-v2';
  return material;
}
export class RelayBeacons {
  private models=new Map(RELAY_STYLES.map(style=>[style,{intact:buildRelayModel('intact',style),damaged:buildRelayModel('damaged',style)}]));
  private active?:{id:string;animation:RelayAssembly};
  private idleModels=new Map(RELAY_STYLES.map(style=>[style,{intact:buildRelayIdleModel(style,'intact'),damaged:buildRelayIdleModel(style,'damaged')}]));
  private unregister?:()=>void;
  private idleRetry=0;

  private warningLamp = new THREE.BoxGeometry(.15,.10,.065);
  private lamp = new THREE.CylinderGeometry(.46,.46,.23,8);
  private diamond = new THREE.OctahedronGeometry(.42);
  private edge = new THREE.TorusGeometry(.68,.052,4,4);
  // Local linear-space exposure compensation only. The actual sun/sky,
  // day/night, and other world materials are unchanged.
  private alloy = nodeSurface(.72,.18,1.12);
  private detail = nodeSurface(.86,.45,1.13);
  private disposed=false;
  readonly materialsReady:Promise<boolean>;
  private amber = new THREE.MeshBasicMaterial({color:0xffb044});
  private mint = new THREE.MeshBasicMaterial({color:0x53ffd3});
  private live = new THREE.MeshBasicMaterial({color:0xeef9ff});
  private groups = new Map<string, ReturnType<RelayBeacons['create']>>();
  private t = 0;
  constructor(private scene: THREE.Scene,private em:EntityManager,private fx?:FxRuntime) {
    this.materialsReady=loadRelayMaterialAtlas().then(m=>{
      if(this.disposed)return false;
      this.detail.map=m.color;this.detail.normalMap=m.normal;this.detail.normalScale.set(1,1);
      // There is no reflection probe in the world; overly metallic surfaces lose diffuse light.
      this.detail.roughness=1;this.detail.metalness=1;this.detail.needsUpdate=true;return true;
    }).catch(error=>{console.warn('[relay] material atlas unavailable',error);return false;});
    if(fx)this.unregister=fx.registerWorldPresentation((dt,_cam,frame)=>this.presentIdle(dt,frame));
  }
  private stopIdle(v:ReturnType<RelayBeacons['create']>){
    if(!v.idle)return;
    v.idle.motion.dispose();v.idle.fx?.dispose();v.idle=undefined;
    const model=this.models.get(v.style)!;
    v.body.geometry=v.online?model.intact:model.damaged;v.body.material=this.alloy;
    v.gem.position.y=v.edge.position.y=v.online?4.33:3.3;
    v.gem.rotation.y=v.edge.rotation.y=0;
  }
  // L3 follows the project's near-field promotion/demotion policy. Render
  // visibility comes from the final camera frame; no per-tower timers/workers.
  presentIdle(dt:number,frame:FxFrame){
    this.idleRetry-=dt;const retry=this.idleRetry<=0;
    if(retry)this.idleRetry=.3;
    for(const [id,v] of this.groups){
      const p=v.group.position,view=frame.view;
      const anchorY=p.y+SIZE*(v.online?(v.style==='tech'?3.02:v.style==='arcane'?2.55:2.68):(v.style==='chinese'?2.02:2.20));
      const distance=view?Math.hypot(p.x-view.camX,p.y+1.6*SIZE-view.camY,p.z-view.camZ):Infinity;
      const limit=v.idle?TIER_DEMOTE_DIST:TIER_PROMOTE_DIST;
      const eligible=this.active?.id!==id&&distance<=limit&&frame.visible(p.x,p.y+1.85*SIZE,p.z,2.5*SIZE);
      if(!eligible){this.stopIdle(v);continue;}
      if(!v.idle){
        const model=this.idleModels.get(v.style)![v.online?'intact':'damaged'];
        const motion=new RelayIdleMotion(model,this.detail,v.online);
        v.group.add(motion.group);v.body.geometry=model.body;v.body.material=this.detail;
        v.idle={motion};
      }
      // Common game clock phase; no reset when a tower re-enters the view.
      v.idle.motion.update(this.t+v.phase);
      v.gem.position.y=v.edge.position.y=(v.online?4.33:3.3)+Math.sin(this.t*2+v.phase)*.12;
      v.gem.rotation.y=this.t*.7+v.phase;v.edge.rotation.y=this.t*.6+v.phase;
      if(this.fx&&(!v.idle.fx||!v.idle.fx.active)&&retry){
        v.idle.fx?.dispose();
        v.idle.fx=this.fx.spawn({kind:'studio',groupId:'relay-'+v.style+'-'+(v.online?'intact':'damaged'),
          x:p.x,y:anchorY,z:p.z,scale:SIZE*(v.online?1.22:1.14),sustain:true,quality:MOBILE_RUNTIME?'mobile':undefined});
      }
      v.idle.fx?.setPosition(p.x,anchorY,p.z);
    }
  }
  private create(style:RelayStyle,id:string) {
    const group = new THREE.Group();group.scale.setScalar(SIZE);
    const body = new THREE.Mesh(this.models.get(style)!.damaged,this.alloy);
    body.name='relay-damaged-body';
    const warning=new THREE.Mesh(this.warningLamp,this.amber);
    warning.position.set(.03,1.36,-.60);
    const band = new THREE.Mesh(this.lamp, this.amber);
    band.position.y = 2.48;
    const gem = new THREE.Mesh(this.diamond, this.amber);
    const edge = new THREE.Mesh(this.edge, this.amber);edge.scale.setScalar(1/SIZE);
    group.add(body,warning,band,gem,edge);
    this.scene.add(group);
    let hash=0;for(let i=0;i<id.length;i++)hash=Math.imul(hash,31)+id.charCodeAt(i)|0;
    return { group, body, warning, band, gem, edge, style, online:false, phase:(hash>>>0)%4096*.013,
      idle:undefined as {motion:RelayIdleMotion;fx?:FxStudioHandle}|undefined,solid:new FixedSiteBody(this.em) };
  }
  update(nodes: readonly RelayNode[], working: RelayNode | undefined, dt: number, repair?:RelayVisualRepair) {
    this.t += dt;
    const target=repair&&(repair.ready||repair.progress>0)&&!repair.node.online&&nodes.includes(repair.node)?repair.node:undefined;
    if(this.active&&this.active.id!==target?.id){this.active.animation.dispose();this.active=undefined;}
    for (const [id, v] of this.groups) {
      if (nodes.some(n=>n.id === id)) continue;
      this.stopIdle(v);v.solid.clear();v.group.removeFromParent();
      this.groups.delete(id);
    }
    for (const n of nodes) {
      let v = this.groups.get(n.id);
      if (!v) { v = this.create(relayStyle(n.id),n.id); this.groups.set(n.id,v); }
      v.group.position.set(n.x,n.y,n.z);
      const online=n.online;
      const models=this.models.get(v.style)!;
      const assembling=target===n;
      if(v.online!==online||assembling)this.stopIdle(v);
      v.online=online;
      v.body.geometry=v.idle?v.idle.motion.model.body:online?models.intact:models.damaged;
      if(assembling&&!this.active){
        this.active={id:n.id,animation:new RelayAssembly(v.style,this.detail)};
        v.group.add(this.active.animation.group);
      }
      if(assembling)this.active!.animation.setProgress(repair!.progress);
      v.body.visible=!assembling;
      v.body.name=online?'relay-intact-body':'relay-damaged-body';
      v.solid.sync(n.x,n.y,n.z,0,relayCollisionBoxes(v.style,online));
      v.band.visible=online&&v.style==='tech';
      v.edge.visible=online;
      // Offline uses a small intermittent warning LED and a reduced beacon marker,
      // not the intact antenna's illuminated ring.
      v.warning.visible=!online&&v.style==='tech'&&(working===n || !v.idle || Math.sin(this.t*6.5)>.10);
      v.gem.scale.setScalar((online?1:assembling?.54+.15*repair!.progress:.54)/SIZE);
      v.band.material = v.edge.material = v.gem.material = n.online ? this.mint : n === working ? this.live : this.amber;
      if(!v.idle){
        v.gem.position.y=v.edge.position.y=(online?4.33:3.3)+(assembling?Math.sin(this.t*2)*.12:0);
        v.gem.rotation.y=assembling?this.t*3:0;v.edge.rotation.y=0;
      }
    }
  }
  dispose() {
    this.disposed=true;
    this.unregister?.();this.unregister=undefined;
    this.update([],undefined,0);
    for(const m of this.idleModels.values()){disposeRelayIdleModel(m.intact);disposeRelayIdleModel(m.damaged);}
    for(const model of this.models.values()){model.intact.dispose();model.damaged.dispose();}
    for (const obj of [this.warningLamp,this.lamp,this.diamond,this.edge,this.alloy,this.detail,this.amber,this.mint,this.live]) obj.dispose();
  }
}
