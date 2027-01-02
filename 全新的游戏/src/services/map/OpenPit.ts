import type {Cell} from './WorldLandforms';
import type {RegionalSite} from './RegionalSites';
import type {MineDetail} from './MineBranch';
import {hash2} from './TerrainNoise';

// A bench, headframe and ore face are all selected on the completed 240 m
// route plan. Keep the switchbacks and the original abyss loot sites intact.
export function openPitLayout(cells:readonly Cell[],n:number,seed:number,rx:number,rz:number,available:(i:number)=>boolean){
  const heads:RegionalSite[]=[],extras=new Map<number,MineDetail>();
  const cranes:Array<RegionalSite & {score:number}>=[],ore:Array<{i:number;score:number}>=[];
  const clear=(c:Cell)=>!c.chest&&!c.stair&&!c.exterior&&c.cap===undefined&&c.surface!=='water'&&c.surface!=='trail';
  const apart=(i:number,j:number)=>Math.hypot(i%n-j%n,Math.floor(i/n)-Math.floor(j/n));
  for(let z=3;z<n-3;z++)for(let x=3;x<n-3;x++){
    const i=x+z*n,c=cells[i],y=c.height;
    if(!available(i)||!clear(c))continue;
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
      if(!available(i+f)||!available(i-f)||drop<2||cells[i+f].surface==='trail'||cells[i+2*f].height>y-2)continue;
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
    const head:RegionalSite={kind:'pithead',index,dx,dz,y,reach};
    heads.push(head);
    // Headframes on a narrow lip often have a rising wall behind them.
    // Prefer a continuous siding along that bench, with a loaded ore tub.
    const run=(ax:number,az:number)=>{
      let length=0;
      for(let j=1;j<=4;j++){
        const X=index%n+j*ax,Z=Math.floor(index/n)+j*az,k=Z*n+X;
        if(X<1||X>=n-1||Z<1||Z>=n-1||!available(k)||!clear(cells[k])||cells[k].height!==y||extras.has(k))break;
        length++;
      }
      return {ax,az,length};
    };
    const back=run(-dx,-dz),left=run(-dz,dx),right=run(dz,-dx);
    head.crossRail=left.length+right.length>back.length;
    const tracks=head.crossRail?[left,right]:[back];
    const main=tracks.reduce((a,b)=>a.length>=b.length?a:b);
    for(const rail of tracks)for(let j=1;j<=rail.length;j++){
      const {ax,az}=rail;
      const hopper=rail===main&&j===2;
      if(hopper)head.hopper={dx:ax,dz:az};
      extras.set(index+j*(ax+az*n),{part:'rail',dx:ax,dz:az,hopper});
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
