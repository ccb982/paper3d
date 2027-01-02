// ============================================================
// RenderManager —— 实时渲染管理器（每帧渲染域的唯一协调者）
// ============================================================
// ⚠️ 与"地图预渲染"严格分离（两个域互不知晓）：
//   - MapBaker / ChunkAppearance = 离线烘焙域：chunk 创建/重建时一次性
//     Canvas 逐像素烘焙外观，产物是静态纹理
//   - RenderManager              = 实时渲染域：每帧推进的动态全局状态
//     （昼夜时间 / 光照装备）+ 对实体渲染的查询服务
//
// 职责：
//   - 持有昼夜时间（SunCycle）与全局光照装备（GameLights），统一协调
//   - WorldMode：enter 时 resetDay() → update 推进时间 → render 前 follow 锚定
//   - 实体（EntityBase.syncShadow）：querySun() 查询太阳状态做影子仿射投影
//     （实体不直接依赖 SunCycle/GameLights——只认 RenderManager）
// ============================================================

import { simNow } from '../SimClock';
import * as THREE from 'three';
import { SunCycle, type SunSample, type MoonSample, type SkyGradient } from './SunCycle';
import { gameLights, LIGHT_TUNING } from './GameLights';
import { SkyDome } from './SkyDome';
import { ImpactHaze } from './ImpactHaze';
import {withPoisonAtmosphere} from './PoisonAtmosphere';
import { CloudSolver } from './CloudSolver';
import { setCloudNoiseSource,getCloudNoiseFrame,syncCloudMaterialUniforms } from '../fx/cloudNoise';
import { updateTerrainLighting, updateWallMaterialsLighting as updateWallLighting } from '../map/TerrainMaterial';
import { sharedWaterMaterial } from '../map/WaterMaterial';
import { WaterDepthCompositor } from './WaterDepthCompositor';
import { updateApronLighting } from '../map/decor/PlatformApron';
import {updatePlantReliefLight} from './PlantRelief';

import { FxRuntime } from '../../fx';
import type { MoonRenderBackend, MoonSource, MoonView } from '../../fx';
import { MOON_PROBE, moonProbe, probeMoonAttach } from '../debug/RuntimeProbe';

/** 调参统一入口（透传 GameLights.LIGHT_TUNING；曝光/太阳距离等都在这） */
export { LIGHT_TUNING };

// ============================================================
// ★ 飞机云层（2026-11-28）：世界空间多层水平云层（机身上下穿飞）
//   YS   = 各层世界高度（从低到高，层间隔 60m：三层明显分离的云海）
//   TILE = 云图在世界中的边长（米；镜像平铺重复周期 = 2×TILE）
//   尾流：仅在机身贴近任一层（min|dy| ≤ BAND）时注入云流体速度（只改速度、不改颜色）
// ============================================================
const CLOUD_DECK_YS = [95, 155, 215];
const CLOUD_DECK_TILE = 1400;
const CLOUD_DECK_WAKE_BAND = 26;
const CLOUD_DECK_WAKE_K = 8;
const CLOUD_DECK_WAKE_R = 0.06;

class RenderManager {
  private sunCycle = new SunCycle();
  private skyDome = new SkyDome();
  private readonly haze = new ImpactHaze();

  setImpactHaze(strength=0,seconds=0):void {
    this.haze.strength=THREE.MathUtils.clamp(strength,0,1);
    this.skyDome.setImpactHaze(this.haze.strength,seconds);
  }
  /** ★ renderer 引用（离屏细节法线图每帧渲染用） */
  private renderer: THREE.WebGLRenderer | null = null;
  private waterDepth: WaterDepthCompositor | null = null;
  /** ★ 三层独立云海（2026-11-28 用户定）：每层一份独立流体场与纹理，互不共用 */
  private cloudSolvers: CloudSolver[] = [];
  /** Outdoor scene composition is centralized; offscreen and interior passes are untouched. */
  renderWorld(scene:THREE.Scene,camera:THREE.Camera):void {
    withPoisonAtmosphere(scene,()=>{
      if(this.waterDepth)this.waterDepth.render(scene,camera);
      else this.renderer?.render(scene,camera);
    });
  }

  /** ★ 游戏内唯一特效播放器（src/fx）：爆炸/月亮统一从这里调度 */
  private fx: FxRuntime | null = null;

  // ---- 全局时间缩放（hitstop 顿帧的基础设施；时间归渲染管理器管） ----
  private _rawDt = 0;
  private _timeScale = 1;
  private _tsTimer = 0;
  private _tsScale = 1;
  private _lastCost = 0;
  /** ★ 昼夜时钟冻结（2026-09-18）：舰内等"世界已停"的室内场景用。
   *  只停太阳/昼夜，不动 scaledDt —— 房间行走、UI 动画照常用真实 dt。
   *  接线方负责成对开合（WorldMode：进舱 true / 出舱 + 每次 enter 复位 false）。 */
  private phasePaused = false;
  private clockHolds = 0;
  private get clockPaused(): boolean { return this.phasePaused || this.clockHolds > 0; }

  /** 独立事件可锁住太阳，释放时不改变室内、结算等场景原有的暂停状态。 */
  holdClock(): () => void {
    this.clockHolds++;
    let held = true;
    return () => {
      if (held) this.clockHolds--;
      held = false;
    };
  }

  /** boot 装配光照（main.ts 调一次；幂等）
   *  renderer 用于构造 GPU 云朵求解器；scene 挂天空穹顶
   */
  setup(scene: THREE.Scene, renderer: THREE.WebGLRenderer): void {
    if(this.renderer!==renderer){this.waterDepth?.dispose();this.waterDepth=new WaterDepthCompositor(renderer);}
    this.renderer = renderer;
    gameLights.setup(scene);
    this.skyDome.attach(scene);
    this.skyDome.setMoonEffectRenderer(renderer);
    setCloudNoiseSource(()=>{const cloud=this.cloudSolvers[0];return {current:cloud?.getCurrentTexture()??null,previous:cloud?.getPrevTexture()??null,blend:cloud?.getBlend()??1};});
    if (!this.fx) this.fx = new FxRuntime({scene,renderer,studioViewportHeight:()=>renderer.domElement.height,studioCloud:getCloudNoiseFrame});
    if (this.cloudSolvers.length === 0) {
      // ★ 地面只建最低层；航行（setCloudFlight(true)）才懒创建另外两层，
      //   落地后释放 → 地面战斗少占 ~17MB 显存。
      this.cloudSolvers.push(new CloudSolver(renderer));
      // Lowest layer is the single source, not a new texture.
    }
  }

  /** ★ 游戏内唯一特效播放器（世界/月亮共用；setup 后可用） */
  get fxRuntime(): FxRuntime | null {
    return this.fx;
  }

  /**
   * 每帧推进（★ main.ts 主循环调用，替代此前 WorldMode 内调用——
   * 全局唯一的时间入口）。产出 scaledDt 供模式层驱动世界。
   */
  /** ★ 室内低耗渲染模式（2026-11-28 调整）：仅舰内为 true —— 天空穹顶隐藏，
   *  云流体不再推进（省 GPU）。★ 航行期恢复云推进：用户要求飞行时能看到云，
   *  并由机身速度搅动云层（见 setCloudWind）。水面仍由 ChunkManager 隐藏。 */
  private interiorLowCost = false;
  setInteriorLowCost(v: boolean): void {
    this.interiorLowCost = v;
  }

  /** ★ 云层风场（2026-11-28）：把舰船**世界水平速度**注入云流体（m/s 进，px/s 出）。
   *  云图不随世界坐标平移，这里用速度脉冲近似"飞机掠过云层把云拖走"的观感；
   *  WorldMode 航行帧每帧喂，停靠/进舰清零。 */
  setCloudWind(vx: number, vz: number): void {
    const K = 3.2; // m/s → 云图 px/s
    for (const s of this.cloudSolvers) s.setWind(-vx * K, -vz * K);
  }

  /** ★ 飞行云层开关（2026-11-28）：sail → 显示世界云层 + 三层各自高精度（8 次/秒）；
   *  探索/舰内关闭（落地后只推进最低层、维持原求解速度）。 */
  private cloudFlight = false;
  setCloudFlight(on: boolean): void {
    this.cloudFlight = on;
    // ★ 航行才需要 3 层：起飞懒创建上层，落地释放（地面只占 1 套 RT）
    if (on) this.ensureCloudDecks(CLOUD_DECK_YS.length);
    else this.releaseUpperCloudDecks();
    for (const s of this.cloudSolvers) {
      s.setFlightBoost(on);
      if (!on) s.clearWake();
    }
    this.skyDome.setCloudDeck(on, CLOUD_DECK_YS, CLOUD_DECK_TILE);
    this.skyDome.setDomeCloud(!on);   // 飞行：不画穹顶"天花板云"；落地/探索：恢复
  }

  /** ★ 懒创建上层云海（航行期才需要 3 层；地面不占这 2 套 RT） */
  private ensureCloudDecks(count: number): void {
    if (!this.renderer) return;
    while (this.cloudSolvers.length < count) {
      this.cloudSolvers.push(new CloudSolver(this.renderer));
    }
  }

  /** ★ 落地释放上层云海：只留最低层（穹顶云），显存回到 1 层 */
  private releaseUpperCloudDecks(): void {
    while (this.cloudSolvers.length > 1) {
      this.cloudSolvers.pop()?.dispose();
    }
    // 解除穹顶对已释放纹理的引用，避免采样已销毁的 RT
    for (let i = 1; i < CLOUD_DECK_YS.length; i++) {
      this.skyDome.setDeckCloudTextures(i, null, null, 0);
    }
  }

  /** ★ 机身尾流（2026-11-28）：只在"机身贴近的那一层"注入云图对应位置的速度，
   *  其余层关闭尾流 —— 各层独立计算，穿哪层搅哪层。离所有层都远则全关。 */
  setCloudWake(x: number, y: number, z: number, vx: number, vz: number): void {
    if (this.cloudSolvers.length === 0) return;
    // 与 SkyDome 云层完全相同的镜像平铺映射（t → uv，并带镜像段方向翻转）
    const wrap = (t: number): { uv: number; sign: number } => {
      const m = ((t % 2) + 2) % 2;
      return { uv: 1 - Math.abs(1 - m), sign: m <= 1 ? 1 : -1 };
    };
    const u = wrap(x / CLOUD_DECK_TILE);
    const v = wrap(z / CLOUD_DECK_TILE);
    const pxPerM = 512 / CLOUD_DECK_TILE;
    for (let i = 0; i < this.cloudSolvers.length; i++) {
      const solver = this.cloudSolvers[i];
      const ly = CLOUD_DECK_YS[i] ?? 0;
      if (Math.abs(y - ly) > CLOUD_DECK_WAKE_BAND) {
        solver.clearWake();
        continue;
      }
      solver.setWake(
        u.uv, v.uv,
        vx * u.sign * CLOUD_DECK_WAKE_K * pxPerM,
        vz * v.sign * CLOUD_DECK_WAKE_K * pxPerM,
        CLOUD_DECK_WAKE_R,
      );
    }
  }

  /** ★ 昼夜时钟冻结开关（室内场景：世界逻辑已停，太阳也不该偷偷走） */
  setClockPaused(v: boolean): void {
    this.phasePaused = v;
  }

  update(dt: number): void {
    this._rawDt = dt;
    let ts = 1;
    if (this._tsTimer > 0) {
      this._tsTimer -= dt; // 恢复计时走真实时间（否则顿帧永远缓不过来）
      ts = this._tsTimer > 0 ? this._tsScale : 1;
    }
    this._timeScale = ts;
    // 顿帧时全世界冻结（含太阳），经典 hitstop；舰内等室内场景 clockPaused 也冻结昼夜
    if (!this.clockPaused) this.sunCycle.update(dt * ts);
    // 云朵求解推进（跟随真实时间，顿帧时也冻结保持一致性）；仅舰内不推进（穹顶隐藏，省 GPU）
    // ★ 落地/探索只推进最低层（穹顶云用）：三层独立计算不增加地面开销；
    //   高空三层只有航行期才全部推进（2026-11-28 用户定）。
    if (!this.interiorLowCost) {
      const hour = this.sunCycle.current.hour;
      const active = this.cloudFlight ? this.cloudSolvers.length : 1;
      for (let i = 0; i < active; i++) {
        const s = this.cloudSolvers[i];
        s.setHour(hour);
        s.update(dt * ts);
      }
    }
    syncCloudMaterialUniforms();
  }

  /** 缩放后的帧时间（模式层用这个驱动一切更新） */
  get scaledDt(): number {
    return this._rawDt * this._timeScale;
  }

  get clock() {
    return { hour: this.sunCycle.current.hour, day: this.sunCycle.dayCount,
      secondsToChange: this.sunCycle.secondsToChange };
  }

  get expeditionProgress(): number { return this.sunCycle.expeditionProgress; }
  get daylightProgress(): number { return this.sunCycle.daylightProgress; }
  get waveIntervalSeconds():number{return this.sunCycle.waveIntervalSeconds;}

  /** ★ 顿帧（CombatDirector 调用）：全局时间缩放到 scale 并自动恢复。
   *  并发请求取"损失时间"更大者（连续命中不会叠成幻灯片）。 */
  hitstop(seconds: number, scale = 0.08): void {
    const cost = seconds * (1 - scale);
    if (this._tsTimer <= 0 || cost >= this._lastCost) {
      this._tsTimer = seconds;
      this._tsScale = scale;
      this._lastCost = cost;
    }
  }

  /** 进入战场时设定抽数、日序，单独调时保留两者。 */
  resetDay(hour?: number, totalPulls?: number, day?: number): void {
    if (this.clockHolds === 0) this.sunCycle.reset(hour,totalPulls,day);
  }

  /** 渲染前锚定光照到跟随目标（WorldMode.render 调用；位置已是本帧最终值） */
  follow(target: { x: number; y: number; z: number }): void {
    if (MOON_PROBE) {
      moonProbe.followCalls++;
      // 与下方 updateMoonEffect 的 animate 实参保持一致（月亮 VAT 已定为冻结）
      moonProbe.followAnimate = false;
      moonProbe.hour = this.sunCycle.current.hour;
      const el = this.renderer?.domElement;
      if (el) {
        moonProbe.winW = el.width;
        moonProbe.winH = el.height;
      }
    }
    const light=this.querySun();
    gameLights.follow(target, light, this.sunCycle.moon);
    // ★ 月亮：几何帧冻结（animate=false），但**每帧仍要驱动重绘**：
    //   1) 通道要至少产出一次 RT 内容，否则 RT 是 WebGL 全 0 → 月亮本体透明不可见；
    //   2) 实测（?fxProbe=1 夜间 RT 采样）VAT 时间推进时某些相位会画不出几何
    //      → 几何帧锁定在 vat≈0（实测 alpha 满，不出现周期性清空窗口）；
    //   3) ★ 时间驱动的呼吸 UV 扭曲由通道内部独立推进（与几何帧解耦），
    //      因此这里不能跳过驱动，否则扭曲会被一起冻住（用户已确认该症状）。
    this.skyDome.updateMoonEffect(this.scaledDt, false);
    // ★ 天空穹顶 + 太阳/月亮圆盘：锚定跟随点，按 SunCycle 刷新颜色与位置
    // ★ Gerstner 几何波集推进（GPU Gems：随机参数 + 随时间淡出/淡入 ⇒ 永不重复）
    sharedWaterMaterial.updateGerstner(this.scaledDt);
    // ★ 离屏细节法线图（GPU Gems：render target；主 pass 只采样一次）
    if (this.renderer) sharedWaterMaterial.renderDetailRT(this.renderer, simNow());
    // ★ 天空穹顶 + 太阳/月亮圆盘：锚定跟随点，按 SunCycle 刷新颜色和位置
    this.skyDome.update(target, this.sunCycle.current, this.sunCycle.moon, this.querySky());
    // ★ 云朵双缓冲纹理（每层独立流体场各喂各的；穹顶"天花板云"用最低层）
    for (let i = 0; i < this.cloudSolvers.length; i++) {
      const s = this.cloudSolvers[i];
      this.skyDome.setDeckCloudTextures(i, s.getPrevTexture(), s.getCurrentTexture(), s.getBlend());
    }
    const s0 = this.cloudSolvers[0];
    if (s0) this.skyDome.setCloudTextures(s0.getPrevTexture(), s0.getCurrentTexture(), s0.getBlend());
    // ★ 地形烘焙光照的昼夜调制（双纹理方案：地形不吃实时灯，只吃这两个 uniform）
    updateTerrainLighting(light);
    updatePlantReliefLight(light,this.sunCycle.moon);
    // ★ 断崖侧壁同步昼夜色调
    updateWallLighting(light);
    // ★ 墙裙同步昼夜色调（自定义 ShaderMaterial，与地形同源）
    updateApronLighting(light);
  }

  /** ★ 渲染查询接口：太阳状态（方向/色温/白昼因子）——影子投影等消费者用 */
  querySun(): SunSample {
    return this.haze.sun(this.sunCycle.current);
  }

  /** ★ 渲染查询接口：月亮状态（方向/可见度/月相/月光强度） */
  queryMoon(): MoonSample {
    return this.sunCycle.moon;
  }

  /** ★ 渲染查询接口：天空三色渐变 + 雾色（main.ts 刷新背景/雾） */
  querySky(): SkyGradient {
    return this.haze.sky(this.sunCycle.sky,this.sunCycle.current.daylight);
  }

  /** 环境背景开关：world=露天（天空穹顶+太阳/月亮可见）；ship=舰船内部（无天空）
   *  进入 world 时重建云场，ship 时暂停推进（穹顶隐藏即不采样） */
  setEnvironment(kind: 'ship' | 'world'): void {
    gameLights.setOutdoor(kind === 'world');
    this.skyDome.setVisible(kind === 'world');
    if (kind === 'world') for (const s of this.cloudSolvers) s.reset();
  }

  /** ★ 注入月亮贴图（大猫哥月亮素材包解码出的 base/residual 纹理）。
   *  无素材包时传 null 即可回退到程序化月相。 */
  setMoonTexture(
    base: THREE.Texture | null,
    residual: THREE.Texture | null,
  ): void {
    this.skyDome.setMoonTexture(base, residual);
  }

  /** ★ 设置月亮视图（统一运行时产出的 MoonView）。与 setMoonTexture 互斥。 */
  setMoonEffect(effect: MoonView | null): void {
    this.skyDome.setMoonEffect(effect);
  }

  /** ★ 通过统一运行时接入月亮（数据源由 legacy 适配器临时提供） */
  attachMoon(source: MoonSource, backend: MoonRenderBackend): MoonView | null {
    if (!this.fx) {
      probeMoonAttach('no-fx');
      return null;
    }
    const view = this.fx.attachMoon(source, backend);
    this.skyDome.setMoonEffect(view);
    probeMoonAttach(view ? 'view' : 'null');
    return view;
  }
}

/** 全局唯一实例（与 eventBus 同款单例风格） */
export const renderManager = new RenderManager();
