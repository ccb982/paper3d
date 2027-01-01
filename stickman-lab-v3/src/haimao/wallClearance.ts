import { METRES_PER_GAME_UNIT as unit } from './contract';

/** Shared definition, in main-world metres. Centre of the articulated actor must stay outside this band. */
export const HAIMAO_WALL_CLEARANCE_M=5;

/** Sample adjacent heights rather than total relief: a continuous ramp is not a wall.
 * Padding covers the unknown exact edge within the sampled cell and the diagonal corners.
 * Coordinates, radius, step and height threshold must use the same unit.
 */
export function scanWallClear(x:number,z:number,radius:number,spacing:number,stepHeight:number,
  height:(x:number,z:number)=>number):boolean {
  const pad=radius+spacing*Math.SQRT1_2;
  const count=Math.ceil(pad/spacing)+1, w=count*2+1;
  const heights=new Float64Array(w*w);
  for(let j=0;j<w;j++) for(let i=0;i<w;i++) {
    const px=x+(i-count)*spacing,pz=z+(j-count)*spacing;
    heights[j*w+i]=height(px,pz);
  }
  const r2=pad*pad;
  for(let j=0;j<w;j++)for(let i=0;i<w;i++){
    const h=heights[j*w+i]!,dx=(i-count)*spacing,dz=(j-count)*spacing;
    if(!Number.isFinite(h))return false;
    if(i+1<w&&(dx+spacing/2)**2+dz*dz<=r2&&Math.abs(h-heights[j*w+i+1]!)>stepHeight+1e-6)return false;
    if(j+1<w&&dx*dx+(dz+spacing/2)**2<=r2&&Math.abs(h-heights[(j+1)*w+i]!)>stepHeight+1e-6)return false;
  }
  return true;
}
export const HAIMAO_WALL_CLEARANCE=HAIMAO_WALL_CLEARANCE_M*unit;
