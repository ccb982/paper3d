import type {RasterMap} from './RasterMap';
import type {ChunkData} from './ChunkGenerator';
import {vnoise} from './TerrainNoise';
import {ventOffset} from './RegionalFinish';

// Metres, seconds of unpaused simulation. Off-screen snow uses the same
// precipitation integrals as the rendered tiles, with no background map walk.
export const SNOW={
  grid:16, mountainRate:.00048, stormRate:.0032, thawRate:.00195,
  mountainGain:.31, lowlandLimit:.27, maxDepth:.46, maxPages:768,
  stride:.77, shoulder:.114,
} as const;
type Point={x:number;y:number;z:number};
type Page={
  loss:Float32Array;refill:number;summit:boolean;revision:number;
  // 4×4 metre cells plus the preceding west/north edge of this page.
  cell:Uint32Array;west:number;north:number;corner:number;until:number;
};
type Pace={x:number;z:number;carry:number;leg:number};
const R=SNOW.grid, P=4*R;
const address=(bx:number,bz:number)=>bx*1048576+bz;
const smooth=(t:number)=>{t=Math.min(1,Math.max(0,t));return t*t*(3-2*t);};
const summit=(cd:ChunkData)=>cd.groupKey==='kjerag'&&cd.landform===true;
const ix=(x:number,z:number,cx:number,cz:number)=>Math.floor(x/4)-cx*15+(Math.floor(z/4)-cz*15)*15;

export interface SnowSample {
  ground:number;
  depth:number;
  loose:number;
  compact:number;
  ice:boolean;
  high:boolean;
}

/** Runtime snow only. A 4 m page is allocated on first impact, never on a read.
 * Stamps are stored as loss relative to fresh snow. A negative loss is the
 * small loose bank pushed to the edge of a boot, rather than a dark decal. */
export class SnowField {
  private pages=new Map<number,Page>();
  private paces=new WeakMap<object,Pace>();
  private mountainFill=0;
  private valleyFill=0;
  private day=-1;
  private serial=0;
  active=false;
  mountain=0;
  lowland=0;
  wind=0;
  revision=0;
  get footprintPages(){return this.pages.size;}
  get bytes(){return this.pages.size*(P*P+25)*4;}
  /** Shared with the vertex pass. Impressions fade even after fresh snow reaches its cap. */
  refill(high:boolean){return (high?this.mountainFill:this.valleyFill)*.83;}
  isMountain(cd:ChunkData){return summit(cd);}
  private marked(bx:number,bz:number){
    const p=this.pages.get(address(bx,bz));
    return p&&this.refill(p.summit)<p.until?p:undefined;
  }
  pageVersion(bx:number,bz:number){
    if(!this.pages.size)return 0;
    return Math.max(this.marked(bx,bz)?.revision??0,this.marked(bx+1,bz)?.west??0,
      this.marked(bx,bz+1)?.north??0,this.marked(bx+1,bz+1)?.corner??0);
  }
  cellVersion(bx:number,bz:number,index:number){
    const x=index%4,z=index>>2;
    let version=this.marked(bx,bz)?.cell[6+x+z*5]??0;
    if(x===3)version=Math.max(version,this.marked(bx+1,bz)?.cell[5+z*5]??0);
    if(z===3)version=Math.max(version,this.marked(bx,bz+1)?.cell[1+x]??0);
    if(x===3&&z===3)version=Math.max(version,this.marked(bx+1,bz+1)?.cell[0]??0);
    return version;
  }
  onExcavate?:(x:number,z:number)=>void;
  get run(){return this.serial;}
  constructor(private map:RasterMap){}
  reset(){
    this.mountain=this.lowland=this.wind=this.mountainFill=this.valleyFill=0;
    this.pages.clear();this.paces=new WeakMap();this.revision++;this.serial++;
  }
  beginDay(day:number){
    if(day===this.day)return;
    this.day=day;this.reset();
  }
  advance(dt:number,wind:number){
    if(!this.active||!Number.isFinite(dt)||dt<=0)return;
    this.wind=Math.max(0,Math.min(1,wind));
    const extra=this.wind*SNOW.stormRate*dt;
    const high=dt*SNOW.mountainRate+extra;
    this.mountain=Math.min(SNOW.mountainGain,this.mountain+high);
    this.mountainFill+=high;
    if(this.wind>.01){
      this.lowland=Math.min(SNOW.lowlandLimit,this.lowland+extra);
      this.valleyFill+=extra;
    }else if(this.lowland>0){
      this.lowland=Math.max(0,this.lowland-dt*SNOW.thawRate);
      if(!this.lowland){
        for(const [key,p] of this.pages)if(!p.summit)this.pages.delete(key);
        this.valleyFill=0;this.revision++;
      }
    }
  }
  hasCover(cd:ChunkData){return this.active&&(this.lowland>.0001||summit(cd));}

  /** Non-periodic windpack, sampled in absolute metres. Same inputs feed
   * vertex displacement, standing height, ice grip and projectile contact. */
  base(x:number,z:number,cd:ChunkData,i:number){
    const scale=this.factor(x,z,cd,i);
    return Math.min(SNOW.maxDepth,scale*(this.initial(cd,i)+(summit(cd)?this.mountain:this.lowland)));
  }
  initial(cd:ChunkData,i:number){
    if(!summit(cd))return 0;
    const id=cd.blockTypes[i];
    return id===10?.053:id===14?.156:id===13||id===20?.041:.083;
  }
  factor(x:number,z:number,cd:ChunkData,i:number){
    const high=summit(cd),id=cd.blockTypes[i];
    if(!this.active||(id===2&&!Number.isFinite(cd.caveCap?.[i]))||(!high&&this.lowland<=0))return 0;
    const seed=this.map.worldSeed;
    const u=x*.925+z*.38,v=z*.925-x*.38;
    const drift=.61*vnoise(u*.105,v*.28,seed+7421)+.31*vnoise(u*.31,v*.91,seed+7422)
      +.08*vnoise(u*.71,v*2.7,seed+7423);
    const ice=id===10||id===14;
    let d=.61+.78*drift;
    // Wind-scoured streaks expose blue ice, even between softer drifts.
    if(high&&ice){
      const lee=smooth((drift-.242)/.35);
      // Narrow tongues of scoured ice stay visible on a calm morning.
      d*=.072+.928*lee;
    }
    if(id===4)d*=.28;
    if(cd.regionalSites?.length){
      // A persistent opening beneath a shelter or a working instrument.
      const lx=x-60*cd.chunkX,lz=z-60*cd.chunkZ;
      for(const site of cd.regionalSites){
        const dx=lx-site.index%15*4-2,dz=lz-Math.floor(site.index/15)*4-2;
        if(Math.abs(dx)+Math.abs(dz)>12)continue;
        const a=Math.abs(dx*site.dz-dz*site.dx-(site.bankPost?1.42:0));
        const b=dx*site.dx+dz*site.dz;
        const line=site.kind==='columbia'||site.kind==='siesta';
        const edge=line?Math.max(a-(site.kind==='siesta'?.6:1.55),-b-1.42,b-8.74):
          Math.max(a,b,-b)-(site.bankPost?.74:1.67);
        d*=smooth((edge+.15+.33*(drift-.5))/.74);
      }
    }
    if(cd.recitalCourts)for(const p of cd.recitalCourts)
      d*=smooth((Math.hypot(x-p.x,z-p.z)-3.63+.2*(drift-.5))/.74);
    const vent=(cd.finishHints?.[i]??0)>>8;
    if(vent){
      const vx=x-Math.floor(x/4)*4-2-ventOffset(vent);
      const vz=z-Math.floor(z/4)*4-2-ventOffset(vent>>4);
      d*=smooth((Math.sqrt(vx*vx+vz*vz)-.37)/.76);
    }
    return d;
  }
  private read(gx:number,gz:number){
    const bx=Math.floor(gx/P),bz=Math.floor(gz/P);
    const page=this.pages.get(address(bx,bz));
    if(!page)return 0;
    const old=page.loss[(gz-bz*P)*P+gx-bx*P];
    if(!old)return 0;
    const refill=((page.summit?this.mountainFill:this.valleyFill)-page.refill)*.83;
    return old>0?Math.max(0,old-refill):Math.min(0,old+refill);
  }
  loss(x:number,z:number){
    if(!this.pages.size)return 0;
    const u=x*R,v=z*R,gx=Math.floor(u),gz=Math.floor(v),a=u-gx,b=v-gz;
    const l=this.read(gx,gz);
    if(a===0&&b===0)return l;
    return (1-b)*((1-a)*l+a*this.read(gx+1,gz))+b*((1-a)*this.read(gx,gz+1)+a*this.read(gx+1,gz+1));
  }
  private write(gx:number,gz:number,value:number,high:boolean){
    const bx=Math.floor(gx/P),bz=Math.floor(gz/P),key=address(bx,bz);
    let p=this.pages.get(key);
    const fill=high?this.mountainFill:this.valleyFill;
    if(!p){
      if(this.pages.size>=SNOW.maxPages)this.pages.delete(this.pages.keys().next().value!);
      p={loss:new Float32Array(P*P),refill:fill,summit:high,revision:0,
        cell:new Uint32Array(25),west:0,north:0,corner:0,until:0};
      this.pages.set(key,p);
    }
    const x=gx-bx*P,z=gz-bz*P,version=this.revision+1;
    p.revision=version;
    p.until=Math.max(p.until,fill*.83+Math.abs(value));
    const cell=6+Math.floor(x/R)+5*Math.floor(z/R);
    p.cell[cell]=version;
    // Duplicate only the actual shared samples, never promote an entire
    // adjacent 4 m tile when a player steps somewhere in the middle.
    if(x%R===0){
      p.cell[cell-1]=version;
      if(z%R===0)p.cell[cell-6]=version;
    }
    if(z%R===0)p.cell[cell-5]=version;
    if(!x)p.west=version;
    if(!z)p.north=version;
    if(!x&&!z)p.corner=version;
    p.loss[z*P+x]=value+Math.sign(value)*(fill-p.refill)*.83;
  }
  // A hot metre of volcanic rock consumes local snow in the same height
  // field as footprints. Samples along chunk edges are shared by both meshes.
  meltVolcanicCell(x:number,z:number){
    if(!this.active||!this.lowland)return;
    const cx=Math.floor(x/60),cz=Math.floor(z/60),cd=this.map.getChunkData(cx,cz);
    if(cd?.presetKey!=='impact')return;
    const i=ix(x,z,cx,cz);
    for(let b=0;b<=R;b++)for(let a=0;a<=R;a++){
      const gx=x*R+a,gz=z*R+b;
      const loss=this.base(gx/R,gz/R,cd,i)+.022;
      if(loss>this.read(gx,gz))this.write(gx,gz,loss,false);
    }
    this.revision++;
  }
  private eligible(cd:ChunkData,i:number,x:number,z:number,y:number){
    const cap=cd.caveCap?.[i];
    if(!this.hasCover(cd)||cd.blockTypes[i]===2&&!Number.isFinite(cap))return false;
    if(cap!==undefined&&Number.isFinite(cap)&&y<cap-.32)return false;
    if(cd.blockTypes[i]===4){
      const ice=this.map.iceLevel?.(Math.floor(x/4),Math.floor(z/4));
      if(ice===undefined||Math.abs(ice-y)>.025)return false;
    }
    return true;
  }
  /** Already on a known terrain layer. Never called by the terrain bake or
   * placement system, so snow does not change doors, stairs or excavations. */
  depthAt(x:number,z:number,y:number){
    if(!this.active)return 0;
    const cx=Math.floor(x/60),cz=Math.floor(z/60),cd=this.map.getChunkData(cx,cz);
    if(!cd)return 0;
    const i=ix(x,z,cx,cz);
    if(!this.eligible(cd,i,x,z,y)||this.map.underRoof(x,y+.036,z))return 0;
    const d=this.base(x,z,cd,i);
    if(!d)return 0;
    return Math.max(0,Math.min(d*1.22,d-this.loss(x,z)));
  }
  sample(x:number,z:number,y:number):SnowSample|undefined{
    if(!this.active)return;
    const cx=Math.floor(x/60),cz=Math.floor(z/60),cd=this.map.getChunkData(cx,cz);
    if(!cd)return;
    const i=ix(x,z,cx,cz),id=cd.blockTypes[i];
    const ice=id===10||id===14||id===4&&this.map.iceLevel?.(Math.floor(x/4),Math.floor(z/4))!==undefined;
    if(!this.hasCover(cd)&&!ice&&this.wind<=.01)return;
    const ground=this.map.surfaceHeightAtFor(x,z,y);
    if(!Number.isFinite(ground)||this.map.underRoof(x,ground+.036,z))return;
    if(!this.eligible(cd,i,x,z,ground)&&!(ice&&!this.hasCover(cd)))return;
    const loose=this.base(x,z,cd,i);
    const depth=Math.max(0,Math.min(loose*1.22,loose-this.loss(x,z)));
    return {ground,depth,loose,compact:Math.max(0,loose-depth),ice,high:summit(cd)};
  }
  private imprint(x:number,z:number,ground:number,dx:number,dz:number,width:number,length:number,force:number,shot:boolean,cutY=-Infinity){
    const r=1.42*Math.max(width,length);
    let removed=0;
    // Do not pile up a new rim by firing into a hole that is already empty.
    const center=this.sample(x,z,ground);
    if(!center||center.depth<.002||Math.abs(center.ground-ground)>.39)return 0;
    for(let gz=Math.ceil((z-r)*R);gz<=(z+r)*R;gz++)for(let gx=Math.ceil((x-r)*R);gx<=(x+r)*R;gx++){
      const wx=gx/R,wz=gz/R,a=wx-x,b=wz-z;
      const side=(a*dz-b*dx)/width,along=(a*dx+b*dz)/length;
      // Rounded toe, narrower arch and a separate shallow heel.
      const sole=shot?1:.86+.085*along-.16*Math.exp(-32*(along+.22)**2);
      const shape=shot?side*side+along*along:(side*side)/(sole*sole)+along**4;
      if(shape>=1.8)continue;
      const s=this.sample(wx,wz,ground);
      if(!s||s.loose<.003||Math.abs(s.ground-ground)>.39)continue;
      const before=s.depth;
      let after=before;
      if(shape<1){
        const push=smooth((1-shape)/.83)*(shot?1:1-.25*Math.exp(-58*(along+.21)**2));
        const floor=shot?Math.max(0,cutY-s.ground):s.loose*.12;
        after=Math.max(Math.min(floor,before),before-push*(shot?force:Math.min(force,.69*before)));
      }else if(before>=s.loose*.96&&before<s.loose*1.12){
        after=Math.min(s.loose*1.19,before+.019*Math.sin((shape-1)*Math.PI/.8));
      }
      if(Math.abs(before-after)<.00015)continue;
      removed=Math.max(removed,before-after);
      this.write(gx,gz,s.loose-after,s.high);
    }
    this.revision++;
    return removed;
  }

  /** Stamp by distance, not per input frame. A stationary actor, air jump,
   * bridge, teleport or change of vertical layer cannot excavate a trail. */
  walk(who:object,p:Point,grounded:boolean,heavy=false){
    if(!grounded||!this.active){this.paces.delete(who);return false;}
    const old=this.paces.get(who);
    if(!old){this.paces.set(who,{x:p.x,z:p.z,leg:1,carry:0});return false;}
    const dx=p.x-old.x,dz=p.z-old.z,len=Math.hypot(dx,dz);
    if(len<.003)return false;
    if(len>5.5){old.x=p.x;old.z=p.z;old.carry=0;return false;}
    const u=dx/len,v=dz/len;
    let step=false;
    for(let t=SNOW.stride-old.carry;t<=len;t+=SNOW.stride){
      const x=old.x+t*u,z=old.z+t*v;
      const s=this.sample(x,z,p.y);
      if(s&&s.depth>.004&&Math.abs(p.y-s.ground-s.depth)<.55){
        const off=old.leg*SNOW.shoulder;
        const amount=this.imprint(x+off*v,z-off*u,s.ground,u,v,heavy?.36:.194,heavy?.42:.308,heavy?.21:.145,false);
        if(amount>.003)step=true;
      }
      old.leg=-old.leg;
    }
    old.carry=(old.carry+len)%SNOW.stride;old.x=p.x;old.z=p.z;
    return step;
  }
  forget(who:object){this.paces.delete(who);}

  /** Trace only as far as the real projectile travelled. Snow yields, so it
   * neither blocks a round nor replaces the underlying terrain hit. */
  shoot(a:Point,b:Point,impact:boolean):Point|undefined{
    if(!this.active||(!impact&&a.x===b.x&&a.y===b.y&&a.z===b.z))return;
    if(!this.lowland&&Math.floor(a.x/60)===Math.floor(b.x/60)&&Math.floor(a.z/60)===Math.floor(b.z/60)){
      const cd=this.map.getChunkData(Math.floor(b.x/60),Math.floor(b.z/60));
      if(!cd||!summit(cd))return;
    }
    const dx=b.x-a.x,dz=b.z-a.z,dy=b.y-a.y,len=Math.hypot(dx,dz);
    const n=Math.min(1024,Math.max(1,Math.ceil(len/.145)));
    let hit:Point|undefined;
    for(let i=1;i<=n;i++){
      const t=i/n,x=a.x+dx*t,z=a.z+dz*t,y=a.y+dy*t;
      const cx=Math.floor(x/60),cz=Math.floor(z/60),cd=this.map.getChunkData(cx,cz);
      if(!cd||!this.hasCover(cd))continue;
      const s=this.sample(x,z,y);
      if(!s||s.depth<.002)continue;
      const direct=impact&&i===n;
      const reach=direct?.13:.052;
      const lastY=y-dy/n;
      if(Math.max(lastY,y)<s.ground-.12||Math.min(lastY,y)>s.ground+s.depth+reach)continue;
      const r=direct?.38:.168;
      // A horizontal graze only clears snow above the underside of the projectile.
      const force=direct?.234:Math.min(.123,Math.max(0,s.depth+s.ground-Math.min(lastY,y)+.052));
      if(force<.002)continue;
      if(this.imprint(x,z,s.ground,0,1,r,r,force,true,direct?-Infinity:Math.min(lastY,y)-.052)>.002&&(!hit||direct))hit={x,y:s.ground+s.depth,z};
    }
    return hit;
  }
}
