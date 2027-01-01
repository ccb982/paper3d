// Device-independent adapter over the SAME InputBinding used by WorldMode.
import {DesktopBinding} from '../../platform/input/DesktopBinding';
import {TouchBinding} from '../../platform/input/TouchBinding';
import type {InputBinding} from '../../platform/input/InputBinding';
export class SpaceInput {
  readonly binding:InputBinding;
  readonly touch:boolean;
  private readonly owns:boolean;
  private blocked=false;
  private fire=false;
  private firePressed=false;
  constructor(canvas:HTMLCanvasElement,binding?:InputBinding|null){
    this.owns=!binding;this.binding=binding??new DesktopBinding(window,canvas);
    this.touch=this.binding instanceof TouchBinding;
    this.binding.resetActions();
  }
  beginFrame(){
    this.binding.update();
    this.firePressed=this.binding.consumeAttack();
    this.fire=this.firePressed||this.binding.input.held.attack;
  }
  get attackHeld(){return !this.blocked&&this.fire;}
  get attackPressed(){return !this.blocked&&this.firePressed;}
  get moveAxis(){return this.binding.input.moveAxis;}
  consumeInventory(){return this.binding.consumeInventory();}
  consumeQuickSlot(){return this.binding.consumeQuickSlot();}
  consumeUse(){const v=this.binding.consumeUseItem();this.binding.consumeInteract();return v;}
  consumeWheel(){return this.binding.consumeSwitchAxis();}
  consumeZoomWheel(){return this.binding.consumeZoom();}
  consumeLook(){return this.binding.consumeLook();}
  consumePlace(){return this.binding.consumeCancelUse();}
  consumeJump(){return this.binding.consumeJump();}
  setBlocked(v:boolean){
    if(v!==this.blocked){this.blocked=v;this.binding.setLockSuspended(v);this.binding.resetActions();this.fire=this.firePressed=false;}
    if(v){this.binding.consumeLook();this.binding.consumeZoom();this.binding.consumeSwitchAxis();this.binding.consumeQuickSlot();this.binding.consumeUseItem();this.binding.consumeInteract();this.binding.consumeCancelUse();this.binding.consumeJump();}
  }
  dispose(){this.binding.forceUnlock();this.binding.resetActions();if(this.owns)this.binding.dispose();}
}
