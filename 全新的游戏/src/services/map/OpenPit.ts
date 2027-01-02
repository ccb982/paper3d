import type {Cell} from './WorldLandforms';
import type {RegionalSite} from './RegionalSites';
import type {MineDetail} from './MineBranch';
import {hash2} from './TerrainNoise';

// A bench, headframe and ore face are all selected on the completed 240 m
// route plan. Keep the switchbacks and the original abyss loot sites intact.
export function openPitLayout(cells:readonly Cell[],n:number,seed:number,rx:number,rz:number){
  const heads:RegionalSite[]=[],extras=new Map<number,MineDetail>();
  const cranes:Array<RegionalSite & {score:number}>=[],ore:Array<{i:number;score:number}>=[];
  const clear=(c:Cell)=>!c.chest&&!c.stair&&!c.exterior&&c.cap===undefined&&c.surface!=='water'&&c.surface!=='trail';
  const apart=(i:number,j:number)=>Math.hypot(i%n-j%n,Math.floor(i/n)-Math.floor(j/n));
  for(let z=3;z<n-3;z++)for(let x=3;x<n-3;x++){
    const i=x+z*n,c=cells[i],y=c.height;
    if(!clear(c))continue;
    const bias=hash2(rx*n+x,rz*n+z,seed+3493);
    if(y<-14){
      const rise=Math.max(cells[i-1].height,cells[i+1].height,cells[i-n].height,cells[i+n].height)-y;
      // Prefer exposed ore on accessible benches, never on the path itself.
      if([1,-1,n,-n].some(d=>Math.abs(cells[i+d].height-y)<=.5))
        ore.push({i,score:bias+Math.min(8,rise)*.094+Math.min(1,(-y-14)/26)*.63});
    }
    for(const [dx,dz] of [[1,0],[0,1],[-1,0],[0,-1]]){
      const f=dx+n*dz,r=dz-n*dx;
      const drop=y-cells[i+f].height;
      if(drop<2||cells[i+f].surface==='trail'||cells[i+2*f].height>y-2)continue;
      if(!clear(cells[i-f])||Math.abs(cells[i-f].height-y)>.5)continue;
      const side=Number(cells[i+r].height===y)+Number(cells[i-r].height===y);
      cranes.push({kind:'pithead',index:i,y,dx,dz,reach:Math.min(drop,16),
        score:bias+side*.63+Math.min(14,drop)*.17});
    }
  }
  cranes.sort((a,b)=>b.score-a.score);
  // Spread the machinery along both lips and the lower terraces.
  for(const deep of [false,true])for(const candidate of cranes){
    if(heads.filter(h=>(h.y<-8)===deep).length>=2)break;
    if((candidate.y<-8)!==deep||heads.some(h=>apart(h.index,candidate.index)<9))continue;
    const {index,dx,dz,y,reach}=candidate;
    heads.push({kind:'pithead',index,dx,dz,y,reach});
    // Ore trolley rails stay on a continuous bench behind the hoist.
    for(let j=1;j<=3;j++){
      const k=index-j*(dx+dz*n),c=cells[k];
      if(!c||c.height!==y||!clear(c))break;
      extras.set(k,{part:'rail',dx,dz});
    }
  }
  ore.sort((a,b)=>b.score-a.score);
  const picked:number[]=[];
  for(const {i} of ore){
    if(picked.length>=7)break;
    if(extras.has(i)||heads.some(h=>apart(h.index,i)<2)||picked.some(j=>apart(i,j)<5))continue;
    picked.push(i);extras.set(i,{part:'ore',dx:1,dz:0});
  }
  return {heads,extras};
}
