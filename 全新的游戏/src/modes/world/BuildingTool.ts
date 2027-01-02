import { simNowMs } from '../../services/SimClock';
import { buildKind, type BuildKind } from '../../config/coverGeometry';
import { CoverEntity, nearbyCovers } from '../../entity/CoverEntity';
import { BuildingControls } from '../../ui/world/BuildingControls';
import { DEPLOY_ITEM_RADIUS, makeDeployArc, type DeployPoint } from '../../services/fx/DeployItemArc';
import type { DeployPreview } from '../../services/fx/DeployPreview';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import type { RasterMap } from '../../services/map/RasterMap';
import { queryBuilding, type BuildRay, type BuildPose, type BuildingPart } from './BuildingPlacement';

export function buildingArc(player:DeployPoint,pose:BuildPose) {
  const p=pose.position,dx=p.x-player.x,dz=p.z-player.z,d=Math.hypot(dx,dz);
  const k=d?Math.min(1.05/d,.25):0;
  return makeDeployArc({x:player.x+k*dx,y:player.y+1.25,z:player.z+k*dz},{x:p.x,y:p.y+.18,z:p.z});
}

/** 仅主动拆除有返料；战斗死亡、出图和卸载不会走此入口。 */
export function dismantle(part:CoverEntity,items:ItemManager) {
  if(part.owner!=='player'||part.variant==='cover'||part.lifeState!=='active'||part.hp<=0)return false;
  const material=part.variant==='wall'?'raw_rock':'wood';
  if(!items.grantItem(material,1,'recall',part.position).ok)return false;
  part.retire('recycled');
  return true;
}

export class BuildingTool {
  private readonly controls=new BuildingControls();
  private readonly nearby:CoverEntity[]=[];
  private readonly parts:BuildingPart[]=[];
  /** 预占投送中的格子。第二发能继续对接第一发，即使第一发仍在飞行。 */
  readonly flying=new Set<BuildPose>();
  private kind?:BuildKind;
  private alternate=false;
  private floating=false;
  private confirm?:CoverEntity;
  private expires=0;

  constructor(private raster:RasterMap,private items:ItemManager,
    private notify:(text:string)=>void,private removed:(part:CoverEntity)=>void) {}

  private probe(ray:BuildRay,player:DeployPoint,kind?:BuildKind){
    const {origin,dir}=ray;
    const range=(kind?DEPLOY_ITEM_RADIUS:12)+Math.hypot(origin.x-player.x,origin.y-player.y,origin.z-player.z);
    const x=origin.x+dir.x*range,z=origin.z+dir.z*range;
    nearbyCovers(Math.min(x,origin.x)-5,Math.min(z,origin.z)-5,Math.max(x,origin.x)+5,Math.max(z,origin.z)+5,this.nearby);
    this.parts.length=0;
    for(const piece of this.nearby)this.parts.push(piece);
    for(const pose of this.flying)this.parts.push(pose);
    return queryBuilding({ray,player,kind,parts:this.parts,alternate:this.alternate,floating:this.floating,
      surface:(x,z,y)=>this.raster.placementHeightAt(x,z,y),
      terrain:(x,z,y)=>this.raster.surfaceHeightAtFor(x,z,y)});
  }

  private select(kind?:BuildKind){
    if(this.kind===kind)return;
    this.kind=kind;
    this.alternate=this.floating=false;
    this.confirm=undefined;
  }

  /** 返回 true 时由这里独占预览层。未选建材时仍能对准自有建筑拆除。 */
  update(dp:DeployPreview,ray:BuildRay,player:DeployPoint,item:string){
    const selected=buildKind(item);
    const kind=selected&&this.items.hasItem('player',item,1)?selected:undefined;
    this.select(kind);
    if(this.controls.consume('R')&&kind)this.alternate=!this.alternate;
    if(this.controls.consume('V')&&kind==='slab')this.floating=!this.floating;
    const {hit,plan}=this.probe(ray,player,kind);
    const target=hit && hit.part instanceof CoverEntity &&
      Math.hypot(hit.point.x-player.x,hit.point.y-player.y,hit.point.z-player.z)<=12 ? hit.part : undefined;
    const now=simNowMs();
    if(target!==this.confirm||now>this.expires)this.confirm=undefined;
    if(this.controls.consume('X')&&target){
      if(this.confirm===target){
        this.confirm=undefined;
        if(dismantle(target,this.items)){
          this.removed(target);
          this.notify(target.variant==='wall'?'拆除墙 · 固原岩 +1':'拆除脚板 · 木料 +1');
        }else this.notify('材料仓和背包空间不足，未拆除');
        this.controls.hide();dp.hide();return true;
      }
      this.confirm=target;this.expires=now+2500;
    }
    const pose=plan?.pose;
    let detail=plan?.error??(pose?pose.label+'  ·  '+pose.position.y.toFixed(2)+' m':'');
    if(this.confirm)detail=this.confirm.variant==='wall'?'返还 1 固原岩':'返还 1 木料';
    this.controls.update(kind,detail,this.alternate,this.floating,
      target?(target.variant==='wall'?'墙':'脚板'):'',!!this.confirm,!!plan?.error);
    if(this.confirm){
      const t=this.confirm;
      dp.showBuilding(t.variant==='wall'?'wall':'slab',t.position,t.heading,0xff6948);
      return true;
    }
    if(!pose)return false;
    const color=plan?.error?0xff584d:pose.anchor?0x5ff1dc:0xffcf79;
    dp.showBuilding(pose.variant,pose.position,pose.heading,color);
    if(!plan?.error)dp.showArc(buildingArc(player,pose),color);
    return true;
  }

  launch(ray:BuildRay,player:DeployPoint,kind:BuildKind){
    this.select(kind);
    if(this.confirm)return;
    const plan=this.probe(ray,player,kind).plan;
    if(!plan||plan.error){this.notify(plan?.error??'无法放置');return;}
    this.flying.add(plan.pose);
    return plan.pose;
  }
  hide(){this.controls.hide();this.confirm=undefined;}
  dispose(){this.controls.dispose();this.flying.clear();this.parts.length=this.nearby.length=0;}
}
