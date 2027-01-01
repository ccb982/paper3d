import { TerrainMap, type TerrainPoint } from '../core/terrain/terrainMap';
import { METRES_PER_GAME_UNIT as unit, type HeightPatch } from './contract';

function index(p:HeightPatch,x:number,z:number,clamp:boolean) {
  let i=Math.floor((x-p.x)/p.spacing),j=Math.floor((z-p.z)/p.spacing);
  if(clamp){i=Math.max(0,Math.min(p.size-1,i));j=Math.max(0,Math.min(p.size-1,j));}
  else if(i<0||j<0||i>=p.size||j>=p.size)return;
  return j*p.size+i;
}

/** 海猫真实尺寸约16m，给支撑面连续高度容差；超过原0.6m台阶门槛仍须跳跃。 */
export class TerrainWindow extends TerrainMap {
  override readonly cell=4*unit;
  readonly supportTolerance=1.2*unit;
  private near?:HeightPatch;
  private far?:HeightPatch;
  private reference=0;
  constructor(){super({stepHeight:.6*unit,queryStep:.5*unit});}
  patch(near?:HeightPatch,far?:HeightPatch){
    if(!this.near&&!this.far)this.reference=near?.referenceY??far?.referenceY??0;
    if(near)this.near=near;
    if(far)this.far=far;
  }
  setReference(y:number){if(Number.isFinite(y))this.reference=y;}
  private layers(x:number,z:number){
    const n=this.near&&index(this.near,x,z,false);
    const p=n!==undefined?this.near:this.far;
    if(!p)return {ground:0,roof:NaN,ceiling:NaN};
    const i=n??index(p,x,z,true)!;
    return {ground:p.values[i]!,roof:p.roof?.[i]??NaN,ceiling:p.ceiling?.[i]??NaN};
  }
  heightAtFor(x:number,z:number,y:number){
    const {ground,roof}=this.layers(x,z);
    // 真正站在上层才选择板顶；沿台阶接近板顶时允许同层连续衔接。
    return Number.isFinite(roof)&&Math.max(ground,y)>=roof-.6*unit?Math.max(ground,roof):ground;
  }
  override heightAt(x:number,z:number){return this.heightAtFor(x,z,this.reference);}
  volumeClear(x:number,z:number,bottom:number,top:number){
    const {ground,roof,ceiling}=this.layers(x,z);
    return bottom>=ground-1e-6&&(!Number.isFinite(roof)||bottom>=roof-1e-6||top<=ceiling+1e-6);
  }
  override segmentBlocked(a:{x:number;z:number},b:{x:number;z:number}){
    const base=super.segmentBlocked(a,b);
    if(base.blocked)return base;
    const n=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.z-a.z)/(.5*unit)));
    for(let i=1;i<=n;i++){
      const t=i/n,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t,h=this.heightAt(x,z);
      if(!this.volumeClear(x,z,h,h+1.8))
        return {...base,blocked:true,needJump:true,at:{x,z,h},blockedDir:'up' as const};
    }
    return base;
  }
  override lineOfSight(a:TerrainPoint,b:TerrainPoint,clearance=.15){
    const n=Math.max(2,Math.ceil(Math.hypot(b.x-a.x,b.z-a.z,b.y-a.y)/(.5*unit)));
    for(let i=1;i<n;i++){
      const t=i/n,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t,z=a.z+(b.z-a.z)*t;
      if(!this.volumeClear(x,z,y-clearance,y+clearance))return {visible:false,hit:{x,y,z}};
    }
    return {visible:true};
  }
}
