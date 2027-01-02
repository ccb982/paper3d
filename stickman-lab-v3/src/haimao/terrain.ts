import { TerrainMap, type TerrainPoint } from '../core/terrain/terrainMap';
import { HAIMAO_WALL_CLEARANCE, HAIMAO_BODY_HEIGHT, HAIMAO_BODY_RADIUS, HAIMAO_WALK_STEP, scanWallClear } from './wallClearance';
import { METRES_PER_GAME_UNIT as unit, type HeightPatch } from './contract';

function index(p:HeightPatch,x:number,z:number,clamp:boolean) {
  let i=Math.floor((x-p.x)/p.spacing),j=Math.floor((z-p.z)/p.spacing);
  if(clamp){i=Math.max(0,Math.min(p.size-1,i));j=Math.max(0,Math.min(p.size-1,j));}
  else if(i<0||j<0||i>=p.size||j>=p.size)return;
  return j*p.size+i;
}

/** 真实骨架按 9 倍地图比例行走；高侧壁与普通可跨台阶分别判断。 */
export class TerrainWindow extends TerrainMap {
  override readonly cell=4*unit;
  readonly supportTolerance=1.2*unit;
  private near?:HeightPatch;
  private far?:HeightPatch;
  private reference=0;
  private wallCache=new Map<string,boolean>();
  private envelopeCache=new Map<string,{ground:number; roofs:{roof:number;ceiling:number}[]}>();
  constructor(){super({stepHeight:HAIMAO_WALK_STEP,queryStep:.5*unit});}
  patch(near?:HeightPatch,far?:HeightPatch){
    if(!this.near&&!this.far)this.reference=near?.referenceY??far?.referenceY??0;
    if(near||far){this.wallCache.clear();this.envelopeCache.clear();}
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
  /** Near and far windows use different sample spacing. Cache conservative cell-centre queries;
   * physics and path planning share the same 5m exclusion, refreshed on terrain patches. Only a wall at least body height above the current support is excluded. */
  private clearanceCell(x:number,z:number) {
    const n=this.near&&index(this.near,x,z,false);
    const p=n!==undefined?this.near:this.far;
    if(!p)return;
    const ix=Math.floor((x-p.x)/p.spacing),iz=Math.floor((z-p.z)/p.spacing);
    return {x:p.x+(ix+.5)*p.spacing,z:p.z+(iz+.5)*p.spacing,spacing:p.spacing,
      key:(p===this.near?'n':'f')+'/'+ix+'/'+iz};
  }
  wallClear(x:number,z:number,y:number,extra=0) {
    const c=this.clearanceCell(x,z);
    if(!c)return true;
    const key=c.key+'/'+y+'/'+extra;
    const old=this.wallCache.get(key);if(old!==undefined)return old;
    const clear=scanWallClear(c.x,c.z,HAIMAO_WALL_CLEARANCE+extra+c.spacing*Math.SQRT1_2,c.spacing,HAIMAO_BODY_HEIGHT,
      (px,pz)=>this.heightAtFor(px,pz,y),y);
    this.wallCache.set(key,clear);
    return clear;
  }
  /** 地面合法性另外检查中心实际支撑层，防止惯性把身体挤入中等高墙。 */
  groundedClear(x:number,z:number,y:number){
    if(!this.wallClear(x,z,y))return false;
    const floor=this.heightAtFor(x,z,y);
    if(!Number.isFinite(floor)||floor>y+this.stepHeight+1e-6)return false;
    const bottom=Math.max(floor,y);
    return this.volumeClear(x,z,bottom,bottom+HAIMAO_BODY_HEIGHT);
  }
  /** 物理包络只用真实身体占地半径，而非高墙的5m导航留量。 */
  private envelope(x:number,z:number){
    const c=this.clearanceCell(x,z);if(!c)return;
    const old=this.envelopeCache.get(c.key);if(old)return old;
    const r=HAIMAO_BODY_RADIUS+c.spacing*Math.SQRT2,n=Math.ceil(r/c.spacing);
    let ground=-Infinity;
    const roofs=new Map<string,{roof:number;ceiling:number}>();
    for(let j=-n;j<=n;j++)for(let i=-n;i<=n;i++){
      if((i*i+j*j)*c.spacing*c.spacing>r*r)continue;
      const h=this.layers(c.x+i*c.spacing,c.z+j*c.spacing);
      ground=Math.max(ground,h.ground);
      if(Number.isFinite(h.roof))roofs.set(h.roof+'/'+h.ceiling,{roof:h.roof,ceiling:h.ceiling});
    }
    const result={ground,roofs:[...roofs.values()]};
    this.envelopeCache.set(c.key,result);return result;
  }
  /** Greatest support floor within the footprint; do not overwrite projectile height queries. */
  bodyFloor(x:number,z:number,y:number){
    const e=this.envelope(x,z);if(!e)return this.heightAtFor(x,z,y);
    let h=e.ground;
    for(const roof of e.roofs)if(y>=roof.roof-.6*unit)h=Math.max(h,roof.roof);
    return h;
  }
  bodyVolumeClear(x:number,z:number,bottom:number,top:number){
    const e=this.envelope(x,z);if(!e)return this.volumeClear(x,z,bottom,top);
    if(e.ground>bottom+this.stepHeight)return false;
    for(const {roof,ceiling} of e.roofs){
      if(bottom<roof-1e-6&&top>ceiling+1e-6)return false;
    }
    return true;
  }
  nearestSafe(x:number,z:number,y:number,max=6){
    const check=(px:number,pz:number)=>{
      if((this.near||this.far)&&!(this.near&&index(this.near,px,pz,false)!==undefined)&&
        !(this.far&&index(this.far,px,pz,false)!==undefined))return null;
      const h=this.heightAtFor(px,pz,y);
      return this.wallClear(px,pz,h)&&this.volumeClear(px,pz,h,h+HAIMAO_BODY_HEIGHT)?{x:px,z:pz,y:h}:null;
    };
    let fallback=check(x,z);
    if(fallback&&Math.abs(fallback.y-y)<=this.stepHeight)return fallback;
    for(let r=.25;r<=max;r+=.25)for(let i=0;i<24;i++){
      const a=i*Math.PI/12,p=check(x+r*Math.cos(a),z+r*Math.sin(a));
      if(p&&Math.abs(p.y-y)<=this.stepHeight)return p;
      fallback??=p;
    }
    return fallback;
  }
  override segmentBlocked(a:{x:number;z:number},b:{x:number;z:number}){
    const base=super.segmentBlocked(a,b);
    if(base.blocked)return base;
    const n=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.z-a.z)/(.5*unit)));
    // Reserve a little stopping room for the real gait, but allow retreat from the margin.
    const margin=this.wallClear(a.x,a.z,this.heightAt(a.x,a.z),unit)?unit:0;
    for(let i=1;i<=n;i++){
      const t=i/n,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t,h=this.heightAt(x,z);
      if(!this.wallClear(x,z,h,margin)||!this.volumeClear(x,z,h,h+HAIMAO_BODY_HEIGHT))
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
