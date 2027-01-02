import type {Cell,Landform} from './WorldLandforms';
import {field325Corner} from './TerrainPresets';
import {openPitLayout} from './OpenPit';
import type {MineDetail} from './MineBranch';
import {hash2} from './TerrainNoise';
import type {RegionName} from './RegionStyle';

export const COURT=4.88;
export type DeviceKind=RegionName|'survey'|'cart'|'winch'|'fan'|'pithead';
export interface RegionalSite {
  kind:DeviceKind; index:number; y:number;
  // Forward unit vector in world space. For a beacon, reach ends on the far bank.
  dx:number; dz:number; reach:number; bankPost?:boolean; crossRail?:boolean;
  hopper?:{dx:number;dz:number};
}
type Layout=Map<number,RegionalSite> & { reserved:Set<number>;extras:Map<number,MineDetail> };
const cache=new WeakMap<readonly Cell[],Layout>();
const dirs=[[0,-1],[1,0],[0,1],[-1,0]];
const ground=new Set(['lowland','turf','gravel','trail','paving','sand','mudbank','frost']);
function open(c:Cell|undefined,y:number,allowBank=false,alpine=false){
  return c && (!c.chest||allowBank) && !c.stair && c.cap===undefined && !c.exterior &&
    (ground.has(c.surface)||(alpine&&c.surface==='ice')) && Math.abs(c.height-y)<=.5;
}

// Choose on the complete landscape. The same gate, quay or wayside stop is
// selected regardless of which of the sixteen chunks streams in first.
export function regionalSites(cells:readonly Cell[],span:number,key:RegionName,seed:number,rx:number,rz:number,kind:Landform){
  const existing=cache.get(cells);
  if(existing)return existing;
  const out:Layout=Object.assign(new Map<number,RegionalSite>(),{reserved:new Set<number>(),extras:new Map<number,MineDetail>()});
  // A special corner replaces a whole 60 m chunk after planning. Exclude
  // its area before ranking any multi-tile court, hoist or rail siding.
  const special=kind==='abyss'||kind==='karst'?field325Corner(seed,rx,rz):null;
  const available=(i:number)=>!special||Math.floor(i%span/15)!==special.cx-4*rx||
    Math.floor(i/(15*span))!==special.cz-4*rz;
  if(kind==='abyss'&&key==='rim'){
    const pit=openPitLayout(cells,span,seed,rx,rz,available);
    for(const h of pit.heads)out.set(h.index,h);
    out.extras=pit.extras;
  }
  cache.set(cells,out);
  const best=[-Infinity,-Infinity,-Infinity,-Infinity], picks:RegionalSite[]=[];
  for(let i=0;i<cells.length;i++){
    const c=cells[i], x=i%span,z=Math.floor(i/span),y=c.height;
    if(c.mine){
      const {part,dx,dz}=c.mine;
      if(part!=='ore'&&part!=='rail'&&part!=='timber')out.set(i,{kind:part,index:i,y,dx,dz,reach:0});
    }
    // A wet gorge flags the entire bank as potential loot sites. Use a
    // single corner post there, leaving the tile centre and all approaches free.
    const bank=key==='iberia',alpine=key==='kjerag';
    if(!available(i)||x<3||z<3||x>=span-3||z>=span-3||!open(c,y,bank,alpine))continue;
    if(key==='victoria' && c.surface!=='turf')continue;
    if(key==='kjerag' && (c.surface==='trail'||c.surface==='frost'))continue;
    const quadrant=Number(x>=span/2)+2*Number(z>=span/2);
    const bias=hash2(x+rx*span,z+rz*span,seed+59613);
    for(const [dx,dz] of dirs){
      const f=dx+span*dz,r=dz-span*dx;
      const a=cells[i+f];
      if(!open(cells[i-r],y,bank,alpine)||!open(cells[i+r],y,bank,alpine))continue;
      let score=bias,reach=0;
      if(key==='iberia'){
        if(a.surface!=='water'||y!==-8)continue;
        for(let k=1;k<=14;k++){
          const xx=x+k*dx,zz=z+k*dz;
          if(xx<1||xx>=span-1||zz<1||zz>=span-1)break;
          const n=cells[i+k*f];
          if(n.surface!=='water'){
            if(k>=3&&open(n,y,true))reach=k*4;
            break;
          }
          if(n.height!==-8.5)break;
        }
        if(!reach)continue;
        score+=reach*.025;
      }else if(key==='aegir'){
        if(a.surface!=='water'||y>1)continue;
        score-=a.height*.1;
      }else{
        if(!open(a,y,false,alpine))continue;
        if(key==='columbia'||key==='leithanien'||key==='siesta'){
          if(a.height!==y||!open(cells[i+2*f],y)||cells[i+2*f].height!==y)continue;
          reach=8;
        }
        if(key==='kjerag'){
          const road=(s:Cell)=>s.surface==='trail'||s.surface==='frost';
          if(!road(a)&&(!road(cells[i+2*f])||!open(cells[i+2*f],a.height)))continue;
          // Keep the one-tile pass free. A snow shoulder beats a valley stop.
          score+=(road(a)?2:1)+(c.surface==='ice'?3:0);
        }
        if(key==='victoria'){
          if(a.surface!=='paving'||![-1,1].some(s=>cells[i+s*2*r].surface==='castleBrick'||cells[i-2*f].surface==='castleBrick'))continue;
          score+=1;
        }
        if(key==='rim'&&cells[i+2*f].surface==='caveFloor')score+=3;
        if(key==='leithanien'){
          // Fit the entire circular inlay on one level. All nine tiles are
          // reserved in world space, even when a chunk edge bisects it.
          if([-1,0,1].some(s=>[0,1,2].some(j=>{
            const index=i+j*f+s*r,tile=cells[index];return !available(index)||!open(tile,y)||tile.height!==y;
          })))continue;
          score+=Math.min(1,Math.max(cells[i-2*f].height,cells[i-3*f].height)-y)*.8;
        }
        if(key==='siesta')score-=y*.02;
        if(key==='columbia'&&a.surface==='paving')score+=1;
      }
      if(score<=best[quadrant])continue;
      best[quadrant]=score;
      picks[quadrant]={kind:key,index:i,y,dx,dz,reach,bankPost:bank&&!!c.chest};
    }
  }
  const placed:RegionalSite[]=[...out.values()].filter(t=>t.kind==='pithead');
  for(const p of picks){
    if(!p||out.extras.has(p.index)||placed.some(t=>Math.hypot(p.index%span-t.index%span,Math.floor(p.index/span)-Math.floor(t.index/span))<6))continue;
    placed.push(p);out.set(p.index,p);
    if(p.kind==='leithanien')for(let v=0;v<=2;v++)for(let u=-1;u<=1;u++)
      out.reserved.add(p.index+v*(p.dx+span*p.dz)+u*(p.dz-span*p.dx));
  }
  return out;
}
