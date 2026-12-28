/** Canonical pristine fine patch: one grid per LOD; individual cells supply only
 *  four ramp rises/widths, four bevel flags and origin. The same profile is
 *  evaluated by CPU geometry/physics and the shared rendering vertex shader. */
import type { FaceTable } from './FaceTable';
import { interpEdge, rampWidthOf, type BlockSource } from './Refinements';
export const SHARED_BEVEL_R = .3;
export const FINE_PROFILE_STRIDE = 16;

/** Column payload of the instanced matrix (not an affine transform).
 * [rise4, invWidth4, arc4, x,baseY,z,1], chunk center origin. */
export function fineTopProfile(table:FaceTable,src:BlockSource,lx:number,lz:number):number[]{
  const bx=table.cx*15+(lx>>2),bz=table.cz*15+(lz>>2);
  const cell=table.cells[(lz>>2)*15+(lx>>2)];
  const p=new Array<number>(16).fill(0);
  p[12]=lx-30;p[13]=cell.h;p[14]=lz-30;p[15]=1;
  for(let d=0;d<4;d++){
    if(cell.sides[d].kind==='bevel')p[8+d]=1;
    if(!cell.topWeldDirs.includes(d))continue;
    const x=bx*4+(d===0?4:d===1?0:2),z=bz*4+(d===2?4:d===3?0:2);
    const high=interpEdge(src,bx,bz,d as 0|1|2|3,x,z);
    if(high===undefined||high<=cell.h)continue;
    p[d]=high-cell.h;
    const w=rampWidthOf(src,bx,bz,d as 0|1|2|3);
    p[4+d]=w>0?1/w:1e9;
  }
  return p;
}

export function sampleFineTop(p:ArrayLike<number>,u:number,v:number):number{
  const x=(p[12]+30)%4+u,z=(p[14]+30)%4+v;
  const ds=[4-x,x,4-z,z];
  let h=p[13],dMin=Infinity;
  for(let d=0;d<4;d++){
    if(p[d]>0)h=Math.max(h,p[13]+p[d]*Math.max(0,1-ds[d]*p[4+d]));
    if(p[8+d]>0)dMin=Math.min(dMin,ds[d]);
  }
  if(dMin<SHARED_BEVEL_R)h-=SHARED_BEVEL_R-Math.sqrt(Math.max(0,2*SHARED_BEVEL_R*dMin-dMin*dMin));
  return h;
}
