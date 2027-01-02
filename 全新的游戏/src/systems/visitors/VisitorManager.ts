// ============================================================
// VisitorManager —— 访客系统（每日生成 / 世界侧管理 / 舰内名册）
// ============================================================
// 设计（2026-09-15 用户定）：
//   · 每日 1～3 名自然访客只在大地图房屋/城堡生成并游荡；自然访客不登舰。
//   · 进房提示"神秘访客已到访，快回舰船内看看吧！"（WorldMode 接线 UI）；
//   · 每名访客独立纹理 / 对话 / 事件（config/visitors.ts + dialogues.json）。
// 分工：本类只管"生成 + 名单 + 生命周期"；世界实体接线（E 对话 / 提示 /
//   舰内站位 / 落账）由 WorldMode 负责（与 NpcEntity 同一模式）。
// ============================================================

import type * as THREE from 'three';
import type { GameSession } from '../../core/Session';
import type { EntityManager } from '../../entity/EntityManager';
import { VisitorNpcBase, type VisitorDef } from '../../entity/VisitorNpc';
import { loadFtxCached } from '../../services/fx/AssetCache';
import { RasterMap } from '../../services/map/RasterMap';
import type { CameraFrame } from '../../services/camera/CameraController';
import { VISITORS } from '../../config/visitors';
import { SaveSystem } from '../../core/SaveSystem';
import { CHUNK_SIZE,BLOCK_SIZE,BLOCKS_PER_SIDE } from '../../services/map/ChunkGenerator';
import { DailyVisitors } from './DailyVisitors';
import { visitorClear } from './VisitorWander';
import type {StaticObstacle} from '../../services/physics/StaticObstacleRegistry';

export interface VisitorManagerOpts {
  session: GameSession;
  entities: EntityManager;
  scene: THREE.Scene;
  /** 舰船当前位置（每帧读取 → 舰船移动也能追） */
  getShipPosition: () => { x: number; z: number } | null;
  getCameraFrame: () => CameraFrame | null;
  /** ★ 抵达（世界侧已退场；上层：到访提示 + 舰内入住/刷新） */
  onArrive?: (visitor: VisitorNpcBase) => void;
  /** ★ 被打跑（上层：提示；随后由基类自行跑远退场） */
  onFlee?: (visitor: VisitorNpcBase) => void;
}

export class VisitorManager {
  private readonly opts: VisitorManagerOpts;
  /** 世界侧活跃访客（approaching / fleeing） */
  readonly visitors: VisitorNpcBase[] = [];
  /** 已到舰访客（世界侧已隐藏；舰内可交谈，谈完/离舰移出） */
  readonly insiders: VisitorNpcBase[] = [];
  private startedDay = -1;
  private alive = true;
  private readonly debugPending = new Set<string>();
  private daily:DailyVisitors|null=null;
  private readonly natural=new Map<VisitorNpcBase,string>();
  private readonly loading=new Set<string>();
  private scanTimer=0;
  private readonly obstacles:StaticObstacle[]=[];

  constructor(opts: VisitorManagerOpts) {
    this.opts = opts;
  }

  /** 每日仅随机 1～3 个自然房间访客名额，舰船不再自然生成 NPC。 */
  beginDay(day:number):void {
    if(this.startedDay===day)return;
    for(const v of [...this.natural.keys()])this.retire(v,false);
    this.startedDay=day;
    this.daily=new DailyVisitors(this.opts.session,day,()=>SaveSystem.save(this.opts.session));
    this.scanTimer=0;
  }

  /** 只读取已加载的近场房间语义。每房每一天独立 20%，并且同一身份全图唯一。 */
  scanRooms(dt:number,px:number,pz:number):void {
    const daily=this.daily,map=RasterMap.current;
    if(!daily||!map||(this.scanTimer-=dt)>0)return;
    this.scanTimer=.8;
    if(daily.full&&![...daily.claims.entries()].some(([k,id])=>k.startsWith('room:')&&daily.seen.has(id)&&!daily.finished.has(id)&&!this.hasVisitor(id)))return;
    const cx=Math.floor(px/CHUNK_SIZE),cz=Math.floor(pz/CHUNK_SIZE),sites:{bx:number;bz:number;x:number;z:number;d:number}[]=[];
    for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++){
      const chunk=map.getChunkData(cx+dx,cz+dz),rooms=chunk?.npcRooms;
      if(!rooms)continue;
      for(let i=0;i<rooms.length;i++)if(rooms[i]){
        const bx=(cx+dx)*BLOCKS_PER_SIDE+i%BLOCKS_PER_SIDE,bz=(cz+dz)*BLOCKS_PER_SIDE+Math.floor(i/BLOCKS_PER_SIDE);
        const x=(bx+.5)*BLOCK_SIZE,z=(bz+.5)*BLOCK_SIZE,d=Math.hypot(x-px,z-pz);
        if(d<=70&&daily.roomRoll(bx,bz))sites.push({bx,bz,x,z,d});
      }
    }
    sites.sort((a,b)=>a.d-b.d||a.bx-b.bx||a.bz-b.bz);
    for(const site of sites){
      const key='room:'+site.bx+','+site.bz;
      const old=daily.claims.get(key);
      if((daily.assignedAll&&!old)||(daily.full&&(!old||!daily.seen.has(old))))continue;
      if(old&&(daily.finished.has(old)||this.hasVisitor(old)||this.loading.has(old)))continue;
      let spot:{x:number;y:number;z:number}|null=null;
      for(const [dx,dz] of [[0,0],[.8,0],[-.8,0],[0,.8],[0,-.8],[1,1],[-1,-1]]){
        const x=site.x+dx,z=site.z+dz,y=map.surfaceHeightAt(x,z),role=map.tileDefAt(x,z).genRole;
        if(Number.isFinite(y)&&role!=='pit'&&role!=='liquid'&&visitorClear(x,y,z,this.obstacles)){spot={x,y,z};break;}
      }
      if(!spot)continue;
      const id=daily.claim(key,site.bx,site.bz);
      if(id&&!this.hasVisitor(id)&&!this.loading.has(id))void this.spawnNatural(id,spot);
    }
  }

  private hasVisitor(id:string){return this.visitors.some(v=>v.def.id===id)||this.insiders.some(v=>v.def.id===id);}
  /** 只认本帧真实视锥命中的常规 NPC；超额访客不会进入表现相。 */
  recordVisible():void{
    if(!this.daily)return;
    const candidates=this.visitors.filter(v=>this.natural.has(v)&&!v.seenToday&&v.visible&&v.inFrustum)
      .sort((a,b)=>a.viewDistance-b.viewDistance);
    for(const v of candidates)this.markSeen(v);
  }
  markSeen(v:VisitorNpcBase):boolean{
    if(!this.visitors.includes(v)&&!this.insiders.includes(v))return false;
    const id=this.natural.get(v),daily=this.daily;
    if(!id||!daily)return true; // DEV 独立，不影响正常每日配额。
    if(!daily.markSeen(id)){this.purgeUnseen();return false;}
    v.seenToday=true;
    if(daily.full)this.purgeUnseen();
    return true;
  }
  recordInteriorVisible(ids:readonly string[]):boolean{
    const before=this.insiders.length;
    for(const v of [...this.insiders])if(ids.includes(v.def.id)&&!v.seenToday)this.markSeen(v);
    return this.insiders.length!==before;
  }
  private purgeUnseen():void{
    if(!this.daily?.full)return;
    for(const v of [...this.visitors,...this.insiders]){
      const id=this.natural.get(v);
      if(id&&!this.daily.seen.has(id))this.retire(v,false);
    }
  }
  private retire(v:VisitorNpcBase,finished:boolean):void{
    const id=this.natural.get(v);
    if(id&&finished)this.daily?.finish(id);
    this.natural.delete(v);
    if(this.insiders.includes(v))this.removeInsider(v);else this.removeWorld(v);
  }

  /** 世界侧就近可交谈访客（仅 approaching；WorldMode E 提示/对话用） */
  nearestTalkable(px: number, pz: number,py?:number): VisitorNpcBase | null {
    let best: VisitorNpcBase | null = null;
    let bestD = Infinity;
    for (const v of this.visitors) {
      if (v.visitPhase !== 'approaching' || (py!==undefined&&Math.abs(v.position.y-py)>2.0)) continue;
      const d2 = (v.position.x - px) ** 2 + (v.position.z - pz) ** 2;
      if (d2 <= v.interactRadius * v.interactRadius && d2 < bestD) {
        bestD = d2;
        best = v;
      }
    }
    return best;
  }

  /** ★ 舰内访客谈完/离舰：移出名册并销毁世界实体 */
  removeInsider(v: VisitorNpcBase): void {
    const i = this.insiders.indexOf(v);
    if (i < 0) return;
    this.insiders.splice(i, 1);
    v.dispose();
  }

  /** 完成访问：沿用已有世界/舰内实体回收路径。 */
  dismiss(v: VisitorNpcBase): void {
    this.retire(v,true);
  }

  /** 模式退出：全部销毁 */
  dispose(): void {
    this.alive = false;
    for (const v of this.visitors) v.dispose();
    for (const v of this.insiders) v.dispose();
    this.visitors.length = 0;
    this.insiders.length = 0;
    this.natural.clear();
  }

  // ---- 内部 ----

  /** 调试入口：复用正式访客实体及到访流程；同一身份最多一名。 */
  async spawnDebug(id: string, placement: () => {x:number;y:number;z:number;interior:boolean}|null):
    Promise<{ok:boolean;message:string}> {
    const def=VISITORS.find(v=>v.id===id);
    if(!def || !this.alive)return {ok:false,message:'NPC 不存在或场景已退出'};
    if(this.debugPending.has(id))return {ok:false,message:'该 NPC 正在加载'};
    this.debugPending.add(id);
    try {
      const asset=await loadFtxCached(def.assetUrl);
      const spot=this.alive?placement():null;
      if(!spot)return {ok:false,message:'当前没有合适的生成位置'};
      if(spot.interior && this.insiders.some(v=>v.def.id===id))return {ok:true,message:def.name+' 已在舰内'};
      const prior=[...this.visitors,...this.insiders].filter(v=>v.def.id===id);
      // 战场调试访客驻足，方便立即交谈；舰内则走系统原有登舰流程。
      const visitor=this.createVisitor(def,asset,spot, !spot.interior);
      for(const v of prior)this.retire(v,false);
      if(spot.interior)visitor.arrive();
      return {ok:true,message:def.name+(spot.interior?' 已进入舰内':' 已生成在玩家附近')};
    } catch(e) {
      console.warn('[访客] 调试生成失败:',id,e);
      return {ok:false,message:def.name+' 生成失败'};
    } finally {this.debugPending.delete(id);}
  }

  private createVisitor(def:VisitorDef, asset:Awaited<ReturnType<typeof loadFtxCached>>, spot:{x:number;y:number;z:number},standStill=false,roomResident=false):VisitorNpcBase {
    const visitor = new VisitorNpcBase(this.opts.entities, this.opts.scene, asset, {
      def,
      x: spot.x,
      y: spot.y,
      z: spot.z,
      getTarget: standStill||roomResident?()=>null:this.opts.getShipPosition,
      roomResident,
      getCameraFrame: this.opts.getCameraFrame,
      onArrive: (v) => this.handleArrive(v),
      onFlee: (v) => this.opts.onFlee?.(v),
      onFleeEnd: (v) => this.retire(v,true),
    });
    this.visitors.push(visitor);
    return visitor;
  }

  private async spawnNatural(id:string,spot:{x:number;y:number;z:number}):Promise<void>{
    const daily=this.daily,def=VISITORS.find(v=>v.id===id);
    if(!daily||!def||this.loading.has(id)||this.hasVisitor(id))return;
    this.loading.add(id);
    try{
      const asset=await loadFtxCached(def.assetUrl);
      if(!this.alive||this.daily!==daily||daily.finished.has(id)||this.hasVisitor(id)||this.debugPending.has(id)||(daily.full&&!daily.seen.has(id)))return;
      const v=this.createVisitor(def,asset,spot,false,true);
      v.seenToday=daily.seen.has(id);
      this.natural.set(v,id);
    }catch(e){console.warn('[访客] 自然生成失败:',id,e);}
    finally{this.loading.delete(id);}
  }

  /** 抵达：世界侧退场 → 记入舰内名册（实体保留，供舰内对话；谈完 removeInsider） */
  private handleArrive(v: VisitorNpcBase): void {
    v.markEntered();
    const i = this.visitors.indexOf(v);
    if (i >= 0) this.visitors.splice(i, 1);
    if (!this.insiders.includes(v)) this.insiders.push(v);
    this.opts.onArrive?.(v);
  }

  /** 逃逸结束（或异常路径）：销毁世界实体 */
  private removeWorld(v: VisitorNpcBase): void {
    const i = this.visitors.indexOf(v);
    if (i >= 0) this.visitors.splice(i, 1);
    v.dispose();
  }
}
