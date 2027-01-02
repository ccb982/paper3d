import {hash2} from './TerrainNoise';
import type {Cell} from './WorldLandforms';

/** One deterministic building slot per 120m exploration quadrant. The room
 * reuses the existing globally unique chest for that quadrant, not a new loot pool.
 * Only flat, ordinary, unreserved dry surfaces are eligible. */
const allowed=new Set(['mesa','karst','impact','dunes','lakeIsles']);
const ground=new Set(['lowland','turf','sand','gravel','mudbank']);
export type HousePlan={x:number;z:number;halfX:number;halfZ:number;y:number;roof:number;door:0|1|2|3};
const cache=new Map<string,readonly HousePlan[]>();
export function scatteredHousePlan(seed:number,rx:number,rz:number,span:number,kind:string,sample:(x:number,z:number)=>Cell,excluded:(x:number,z:number)=>boolean):readonly HousePlan[]{
  if(!allowed.has(kind))return [];
  const key=[seed,rx,rz,span,kind].join('/');
  const prev=cache.get(key);if(prev)return prev;
  const out:HousePlan[]=[];
  const half=span/2;
  for(let q=0;q<4;q++){
    const salt=seed+56721+q*991;
    if(hash2(rx,rz,salt)>.48)continue;
    const ox=rx*span+(q&1)*half,oz=rz*span+(q>>1)*half;
    // Select cell centres also visited by the existing exploration-site grid.
    const locations=[4,5,6,7,8,9,10,11,18,19,20,21,22,23,24,25];
    const start=Math.floor(hash2(rx,rz,salt+1)*256);
    for(let k=0;k<48;k++){
      const n=(start+k*37)%256,x=ox+locations[n%16],z=oz+locations[Math.floor(n/16)];
      const a=hash2(x,z,salt+2),b=hash2(x,z,salt+3),hx=a<.35?1:2,hz=hx===1?2:b<.45?1:2;
      const base=sample(x,z);
      if(base.height<-.75||base.height>12||!ground.has(base.surface))continue;
      let ok=true;
      for(let dz=-hz-1;dz<=hz+1&&ok;dz++)for(let dx=-hx-1;dx<=hx+1;dx++){
        const px=x+dx,pz=z+dz;
        if(excluded(px,pz)){ok=false;break;}
        const c=sample(px,pz);
        if(!ground.has(c.surface)||c.cap!==undefined||c.chest||Math.abs(c.height-base.height)>.5){ok=false;break;}
      }
      if(!ok)continue;
      const door=Math.floor(hash2(x,z,salt+4)*4) as HousePlan['door'];
      out.push({x,z,halfX:hx,halfZ:hz,y:base.height,roof:base.height+(b<.5?4.5:5.5),door});
      break;
    }
  }
  if(cache.size>=32)cache.delete(cache.keys().next().value!);
  cache.set(key,out);return out;
}
export function houseCell(h:HousePlan,x:number,z:number):Cell|undefined{
  const dx=x-h.x,dz=z-h.z,a=Math.abs(dx),b=Math.abs(dz);
  if(a>h.halfX||b>h.halfZ)return;
  const edge=a===h.halfX||b===h.halfZ;
  const door=h.door===0?dx===h.halfX&&dz===0:h.door===1?dx===-h.halfX&&dz===0:h.door===2?dz===h.halfZ&&dx===0:dz===-h.halfZ&&dx===0;
  if(edge&&!door)return {height:h.roof,surface:'castleBrick'};
  return {height:h.y,surface:'timber',cap:h.roof,ceiling:h.y+3.2,roofMaterial:'brick',npcRoom:dx===0&&dz===0,...(!edge?{chest:1}:{})};
}
