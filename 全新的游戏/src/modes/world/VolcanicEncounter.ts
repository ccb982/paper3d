import type {EntityBase} from '../../entity/EntityBase';
import {applyDamage} from '../../services/combat/DamagePipeline';
import type {RegionalTerrainFx} from '../../services/fx/RegionalTerrainFx';
import {LAVA,LavaField} from '../../services/map/LavaField';
import {LavaSurface} from '../../services/map/LavaSurface';
import {ventOffset} from '../../services/map/RegionalFinish';
import {hash2} from '../../services/map/TerrainNoise';
import type {DisasterWorld} from './DisasterEncounter';

type World=Pick<DisasterWorld,'swarm'|'entities'|'player'|'fires'|'raster'|'notice'|'scene'|'chunks'>;
type Point={x:number;y:number;z:number};
type GroundActor=EntityBase & {
  airborne?:boolean;isAir?:boolean;dormant?:boolean;isTerrainClimbing?:boolean;isClimbing?:boolean;
  controller?:{isAirborne():boolean};
};
const alive=(e:GroundActor)=>e.hp>0&&!e.dead&&!e.tierStashed&&e.lifeState==='active'&&
  !e.isAir&&!e.airborne&&!e.dormant&&!e.isClimbing&&!e.isTerrainClimbing&&!e.controller?.isAirborne();

// Short natural fires share the destructible fire pool. A flowing tongue is
// one continuous heat field, independent of how many effects are on screen.
export class VolcanicEncounter{
  readonly field:LavaField;
  private surface?:LavaSurface;
  private actors:EntityBase[]=[];
  private clock=0;
  private bubbling=0;
  private tick=0;
  private sequence=0;
  private next=1.6;
  private day?:number;
  private previous?:Point;
  private warning?:(Point & {due:number;seed:number});
  constructor(private w:World,private effects:RegionalTerrainFx){
    this.day=w.raster.snow?.run;
    this.field=new LavaField(w.raster,(x,y,z,kind)=>this.effects.vent(x,y,z,kind));
  }
  breach(x:number,z:number,hitY?:number){
    const opened=this.field.breach(x,z,hitY);
    if(opened&&this.field.springs.length===1)this.w.notice('火山岩层开裂 · 岩浆会向低处流动',2.4);
    return opened;
  }
  private randomFire(p:Point){
    const w=this.w,map=w.raster;
    const c=map.getChunkData(Math.floor(p.x/60),Math.floor(p.z/60));
    this.next=this.clock+1.25;
    if(c?.presetKey!=='impact'||c.groupKey!=='siesta'||!c.landform||map.underRoof(p.x,p.y,p.z))return;
    const bx=Math.floor(p.x/4),bz=Math.floor(p.z/4),salt=map.worldSeed+ ++this.sequence*139;
    // Prefer a vent that is already depicted on the ground. On an empty
    // ash flat a smaller, scattered fissure may also open. Never underfoot.
    let best=-Infinity,spot:Point|undefined;
    for(let i=bx-5;i<=bx+5;i++)for(let j=bz-5;j<=bz+5;j++){
      const cx=Math.floor(i/15),cz=Math.floor(j/15),cd=map.getChunkData(cx,cz);
      if(!cd?.landform||cd.presetKey!=='impact')continue;
      const n=i-cx*15+(j-cz*15)*15,vent=(cd.finishHints?.[n]??0)>>8,id=cd.blockTypes[n];
      if(!vent&&id!==11&&id!==13&&id!==19&&id!==20)continue;
      const x=i*4+2+(vent?ventOffset(vent):hash2(i,j,salt+2)*2-1);
      const z=j*4+2+(vent?ventOffset(vent>>4):hash2(i,j,salt+3)*2-1);
      const r=(x-p.x)**2+(z-p.z)**2;
      if(r<25||r>22**2||this.field.cell(Math.floor(x),Math.floor(z)))continue;
      if(this.previous&&(this.previous.x-x)**2+(this.previous.z-z)**2<25)continue;
      const score=hash2(i,j,salt)+(vent?.91:0)-r*.0015;
      if(score<=best)continue;
      const y=this.field.open(x,z);
      if(!Number.isFinite(y)||Math.abs(y-p.y)>4||w.fires.warms(x,y,z))continue;
      spot={x,y,z};best=score;
    }
    if(!spot)return;
    const seed=hash2(bx,bz,salt+19);
    this.next=this.clock+2.35+seed*2.15;
    this.previous=spot;
    this.warning={...spot,due:this.clock+.85,seed};
    this.effects.vent(spot.x,spot.y,spot.z,'kindle');
  }
  private advanceFire(p:Point,free:boolean){
    if(this.warning&&this.clock>=this.warning.due){
      const {x,y,z,seed}=this.warning;this.warning=undefined;
      const h=this.field.open(x,z);
      if(Math.abs(h-y)<.28&&(p.x-x)**2+(p.z-z)**2<35**2&&!this.w.fires.warms(x,h,z))
        this.w.fires.ignite(x,h,z,.91+seed*.49,Math.floor(seed*4294967296),0,3.8-seed*1.1);
    }
    if(free&&!this.warning&&this.clock>=this.next)this.randomFire(p);
  }
  private contact(e:GroundActor){
    if(!alive(e))return;
    const p=e.position;
    if(e.footContacts){
      let touched=false;
      for(const foot of e.footContacts())if(this.field.hotAt(foot.x,foot.y,foot.z)){touched=true;break;}
      if(!touched)return;
    }else if(!this.field.hotAt(p.x,p.y,p.z))return;
    applyDamage(LAVA.damage,null,e,{type:'lava',ignoreDefense:true});
  }
  private burn(){
    const {player,entities,swarm}=this.w;
    this.w.chunks.vegetation?.lavaContact(this.field);
    this.contact(player);
    entities.fillBasesInto(this.actors);
    for(const e of this.actors){
      if(e===player||!(e.footContacts||e.entity.kind==='enemy'||(e.camp==='ally'&&'slotIndex' in e)))continue;
      this.contact(e);
    }
    this.actors.length=0;
    for(let i=0;i<swarm.count;i++){
      if(!swarm.agentAlive(i)||swarm.pool.isAir[i])continue;
      if(this.field.hotAt(swarm.agentX(i),swarm.agentY(i),swarm.agentZ(i)))
        swarm.damageAgent(i,LAVA.damage,true);
    }
  }
  private afterStep=()=>{
    if(!this.field.cells.size){this.tick=0;return;}
    this.tick+=LAVA.step;
    if(this.tick>=LAVA.tick){this.tick-=LAVA.tick;this.burn();}
    if((this.bubbling-=LAVA.step)>0)return;
    this.bubbling=.63;
    let score=-Infinity,hot;
    const p=this.w.player.position;
    for(const a of this.field.cells.values()){
      if(a.heat<.52||a.fill<.82)continue;
      const r=(a.x-p.x)**2+(a.z-p.z)**2;
      if(r>35**2)continue;
      const q=hash2(a.x,a.z,this.w.raster.worldSeed+Math.floor(this.clock*7))+a.volume*.43-r*.001;
      if(q>score){score=q;hot=a;}
    }
    if(hot)this.effects.vent(hot.x+.5,hot.bed+hot.volume,hot.z+.5,'lava');
  };
  scan(dt:number,free:boolean){
    if(this.w.raster.snow?.run!==this.day){this.clear();this.day=this.w.raster.snow?.run;}
    if(!(dt>0)||!Number.isFinite(dt))return;
    this.clock+=dt;
    this.advanceFire(this.w.player.position,free);
    this.field.advance(dt,this.afterStep);
  }
  present(){
    if(!this.field.cells.size){this.surface?.hide();return;}
    this.surface??=new LavaSurface(this.field,this.w.scene);
    this.surface.update();
  }
  clear(){
    this.field.clear();this.surface?.dispose();this.surface=undefined;
    this.actors.length=0;this.previous=this.warning=undefined;
    this.tick=this.clock=this.bubbling=this.sequence=0;this.next=1.6;
  }
}
