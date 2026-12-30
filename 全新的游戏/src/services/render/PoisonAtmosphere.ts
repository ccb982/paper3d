import * as THREE from 'three';

/** Only the current outdoor render pass borrows the existing scene distance fog.
 * No duplicate postprocessing targets, no world clock or permanent fog edits. */
export const poisonAtmosphere={value:0};
export const poisonFogRange={value:new THREE.Vector2(80,200)};
export const poisonFogColor={value:new THREE.Color(0x8557b5)};
const color=new THREE.Color(),purple=new THREE.Color(0x8557b5);

export function withPoisonAtmosphere(scene:THREE.Scene,render:()=>void){
  const fog=scene.fog,d=THREE.MathUtils.clamp(poisonAtmosphere.value,0,1);
  if(!(fog instanceof THREE.Fog)||d<.001){render();return;}
  const near=fog.near,far=fog.far;
  color.copy(fog.color);
  fog.color.lerp(purple,.86*d);
  fog.near=THREE.MathUtils.lerp(near,5,d);
  fog.far=THREE.MathUtils.lerp(far,52,d);
  poisonFogRange.value.set(fog.near,fog.far);
  poisonFogColor.value.copy(fog.color).convertLinearToSRGB();
  try{render();}finally{fog.color.copy(color);fog.near=near;fog.far=far;}
}
