// A 3 m placement cell owns at most one plant. Its key survives slope rejection,
// crater resnapping and reordering of the chunk's decoration plan.
export const PLANT_CELL=3;
export const plantCell=(x:number,z:number)=>Math.floor(x/PLANT_CELL)*1048576+Math.floor(z/PLANT_CELL);
export type PlantRoot={key:string;x:number;y:number;z:number;h?:number};
export type PlantBlast={x:number;y:number;z:number;radius:number};
type Scar=PlantBlast & {at:number};
// Same day-scoped burn record, shared by active state, heat-source history
// and one pending propagation pulse. No second vegetation state machine.
type Burn={at:number;duration:number;root:PlantRoot;until:number;due:number;radius:number;id:number};
export const PLANT_SPREAD_DELAY=1.2;
const MAX_SPREAD_RADIUS=6.5;
const SPREAD_BUDGET=24;
const spreadRadius=(key:string)=>key==='young_tree'?MAX_SPREAD_RADIUS:key==='berry_bush'?5.2:4.6;
export type PlantHeatPulse=Readonly<Burn>;
function heatCrosses(source:PlantHeatPulse,target:PlantRoot){
  const dx=target.x-source.root.x,dz=target.z-source.root.z;
  return plantCell(target.x,target.z)!==source.id&&dx*dx+dz*dz<=source.radius*source.radius
    &&Math.abs(target.y-source.root.y)<=1.55;
}
export const FREEZE_PLANT=.78;
export const SCORCH_REACH=1.68;
const burnDuration=(key:string)=>key==='young_tree'?14:key==='berry_bush'?9:5;
export function blastDistance(p:PlantRoot,s:PlantBlast){
  const h=p.h??(p.key==='young_tree'?3.6:p.key==='berry_bush'?1.25:.8);
  const dy=Math.max(0,s.y-p.y-h,p.y-s.y);
  return Math.hypot(p.x-s.x,p.z-s.z,dy)/s.radius;
}

/** Day-scoped damage. Only hits and fires are recorded. Frost is reversible weather.
 * No dependency on active chunks, the renderer, wall-clock time or visibility. */
export class PlantDamage {
  private time=0;
  private resetSerial=0;
  get resetRevision(){return this.resetSerial;}
  private readonly lost=new Set<number>();
  private readonly burning=new Map<number,Burn>();
  // Keep source position after it burns out so a later streamed neighbour
  // can resolve the same historical fire without generating distant chunks.
  private readonly heatHistory=new Map<number,Burn>();
  private readonly pulses:Burn[]=[];
  private readonly strikes:Scar[]=[];
  get hasDamage(){return !!(this.strikes.length||this.lost.size||this.burning.size);}
  get hasFlames(){return this.burning.size>0;}
  clear(){
    this.time=0;
    this.resetSerial++;
    this.strikes.length=0;
    this.lost.clear();
    this.burning.clear();
    this.heatHistory.clear();
    this.pulses.length=0;
  }
  /** One pulse per plant, ordered by ignition time. A small fixed budget avoids
   * a long frame if a whole forest is ignited at once. Delayed pulses retain
   * their scheduled time, including when a large dt crossed burn-out. */
  advance(dt:number,spread?:(source:PlantHeatPulse)=>void){
    if(!Number.isFinite(dt)||dt<0)return;
    this.time+=dt;
    if(spread){
      for(let n=0;n<SPREAD_BUDGET&&this.pulses[0]?.due<=this.time;n++){
        const source=this.popPulse()!;
        if(this.heatHistory.get(source.id)===source&&source.due<source.until)spread(source);
      }
    }
    for(const [id,b] of this.burning)if(this.time>=b.until)this.destroy(id);
  }
  private pushPulse(b:Burn){
    const h=this.pulses;let i=h.length;h.push(b);
    while(i>0){const p=(i-1)>>1;if(h[p].due<=b.due)break;h[i]=h[p];i=p;}h[i]=b;
  }
  private popPulse(){
    const h=this.pulses,first=h[0],last=h.pop()!;
    if(h.length){let i=0;for(;;){let c=i*2+1;if(c>=h.length)break;if(c+1<h.length&&h[c+1].due<h[c].due)c++;if(last.due<=h[c].due)break;h[i]=h[c];i=c;}h[i]=last;}
    return first;
  }
  private destroy(id:number,cutoff?:number){
    const b=this.heatHistory.get(id);
    if(b&&cutoff!==undefined)b.until=Math.min(b.until,cutoff);
    this.lost.add(id);
    this.burning.delete(id);
  }
  private light(p:PlantRoot,at:number):boolean{
    const id=plantCell(p.x,p.z),old=this.burning.get(id);
    if(this.lost.has(id)||old&&old.at<=at)return false;
    const duration=burnDuration(p.key);
    const root={key:p.key,x:p.x,y:p.y,z:p.z,h:p.h};
    const b:Burn={at,duration,root,until:at+duration,due:at+PLANT_SPREAD_DELAY,radius:spreadRadius(p.key),id};
    this.heatHistory.set(id,b);this.pushPulse(b);
    if(this.time>=b.until)this.destroy(id);
    else this.burning.set(id,b);
    return true;
  }
  /** Only active/past heat from an actual burning plant can propagate. Same
   * height band prevents a fire below a cave ceiling jumping to the top. */
  igniteFrom(source:PlantHeatPulse,p:PlantRoot):boolean{
    if(source.due>this.time||source.due>=source.until||!heatCrosses(source,p))return false;
    return this.light(p,source.due);
  }
  private resolveSpread(p:PlantRoot){
    const id=plantCell(p.x,p.z);
    if(this.lost.has(id))return;
    let earliest=Infinity;
    for(let cz=Math.floor((p.z-MAX_SPREAD_RADIUS)/PLANT_CELL);cz<=Math.floor((p.z+MAX_SPREAD_RADIUS)/PLANT_CELL);cz++)
      for(let cx=Math.floor((p.x-MAX_SPREAD_RADIUS)/PLANT_CELL);cx<=Math.floor((p.x+MAX_SPREAD_RADIUS)/PLANT_CELL);cx++){
        const b=this.heatHistory.get(cx*1048576+cz);
        if(b&&b.due<=this.time&&b.due<b.until&&b.due<earliest&&heatCrosses(b,p))earliest=b.due;
      }
    if(Number.isFinite(earliest))this.light(p,earliest);
  }
  recordStrike(s:PlantBlast,elapsed=0){
    const {x,y,z,radius}=s;
    if(!Number.isFinite(x+y+z+radius+elapsed)||radius<=0||radius>24)return;
    this.strikes.push({x,y,z,radius,at:this.time-Math.max(0,elapsed)});
  }
  /** Resolve past strikes lazily for terrain that had no instantiated plants at impact. */
  resolve(p:PlantRoot,sheltered:boolean){
    const id=plantCell(p.x,p.z);
    if(this.lost.has(id))return;
    for(const s of this.strikes){
      const d=blastDistance(p,s);
      if(d<=1){this.destroy(id,s.at);return;}
      if(!sheltered&&d<SCORCH_REACH)this.light(p,s.at);
    }
    this.resolveSpread(p);
  }
  shatter(p:PlantRoot){this.destroy(plantCell(p.x,p.z),this.time);}
  ignite(p:PlantRoot){this.light(p,this.time);}
  /** 0 intact, (0,1) active burn, 1 completely consumed. */
  damage(p:PlantRoot){
    const id=plantCell(p.x,p.z);
    if(this.lost.has(id))return 1;
    const b=this.burning.get(id);
    return b?.duration ? .01+.99*Math.min(1,(this.time-b.at)/b.duration) : 0;
  }
}
