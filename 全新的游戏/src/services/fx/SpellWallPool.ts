// Game-only area spell. A wall is one logical lease, independent of camera,
// with two rows of pooled visual nodes using the existing Studio runtime.
import {type FxRuntime,type FxStudioHandle,type FxPoint} from '../../fx';
import {DEPLOY_ITEM_RADIUS} from './DeployItemArc';
import {SpellCastPresentation,makeCastVisual,sampleCastVisual,cancelCastVisual,type SpellCastVisual} from './SpellCastPresentation';
import type {Visibility} from '../visibility';
import type * as THREE from 'three';
import {SpellWallMarker} from './SpellWallMarker';
import type {SceneFirePool} from './SceneFirePool';
import type {EntityBase} from '../../entity/EntityBase';
import type {SwarmSystem} from '../../systems/swarm/SwarmSystem';
import {applyDamage} from '../combat/DamagePipeline';
import {GroundScorchStripPool} from '../render/GroundScorch';

export const SPELL_WALL=Object.freeze({
  itemId:'ifrit_residual_flame',width:15,depth:6,lifetime:30,
  slow:.65,attackRatio:.6,tickSeconds:.5,fade:.55,rows:2,segments:6,
});
const MAX_WALLS=16,CELL=16,STEP=SPELL_WALL.width/SPELL_WALL.segments;
const ROW_OFFSET=SPELL_WALL.depth*.25,ROW_HALF=1.1,FLAME_SCALE=2.65;
type Node={x:number;y:number;z:number;seed:number;handle:FxStudioHandle|null;strength:number};
type Wall={x:number;z:number;cos:number;sin:number;age:number;damage:number;nodes:Node[];keys:string[];cast:SpellCastVisual|null};
const smooth=(v:number)=>{const a=Math.max(0,Math.min(1,v));return a*a*(3-2*a);};
export class SpellWallPool {
  private readonly live=new Set<Wall>();
  private readonly scorch=new GroundScorchStripPool();
  private readonly free:Wall[]=[];
  private readonly grid=new Map<string,Set<Wall>>();
  private clock=0;
  private nextSeed=1;
  private active=0;
  private readonly flights=new Set<SpellCastVisual>();
  private castPresentation:SpellCastPresentation|null=null;
  private revision=0;
  get heatRevision(){return this.revision;}
  get flightCount(){return this.flights.size;}
  get castReady(){return this.castPresentation?.ready??false;}
  preloadPresentation(fx:FxRuntime|null,scene:THREE.Scene|null){
    if(!fx||!scene)return;
    if(!this.castPresentation)this.castPresentation=new SpellCastPresentation(scene,fx,()=>this.flights);
    if(!this.marker){
      const marker=this.marker=new SpellWallMarker(scene);
      this.detachMarker=fx.registerWorldPresentation((_dt,_camera,frame)=>{
        if(!this.live.size){marker.hide();return;}
        marker.begin();
        for(const w of this.live){
          if(w.age<0)continue;
          const a=smooth(w.age/.35)*(1-smooth((w.age-SPELL_WALL.lifetime)/SPELL_WALL.fade));
          const heading=Math.atan2(w.sin,w.cos);
          for(const p of w.nodes)marker.add(frame,p.x,p.y,p.z,heading,STEP,2*ROW_HALF,a);
        }
        marker.end(frame);
      },pass=>marker.prewarm(pass));
    }
  }
  private marker:SpellWallMarker|null=null;
  private detachMarker:(()=>void)|null=null;
  get count(){return this.live.size;}
  get canPlace(){return this.live.size<MAX_WALLS;}
  get visualCount(){let n=0;for(const w of this.live)for(const p of w.nodes)if(p.handle?.visible??p.handle?.active)n++;return n;}
  cast(from:FxPoint,to:FxPoint,heading:number,height:(x:number,z:number)=>number,attackPower=10):boolean{
    if(![from.x,from.y,from.z,to.x,to.y,to.z].every(Number.isFinite)||Math.hypot(to.x-from.x,to.z-from.z)>DEPLOY_ITEM_RADIUS+1e-5)return false;
    const c=makeCastVisual(from,{x:to.x,y:to.y+.18,z:to.z},this.nextSeed++);
    if(!this.spawn(to.x,to.z,heading,height,c,attackPower))return false;
    sampleCastVisual(c,0);this.flights.add(c);return true;
  }
  spawn(x:number,z:number,heading:number,height:(x:number,z:number)=>number,cast:SpellCastVisual|null=null,attackPower=10):boolean{
    if(!this.canPlace||![x,z,heading,attackPower].every(Number.isFinite))return false;
    const cos=Math.cos(heading),sin=Math.sin(heading);
    const w=this.free.pop()??{x:0,z:0,cos:0,sin:0,age:0,damage:0,cast:null,keys:[],nodes:Array.from({length:SPELL_WALL.rows*SPELL_WALL.segments},()=>({x:0,y:0,z:0,seed:0,handle:null,strength:0}))};
    Object.assign(w,{x,z,cos,sin,age:cast?-cast.arc.duration:0,damage:Math.max(1,Math.round(attackPower*SPELL_WALL.attackRatio)),cast});
    for(let row=0;row<SPELL_WALL.rows;row++)for(let col=0;col<SPELL_WALL.segments;col++){
      const along=(col+.5-SPELL_WALL.segments*.5)*STEP,side=(row===0?-1:1)*ROW_OFFSET;
      const px=x+along*cos+side*sin,pz=z-along*sin+side*cos;
      const py=height(px,pz);
      if(!Number.isFinite(py)){this.free.push(w);return false;}
      Object.assign(w.nodes[row*SPELL_WALL.segments+col],{x:px,y:py,z:pz,seed:this.nextSeed++,handle:null,strength:0});
    }
    const r=Math.hypot(SPELL_WALL.width*.5,SPELL_WALL.depth*.5);
    for(let cx=Math.floor((x-r)/CELL);cx<=Math.floor((x+r)/CELL);cx++)for(let cz=Math.floor((z-r)/CELL);cz<=Math.floor((z+r)/CELL);cz++){
      const key=cx+','+cz;let bucket=this.grid.get(key);if(!bucket)this.grid.set(key,bucket=new Set());bucket.add(w);w.keys.push(key);
    }
    this.live.add(w);if(!cast){this.active++;this.revision++;this.igniteScorch(w);}return true;
  }
  private igniteScorch(w:Wall){
    this.scorch.ignite(w.x,w.z,w.cos,w.sin,(SPELL_WALL.segments-1)*STEP*.5,ROW_OFFSET,ROW_HALF,w.nodes,w.age);
  }
  // Two gameplay strips, not a physics barrier. Shared by both enemy LOD carriers.
  contains(x:number,y:number,z:number):boolean{return this.damageAt(x,y,z,true)>0;}
  /** Snapshot final player ATK at throw time. Overlapping walls preserve the
   * old one-hit-per-tick rule, using the strongest active wall. */
  damageAt(x:number,y:number,z:number,any=false):number{
    if(!this.active||![x,y,z].every(Number.isFinite))return 0;
    const bucket=this.grid.get(Math.floor(x/CELL)+','+Math.floor(z/CELL));if(!bucket)return 0;
    let damage=0;
    for(const w of bucket){
      if(w.age<0||w.age>=SPELL_WALL.lifetime)continue;
      const dx=x-w.x,dz=z-w.z,along=dx*w.cos-dz*w.sin,side=dx*w.sin+dz*w.cos;
      if(Math.abs(along)>SPELL_WALL.width*.5||Math.abs(Math.abs(side)-ROW_OFFSET)>ROW_HALF)continue;
      const col=Math.max(0,Math.min(SPELL_WALL.segments-1,Math.floor((along+SPELL_WALL.width*.5)/STEP)));
      const p=w.nodes[(side<0?0:SPELL_WALL.segments)+col];
      if(y>=p.y-.5&&y<=p.y+FLAME_SCALE*1.8){if(any)return w.damage;damage=Math.max(damage,w.damage);}
    }
    return damage;
  }
  // Special flames warm nearby actors without requiring damage contact.
  warms(x:number,y:number,z:number):boolean{
    if(!this.active||![x,y,z].every(Number.isFinite))return false;
    for(let cx=Math.floor((x-6)/CELL);cx<=Math.floor((x+6)/CELL);cx++)
      for(let cz=Math.floor((z-6)/CELL);cz<=Math.floor((z+6)/CELL);cz++){
        const bucket=this.grid.get(cx+','+cz);if(!bucket)continue;
        for(const w of bucket){
          if(w.age<0||w.age>=SPELL_WALL.lifetime)continue;
          if(w.nodes.some(p=>Math.abs(y-p.y)<4&&(x-p.x)**2+(z-p.z)**2<36))return true;
        }
      }
    return false;
  }
  speedScale=(x:number,y:number,z:number)=>this.contains(x,y,z)?SPELL_WALL.slow:1;
  // Clocks are independent of rendering and the standard fire extinguish mechanic.
  advance(dt:number,ordinary:SceneFirePool){
    const delta=Math.max(0,Number.isFinite(dt)?dt:0);
    this.scorch.advance(delta);
    for(const w of this.live){
      const pending=w.age<0,was=w.age<SPELL_WALL.lifetime;w.age+=delta;
      if(pending&&w.cast){
        sampleCastVisual(w.cast,1+w.age/w.cast.arc.duration);
        if(w.age>=0){this.active++;this.revision++;this.flights.delete(w.cast);this.igniteScorch(w);}
      }
      if(was&&w.age>=SPELL_WALL.lifetime){
        this.active--;this.revision++;
        // Logical ownership transfers at 30s exactly once; the remaining spell
        // leases are presentation-only and fade while ordinary fire fades in.
        for(const p of w.nodes)ordinary.ignite(p.x,p.y,p.z,FLAME_SCALE,p.seed);
      }
      if(w.age>=SPELL_WALL.lifetime+SPELL_WALL.fade)this.retire(w);
    }
  }
  tickDamage(dt:number,enemies:readonly EntityBase[],swarm:SwarmSystem){
    if(!this.active){this.clock=0;return;}
    this.clock+=Math.max(0,Number.isFinite(dt)?dt:0);
    if(this.clock+1e-8<SPELL_WALL.tickSeconds)return;
    this.clock=Math.max(0,this.clock-SPELL_WALL.tickSeconds)%SPELL_WALL.tickSeconds;
    for(const e of enemies){
      if(e.camp!=='enemy'||e.dead||e.hp<=0||e.tierStashed||e.lifeState!=='active')continue;
      const p=e.position;
      const damage=this.damageAt(p.x,p.y,p.z);
      if(damage)applyDamage(damage,null,e,{type:'spell_fire',ignoreDefense:true});
    }
    for(let i=0;i<swarm.count;i++)if(swarm.agentAlive(i)){
      const damage=this.damageAt(swarm.agentX(i),swarm.agentY(i),swarm.agentZ(i));
      if(damage)swarm.damageAgent(i,damage,true);
    }
  }
  present(fx:FxRuntime|null,view:Visibility|null,scene?:THREE.Scene|null){
    this.scorch.present(view);
    if(fx&&scene&&this.live.size)this.preloadPresentation(fx,scene);
    for(const w of this.live){
      if(w.cast)this.castPresentation?.present(w.cast,view);
      if(w.age<0)continue;
      const strength=smooth(w.age/.35)*(1-smooth((w.age-SPELL_WALL.lifetime)/SPELL_WALL.fade));
      for(const p of w.nodes){
        if(!fx){this.release(p);continue;}
        if(!p.handle?.active)p.handle=fx.spawn({kind:'studio',groupId:'ifrit-spell-flame',x:p.x,y:p.y+.78*FLAME_SCALE+.04,z:p.z,scale:FLAME_SCALE,space:'upright',seed:p.seed,sustain:true});
        p.handle.setStrength(strength);
      }
    }
  }
  private release(p:Node){p.handle?.dispose();p.handle=null;}
  private retire(w:Wall){
    if(w.age>=0&&w.age<SPELL_WALL.lifetime){this.active--;this.revision++;}
    if(w.cast){cancelCastVisual(w.cast);this.flights.delete(w.cast);w.cast=null;}
    for(const p of w.nodes)this.release(p);
    for(const key of w.keys){const bucket=this.grid.get(key);bucket?.delete(w);if(!bucket?.size)this.grid.delete(key);}
    w.keys.length=0;this.live.delete(w);this.free.push(w);
  }
  clear(){for(const w of this.live)this.retire(w);this.scorch.clear();this.clock=0;this.marker?.hide();this.castPresentation?.hide();}
  dispose(){this.clear();this.detachMarker?.();this.detachMarker=null;this.marker?.dispose();this.marker=null;this.castPresentation?.dispose();this.castPresentation=null;}
}
