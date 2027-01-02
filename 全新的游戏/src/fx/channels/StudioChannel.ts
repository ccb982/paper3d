// Group playback is a channel of the existing FxRuntime, not a separate player.
// One scene, one frame clock owner, existing sky texture, shared program + bounded pools.
import * as THREE from 'three';
import type { FxChannel } from '../runtime/FxChannel';
import type { FxStudioSpec,FxStudioHandle,FxBeamSpec,FxBeamHandle,FxExplosionSpec,FxHandle } from '../core/types';
import { builtinStudioCatalog,readStudioCatalog,readStudioZip,studioFrameCost,packageSmokeLook,builtinSmokeLook,spellFireVariant,type StudioGroup,prepareBuiltinStudio,type PreparedStudio } from './studio/catalog';
import { StudioBatch,type CloudUniforms } from './studio/StudioBatch';
import { type Plan } from '../studio-v7/budget';
import {wantsFull} from './studio/visibility';
import {FxFrame,persistentFxDistance,persistentFxFade,persistentFxFull} from '../runtime/FxFrame';
import type {FxWarmupPass} from '../runtime/FxWarmupPass';
import {StudioMergedBatches} from './studio/StudioMergedBatches';
import {BallisticTrails} from './studio/BallisticTrails';
import {StudioBeamLayout,validBeamVisual} from './studio/StudioBeamLayout';
import {SharedFirePool} from './studio/SharedFirePool';
import {isBeamKind,BEAM_PARTS} from '../studio-v7/runtime/beam';

export interface StudioCloudFrame {current:THREE.Texture|null;previous:THREE.Texture|null;blend:number}
const MAX_RELEASES=24; // Generic logical leases, independent of the visible GPU budget.
const PERSISTENT_RESERVE=24; // Scene fire leases never consume transient/beam capacity.
const BEAM_RESERVE=4; // Preserve the old visual channel capacity without a separate renderer.
const EXPLOSION_RESERVE=12;
// 空爆组的亮焰只占局部画布约六成，让它接近判定半径，不改变伤害计算。
const BLAST_VISUAL_SCALE=1.6;
type Slot={id:number;active:boolean;ambient?:boolean;explosion?:boolean;trajectory?:FxStudioSpec['trajectory'];group:THREE.Group;clock:{value:number};seed:{value:number};
  batches:StudioBatch[];plan:Plan|null;definition:StudioGroup|null;randomSeed:number;mobileOnly:boolean;duration:number;rate:number;sustain:boolean;strength:number;surface?:FxStudioSpec['groundSurface'];nextSurface:number;beam?:StudioBeamLayout;space:'billboard'|'ground'|'upright';angle:number;worldExtent:number;};
const cameraPos=new THREE.Vector3(),yAxis=new THREE.Vector3(0,1,0),zAxis=new THREE.Vector3(0,0,1),xAxis=new THREE.Vector3(1,0,0),rotation=new THREE.Quaternion();
export class StudioChannel implements FxChannel {
  private catalog:PreparedStudio['groups'];
  private readonly fallbackBeam:StudioGroup|undefined;
  private readonly fallbackSentinel:StudioGroup|undefined;
  private readonly builtinBlast:StudioGroup|undefined;
  private readonly builtinEmbers:StudioGroup|undefined;
  private readonly builtinSupport:StudioGroup|undefined;
  private readonly builtinWorldGroups:Map<string,StudioGroup>;
  private spellFire:StudioGroup;
  smokeLook:PreparedStudio['smoke'];
  private slots:Slot[]=[];
  private nextId=1;
  private lastView:FxFrame|null=null;
  private readonly cloud:CloudUniforms={uCur:{value:null},uPrev:{value:null},uBlend:{value:1},uCloud:{value:false}};
  private readonly merged:StudioMergedBatches;
  private readonly fires:SharedFirePool;
  private arcs?:BallisticTrails;
  constructor(private scene:THREE.Scene,private cloudFrame?:()=>StudioCloudFrame,private viewportHeight:()=>number=()=>720,renderer?:THREE.WebGLRenderer,prepared?:PreparedStudio){const data=prepared??prepareBuiltinStudio();this.catalog=data.groups;this.fallbackBeam=this.catalog.get('drone-beam');this.fallbackSentinel=this.catalog.get('sentinel-beam');this.builtinBlast=this.catalog.get('bomber-explosion');this.builtinEmbers=this.catalog.get('bomber-embers');this.builtinSupport=this.catalog.get('support-zone');this.builtinWorldGroups=new Map([...this.catalog].filter(([id])=>id.startsWith('disaster-')||id.startsWith('haimao-')||id.startsWith('terrain-')||id==='potato-vortex'));this.spellFire=data.spell;this.smokeLook=data.smoke;this.merged=new StudioMergedBatches(scene,this.cloud); this.fires=new SharedFirePool(scene,this.cloud,renderer);}
  /** Immutable definitions can be shared across local scene runtimes; live slots never are. */
  get definitionSnapshot():PreparedStudio{return {groups:new Map(this.catalog),spell:this.spellFire,smoke:this.smokeLook};}
  get groups(){return Array.from(this.catalog.values(),g=>({
    id:g.id,name:g.name,duration:g.duration,
    // A fixed 320 ms probe misses short muzzle flashes. Sample inside an actual track.
    previewAt:Math.min(...g.rows.map(r=>r.start+r.life*.4)),
  }));}
  get idle(){return !this.slots.some(s=>s.active)&&this.fires.stats.placements===0;}
  /** Automatically visit the installed catalog and both quality plans. The
   * actual retained slots, merged batches and shared fire resources are warmed. */
  prewarm(pass:FxWarmupPass):boolean{
    if(!this.idle)return false;for(const _ of this.prewarmSteps(pass)){}return true;
  }
  /** Each step returns all temporary staging objects to idle before yielding. */
  *prewarmSteps(pass:FxWarmupPass):Generator<void>{
    if(!this.idle)return;
    const c=this.cloudFrame?.();
    this.cloud.uCur.value=c?.current??null;this.cloud.uPrev.value=c?.previous??c?.current??null;
    this.cloud.uBlend.value=c?.blend??1;this.cloud.uCloud.value=!!c?.current;
    this.fires.prewarm(pass,this.catalog.get('volume-fire-demo'),this.spellFire);
    yield;
    const slots=[this.slots[0]??this.newSlot(),this.slots[1]??this.newSlot()];
    try{
      for(const def of this.catalog.values())for(const plan of [def.full,def.mobile]){
        // Field releases reuse the core spark, smoke, ring, flame and ribbon programs.
        // Their per-instance parameters need no extra warm-up draws or idle frames.
        if(def.id.startsWith('field-'))continue;
        if(!plan.batches.length)continue;
        for(let i=0;i<slots.length;i++){
          const s=slots[i];s.definition=def;s.sustain=true;s.strength=1;s.randomSeed=i+31;s.clock.value=.35;s.seed.value=.3+i*.2;
          s.group.position.set(i*.3,0,0);s.group.scale.setScalar(1);s.group.visible=true;
          this.configure(s,plan,1);
        }
        pass.draw(slots.map(s=>s.group));
        this.merged.update(slots.flatMap(s=>plan.batches.map((_,i)=>({batch:s.batches[i],group:s.group,clock:s.clock.value,seed:s.seed.value}))));
        pass.draw(this.merged.visibleMeshes);this.merged.clear();
        for(const s of slots)this.retire(s);
        yield;
      }
      const arcs=this.arcs??=new BallisticTrails(this.scene,EXPLOSION_RESERVE,MAX_RELEASES);
      arcs.scatter(new FxFrame(pass.camera,64),true,{x:0,y:0,z:0},.2,1,.2);arcs.flush();
      pass.draw([arcs.warmMesh]);arcs.clear();
    }finally{
      for(const s of slots)this.retire(s);
      this.merged.clear();
    }
  }
  installZip(bytes:ArrayBuffer|Uint8Array){this.install(readStudioZip(bytes));}
  /** Validate the complete replacement before changing the active catalog. Playing slots retain their old data. */
  install(pack:unknown){const next=readStudioCatalog(pack);const smoke=packageSmokeLook(pack)??builtinSmokeLook();const base=next.get('volume-fire-demo');const spell=base?spellFireVariant(base):this.spellFire;this.catalog=next;this.smokeLook=smoke;this.spellFire=spell;}
  private claim(s:Slot,plan:Plan,frame:FxFrame,near=false){
    if(s.beam){const cost=s.beam.cost(plan,s.clock.value);return !!cost.calls&&frame.claim(cost,near); }
    // Convert editor-local area to projected screen area; guard large/near instances.
    const pos=s.group.position;
    const unitPixels=frame.pixels(pos.x,pos.y,pos.z,.01)*s.group.scale.x/.01;
    const factor=frame.view?Math.min(4,(unitPixels/240)**2):1;
    const p=s.sustain?plan.peak:studioFrameCost(plan,s.clock.value);
    if(!p.calls)return false;
    return frame.claim({calls:p.calls,instances:p.instances,coverage:p.coverage*factor,reads:p.reads*factor,volume:p.volume*factor},near);
  }
  private newSlot():Slot{
    const group=new THREE.Group();group.visible=false;this.scene.add(group);
    const s:Slot={id:0,active:false,group,clock:{value:0},seed:{value:0},batches:[],plan:null,definition:null,randomSeed:0,mobileOnly:false,duration:0,rate:1,sustain:false,strength:1,nextSurface:0,space:'billboard',angle:0,worldExtent:0};
    this.slots.push(s);return s;
  }
  private lease(spec:FxStudioSpec,def:StudioGroup,beam?:StudioBeamLayout,lifetime?:number,explosion=false){
    const sustain=spec.sustain===true;
    let generic=0,persistent=0,beams=0,blasts=0,oldest:Slot|undefined;
    for(const slot of this.slots){
      if(!slot.active)continue;
      if(slot.explosion){
        blasts++;
        if(!oldest||slot.id<oldest.id)oldest=slot;
      }else if(slot.sustain)persistent++;
      else if(slot.beam)beams++;
      else generic++;
    }
    if(explosion&&blasts>=EXPLOSION_RESERVE&&oldest)this.retire(oldest);
    // 即使非爆炸槽位全被占用，仍给空爆保留独立的并发空间。
    const spare=generic+persistent+beams<MAX_RELEASES+BEAM_RESERVE+PERSISTENT_RESERVE;
    const canGrow=explosion||(spare&&(sustain?persistent<PERSISTENT_RESERVE:!!beam||generic<MAX_RELEASES));
    let s=canGrow?this.slots.find(s=>!s.active):undefined;
    if(!s&&!spec.ambient&&!explosion){
      // A landscape lease is expendable. Preserve gameplay and weather slots
      // even if the last on-screen anchor has not been culled yet.
      s=this.slots.find(slot=>slot.active&&slot.ambient&&slot.sustain===sustain);
      if(s)this.retire(s);
    }
    if(!s){
      if(canGrow&&this.slots.length<MAX_RELEASES+BEAM_RESERVE+PERSISTENT_RESERVE+EXPLOSION_RESERVE)s=this.newSlot();
      else if(!spec.ambient&&this.lastView?.visible(spec.x,spec.y,spec.z,beam?.boundsRadius??def.radius*(spec.scale??1))){
        s=this.slots.filter(slot=>{if(!slot.active||slot.explosion||slot.sustain!==sustain||(!beam&&slot.beam))return false;const p=slot.group.position;return !this.lastView!.visible(p.x,p.y,p.z,slot.beam?.boundsRadius??slot.definition!.radius*slot.group.scale.x);})
          .sort((a,b)=>b.clock.value-a.clock.value)[0];
        if(s)this.retire(s);
      }
      if(!s)return null;
    }
    const id=this.nextId++,seed=(spec.seed??Math.floor(Math.random()*0x100000000))>>>0;
    s.id=id;s.active=true;s.ambient=spec.ambient;s.definition=def;s.randomSeed=seed;s.mobileOnly=spec.quality==='mobile';s.duration=def.duration;
    s.sustain=sustain;s.strength=1;s.surface=spec.groundSurface;s.nextSurface=0;s.rate=lifetime===undefined?1:def.duration/lifetime;s.beam=beam;s.clock.value=spec.elapsed??0;s.seed.value=(seed>>>8)/16777216;
    s.explosion=explosion;s.trajectory=spec.trajectory;s.space=spec.space??'billboard';s.angle=(spec.angle??0)*Math.PI/180;
    s.group.position.set(spec.x,spec.y,spec.z);s.group.scale.setScalar(spec.scale??1);
    s.plan=null;s.group.visible=false;s.worldExtent=0;
    return {slot:s,id};
  }
  spawnExplosion(spec:FxExplosionSpec):FxHandle{
    const {x,y,z,radius}=spec;
    const def=this.catalog.get('bomber-explosion')??this.builtinBlast;
    const lease=def&&radius>0&&[x,y,z,radius].every(Number.isFinite)
      ?this.lease({kind:'studio',groupId:def.id,x,y,z,scale:radius*BLAST_VISUAL_SCALE},def,undefined,undefined,true):null;
    return {kind:'explosion',dispose:()=>{if(lease&&lease.slot.id===lease.id)this.retire(lease.slot);}};
  }
  spawn(spec:FxStudioSpec):FxStudioHandle{
    if(spec.sustain&&(spec.groupId==='volume-fire-demo'||spec.groupId==='ifrit-spell-flame'))return this.fires.spawn(spec);
    const def=spec.groupId==='ifrit-spell-flame'?this.spellFire:this.catalog.get(spec.groupId)??(spec.groupId==='bomber-embers'?this.builtinEmbers:spec.groupId==='support-zone'?this.builtinSupport:this.builtinWorldGroups.get(spec.groupId));
    const no=():FxStudioHandle=>({kind:'studio',active:false,setPosition(){},setStrength(){},dispose(){}});
    if(!def||def.duration<=0||!Number.isFinite(spec.elapsed??0)||(spec.elapsed??0)<0||(!spec.sustain&&(spec.elapsed??0)>=def.duration)||(spec.sustain&&!def.rows.every(r=>r.kind==='volume-flame'||r.kind==='smoke'||r.kind==='spark'||r.kind==='helix'||r.kind==='eclipse'||r.kind==='ribbon'||r.kind==='magic-trail'||(r.kind==='ring'&&(r.look.ringMotion==='field'||r.look.ringMotion==='field-volume'))))||![spec.x,spec.y,spec.z,spec.scale??1,spec.angle??0].every(Number.isFinite)||(spec.scale??1)<=0)return no();
    if(spec.groundSurface&&(spec.space!=='ground'||def.rows.length!==1||def.rows[0].kind!=='ring'||!(def.rows[0].look.ringMotion==='field'||def.rows[0].look.ringMotion==='field-volume')))return no();
    const worldSpec=spec.groundSurface?{...spec,scale:(spec.scale??1)/def.rows[0].scale}:spec;
    const lease=this.lease(worldSpec,def);if(!lease)return no();
    const {slot,id}=lease;
    return{kind:'studio',get active(){return slot.active&&slot.id===id;},
      setPosition(x,y,z){if(slot.active&&slot.id===id&&Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(z)){if(slot.group.position.x!==x||slot.group.position.y!==y||slot.group.position.z!==z)slot.nextSurface=0;slot.group.position.set(x,y,z);}},
      setStrength(strength){if(slot.active&&slot.id===id&&Number.isFinite(strength))slot.strength=Math.max(0,Math.min(1,strength));},
      setScale(scale,verticalRatio=1,worldExtent=0){if(slot.active&&slot.id===id&&Number.isFinite(scale)&&scale>0&&Number.isFinite(verticalRatio)&&verticalRatio>0&&verticalRatio<=1){const value=slot.surface?scale/def.rows[0].scale:scale,y=slot.surface?value:value*verticalRatio;slot.worldExtent=Number.isFinite(worldExtent)?Math.max(0,worldExtent):0;if(slot.group.scale.x!==value||slot.group.scale.y!==y){slot.group.scale.set(value,y,value);slot.nextSurface=0;}}},
      setAngle(angle){if(slot.active&&slot.id===id&&Number.isFinite(angle))slot.angle=angle*Math.PI/180;},
      dispose:()=>{if(slot.id===id)this.retire(slot);}};
  }
  spawnBeam(spec:FxBeamSpec):FxBeamHandle{
    const no=():FxBeamHandle=>({kind:'beam',active:false,setEndpoints(){},dispose(){}});
    if(!validBeamVisual(spec))return no();
    const sentinel=spec.groupId==='sentinel-beam';
    const installed=this.catalog.get(spec.groupId??'drone-beam')??this.builtinWorldGroups.get(spec.groupId??'drone-beam');
    const compatible=(g:StudioGroup|undefined):g is StudioGroup=>!!g&&g.duration>0&&(sentinel
      ?g.rows.every(r=>isBeamKind(r.kind)||((r.kind==='ring'||r.kind==='spark'||r.kind==='smoke')&&r.look.blend==='add'))&&g.rows.some(r=>r.kind==='beam-core')
      :g.rows.every(r=>isBeamKind(r.kind))&&BEAM_PARTS.every(k=>g.rows.some(r=>r.kind===k)));
    const def=compatible(installed)?installed:sentinel?this.fallbackSentinel:this.fallbackBeam;
    if(!def)return no();
    const beam=new StudioBeamLayout(def.rows,spec);
    const p=beam.center;
    const lease=this.lease({kind:'studio',groupId:def.id,x:p.x,y:p.y,z:p.z},def,beam,spec.lifetime??.55);
    if(!lease)return no();
    const {slot,id}=lease;
    return {kind:'beam',get active(){return slot.active&&slot.id===id;},
      setEndpoints(from,to){if(slot.active&&slot.id===id&&beam.set(from,to))slot.group.position.copy(beam.center);},
      setProgress(progress){
        if(!slot.active||slot.id!==id||!Number.isFinite(progress))return;
        slot.rate=0;
        slot.clock.value=Math.max(0,Math.min(1,progress))*slot.duration;
      },
      dispose:()=>{if(slot.id===id)this.retire(slot);}};
  }
  private configure(s:Slot,plan:Plan,strength=s.strength){
    s.plan=plan;
    for(let j=0;j<plan.batches.length;j++){
      const b=s.batches[j]??(s.batches[j]=new StudioBatch(s.group,s.clock,s.seed,this.cloud));
      b.configure(plan.batches[j],plan.lite,s.randomSeed,j+1,s.clock.value,s.beam,s.sustain,strength);
    }
    for(let j=plan.batches.length;j<s.batches.length;j++)s.batches[j].clear();
  }
  private pose(s:Slot,frame:FxFrame){
    if(s.beam){s.group.quaternion.copy(s.beam.orientation);return;}
    const view=frame.view;
    if(s.space==='ground')s.group.quaternion.setFromAxisAngle(xAxis,-Math.PI/2);
    else if(view&&s.space==='upright'){
      cameraPos.set(view.camX,view.camY,view.camZ);
      s.group.quaternion.setFromAxisAngle(yAxis,Math.atan2(cameraPos.x-s.group.position.x,cameraPos.z-s.group.position.z));
    }
    else if(view)s.group.quaternion.copy(view.cameraQuaternion);
    else s.group.quaternion.identity();
    s.group.quaternion.multiply(rotation.setFromAxisAngle(zAxis,s.angle));
  }
  update(dt:number,camera?:THREE.Camera,frame=new FxFrame(camera,this.viewportHeight()),afterBeams?:()=>void){
    this.lastView=frame;
    this.arcs?.clear();
    const c=this.cloudFrame?.();
    this.cloud.uCur.value=c?.current??null;
    this.cloud.uPrev.value=c?.previous??c?.current??null;
    this.cloud.uBlend.value=c?.blend??1;this.cloud.uCloud.value=!!c?.current;
    this.fires.update(dt,frame,this.catalog.get('volume-fire-demo'),this.spellFire);
    if(!this.slots.some(s=>s.active)){this.merged.clear();afterBeams?.();return;}
    const visible:{s:Slot;id:number;pixels:number;near:boolean;strength:number}[]=[];
    for(const s of this.slots){
      if(!s.active)continue;
      s.clock.value+=Math.max(0,Number.isFinite(dt)?dt:0)*s.rate;
      if(!s.sustain&&s.clock.value>=s.duration){this.retire(s);continue;}
      const p=s.group.position,r=s.worldExtent>0?s.worldExtent+8:s.definition!.radius*s.group.scale.x;
      s.group.visible=false;
      if(s.beam){if(s.beam.prepare(frame))visible.push({s,id:s.id,pixels:s.beam.pixels,near:s.beam.near,strength:1});}
      else if(frame.visible(p.x,p.y,p.z,r)){
        const distance=s.sustain?Math.max(0,persistentFxDistance(frame.view,p.x,p.y,p.z)-(s.worldExtent|| (s.surface?r:0))):0;
        const strength=s.sustain?s.strength*persistentFxFade(distance):s.strength;
        if(s.sustain&&strength<=0)continue;
        const near=s.sustain?persistentFxFull(distance,s.plan?.lite===false):frame.near(p.x,p.y,p.z,r);
        visible.push({s,id:s.id,pixels:frame.pixels(p.x,p.y,p.z,r),near,strength});
      }
    }
    // Nearby effects take precedence; logical clocks continue even if rendering is deferred.
    visible.sort((a,b)=>Number(!!a.s.ambient)-Number(!!b.s.ambient)||Number(!!b.s.beam)-Number(!!a.s.beam)||Number(a.s.sustain)-Number(b.s.sustain)||Number(b.near)-Number(a.near)||b.pixels-a.pixels);
    const presented:{batch:StudioBatch;group:THREE.Group;clock:number;seed:number;beam?:StudioBeamLayout}[]=[];
    // Preserve the pre-migration critical visual priority: hit -> connecting light
    // -> legacy ancillary effects -> other Studio groups -> trails. One frame clock
    // and one shared budget; never update the channel twice.
    let legacyPending=afterBeams;
    for(const {s,id,pixels,near,strength} of visible){
      if(!s.beam&&legacyPending){legacyPending();legacyPending=undefined;}
      if(!s.active||s.id!==id||!s.definition)continue;
      const def=s.definition;
      let plan=!s.mobileOnly&&(near||(!s.sustain&&wantsFull(pixels,s.plan?.lite===false)))?def.full:def.mobile;
      if(!this.claim(s,plan,frame,near&&!s.ambient)){
        if(near&&!s.ambient)continue; // No active rows; never degrade a visible near release.
        if(plan!==def.mobile&&this.claim(s,def.mobile,frame))plan=def.mobile;
        else if(s.beam){
          // Shed the decorative flow first, retaining both body-sized end glows
          // and the central line before resorting to the minimum representation.
          s.beam.omitFlow=true;plan=def.mobile;
          if(!this.claim(s,plan,frame)){
            // Preserve both visible end cues. Crop the empty transverse margin
            // of the core quad before shrinking its endpoint glows. All values
            // reset to authored sizes on the very next frame that fits.
            let accepted=false;
            for(const [crop,cap] of [[.8,1],[.65,1],[.8,.8],[.65,.8],[.5,.8],[.5,.65],[.38,.65],[.5,.5],[.38,.5],[.38,.35],[.30,.35],[.30,.3],[.25,.3]]){
              s.beam.coreCrop=crop;s.beam.capScale=cap;
              if(this.claim(s,plan,frame)){accepted=true;break;}
            }
            if(!accepted){
              // In the exceptional case that the remaining global budget is
              // too small for the connecting strip, keep the endpoint cues.
              s.beam.capsOnly=true;
              for(const cap of [.65,.5,.35,.25]){
                s.beam.capScale=cap;
                if(this.claim(s,plan,frame)){accepted=true;break;}
              }
            }
            if(!accepted){
              s.beam.capsOnly=false;s.beam.coreOnly=true;
              if(!this.claim(s,plan,frame))continue;
            }
          }
        }else continue;
      }
      if(s.plan!==plan){this.configure(s,plan,strength);s.nextSurface=0;}
      else for(let j=0;j<plan.batches.length;j++)s.batches[j].update(s.clock.value,s.beam,strength);
      s.group.visible=true;this.pose(s,frame);
      if(s.surface&&s.clock.value>=s.nextSurface){
        for(let j=0;j<plan.batches.length;j++)s.batches[j].projectGround(s.group,s.surface);
        s.nextSurface=s.clock.value+.65;
      }
      if(s.explosion||s.trajectory){
        const arcs=this.arcs??=new BallisticTrails(this.scene,EXPLOSION_RESERVE,MAX_RELEASES);
        const {position,scale}=s.group;
        if(s.trajectory)arcs.cinder(frame,near,position,s.trajectory,scale.x);
        else arcs.scatter(frame,near,position,s.clock.value,scale.x,s.seed.value);
      }
      for(let j=0;j<plan.batches.length;j++)presented.push({batch:s.batches[j],group:s.group,clock:s.clock.value,seed:s.seed.value,beam:s.beam});
    }
    legacyPending?.();
    this.merged.update(presented);
    this.arcs?.flush();
  }
  private retire(s:Slot){
    if(s.active)this.merged.clear();
    if(s.explosion||s.trajectory)this.arcs?.clear();
    s.active=false;s.plan=null;s.definition=null;s.beam=undefined;s.trajectory=undefined;s.explosion=false;s.surface=undefined;
    s.group.visible=false;for(const b of s.batches)b.clear();
  }
  clearBeams(){for(const s of this.slots)if(s.active&&s.beam)this.retire(s);}
  clearExplosions(){for(const s of this.slots)if(s.active&&s.explosion)this.retire(s);}
  clearGroups(){this.fires.clear();for(const s of this.slots)if(s.active&&!s.beam&&!s.explosion)this.retire(s);}
  clear(){this.fires.clear();this.lastView=null;this.merged.clear();for(const s of this.slots)this.retire(s);}
  dispose(){this.clear();this.fires.dispose();this.merged.dispose();this.arcs?.dispose();for(const s of this.slots){for(const b of s.batches)b.dispose();s.group.removeFromParent();}this.slots=[];}
}
