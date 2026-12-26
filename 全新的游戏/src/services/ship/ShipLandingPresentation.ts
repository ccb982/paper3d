// 仅游戏舰船落地的视觉表现。通过既有 FxRuntime 调用既有体积火焰组。
import type { FxRuntime, FxStudioHandle } from '../../fx';
import { SceneFirePool } from '../fx/SceneFirePool';
import type { Visibility } from '../visibility';
export const EMERGENCY_SETTLE_SECONDS=4.4;
const smooth=(x:number)=>{const k=Math.max(0,Math.min(1,x));return k*k*(3-2*k);};
/** Fictional emergency touchdown animation, deterministic and fully damped. */
export function emergencyLandingPose(t:number):{sink:number;bounce:number;pitch:number;roll:number;shake:number}{
  const pulse=(start:number,dur:number)=>t<=start||t>=start+dur?0:Math.sin(Math.PI*(t-start)/dur)**2;
  const damp=Math.exp(-t*1.75)*(1-smooth((t-2.1)/1.1));
  return {sink:smooth(t/.43),bounce:.78*pulse(.22,.78)+.23*pulse(1.04,.55),
    pitch:.075*Math.sin(t*12)*damp,roll:.14*Math.sin(t*8.5)*damp,
    shake:.64*Math.exp(-t*3.4)*(1-smooth(t/1.65))};
}
export class ShipLandingPresentation {
  readonly fires=new SceneFirePool();
  beginDay(day:number){this.clearApproach();this.fires.beginDay(day);}
  update(dt:number,fx:FxRuntime|null,view:Visibility|null=null){this.fires.update(dt,fx,view);}
  private clearApproach(){for(const h of this.approach)h?.dispose();this.approach=[undefined,undefined];}
  private approach: (FxStudioHandle|undefined)[]=[undefined,undefined];
  /** Emergency-only hot exhaust/smoke follows the fictional ship on final approach. */
  updateEmergencyApproach(fx:FxRuntime|null,ship:{position:{x:number;y:number;z:number};forward:{x:number;y:number;z:number}}):void{
    if(!fx)return;
    const p=ship.position,f=ship.forward;
    const len=Math.hypot(f.x,f.z)||1;
    const dx=f.x/len,dz=f.z/len;
    for(let i=0;i<2;i++){
      const side=i===0?-1:1;
      const x=p.x-5*dx+side*4.2*dz,z=p.z-5*dz-side*4.2*dx,y=p.y+1.0;
      const h=this.approach[i];
      if(h?.active)h.setPosition(x,y,z);
      else this.approach[i]=fx.spawn({kind:'studio',groupId:'volume-fire-demo',x,y,z,scale:2.5,space:'upright',seed:80+i}) as FxStudioHandle;
    }
  }
  trigger(fx:FxRuntime|null,x:number,z:number,forward:{x:number;z:number},
          heightAt:(x:number,z:number)=>number,emergency:boolean):void{
    this.clearApproach();
    // Ground fires are persistent; landing again does not erase earlier fires.
    const len=Math.hypot(forward.x,forward.z)||1;
    const fxDir=forward.x/len,fzDir=forward.z/len;
    const slots=emergency?[[-10,-5],[-7,6],[0,-7],[3,7],[10,-5],[10,5]]
      :[[-8,-5],[-8,5],[7,-5],[7,5]];
    for(let i=0;i<slots.length;i++){
      const [along,side]=slots[i];
      const px=x+along*fxDir+side*fzDir,pz=z+along*fzDir-side*fxDir;
      const scale=emergency?3.6:2.65;
      this.fires.ignite(px,heightAt(px,pz),pz,scale);
    }
    this.fires.update(0,fx);
  }
  clear():void{
    this.fires.clear();this.clearApproach();
  }
}
