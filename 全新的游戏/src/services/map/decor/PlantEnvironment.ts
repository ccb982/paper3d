import type {Scene} from 'three';
import type {FxRuntime} from '../../../fx';
import type {SceneFirePool} from '../../fx/SceneFirePool';
import type {SpellWallPool} from '../../fx/SpellWallPool';
import {PlantAftermath} from '../../fx/PlantAftermath';
import type {Visibility} from '../../visibility';
import type {DecorPropInstance} from '../ChunkManager';
import type {LavaField} from '../LavaField';
import {CHUNK_SIZE} from '../ChunkGenerator';
import {chunkKeyOf,type RasterMap} from '../RasterMap';
import {isCollectibleKey} from './CollectibleProps';
import {setPlantCondition,startPlantFracture,tickPlantFractures,resetPlantFractures} from './MapEntityDecorBase';
import {blastDistance,FREEZE_PLANT,SCORCH_REACH,type PlantBlast} from './PlantDamage';

type Plant=DecorPropInstance;
type Fire=Pick<SceneFirePool,'heatRevision'|'burningCount'|'warms'|'touchActor'>;
type Wall=Pick<SpellWallPool,'heatRevision'|'count'|'contains'>;

/** World simulation uses the existing chunk index. No additional bodies, second
 * scatter pass, camera-dependent simulation or decoration rebuild on state changes. */
export class PlantEnvironment{
  private readonly effects:PlantAftermath;
  private observedReset:number;
  private readonly lavaChunks=new Set<number>();
  private cold=0;
  private storm=false;
  private fireRevision=0;
  private wallRevision=0;
  private elapsed=.2;
  private dirty=false;
  private fires?:Fire;
  private walls?:Wall;
  private fx:FxRuntime|null=null;
  private vis:Visibility|null=null;
  constructor(scene:Scene,private raster:RasterMap,private registry:Map<number,Plant[]>){
    this.effects=new PlantAftermath(scene);
    this.observedReset=raster.plantDamage.resetRevision;
  }
  private sample(p:Plant,resolve:boolean,present=false){
    const {x,y,z}=p,damage=this.raster.plantDamage;
    const covered=!p.burn&&(this.storm||resolve)&&this.raster.underRoof(x,y,z);
    if(resolve)damage.resolve(p,covered);
    let burn=damage.damage(p);
    if(!burn&&(this.fires?.burningCount&&this.fires.touchActor(x,y+.1,z)||
      this.walls?.count&&this.walls.contains(x,y+.1,z))){
      damage.ignite(p);
      burn=damage.damage(p);
    }
    const sheltered=covered||this.storm&&!burn&&this.fires?.warms(x,y,z);
    const frost=burn?0:sheltered?-1:this.cold;
    if(present&&burn>0&&burn<1)this.effects.fire(p,p.h,burn,this.fx,this.vis);
    if(p.burn===burn&&p.frost===frost)return;
    p.unavailable=burn>0||frost>=FREEZE_PLANT;
    p.frost=frost;
    p.burn=burn;
    setPlantCondition(p.cx,p.cz,p.index,frost,burn);
  }
  /** Both initial construction and a terrain re-snap get the same state immediately. */
  attach(p:Plant){
    if(!isCollectibleKey(p.key))return;
    const resolve=this.raster.plantDamage.hasDamage;
    if(resolve||this.storm||this.fires?.burningCount||this.walls?.count)this.sample(p,resolve);
  }
  private refresh(all=true){
    this.fireRevision=this.fires?.heatRevision??0;
    this.wallRevision=this.walls?.heatRevision??0;
    for(const list of this.registry.values())for(const p of list){
      if(p.burn!==1&&(all?isCollectibleKey(p.key):p.burn))this.sample(p,false,true);
    }
    this.effects.finishSample();
    this.dirty=false;
    this.elapsed=0;
  }
  // A wide flow can cover dozens of cells. Test each resident plant just
  // once per damage tick and use the same burn/harvest state as a real fire.
  lavaContact(field:LavaField){
    this.lavaChunks.clear();
    for(const a of field.cells.values()){
      const key=chunkKeyOf(Math.floor(a.x/CHUNK_SIZE),Math.floor(a.z/CHUNK_SIZE));
      if(this.lavaChunks.has(key))continue;
      this.lavaChunks.add(key);
      const list=this.registry.get(key);
      if(!list)continue;
      for(const p of list){
        if(p.burn||!isCollectibleKey(p.key)||!field.hotAt(p.x,p.y+.1,p.z))continue;
        this.raster.plantDamage.ignite(p);this.sample(p,false);this.dirty=true;
      }
    }
  }
  setCold(ice:number,storm=ice>0){
    if(ice===this.cold&&this.storm===storm)return;
    const wasFrozen=this.cold>=FREEZE_PLANT;
    if(ice>0&&Math.abs(ice-this.cold)<.025&&wasFrozen===(ice>=FREEZE_PLANT)&&ice!==1)return;
    this.storm=storm;
    this.cold=ice;
    this.refresh();
  }
  /** Meteor footprints include unstreamed terrain. Local explosions operate on
   * loaded resources and use their vertical span so air bursts respect altitude. */
  blast(origin:PlantBlast,meteor=false,elapsed=0){
    const damage=this.raster.plantDamage;
    if(meteor)damage.recordStrike(origin,elapsed);
    this.visit(origin.x,origin.z,origin.radius*(meteor?SCORCH_REACH:1),p=>{
      if(p.burn===1)return;
      if(blastDistance(p,origin)<=1){
        if(elapsed<.25){
          startPlantFracture(p.cx,p.cz,p.index,origin,1.65);
          this.effects.burst(p,origin,p.h,(p.frost??0)>=FREEZE_PLANT);
        }
        damage.shatter(p);
      }
      this.sample(p,meteor);
    });
    this.dirty=true;
  }
  update(dt:number,fires:Fire,walls:Wall,fx:FxRuntime|null,vis:Visibility|null){
    if(!Number.isFinite(dt)||dt<0)return;
    this.fx=fx;this.vis=vis;this.fires=fires;this.walls=walls;
    const damage=this.raster.plantDamage;
    const reset=this.observedReset!==damage.resetRevision;
    if(reset){this.observedReset=damage.resetRevision;this.effects.dispose();resetPlantFractures();this.dirty=true;}
    const active=damage.hasFlames;
    damage.advance(dt,source=>{
      // Query only the existing chunk registry near this one source; no
      // global scan, no added SceneFirePool damage volumes or camera gating.
      this.visit(source.root.x,source.root.z,source.radius,p=>{
        if(damage.igniteFrom(source,p)){
          this.sample(p,false);
          this.dirty=true;
        }
      });
    });
    // Map/day resets also invalidate any still-loaded plant attributes. Sample
    // after advancing the clock so new ignition timing matches a normal tick.
    if(reset)for(const list of this.registry.values())for(const p of list)if(isCollectibleKey(p.key))this.sample(p,damage.hasDamage);
    this.effects.step(dt,vis);
    tickPlantFractures();
    // Flames and spell strips do not move after landing. Rescan intact plants
    // only when the logical heat footprint changes. Plant-to-plant spread is
    // event-driven above and uses the original burn state.
    const changed=this.fireRevision!==fires.heatRevision||this.wallRevision!==walls.heatRevision;
    this.elapsed+=dt;
    if(this.dirty||(active&&!damage.hasFlames)||(this.elapsed>=.2&&(active||changed)))this.refresh(changed);
  }
  private visit(x:number,z:number,r:number,cb:(p:Plant,d2:number)=>void){
    if(!this.registry.size||!Number.isFinite(x+z+r)||r<0)return;
    for(let cz=Math.floor((z-r)/CHUNK_SIZE);cz<=Math.floor((z+r)/CHUNK_SIZE);cz++){
      for(let cx=Math.floor((x-r)/CHUNK_SIZE);cx<=Math.floor((x+r)/CHUNK_SIZE);cx++){
        const list=this.registry.get(chunkKeyOf(cx,cz));
        if(!list)continue;
        for(const p of list){
          if(!isCollectibleKey(p.key))continue;
          const d2=(p.x-x)**2+(p.z-z)**2;
          if(d2<=r*r)cb(p,d2);
        }
      }
    }
  }
  nearest(x:number,z:number,r:number):Plant|null{
    let best:Plant|null=null,dist=Infinity;
    this.visit(x,z,r,(p,d2)=>{if(!p.unavailable&&d2<dist){dist=d2;best=p;}});
    return best;
  }
  harvestable(x:number,z:number,r:number,cb:(p:Plant)=>void){
    this.visit(x,z,r,p=>{if(!p.unavailable)cb(p);});
  }
  frozen(x:number,z:number,r:number,cb:(p:Plant)=>void){
    if(this.cold>=FREEZE_PLANT)this.visit(x,z,r,p=>{if((p.frost??0)>=FREEZE_PLANT)cb(p);});
  }
  dispose(){
    this.effects.dispose();
    resetPlantFractures();
    this.fx=null;this.vis=null;this.fires=undefined;this.walls=undefined;
  }
}
