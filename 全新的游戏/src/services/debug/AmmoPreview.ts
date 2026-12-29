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
    this.lanes=(['player','arrow','fireball','turret'] as const).map((kind,i)=>({
      visual:this.fx.gun(kind),bullet:{isActive:false,position:new Vector3(-3.7,2.1-1.4*i,0)},
    }));
  }
  start(){
    this.time=0;
    for(const {visual,bullet} of this.lanes){
      bullet.isActive=true;bullet.position.x=-3.7;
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
    for(const {visual,bullet} of this.lanes){
      if(!bullet.isActive)continue;
      bullet.position.x=-3.7+7.4*Math.min(this.time/AmmoPreview.flight,1);
      if(this.time>=AmmoPreview.flight){
        visual.hit(bullet,bullet.position,true);
        visual.recycle(bullet);bullet.isActive=false;
      }
    }
    return this.time<AmmoPreview.duration;
  }
}
