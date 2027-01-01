import { COVER_H, COVER_T, COVER_W, SLAB_H, type BuildKind, type CoverVariant } from '../../config/coverGeometry';
import { DEPLOY_ITEM_RADIUS, type DeployPoint } from '../../services/fx/DeployItemArc';

type P = DeployPoint;
export type BuildRay = {origin:P; dir:P};
export interface BuildingPart {
  variant:CoverVariant;
  position:Readonly<P>;
  heading:number;
  owner:'player'|'enemy';
}
export type BuildPose = BuildingPart & {variant:BuildKind; anchor:boolean; label:string};
export type BuildHit = {part:BuildingPart; t:number; point:P; axis:number; u:number; v:number};
export type BuildPlan = {pose:BuildPose; error?:string};
type Height = (x:number,z:number,y:number)=>number;

const W=COVER_W/2,T=COVER_T/2,EPS=.0001;
const halfDepth=(p:BuildingPart)=>p.variant==='slab'?W:T;
const height=(p:BuildingPart)=>p.variant==='slab'?SLAB_H:COVER_H;
const sign=(v:number)=>v<0?-1:1;
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
export const isOwnPiece=(p:BuildingPart)=>p.owner==='player' && p.variant!=='cover';

function at(ray:BuildRay,t:number):P {
  return {x:ray.origin.x+t*ray.dir.x,y:ray.origin.y+t*ray.dir.y,z:ray.origin.z+t*ray.dir.z};
}
function local(p:BuildingPart,x:number,z:number) {
  const c=Math.cos(p.heading),s=Math.sin(p.heading),dx=x-p.position.x,dz=z-p.position.z;
  return {u:dx*c-dz*s,v:dx*s+dz*c};
}

/** 在构件局部空间裁剪准星射线。使用真实厚度，墙脚、侧面、顶面和板底分别可选。 */
export function pickBuilding(ray:BuildRay,parts:readonly BuildingPart[],limit:number):BuildHit|undefined {
  let closest:BuildHit|undefined;
  for(const part of parts){
    const {u,v}=local(part,ray.origin.x,ray.origin.z);
    const c=Math.cos(part.heading),s=Math.sin(part.heading),d=ray.dir;
    let near=-Infinity,far=Infinity,axis=0;
    const clip=(a:number,b:number,half:number,index:number)=>{
      if(Math.abs(b)<1e-8)return Math.abs(a)<=half;
      const dist=(-sign(b)*half-a)/b;
      if(dist>near){near=dist;axis=index;}
      far=Math.min(far,(sign(b)*half-a)/b);
      return near<=far+EPS;
    };
    if(!clip(u,d.x*c-d.z*s,W,0)||!clip(v,d.x*s+d.z*c,halfDepth(part),2)||
       !clip(ray.origin.y-part.position.y-height(part)/2,d.y,height(part)/2,1))continue;
    if(near<0||near>limit||near>=(closest?.t??Infinity))continue;
    const point=at(ray,near);
    closest={part,t:near,point,axis,...local(part,point.x,point.z)};
  }
  return closest;
}

/** 分离轴测试。边或面相接合法；任意朝向下都不能叠在同一块位置。 */
export function overlaps(a:BuildingPart,b:BuildingPart):boolean {
  if(a.position.y>=b.position.y+height(b)-EPS || b.position.y>=a.position.y+height(a)-EPS)return false;
  const da=halfDepth(a),db=halfDepth(b);
  const c=Math.abs(Math.cos(a.heading-b.heading)),s=Math.abs(Math.sin(a.heading-b.heading));
  const p=local(a,b.position.x,b.position.z);
  if(Math.abs(p.u)>=W+W*c+db*s-EPS||Math.abs(p.v)>=da+W*s+db*c-EPS)return false;
  const q=local(b,a.position.x,a.position.z);
  return Math.abs(q.u)<W+W*c+da*s-EPS&&Math.abs(q.v)<db+W*s+da*c-EPS;
}

function snap(kind:BuildKind,hit:BuildHit,ray:BuildRay,alternate:boolean):BuildPose {
  const {part,point,u,v,axis}=hit,base=part.position;
  const c=Math.cos(part.heading),s=Math.sin(part.heading);
  const on=(along:number,across:number,y:number,turn:number,label:string):BuildPose=>({
    variant:kind,owner:'player',heading:part.heading+turn*Math.PI/2,anchor:true,label,
    position:{x:base.x+along*c+across*s,y,z:base.z-along*s+across*c},
  });
  if(part.variant==='slab'){
    // 俯视或仰视取最近的板边，瞄准侧面则尊重命中面。
    const side=axis===0||(axis===1&&Math.abs(u)>Math.abs(v));
    const offset=kind==='slab'?COVER_W:W+T;
    const dir=sign(side?u:v);
    const yaw=side?dir:(dir>0?0:2);
    return on(side?dir*offset:0,side?0:dir*offset,base.y,kind==='slab'?0:yaw,
      kind==='slab'?'板边续铺':'沿板立墙');
  }
  const y=base.y,top=y+COVER_H;
  const face=sign(axis===2?v:local(part,ray.origin.x,ray.origin.z).v);
  if(kind==='slab'){
    // 沿墙放置时默认横向居中。微调模式允许连续选择横向位置和标高。
    const bottom=clamp(point.y-SLAB_H/2,y,top-SLAB_H);
    const level=alternate?bottom:point.y>top-.42?top-SLAB_H:point.y<y+.42?y:bottom;
    if(axis===0)return on(sign(u)*COVER_W,alternate?v:0,level,0,'贴墙端');
    return on(alternate?u:0,face*(W+T),level,0,alternate?'沿墙微调':'贴墙');
  }
  if((axis===1&&point.y>=top-EPS)||point.y>=top-.35)return on(0,0,top,0,'向上叠墙');
  if(alternate){
    // 转角的一面端头贴另一面的内侧，两个外表面在墙角齐平。
    return on(sign(u)*(W+T),face*(W-T),y,sign(u),'直角对接');
  }
  return on(sign(u)*COVER_W,0,y,0,'墙端接长');
}

/** 准星略过细边时，以地面指向最近的连接点。不会隔楼层抓取另一层的板。 */
function nearGround(kind:BuildKind,point:P,parts:readonly BuildingPart[],ray:BuildRay,alternate:boolean){
  let winner:BuildPose|undefined,score=1.3;
  for(const part of parts){
    if(!isOwnPiece(part)||Math.abs(part.position.y-point.y)>.61)continue;
    const {u,v}=local(part,point.x,point.z);
    const axis=part.variant==='slab'?1:Math.abs(v)<=T?0:2;
    const candidate=snap(kind,{part,t:0,point,u,v,axis},ray,alternate);
    const d=Math.hypot(candidate.position.x-point.x,candidate.position.z-point.z);
    const edge=Math.hypot(Math.max(0,Math.abs(u)-W),Math.max(0,Math.abs(v)-halfDepth(part)));
    const distance=Math.min(d,edge+.46);
    if(distance<score){score=distance;winner=candidate;}
  }
  return winner;
}

export interface BuildQuery {
  ray:BuildRay; player:P; parts:readonly BuildingPart[];
  surface:Height; terrain:Height;
  kind?:BuildKind; alternate:boolean; floating:boolean;
}

/** 地形遮挡只到首个命中为止。无建材时只做近距离拆除拾取。 */
export function queryBuilding(q:BuildQuery):{hit?:BuildHit;plan?:BuildPlan}{
  const {ray,player,parts,kind,alternate}=q;
  const offset=Math.hypot(ray.origin.x-player.x,ray.origin.y-player.y,ray.origin.z-player.z);
  const limit=DEPLOY_ITEM_RADIUS+offset;
  const hit=pickBuilding(ray,parts,kind?limit:offset+12);
  if(!kind&&!hit)return {};
  let terrainT=Infinity;
  // 只探测到首个工事的精确表面。前方的宝箱、装饰台阶等也按当前射线高度逐层采样。
  const max=hit?.t??limit;
  for(let t=Math.min(.4,max);t<=max;t=Math.min(t+.4,max)){
    const p=at(ray,t);
    if(p.y<=q.surface(p.x,p.z,p.y)){
      let lo=Math.max(0,t-.4),hi=t;
      for(let j=0;j<9;j++){
        const mid=(lo+hi)/2,a=at(ray,mid);
        if(a.y<=q.surface(a.x,a.z,a.y))hi=mid;else lo=mid;
      }
      terrainT=hi;break;
    }
    if(t===max)break;
  }
  const visible=hit && hit.t<=terrainT+.012 && isOwnPiece(hit.part)?hit:undefined;
  if(!kind)return {hit:visible};
  const free=kind==='slab'&&q.floating;
  let pose:BuildPose|undefined;
  if(visible&&!free)pose=snap(kind,visible,ray,alternate);
  if(!pose){
    // 悬空模式的瞄点固定在角色前方约 7 米，随俯仰移动。没有地面交点时也能架空。
    const air=kind==='slab'&&(free||!Number.isFinite(terrainT));
    const t=Math.min(air?offset+7:limit,terrainT);
    const p=at(ray,t);
    const dx=p.x-player.x,dz=p.z-player.z,d=Math.hypot(dx,dz);
    if(d>DEPLOY_ITEM_RADIUS){
      p.x=player.x+dx*DEPLOY_ITEM_RADIUS/d;p.z=player.z+dz*DEPLOY_ITEM_RADIUS/d;
    }
    const elevated=air&&t<terrainT;
    if(!elevated)p.y=q.surface(p.x,p.z,p.y);
    if(!elevated&&!free)pose=nearGround(kind,p,parts,ray,alternate);
    if(!pose)pose={variant:kind,owner:'player',position:p,anchor:elevated,
      heading:kind==='wall'?Math.atan2(dx,dz)+(alternate?Math.PI/2:0):0,
      label:elevated?'悬空':'贴地'};
  }
  const placed=pose,p=placed.position;
  let error:string|undefined;
  if(![p.x,p.y,p.z,pose.heading].every(Number.isFinite) || Math.hypot(p.x-player.x,p.z-player.z)>DEPLOY_ITEM_RADIUS+.001
    || Math.abs(p.y-player.y)>DEPLOY_ITEM_RADIUS)error='超出建造范围';
  else if(parts.some(other=>overlaps(placed,other)))error='位置已占用';
  else if(kind==='slab' && q.terrain(p.x,p.z,p.y)>p.y+.05)error='脚板埋入地形';
  return {hit:visible,plan:{pose,error}};
}
