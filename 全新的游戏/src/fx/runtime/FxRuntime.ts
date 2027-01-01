// ============================================================
// src/fx/runtime/FxRuntime —— 游戏内唯一特效播放器的门面
// ============================================================
// 统一调度：spawn（创建实例）/ update（推进）/ reset（按效果清场）/ dispose。
// 通道（channels/）自己持池与场景对象，但生命周期只由这里驱动：
//   explosion  —— 编辑器空爆组（按伤害半径缩放）
//   pickupGlow —— 拾取金色粒子（sprite 池）
//   beam       : Studio package drone-beam, visual endpoints supplied by the game
//   moon       —— 月亮 VAT + 离屏 RT（走 attachMoon，由 SkyDome 的节拍驱动）
// ============================================================

import type * as THREE from 'three';
import {FxFrame} from './FxFrame';
import {FxWarmupPass} from './FxWarmupPass';
import {FxPreloadClient} from './FxPreloadClient';
import type {PreparedStudio} from '../channels/studio/catalog';
import {DEFAULT_BAKE_SIZE,type PreparedHitAtlas} from '../channels/HitAtlasBaker';
import type {Visibility} from '../../services/visibility';
import {StudioSmokeTrail,type TrailVisualSource} from '../channels/studio/StudioSmokeTrail';
import { StudioChannel,type StudioCloudFrame } from '../channels/StudioChannel';
import { HitEffectChannel, type FxHitHandle } from '../channels/HitEffectChannel';
import { MoonChannel } from '../channels/MoonChannel';
import type { MoonRenderBackend, MoonSource, MoonView } from '../channels/MoonChannel';
import { PickupGlowChannel } from '../channels/PickupGlowChannel';
import type { HitEffectShapeExport } from '../../vendor/player/core/types';
import type {
  FxBeamHandle,
  FxBeamSpec,
  FxEffectKind,
  FxHandle,
  FxHitSpec,
  FxSpawnSpec,
  FxStudioSpec, FxStudioHandle,
} from '../core/types';

export interface FxRuntimeOptions {
  readonly scene?: THREE.Scene;
  readonly studioCloud?: ()=>StudioCloudFrame;
  readonly studioViewportHeight?: ()=>number;
  readonly renderer?: THREE.WebGLRenderer;
}

/** 击中特效的预置参数（形状来自素材包 hit_effects.json） */
export interface FxHitEffectConfig {
  readonly shapes: HitEffectShapeExport[];
  readonly bakeSize?: number;
}

export class FxRuntime {
  private readonly scene: THREE.Scene | null;
  private pickupGlow: PickupGlowChannel | null = null;
  private studio: StudioChannel | null = null;
  private trail:StudioSmokeTrail|null=null;
  private readonly worldPresentation=new Set<(dt:number,camera:THREE.Camera,frame:FxFrame)=>void>();
  private lastFrame:FxFrame|null=null;
  private warmPass:FxWarmupPass|null=null;
  private warmed=false;
  private warmDirty=true;
  private trailWarmed=false;
  private preloadClient:FxPreloadClient|null=null;
  private catalogJob:Promise<PreparedStudio>|null=null;
  private hitJob:{config:FxHitEffectConfig;promise:Promise<PreparedHitAtlas>}|null=null;
  private preparedStudio?:PreparedStudio;
  private preloadEpoch=0;
  get preloadStats(){return {workerJobs:this.preloadClient?.completed??0,fallbackJobs:this.preloadClient?.fallbacks??0};}
  private preparation(){return this.preloadClient??(this.preloadClient=new FxPreloadClient());}
  /** Start CPU work while the rest of the game's loading is still in progress. */
  startPreload(){if(!this.studio&&!this.catalogJob){this.catalogJob=this.preparation().catalog();void this.catalogJob.catch(()=>{});}}
  preloadHitEffects(config:FxHitEffectConfig){
    if(!config.shapes.length||this.hitShapes===config.shapes||this.hitJob?.config.shapes===config.shapes)return;
    const promise=this.preparation().hitAtlas(config.shapes,config.bakeSize??DEFAULT_BAKE_SIZE);this.hitJob={config,promise};void promise.catch(()=>{});
  }
  /** Wait for the worker, then prepare only the real game's GPU resources. */
  async finishPreload(deferred=false):Promise<boolean>{
    this.startPreload();const epoch=this.preloadEpoch;
    const catalog=this.catalogJob,hit=this.hitJob;
    const [studioData,hitData]=await Promise.all([catalog,hit?.promise??null]);
    if(epoch!==this.preloadEpoch)return false;
    if(studioData&&!this.studio)this.preparedStudio=studioData;
    this.catalogJob=null;
    if(hit&&hitData&&this.hitJob===hit){this.configureHitEffects(hit.config,hitData);this.hitJob=null;}
    return deferred?this.prewarmDeferred():this.prewarm();
  }
  private async prewarmDeferred():Promise<boolean>{
    const pass=this.getWarmPass();if(!pass||!this.warmDirty)return this.warmed;
    const studio=this.ensureStudio();if(!studio.idle)return false;
    const epoch=this.preloadEpoch;
    try{
      for(const _ of studio.prewarmSteps(pass)){await new Promise<void>(r=>setTimeout(r,16));if(epoch!==this.preloadEpoch)return false;}
      this.prewarmTrail(pass);await new Promise<void>(r=>setTimeout(r,16));if(epoch!==this.preloadEpoch)return false;
      this.ensurePickupGlow().prewarm(pass);this.hitEffects?.prewarm(pass);this.warmed=true;this.warmDirty=false;return true;
    }catch(err){console.warn('[fx] deferred GPU prewarm failed',err);return false;}
  }
  get frameCost(){return this.lastFrame?{...this.lastFrame.used}:null;}
  registerWorldPresentation(update:(dt:number,camera:THREE.Camera,frame:FxFrame)=>void,warm?:(pass:FxWarmupPass)=>void){
    this.worldPresentation.add(update);if(warm)this.preparePresentation(warm);return ()=>this.worldPresentation.delete(update);
  }
  private getWarmPass(){
    return this.renderer&&this.scene?(this.warmPass??(this.warmPass=new FxWarmupPass(this.renderer,this.scene))):null;
  }
  /** World-presentation registration automatically prepares actual GPU resources. */
  preparePresentation(warm:(pass:FxWarmupPass)=>void){
    const pass=this.getWarmPass();if(!pass)return;
    try{warm(pass);}catch(err){console.warn('[fx] presentation prewarm failed',err);}
  }
  /** Loading-boundary entry: enumerate the installed package and registered
   * channels. Repeated calls are idempotent; publication invalidates the plan. */
  prewarm():boolean{
    const pass=this.getWarmPass();if(!pass||!this.warmDirty)return this.warmed;
    const studio=this.ensureStudio();if(!studio.idle)return false;
    try{
      studio.prewarm(pass);
      this.prewarmTrail(pass);
      this.ensurePickupGlow().prewarm(pass);
      this.hitEffects?.prewarm(pass);
      this.warmed=true;this.warmDirty=false;return true;
    }catch(err){console.warn('[fx] prewarm failed',err);return false;}
  }
  private readonly studioCloud?: ()=>StudioCloudFrame;
  private readonly studioViewportHeight?: ()=>number;
  private readonly renderer?: THREE.WebGLRenderer;
  /** 击中特效（形状预置后才有；三个子弹池共用同一份 shapes → 只建一次） */
  private hitEffects: HitEffectChannel | null = null;
  private hitShapes: HitEffectShapeExport[] | null = null;
  private readonly moonChannels: MoonChannel[] = [];

  constructor(opts: FxRuntimeOptions = {}) {
    this.scene = opts.scene ?? null;
    this.studioCloud=opts.studioCloud;
    this.studioViewportHeight=opts.studioViewportHeight;
    this.renderer=opts.renderer;
  }

  /** Independent scene pools borrowing the exact installed editor definitions and cloud source. */
  forkScene(scene:THREE.Scene,renderer:THREE.WebGLRenderer):FxRuntime{
    const fx=new FxRuntime({scene,renderer,studioCloud:this.studioCloud,studioViewportHeight:()=>renderer.domElement.height});
    fx.preparedStudio=this.ensureStudio().definitionSnapshot;
    return fx;
  }

  /** 光束：返回的句柄可每帧刷新端点（目标移动） */
  spawn(spec: FxBeamSpec): FxBeamHandle;
  /** 击中特效：句柄实现 EntityEffect 契约（update/render/dispose），dispose = 归还池 */
  spawn(spec: FxHitSpec): FxHitHandle;
  spawn(spec: FxStudioSpec): FxStudioHandle;
  /** 生成一次效果实例；返回句柄只用于撤销该实例 */
  spawn(spec: FxSpawnSpec): FxHandle;
  spawn(spec: FxSpawnSpec): FxHandle | FxBeamHandle | FxHitHandle | FxStudioHandle {
    switch (spec.kind) {
      case 'studio': return this.ensureStudio().spawn(spec);
      case 'explosion': return this.ensureStudio().spawnExplosion(spec);
      case 'pickupGlow': {
        const channel = this.ensurePickupGlow();
        const id = channel.spawn(spec);
        return {
          kind: 'pickupGlow',
          dispose: () => channel.kill(id),
        };
      }
      case 'beam': return this.ensureStudio().spawnBeam(spec);
      case 'hit': {
        if (!this.hitEffects) {
          throw new Error('[fx] 未配置击中特效形状（先调 configureHitEffects）');
        }
        return this.hitEffects.spawn(spec.x, spec.y, spec.z, spec.worldSize);
      }
      default: {
        // 穷尽检查：将来加 kind 忘了处理，这里会编译报错
        const unhandled: never = spec;
        throw new Error(`[fx] 未实现的特效种类: ${String(unhandled)}`);
      }
    }
  }

  private ensureTrail(){
    if(!this.scene)throw new Error('[fx] smoke trail requires scene');
    const studio=this.ensureStudio();
    return this.trail??(this.trail=new StudioSmokeTrail(this.scene,this.studioCloud,()=>studio.smokeLook));
  }
  private prewarmTrail(pass:FxWarmupPass){
    if(this.trailWarmed)return;
    const trail=this.ensureTrail();
    const detach=trail.register(()=>[{isActive:true,position:{x:0,y:0,z:0},velocity:{x:6,y:0,z:0}}]);
    try{trail.update(.1,new FxFrame(pass.camera,64),true);pass.draw([trail.mesh]);this.trailWarmed=true;}
    finally{detach();trail.clear();}
  }
  registerSmokeTrail(sources:()=>Iterable<TrailVisualSource>){
    const trail=this.ensureTrail();
    if(!this.trailWarmed)this.preparePresentation(pass=>this.prewarmTrail(pass));
    return trail.register(sources);
  }
  get studioGroups(){return this.ensureStudio().groups;}
  installStudioPackage(pack:unknown){this.ensureStudio().install(pack);this.warmDirty=true;if(this.warmed)this.prewarm();}
  installStudioZip(bytes:ArrayBuffer|Uint8Array){this.ensureStudio().installZip(bytes);this.warmDirty=true;if(this.warmed)this.prewarm();}

  /**
   * 预置击中特效的形状定义（幂等：同一个 shapes 数组引用只建一次通道）。
   * ★ 三个子弹池传的是同一份 `hitEffectAsset.hitEffects` ⇒ 全项目只会有一个击中特效池。
   */
  configureHitEffects(config: FxHitEffectConfig,prepared?:PreparedHitAtlas): void {
    // ★ 空形状 = 什么都不做（**不要**清掉已有池）：`?? []` 每次都是新数组引用，
    //   若在这里记引用/重建，会让"资产某个时刻为空"把已建好的池拆掉。
    if (config.shapes.length === 0) return;
    if (this.hitEffects && this.hitShapes === config.shapes) return;
    this.hitEffects?.dispose();
    this.hitEffects = null;
    this.hitShapes = config.shapes;
    if (!this.scene) throw new Error('[fx] 未注入 scene，无法创建击中特效');
    this.hitEffects = new HitEffectChannel(this.scene, config.shapes, {bakeSize:config.bakeSize,prepared,prepareAtlas:this.preloadClient?(shapes,size)=>this.preparation().hitAtlas(shapes,size):undefined,uploadAtlas:texture=>this.renderer?.initTexture(texture)});
    this.preparePresentation(pass=>this.hitEffects?.prewarm(pass));
  }

  /** 击中特效是否已就绪（未配置形状时为 false） */
  get hasHitEffects(): boolean {
    return this.hitEffects !== null;
  }

  /** 换日：请求重烘焙一组新随机变体（在实例全部空闲时执行，不会打断正在播的） */
  requestHitEffectRebake(): void {
    this.hitEffects?.requestRebake();
  }

  /** 接入月亮视图（单例）；返回供 SkyDome 采样的 MoonView */
  attachMoon(source: MoonSource, backend: MoonRenderBackend): MoonView {
    const channel = new MoonChannel(source, backend);
    this.moonChannels.push(channel);
    return channel;
  }

  /**
   * 每帧推进瞬时效果。
   * @param camera billboard/视向计算用（beam 需要；其他通道忽略）
   * ★ 月亮由 SkyDome 的渲染节拍单独驱动，避免双推进。
   */
  update(dt:number,camera?:THREE.Camera,view?:Visibility|null,emitTrails=true):void {
    if(!Number.isFinite(dt)||dt<0)return;
    const frame=new FxFrame(camera,this.studioViewportHeight?.()??720,view);
    this.lastFrame=frame;
    this.hitEffects?.update(dt,camera,frame);
    const ancillary=()=>{
      if(camera)for(const update of this.worldPresentation)update(dt,camera,frame);
      this.pickupGlow?.update(dt,camera,frame);
    };
    if(this.studio)this.studio.update(dt,camera,frame,ancillary);
    else ancillary();
    this.trail?.update(dt,frame,emitTrails);
  }

  /** 按效果清场（模式退出等）；不影响其他效果与运行时本身 */
  resetTransient():void {
    this.pickupGlow?.clear();this.hitEffects?.clear();
    this.studio?.clear();this.trail?.clear();this.lastFrame=null;
    if(this.warmed&&this.warmDirty)this.prewarm();
  }
  reset(kind: FxEffectKind): void {
    switch (kind) {
      case 'studio': this.studio?.clearGroups();this.trail?.clear(); return;
      case 'moon':
        return; // 月亮视图归 SkyDome 持有，不在此清场
      case 'explosion':
        this.studio?.clearExplosions();
        return;
      case 'pickupGlow':
        this.pickupGlow?.clear();
        return;
      case 'beam':
        this.studio?.clearBeams();
        return;
      case 'hit':
        this.hitEffects?.clear();
        return;
      default: {
        const unhandled: never = kind;
        void unhandled;
        return;
      }
    }
  }

  dispose(): void {
    this.preloadEpoch++;this.preloadClient?.dispose();this.preloadClient=null;this.catalogJob=null;this.hitJob=null;this.preparedStudio=undefined;this.trailWarmed=false;
    this.pickupGlow?.dispose();
    this.pickupGlow = null;
    this.studio?.dispose();this.studio=null;
    this.trail?.dispose();this.trail=null;
    this.worldPresentation.clear();this.lastFrame=null;this.warmPass?.dispose();this.warmPass=null;this.warmed=false;this.warmDirty=true;
    this.hitEffects?.dispose();
    this.hitEffects = null;
    this.hitShapes = null;
    for (const m of this.moonChannels) m.dispose();
    this.moonChannels.length = 0;
  }

  private ensurePickupGlow(): PickupGlowChannel {
    if (!this.pickupGlow) {
      if (!this.scene) throw new Error('[fx] 未注入 scene，无法创建拾取粒子');
      this.pickupGlow = new PickupGlowChannel(this.scene);
    }
    return this.pickupGlow;
  }

  private ensureStudio(): StudioChannel {
    if(!this.scene)throw new Error('[fx] studio requires scene');
    return this.studio??(this.studio=new StudioChannel(this.scene,this.studioCloud,this.studioViewportHeight,this.renderer,this.preparedStudio));
  }

}
