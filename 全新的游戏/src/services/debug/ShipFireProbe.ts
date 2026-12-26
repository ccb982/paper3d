import type {FxRuntime,FxStudioHandle,FxPoint} from '../../fx';
/** Explicit ?shipFire=1 QA mode. Follows the aft deck and uses the production FxRuntime. */
export function createShipFireProbe(){
  if(!new URLSearchParams(location.search).has('shipFire'))return undefined;
  let handle:FxStudioHandle|undefined;
  const scale=2.8;
  function emit(fx:FxRuntime|null,x:number,y:number,z:number,size:number){
    if(!fx)return;
    if(!handle?.active)handle=fx.spawn({kind:'studio',groupId:'volume-fire-demo',x,y,z,scale:size,space:'upright'});
    else handle.setPosition(x,y,z);
  }
  return {
    updateBase(fx:FxRuntime|null){
      // Main ship's starting warehouse, adjacent to the initial character position.
      emit(fx,-4.6,.78*1.5+.03,5.8,1.5);
    },
    update(fx:FxRuntime|null,ship:{position:FxPoint;forward:FxPoint}){
      if(!fx)return;
      const p=ship.position,f=ship.forward;
      // Center the burning root above the aft deck, following ship world position.
      const x=p.x-4*f.x,z=p.z-4*f.z,y=p.y-4*f.y+2.10+.78*scale;
      emit(fx,x,y,z,scale);
    },
    clear(){handle?.dispose();handle=undefined;}
  };
}
