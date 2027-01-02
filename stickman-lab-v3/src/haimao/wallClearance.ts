import { METRES_PER_GAME_UNIT as unit } from './contract';

/** 站在较高侧壁下方时留出起跳空间；不是所有台阶都禁止接近。 */
export const HAIMAO_WALL_CLEARANCE_M=5;
// 真实骨架约 1.8m 高，主世界放大 9 倍。脚下可踩跨的高度沿用原仿真 0.6m。
export const HAIMAO_BODY_HEIGHT=1.8;
export const HAIMAO_BODY_HEIGHT_M=HAIMAO_BODY_HEIGHT/unit;
export const HAIMAO_WALK_STEP=.6;
export const HAIMAO_BODY_RADIUS=.28;

/** Sample adjacent heights rather than total relief: a continuous ramp is not a wall.
 * Padding covers the unknown exact edge within the sampled cell and the diagonal corners.
 * Coordinates, radius, step and height threshold must use the same unit.
 */
export function scanWallClear(x:number,z:number,radius:number,spacing:number,wallHeight:number,
  height:(x:number,z:number)=>number,referenceY=height(x,z)):boolean {
  const pad=radius+spacing*Math.SQRT1_2;
  const count=Math.ceil(pad/spacing)+1, w=count*2+1;
  const heights=new Float64Array(w*w);
  for(let j=0;j<w;j++) for(let i=0;i<w;i++) {
    const px=x+(i-count)*spacing,pz=z+(j-count)*spacing;
    heights[j*w+i]=height(px,pz);
  }
  const r2=pad*pad;
  // 高度差与本层脚底分别判定。上层边沿不是面前的高墙。
  const tall=(a:number,b:number)=>Math.abs(a-b)>=wallHeight-1e-6&&Math.max(a,b)-referenceY>=wallHeight-1e-6;
  for(let j=0;j<w;j++)for(let i=0;i<w;i++){
    const h=heights[j*w+i]!,dx=(i-count)*spacing,dz=(j-count)*spacing;
    if(!Number.isFinite(h))return false;
    if(i+1<w&&(dx+spacing/2)**2+dz*dz<=r2&&tall(h,heights[j*w+i+1]!))return false;
    if(j+1<w&&dx*dx+(dz+spacing/2)**2<=r2&&tall(h,heights[(j+1)*w+i]!))return false;
  }
  return true;
}
export const HAIMAO_WALL_CLEARANCE=HAIMAO_WALL_CLEARANCE_M*unit;
