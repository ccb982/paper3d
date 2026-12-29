import { Vector3,type Scene } from 'three';
import type { FxRuntime } from '../../fx';
import { FieldEffects } from '../fx/FieldEffects';

/** Exercise real muzzle, trail and contact paths without a combat session. */
export class AmmoPreview {
  static readonly duration=1.55;
  static readonly flight=.7;
  private readonly fx:FieldEffects;
  private readonly lanes;
  private time=0;
  constructor(scene:Scene,runtime:FxRuntime){
    this.fx=new FieldEffects(runtime,scene,()=>true);
    // Give the player's impact its own half of the screen, so the thorns
    // don't hide the other three hits, even at the largest presentation size.
    this.lanes=(['player','arrow','fireball','turret'] as const).map((kind,i)=>({
      visual:this.fx.gun(kind),dawn:kind==='player',start:i===0?-8.55:.6,end:i===0?-2.24:7.05,
      bullet:{isActive:false,position:new Vector3(0,i===0?-.32:(2-i)*2.28,0)},
    }));
  }
  start(){
    this.time=0;
    for(const {visual,bullet,start} of this.lanes){
      bullet.isActive=true;bullet.position.x=start;
      visual.fired(bullet,{dirX:1,dirY:0,dirZ:0});
    }
  }
  reset(){
    for(const {visual,bullet} of this.lanes){
      visual.recycle(bullet);bullet.isActive=false;
    }
  }
  update(dt:number){
    this.time+=dt;
    for(const {visual,bullet,start,end,dawn} of this.lanes){
      if(!bullet.isActive)continue;
      bullet.position.x=start+(end-start)*Math.min(this.time/AmmoPreview.flight,1);
      if(this.time>=AmmoPreview.flight){
        visual.hit(bullet,bullet.position,dawn);
        visual.recycle(bullet);bullet.isActive=false;
      }
    }
    return this.time<AmmoPreview.duration;
  }
}
