import { RasterMap } from '../../services/map/RasterMap';
import { CHUNK_SIZE } from '../../services/map/ChunkGenerator';
import { queryStaticObstaclesInto,type StaticObstacle } from '../../services/physics/StaticObstacleRegistry';
import { pushOutOBB } from '../../services/physics/Collision';
type Point={x:number;y:number;z:number};
export function visitorClear(x:number,y:number,z:number,obstacles:StaticObstacle[]):boolean{
  queryStaticObstaclesInto(x,z,.55,obstacles);
  return !obstacles.some(o=>!o.supportOnly&&y<o.y+o.hy-.06&&y+2.9>o.y-o.hy&&
    !!pushOutOBB(x,z,.55,o.x,o.z,o.hw??o.r,o.hl??o.r,o.yaw??0));
}
/** 走走停停；从房间中心沿实际可通行的地面找新目的地，避免穿墙。 */
export class VisitorWander {
  private target:{x:number;z:number}|null=null;
  private wait=1+Math.random()*3;
  private remaining=0;
  private readonly obstacles:StaticObstacle[]=[];
  constructor(private readonly home:Point){}
  private clearPath(map:RasterMap,p:Point,x:number,z:number){
    const dist=Math.hypot(x-p.x,z-p.z),steps=Math.max(1,Math.ceil(dist/.85));let y=p.y;
    for(let i=1;i<=steps;i++){
      const px=p.x+(x-p.x)*i/steps,pz=p.z+(z-p.z)*i/steps;
      if(!map.getChunkData(Math.floor(px/CHUNK_SIZE),Math.floor(pz/CHUNK_SIZE)))return false;
      const h=map.surfaceHeightAtFor(px,pz,y),role=map.tileDefAt(px,pz).genRole;
      if(!Number.isFinite(h)||Math.abs(h-y)>.7||role==='pit'||role==='liquid'||!visitorClear(px,h,pz,this.obstacles))return false;
      y=h;
    }return true;
  }
  step(p:Point,dt:number):{x:number;z:number}|null{
    const map=RasterMap.current;if(!map)return null;
    if(this.target){
      this.remaining-=dt;
      const dx=this.target.x-p.x,dz=this.target.z-p.z,d=Math.hypot(dx,dz);
      if(d>.25&&this.remaining>0&&this.clearPath(map,p,p.x+dx*Math.min(1,1.3/d),p.z+dz*Math.min(1,1.3/d)))return this.target;
      this.target=null;this.wait=1+Math.random()*3;
    }
    if((this.wait-=dt)>0)return null;
    for(let i=0;i<12;i++){
      const a=Math.random()*Math.PI*2,r=2+Math.random()*7,x=p.x+Math.cos(a)*r,z=p.z+Math.sin(a)*r;
      if(Math.hypot(x-this.home.x,z-this.home.z)>30||!this.clearPath(map,p,x,z))continue;
      this.target={x,z};this.remaining=8;return this.target;
    }
    this.wait=1;return null;
  }
}
