import { Quaternion, Vector3, type Camera } from 'three';
import { METRES_PER_GAME_UNIT as unit, type CombatSignal, type Frame, type Point, type Target } from '@haimao/contract';
import type { FxRuntime, FxBeamHandle, FxStudioHandle, FxStudioSpec } from '../../fx';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import type { WeaponAnchors } from './haimaoWeapons';
import type { HaimaoEntity } from './haimaoEntity';
import type { SceneAdapter } from './sceneAdapter';

type Loop = { handle:FxStudioHandle; tick:number; surface?:Point };
type Warning = NonNullable<Frame['warning']>;
const height=1.8/unit;
const quality=MOBILE_RUNTIME?'mobile':undefined;
const dashMotions=new Set(['crouch','charge','approach','aim','strike','brake']);
const lift=(p:Point,y:number):Point=>({x:p.x,y:p.y+y,z:p.z});

/** Only bind Studio groups to world anchors. All animation, particles and
 * visibility budgets live in the same FxRuntime as the rest of the field. */
export class HaimaoEffects {
  private previous?:Frame;
  private eclipseStart?:number;
  private tick=0;
  private loops=new Map<string,Loop>();
  private bursts=new Set<FxStudioHandle>();
  private beams:FxBeamHandle[]=[];
  private edge?:FxBeamHandle;
  private inverseView=new Quaternion();
  private direction=new Vector3();
  private back=new Vector3();

  constructor(private fx:FxRuntime,private adapter:SceneAdapter) {}

  private burst(id:string,at:Point,scale:number,space:FxStudioSpec['space']='billboard',angle=0) {
    const h=this.fx.spawn({kind:'studio',groupId:'haimao-'+id,...at,scale,space,angle,quality});
    if(h.active)this.bursts.add(h);
  }

  /** A continuous group keeps its seed and clock through movement and camera
   * rotation. Keys not claimed this frame disappear, even on a target swap. */
  private follow(id:string,at:Point,scale:number,strength=1,angle=0,key=id) {
    let row=this.loops.get(key);
    if(!row?.handle.active) {
      // Each concurrent impact has its own floor reference, including cave roofs.
      const surface=id==='lock'?{...at}:undefined;
      const handle=this.fx.spawn({kind:'studio',groupId:'haimao-'+id,x:at.x,y:at.y,z:at.z,scale,
        space:surface?'ground':id==='mist'?'upright':'billboard',sustain:true,quality,
        groundSurface:surface?(x,z)=>this.adapter.groundY({x,y:surface.y,z}):undefined});
      if(!handle.active)return;
      this.loops.set(key,row={handle,tick:this.tick,surface});
    }
    row.tick=this.tick;
    const h=row.handle;
    if(row.surface)row.surface.y=at.y;
    h.setPosition(at.x,at.y,at.z);
    // Use the visible near edge for LOD even with the 42 m debug spawn.
    h.setScale?.(scale,1,id==='mist'||id==='eclipse'||id==='focus'||id==='bomb'?scale:0);
    h.setStrength(strength);
    h.setAngle?.(angle);
  }

  private quake(at:Point,scale:number,plume:Point=at) {
    const p={x:at.x,y:this.adapter.groundY(at)+.12,z:at.z};
    this.burst('rift',p,scale,'ground');
    this.burst('quake',{x:plume.x,y:p.y,z:plume.z},scale*.57,'upright');
  }

  private transition(f:Frame,actor:HaimaoEntity,camera:Camera) {
    const prev=this.previous, p=actor.position;
    if(!prev) {
      // Keep both upright planes behind the paper rig. Only the fracture
      // starts directly under the feet, so there is no cut across the torso.
      const rear=this.back.set(p.x-camera.position.x,0,p.z-camera.position.z).setLength(2.8).add(p);
      this.burst('descent',lift(rear,height*.54),height*1.13,'upright');
      this.quake(p,height*1.04,rear);
      return;
    }
    if(f.steps>prev.steps && !f.pose.scatter) {
      // Handoff supplies one step, even if the game draws the same worker
      // packet several times. Resolve the new support foot in world space.
      const feet=actor.footContacts();
      if(feet.length) {
        const foot=feet.reduce((a,b)=>a.y<=b.y?a:b);
        this.burst('quake',{x:foot.x,y:this.adapter.groundY(foot)+.12,z:foot.z},2.45,'upright');
      }
    }
    if(f.stage!==prev.stage || f.motion!==prev.motion) {
      if(f.stage==='land')this.quake(p,f.motion==='hop'?6:14);
      else if(f.stage==='air' || f.motion==='approach')this.quake(this.adapter.world(prev.pose.center),6);
      else if(f.motion==='down')this.quake(p,8);
      else if(f.motion==='strike')this.burst('swing',this.adapter.world(f.pose.center),7,'billboard',90);
      else if(f.motion==='converge')this.burst('reform',this.adapter.world(f.pose.center),height*.75);
      else if(prev.motion==='converge')this.quake(p,10);
    }
  }

  private ray(index:number,from:Point,to:Point,dash:boolean,progress:number) {
    const h=this.beams[index];
    if(h?.active)h.setEndpoints(from,to);
    else this.beams[index]=this.fx.spawn({kind:'beam',groupId:'haimao-sight',start:from,end:to,
      width:dash?1.34:.52,originSize:dash?1.8:2.2,hitSize:dash?1.3:.78});
    // Advance the lit portion of the Studio beam on the worker clock.
    this.beams[index].setProgress?.(.21+.32*progress);
  }

  private mark(key:string,p:Point,radius:number,strength:number) {
    this.follow('lock',p,radius,strength,0,key);
  }

  private telegraph(w:Warning) {
    const from=this.adapter.world(w.from), to=this.adapter.world(w.to);
    const power=w.progress;
    if(w.kind==='dash') {
      // Draw both edges of the collision corridor, including the overshoot.
      const dx=to.x-from.x,dz=to.z-from.z;
      const offset=w.radius/unit/Math.max(.001,Math.hypot(dx,dz));
      for(let i=0;i<2;i++){
        const side=i?-offset:offset;
        const edge=(p:Point)=>({x:p.x-dz*side,y:p.y,z:p.z+dx*side});
        this.ray(i,edge(from),edge(to),true,power);
      }
      this.mark('target',to,w.radius/unit,.76+.24*power);
    } else if(w.kind==='jump') {
      this.mark('target',to,3.6,.64+.36*power);
    } else {
      if(w.kind==='swordWave')this.ray(0,from,to,false,power);
      this.mark('target',to,w.radius/unit,w.locked?1:.67+.19*power);
    }
  }

  // The weapon and its light share the smoothed palm transform. Telegraphs
  // keep the solver's own starting point, even as the hands swing through it.
  private weaponFx(f:Frame,w:Warning|null,weapon?:WeaponAnchors){
    if(weapon?.kind!=='knife'){
      this.edge?.dispose();
      this.edge=undefined;
    }
    const reveal=f.pose.prop?.reveal??1;
    const hand=w&&(w.kind==='swordWave'||w.kind==='bombThrow')?this.adapter.world(w.from):undefined;
    const anchor=weapon?.base??hand;
    if(!anchor)return;
    if(weapon?.kind==='bomb'||w?.kind==='bombThrow'){
      const power=w?.kind==='bombThrow'?w.progress:0;
      this.follow('bomb',anchor,2.32+power*.96,(.81+.19*power)*reveal,0,'heldCrystal');
      if(weapon)this.follow('focus',weapon.tip,.68+.65*power,(.8+.17*Math.sin(f.time*6))*reveal,12);
    }else if(weapon?.kind==='knife'||w?.kind==='swordWave'){
      const power=w?.kind==='swordWave'?w.progress:f.stage==='windup'?.52:0;
      if(weapon){
        if(this.edge?.active)this.edge.setEndpoints(weapon.base,weapon.tip);
        else this.edge=this.fx.spawn({kind:'beam',groupId:'haimao-edge',start:weapon.base,end:weapon.tip,
          width:.72,originSize:.69,hitSize:.48});
        this.edge.setProgress?.(.49-.26*power+.024*Math.sin(f.time*5));
      }
      this.follow('focus',weapon?.tip??anchor,.83+power*1.13,(.68+.32*power)*reveal,21*f.time);
    }
  }

  private projectiles(camera:Camera,f:Frame,focus:Target) {
    for(const shot of f.projectiles) {
      const p=this.adapter.world(shot);
      // In-plane tangent of the real trajectory. A straight shot at the
      // camera should retain a broad blade instead of flipping at the apex.
      const v=this.direction.set(shot.vx,shot.vy,shot.vz).applyQuaternion(this.inverseView);
      const side=Math.hypot(v.x,v.y)/Math.max(.001,v.length());
      const angle=Math.atan2(v.y,v.x)*180/Math.PI;
      const key=String(shot.id), bomb=shot.kind==='bomb';
      if(side>.09) {
        const len=(bomb?3.9:6.8)*Math.min(1,side*2.2);
        const tail=this.back.set(v.x,v.y,0).normalize().applyQuaternion(camera.quaternion);
        // The end of the authored plume lies 0.51 local units ahead of its centre.
        tail.multiplyScalar(-.51*len);
        tail.x+=p.x;tail.y+=p.y;tail.z+=p.z;
        this.follow(bomb?'amber-trail':'wake',tail,len,.88,angle,'wake'+key);
      }
      if(bomb) {
        this.follow('bomb',p,2.68,1,0,'crystal'+key);
        if(shot.target===focus)this.mark('landing'+key,this.adapter.world(shot.to),shot.radius/unit,.84+.16*shot.progress);
      }else{
        this.follow('wave',p,3.15,1,side<.24?-14:angle-90,'blade'+key);
      }
    }
  }

  update(camera:Camera,f:Frame,actor:HaimaoEntity,focus:Target,weapon?:WeaponAnchors) {
    this.tick++;
    for(const h of this.bursts)if(!h.active)this.bursts.delete(h);
    if(f!==this.previous)this.transition(f,actor,camera);
    const w=f.target===focus?f.warning:null;
    const prev=this.previous;
    if(!w||prev?.warning?.kind!==w.kind || prev.target!==focus) {
      for(const h of this.beams)h.dispose();
      this.beams.length=0;
    }
    this.previous=f;
    this.inverseView.copy(camera.quaternion).invert();
    const center=this.adapter.world(f.pose.center);
    const dash=dashMotions.has(f.motion);
    const reform=f.motion==='scatter'||f.motion==='converge';
    if(dash||reform){
      // Open the corona once per special move, across its successive phases.
      this.eclipseStart??=f.time;
      const anchor=lift(center,height*.24);
      const back=this.back.copy(anchor).sub(camera.position);
      const distance=back.length();
      back.setLength(5.5).add(anchor);
      const age=f.time-this.eclipseStart;
      const open=1-.46*Math.exp(-age*7)+.22*Math.exp(-((age-.36)**2)/.12);
      const charge=w?.progress??(dash?.6:0);
      const scale=height*open*(1+.19*charge+.11*(1-actor.hp/actor.maxHp))*(1-.31*f.pose.scatter);
      this.follow('eclipse',back,scale,Math.min(1,distance/9)*(1-.2*f.pose.scatter));
    }else{
      this.eclipseStart=undefined;
      if(f.motion!=='down'&&f.stage!=='air'){
        // Ground the mist behind the boots, with rising embers clear of the face.
        const p=actor.position;
        const mist=this.back.set(p.x-camera.position.x,0,p.z-camera.position.z).setLength(2.2).add(p);
        mist.y+=height*.13;
        this.follow('mist',mist,height*.85,.91+.07*Math.sin(f.time*1.7));
      }
    }
    if(w)this.telegraph(w);
    const armed=!dash&&!reform&&f.motion!=='down';
    this.weaponFx(f,armed?w:null,armed?weapon:undefined);
    this.projectiles(camera,f,focus);
    for(const [key,row] of this.loops)if(row.tick!==this.tick) {
      row.handle.dispose();
      this.loops.delete(key);
    }
  }

  event(s:CombatSignal) {
    const at=this.adapter.world(s.at);
    if(s.type==='reassemble'){
      if(s.cause==='impact')this.burst('rupture',lift(at,2.4),8.5);
      this.quake(at,9);
    }else if(s.type==='release'){
      if(s.kind==='swordWave'||s.kind==='swordSlash')this.burst('swing',at,s.kind==='swordWave'?8.2:6.6);
      else if(s.kind!=='bombThrow')this.burst('impact',at,4.1);
    }else if(s.type==='hit'){
      if(s.kind!=='bombThrow')this.burst('impact',lift(at,1),s.kind==='dashImpact'?3.1:1.36);
    }else if(s.kind==='bombThrow'){
      this.burst('shatter',at,1.26*s.radius/unit,'upright');
    }else if(s.kind==='swordWave'){
      this.burst('impact',at,Math.max(1.45,1.23*s.radius/unit));
    }else{
      this.quake(at,s.kind==='swordSlash'?5:3.3);
    }
  }

  /** The finite final cut outlives the entity. Scene reset still owns it. */
  defeat() {
    if(!this.previous)return;
    const p=this.adapter.world(this.previous.pose.center);
    this.fx.spawn({kind:'studio',groupId:'haimao-defeat',...p,scale:height*.89,quality});
    this.fx.spawn({kind:'studio',groupId:'haimao-rift',...p,y:this.adapter.groundY(p)+.12,space:'ground',scale:height*1.19,quality});
  }
  clear() {
    for(const row of this.loops.values())row.handle.dispose();
    this.loops.clear();
    this.edge?.dispose();
    this.edge=undefined;
    for(const h of this.beams)h.dispose();
    this.beams.length=0;
    for(const h of this.bursts)h.dispose();
    this.bursts.clear();
  }
}
