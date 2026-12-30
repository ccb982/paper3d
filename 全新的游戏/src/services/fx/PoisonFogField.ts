import {MathUtils} from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {meteorPoisonDensityAt,meteorPoisonProfile,type MeteorStrike} from '../../systems/world/DisasterDirector';
import {hash2} from '../map/TerrainNoise';
import {poisonAtmosphere} from '../render/PoisonAtmosphere';
import type {Visibility} from '../visibility';
import type {FxRuntime,FxStudioHandle} from '../../fx';

type Candidate={key:string;x:number;z:number;scale:number;ground:number;seed:number;density:number;score:number};
type Patch={handle:FxStudioHandle;candidate:Candidate;strength:number;target:number};
const NEAR_CAP=MOBILE_RUNTIME?5:8,FAR_CAP=MOBILE_RUNTIME?3:5;
const CAP=NEAR_CAP+FAR_CAP+2;

/** World-anchored cloud field, not a single camera-facing stretched sheet.
 * Only nearby/visible samples lease the existing editor's smoke playback.
 * The simulation remains camera-independent; this class never deals damage. */
export class PoisonFogField {
  private readonly patches=new Map<string,Patch>();
  private stamp=-Infinity;
  private lastAge=0;
  private cameraGround=0;
  private desiredAtmosphere=0;
  constructor(private fx:FxRuntime|null,private ground:(x:number,z:number)=>number){}
  get count(){return this.patches.size;}
  update(strikes:readonly MeteorStrike[],age:number,vis:Visibility,covered=false){
    const dt=Math.max(0,Math.min(2,age-this.lastAge));this.lastAge=age;
    const fields=strikes.map(s=>({s,t:age-s.at,f:meteorPoisonProfile(age-s.at)})).filter(p=>p.f.density>.002);
    if(!fields.length){this.clear();return;}
    const density=(x:number,z:number)=>{let v=0;for(const {s,t,f} of fields)v=Math.max(v,meteorPoisonDensityAt(s,t,x,z,f));return v;};
    if(age-this.stamp>=.22){
      this.stamp=age;
      const local=density(vis.camX,vis.camZ);
      if(local>.002){const y=this.ground(vis.camX,vis.camZ);this.cameraGround=Number.isFinite(y)?y:vis.camY-5;}
      this.desiredAtmosphere=covered?0:local*(1-MathUtils.smoothstep(vis.camY-this.cameraGround,5,13));
      for(const p of this.patches.values())p.target=0;
      const select=(cell:number,min:number,max:number,cap:number,tier:number)=>{
        const list:Candidate[]=[];
        const cx=Math.floor(vis.camX/cell),cz=Math.floor(vis.camZ/cell),n=Math.ceil(max/cell)+1;
        for(let ix=cx-n;ix<=cx+n;ix++)for(let iz=cz-n;iz<=cz+n;iz++){
          const seed=Math.floor(hash2(ix,iz,723+tier)*0xffffff);
          const key=tier+':'+ix+':'+iz;
          const x=(ix+.5+(hash2(ix,iz,91)-.5)*.55)*cell;
          const z=(iz+.5+(hash2(ix,iz,113)-.5)*.55)*cell;
          const dist=vis.distance(x,z);
          if(dist>max||dist<min)continue;
          const den=density(x,z);if(den<.02)continue;
          const facing=(x-vis.camX)*vis.fwdX+(z-vis.camZ)*vis.fwdZ;
          if(dist>cell*1.4&&facing< -cell*.5)continue;
          const score=dist-.15*Math.max(0,facing)-(this.patches.has(key)?cell*.22:0);
          const scale=cell*(.67+.18*hash2(ix,iz,492));
          list.push({key,x,z,scale,seed,density:den,ground:0,score});
        }
        list.sort((a,b)=>a.score-b.score);
        let selected=0;
        for(const c of list){
          const y=this.ground(c.x,c.z),prior=this.patches.get(c.key)?.candidate.ground;
          // Far/coarse chunks may not have a loaded height table. Retain the
          // previous anchor, or temporarily use the strongest source elevation.
          // The cloud never causes terrain generation or disappears at a data seam.
          let fallback=prior??0;
          if(!Number.isFinite(y)&&prior===undefined){let best=0;for(const {s,t,f} of fields){
            const q=meteorPoisonDensityAt(s,t,c.x,c.z,f);if(q>best){best=q;fallback=s.y;}
          }}
          c.ground=Number.isFinite(y)?prior===undefined?y:MathUtils.lerp(prior,y,.5):fallback;
          this.select(c,age);if(++selected>=cap)break;
        }
      };
      select(15,0,43,NEAR_CAP,0);
      select(30,39,132,FAR_CAP,1);
      // A small newly forming field can be narrower than a lattice cell.
      if(![...this.patches.values()].some(p=>p.target>0))for(const {s,f} of fields.slice(0,2)){
        if(vis.distance(s.x,s.z)>135)continue;
        const y=this.ground(s.x,s.z);
        this.select({key:'seed:'+s.id,x:s.x,z:s.z,scale:Math.min(12,Math.max(3,s.radius*f.radius)),ground:Number.isFinite(y)?y:s.y,seed:193,density:f.density,score:0},age);
      }
    }
    poisonAtmosphere.value+=(this.desiredAtmosphere-poisonAtmosphere.value)*(1-Math.exp(-dt*3.6));
    if(covered)poisonAtmosphere.value=0;
    for(const [key,p] of this.patches){
      if(!p.handle.active){this.patches.delete(key);continue;}
      p.strength+=(p.target-p.strength)*(1-Math.exp(-dt*3));
      if(p.target===0&&p.strength<.008){p.handle.dispose();this.patches.delete(key);continue;}
      const {x,z,ground,scale,seed}=p.candidate;
      // Small decorrelation in space, no camera wrapping and no sheet-sized scaling.
      const drift=Math.sin(age*.17+seed*.001)*1.65;
      p.handle.setPosition(x+drift,ground+.55+hash2(seed,3,17)*1.5,z+Math.cos(age*.12+seed*.001)*1.4);
      p.handle.setScale?.(scale,Math.min(.78,9/scale),scale*.84);
      p.handle.setStrength(p.strength);
    }
  }
  private select(c:Candidate,age:number){
    let p=this.patches.get(c.key);
    if(p?.handle.active){p.target=c.density;p.candidate=c;return;}
    if(this.patches.size>=CAP){
      const old=[...this.patches].filter(([,v])=>v.target===0).sort((a,b)=>a[1].strength-b[1].strength)[0];
      if(!old)return;
      old[1].handle.dispose();this.patches.delete(old[0]);
    }
    const h=this.fx?.spawn({kind:'studio',groupId:'disaster-meteor-poison',x:c.x,y:c.ground+1,z:c.z,scale:c.scale,space:'upright',sustain:true,seed:c.seed,elapsed:age,quality:MOBILE_RUNTIME?'mobile':undefined});
    if(!h?.active)return;
    p={handle:h,candidate:c,strength:0,target:c.density};this.patches.set(c.key,p);
  }
  clear(){for(const p of this.patches.values())p.handle.dispose();this.patches.clear();this.stamp=-Infinity;this.desiredAtmosphere=0;poisonAtmosphere.value=0;}
}
