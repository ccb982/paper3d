import type { FxPoint,FxRuntime,FxStudioHandle } from '../../fx';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { simNow } from '../SimClock';
import type { Visibility } from '../visibility';
import { squall } from '../render/BlizzardWeather';
import { BLOCK_SIZE as B, BLOCKS_PER_SIDE as N, CHUNK_SIZE as C } from '../map/ChunkGenerator';
import type { RasterMap } from '../map/RasterMap';
import { hash2 } from '../map/TerrainNoise';
import { worldBlockKey } from '../map/WaterSurface';
import { ventOffset } from '../map/RegionalFinish';
import type { RegionalSite } from '../map/RegionalSites';

type Site = FxPoint & {t:RegionalSite;s:{mode:number;active:number;fuel:number}};
type Effect =
  | 'kjerag-snow'|'kjerag-drift'|'kjerag-flue'|'kjerag-thaw'|'kjerag-step'
  | 'siesta-fume'|'siesta-simmer'|'siesta-pressure'|'siesta-fault'|'siesta-eruption'|'siesta-cooling'
  | 'siesta-kindle'|'siesta-lava'|'leithanien-focus'|'leithanien-concord'|'rim-hoist'
  | 'rim-leaves'|'rim-dust'|'rim-drill'|'columbia-vent'|'columbia-shunt'|'columbia-rail'
  | 'leithanien-pollen'|'leithanien-fast'|'leithanien-slow'|'iberia-spray'|'iberia-guide'
  | 'aegir-air'|'aegir-scan'|'aegir-echo'|'victoria-steam'|'victoria-bell';
type Anchor = FxPoint & {id:string;kind:Effect;seed:number;score:number;scale:number;period:number;owner?:Site};
type Lease = {handle?:FxStudioHandle;next:number;owner?:Site};
const AMBIENT_LIMIT=MOBILE_RUNTIME?3:6;
const CUE_LIMIT=MOBILE_RUNTIME?7:12;
const quality=MOBILE_RUNTIME?'mobile':undefined;
const d2=(a:FxPoint,b:FxPoint)=>(a.x-b.x)**2+(a.z-b.z)**2+(a.y-b.y)**2;

// The game only decides where a released group belongs and when it starts.
// All shapes, colours, tracks, particle motion, depth, batching and LOD are
// Studio assets and FxRuntime responsibilities. No scene or renderer here.
export class RegionalTerrainFx {
  private fx:FxRuntime|null=null;
  private vis:Visibility|null=null;
  private ambient=new Map<string,Lease>();
  private cues=new Map<FxStudioHandle,Site|undefined>();
  private scanIn=0;
  private nextShot=0;
  private nextStep=0;
  constructor(private map:RasterMap,private waterLevel:(block:number)=>number|undefined){}

  private burst(kind:Effect,p:FxPoint,scale:number,ground:boolean,owner?:Site){
    const vis=this.vis,fx=this.fx;
    if(!fx||!vis||this.cues.size>=CUE_LIMIT||!vis.intersectsSphere(p.x,p.y,p.z,scale*2.3))return;
    const h=fx.spawn({kind:'studio',groupId:'terrain-'+kind,...p,scale,space:ground?'ground':'upright',
      seed:Math.floor(hash2(Math.round(8*p.x),Math.round(8*p.z),this.map.worldSeed+Math.floor(simNow()*12))*4294967296),quality});
    if(h.active){this.cues.set(h,owner);return h;}
  }
  vent(x:number,y:number,z:number,kind:'pressure'|'eruption'|'cooling'|'kindle'|'lava'){
    const scale={pressure:1.45,eruption:1.92,cooling:1.27,kindle:1.34,lava:.91}[kind];
    this.burst(`siesta-${kind}`,{x,y:y+.07,z},scale,kind==='kindle');
  }
  // u and v are measured in fixture space, including rotated banks and tracks.
  cue(d:Site,kind:Effect,u:number,h:number,v:number,scale:number,ground=false){
    const {dx,dz}=d.t;
    return this.burst(kind,{x:d.x+u*dz+v*dx,y:d.y+h,z:d.z-u*dx+v*dz},scale,ground,d);
  }
  stopCue(h?:FxStudioHandle){if(h&&this.cues.delete(h))h.dispose();}
  waterCue(d:Site,kind:'aegir-scan'|'iberia-guide',v:number,scale:number){
    if(!this.fx||!this.vis)return;
    const x=d.x+d.t.dx*v,z=d.z+d.t.dz*v;
    const bx=Math.floor(x/B),bz=Math.floor(z/B);
    if(!this.map.getChunkData(Math.floor(x/C),Math.floor(z/C))||this.map.iceLevel?.(bx,bz)!==undefined)return;
    const y=this.waterLevel(worldBlockKey(bx,bz));
    if(y===undefined||!Number.isFinite(y)||this.map.surfaceHeightAt(x,z)>=y)return;
    this.burst(kind,{x,y:y+.09,z},scale,kind==='aegir-scan',d);
  }
  detach(site:Site){
    for(const [id,l] of this.ambient)if(l.owner===site){l.handle?.dispose();this.ambient.delete(id);}
    for(const [h,d] of this.cues)if(d===site){h.dispose();this.cues.delete(h);}
  }
  clear(){
    for(const l of this.ambient.values())l.handle?.dispose();
    for(const h of this.cues.keys())h.dispose();
    this.cues.clear();this.ambient.clear();this.fx=null;this.vis=null;
    this.nextShot=this.scanIn=this.nextStep=0;
  }

  /** Triggered by actual displacement, including non-mountain snow. */
  powder(p:FxPoint,shot=false){
    const now=simNow();
    if(shot){
      if(now<this.nextShot)return;
      this.nextShot=now+(MOBILE_RUNTIME?.14:.075);
    }else{
      if(now<this.nextStep)return;
      this.nextStep=now+.19;
    }
    this.burst('kjerag-step',{x:p.x,y:p.y+.044,z:p.z},shot?1.31:.79,false);
  }
  present(dt:number,fx:FxRuntime|null,vis:Visibility|null,p:FxPoint,devices:Iterable<Site>){
    if(fx!==this.fx||!vis)this.clear();
    if(!fx||!vis)return;
    this.fx=fx;this.vis=vis;
    for(const h of this.cues.keys())if(!h.active)this.cues.delete(h);
    const now=simNow();
    if((this.scanIn-=dt)>0)return;
    this.scanIn=MOBILE_RUNTIME?.32:.22;
    const map=this.map,seed=map.worldSeed,anchors:Anchor[]=[];
    const under=map.underRoof(p.x,p.y,p.z);
    const add=(kind:Effect,x:number,y:number,z:number,scale:number,period=0,priority=0,owner?:Site)=>{
      if(!Number.isFinite(y)||Math.abs(y-p.y)>14||!vis.intersectsSphere(x,y+scale*.45,z,scale*1.65))return;
      const q=hash2(Math.floor(x*4),Math.floor(z*4),seed+34914);
      const id=kind+'/'+Math.floor(x*4)+'/'+Math.floor(z*4);
      const score=d2(p,{x,y,z})*(.84+.32*q)+priority-(this.ambient.has(id)?56:0);
      anchors.push({x,y,z,scale,kind,id,score,seed:Math.floor(q*4294967296),period,owner});
    };
    for(const d of devices){
      if(d2(d,p)>39**2)continue;
      const {x,y,z,t,s}=d;
      if(t.kind==='kjerag'&&s.mode)add('kjerag-flue',x,y+6.04,z,1.53,0,-1500,d);
      if(t.kind==='leithanien')add('leithanien-pollen',x-t.dx*.84,y+.9,z-t.dz*.84,1.82,0,-200,d);
      if(t.kind==='columbia')add('columbia-vent',x,y+2.045,z,1.15,6.3,-120,d);
      if(t.kind==='victoria')add('victoria-steam',x+t.dz*1.36,y+.32,z-t.dx*1.36,.85,6.4,-160,d);
      if((t.kind==='fan'||t.kind==='survey'||t.kind==='cart'||t.kind==='winch')&&under)
        add('rim-dust',x,y+.42,z,1.51,0,-150,d);
    }
    // Sample only loaded neighbours at 3-5 Hz. No ensureData, water solve,
    // decoration walk or persistent record per tile. Hash salt is visual-only.
    const radius=MOBILE_RUNTIME?22:32;
    for(let cx=Math.floor((p.x-radius)/C);cx<=Math.floor((p.x+radius)/C);cx++)
      for(let cz=Math.floor((p.z-radius)/C);cz<=Math.floor((p.z+radius)/C);cz++){
        const cd=map.getChunkData(cx,cz);
        if(!cd?.landform||!cd.finishHints)continue;
        const key=cd.groupKey;
        if(key==='kjerag'&&(under||squall.value.y>.04))continue;
        for(let i=0;i<N*N;i++){
          const id=cd.blockTypes[i],hint=cd.finishHints[i],vent=hint>>8;
          if(id<10&&id!==4||cd.building?.reserved[i]||Number.isFinite(cd.caveCap?.[i]))continue;
          const bx=cx*N+i%N,bz=cz*N+Math.floor(i/N);
          const f=hash2(bx,bz,seed+33479);
          const water=id===4;
          if(water&&key!=='iberia'&&key!=='aegir')continue;
          if(!vent&&f>(water?.28:key==='kjerag'?.31:.13))continue;
          if(!water&&((key==='siesta'&&!vent)||(key==='columbia'&&(!(hint&15)||id!==21))||
              (key==='victoria'&&(id!==16||hint<16))||key==='iberia'||key==='aegir'))continue;
          const x=bx*B+2+(vent?ventOffset(vent):(f-.15)*3.5);
          const z=bz*B+2+(vent?ventOffset(vent>>4):hash2(bx,bz,seed+33480)*1.7-.85);
          if((p.x-x)**2+(p.z-z)**2>radius*radius)continue;
          if(water){
            if(under||map.iceLevel?.(bx,bz)!==undefined)continue;
            const y=this.waterLevel(worldBlockKey(bx,bz));
            if(y===undefined||!Number.isFinite(y))continue;
            const depth=y-map.surfaceHeightAt(x,z);
            if(depth<=.03)continue;
            if(key==='iberia'&&(depth<=.85||(hint&240)!==0))add('iberia-spray',x,y+.02,z,.68+f,4.1+6*f);
            if(key==='aegir')add('aegir-air',x,y-.05,z,.84+f,5.2+7*f);
            continue;
          }
          if(map.isLevelPatched(x,z))continue;
          const y=map.surfaceHeightAt(x,z);
          if(under||map.underRoof(x,y+.05,z))continue;
          if(key==='kjerag'&&(id===10||id===14||id===17||id===19)){
            add('kjerag-snow',x,y+.15,z,3.52+3.09*f);
            if((hint&15)!==0&&id===14)add('kjerag-drift',x,y+.15,z,2.82,0,44);
          }else if(key==='siesta'&&vent){
            add('siesta-simmer',x,y+.05,z,1.02+f*.52,3.15+2.6*f);
            add('siesta-fume',x,y+.04,z,1.23+f*.41,0,33);
          }else if(key==='rim'&&(id===17||id===15)){
            add('rim-leaves',x,y+.28,z,1.23+2*f,5.9+10*f);
          }else if(key==='rim'&&(id===11||id===19||id===20)){
            add('rim-dust',x,y+.2,z,1.85+3*f,7.6+8*f);
          }else if(key==='columbia'&&(hint&15)&&id===21){
            add('columbia-vent',x,y+.05,z,.95,6.3+10*f);
          }else if(key==='leithanien'&&hint>=16){
            add('leithanien-pollen',x,y+.18,z,1.56+f*3);
          }else if(key==='victoria'&&id===16&&hint>=16){
            add('victoria-steam',x,y+.07,z,.65,8.2+8*f);
          }
        }
      }

    anchors.sort((a,b)=>a.score-b.score);
    const selected:Anchor[]=[];
    for(const a of anchors){
      if(selected.length>=AMBIENT_LIMIT)break;
      if(selected.some(b=>a.kind===b.kind&&d2(a,b)<(a.kind==='kjerag-snow'?29:55)))continue;
      selected.push(a);
    }
    for(const [id,l] of this.ambient)if(!selected.some(a=>id===a.id)){
      l.handle?.dispose();this.ambient.delete(id);
    }
    for(const a of selected){
      let lease=this.ambient.get(a.id);
      if(!lease){
        // Stagger bursts on separate vents instead of firing the entire
        // landscape on the same frame when a neighbouring chunk loads.
        lease={next:a.period?now+Math.min(a.period*.52,1.6)*(a.seed%271)/271:now,owner:a.owner};
        this.ambient.set(a.id,lease);
      }
      if(lease.handle?.active){lease.handle.setPosition(a.x,a.y,a.z);continue;}
      if(now<lease.next)continue;
      const sustain=!a.period;
      const h=fx.spawn({kind:'studio',groupId:'terrain-'+a.kind,x:a.x,y:a.y,z:a.z,
        scale:a.scale,space:'upright',sustain,seed:a.seed,quality,ambient:a.kind!=='kjerag-flue',
        elapsed:sustain?now+(a.seed%794)*.01:0});
      if(h.active)lease.handle=h;
      lease.next=now+(h.active?a.period:.67);
    }
  }
}
