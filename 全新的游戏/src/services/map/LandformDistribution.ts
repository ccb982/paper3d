import {hash2} from './TerrainNoise';
/** 普通陆地地貌条件权重（总和100）。河域先按连续走廊划分，每7列区域一条；
 * 325为独立chunk精确配额，绝不占掉整个地貌区域。 */
export const LAND_WEIGHTS = {
  gorge:11, massif:13, mesa:10, ruins:15, karst:9, impact:8,
  dunes:10, lakeIsles:8, abyss:6, cave:10,
} as const;
export type DryLandform=keyof typeof LAND_WEIGHTS;
export const RIVER_BELT_REGIONS=7;
export const WET_GORGE_CHANCE=.25;
export function riverColumn(seed:number,rx:number):boolean {
  const band=Math.floor(rx/RIVER_BELT_REGIONS);
  return rx-band*RIVER_BELT_REGIONS===Math.floor(hash2(band,0,seed+31601)*RIVER_BELT_REGIONS);
}
const entries=Object.entries(LAND_WEIGHTS) as [DryLandform,number][];
export function pickLandform(seed:number,rx:number,rz:number):DryLandform|'river'{
  if(riverColumn(seed,rx))return hash2(rx,rz,seed+31015)<WET_GORGE_CHANCE?'gorge':'river';
  let q=hash2(rx,rz,seed+31741)*100;
  for(const [k,w] of entries){q-=w;if(q<0)return k;}
  return 'cave';
}
