// A 3 m placement cell owns at most one plant. Its key survives slope rejection,
// crater resnapping and reordering of the chunk's decoration plan.
export const PLANT_CELL=3;
export const plantCell=(x:number,z:number)=>Math.floor(x/PLANT_CELL)*1048576+Math.floor(z/PLANT_CELL);
export type PlantRoot={key:string;x:number;y:number;z:number;h?:number};
export type PlantBlast={x:number;y:number;z:number;radius:number};
type Scar=PlantBlast & {at:number};
type Burn={at:number;duration:number};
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
  private readonly lost=new Set<number>();
  private readonly burning=new Map<number,Burn>();
  private readonly strikes:Scar[]=[];
  get hasDamage(){return !!(this.strikes.length||this.lost.size||this.burning.size);}
  get hasFlames(){return this.burning.size>0;}
  clear(){
    this.time=0;
    this.strikes.length=0;
    this.lost.clear();
    this.burning.clear();
  }
  advance(dt:number){
    if(!Number.isFinite(dt)||dt<=0)return;
    this.time+=dt;
    for(const [id,b] of this.burning)if(this.time>=b.at+b.duration)this.destroy(id);
  }
  private destroy(id:number){
    this.lost.add(id);
    this.burning.delete(id);
  }
  private light(id:number,key:string,at:number){
    const old=this.burning.get(id);
    if(this.lost.has(id)||old&&old.at<=at)return;
    const duration=burnDuration(key);
    if(this.time>=at+duration)this.destroy(id);
    else this.burning.set(id,{at,duration});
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
      if(d<=1){this.destroy(id);return;}
      if(!sheltered&&d<SCORCH_REACH)this.light(id,p.key,s.at);
    }
  }
  shatter(p:PlantRoot){this.destroy(plantCell(p.x,p.z));}
  ignite(p:PlantRoot){this.light(plantCell(p.x,p.z),p.key,this.time);}
  /** 0 intact, (0,1) active burn, 1 completely consumed. */
  damage(p:PlantRoot){
    const id=plantCell(p.x,p.z);
    if(this.lost.has(id))return 1;
    const b=this.burning.get(id);
    return b?.duration ? .01+.99*Math.min(1,(this.time-b.at)/b.duration) : 0;
  }
}
