// ============================================================
// CharacterFxManager —— 角色表现特效运行时（角色基类自动管线）
// ============================================================
// 单例：模式层启动时 init(scene, renderer)。角色基类（CharacterBase）
// 自动处理的两类表现特效统一由此运行时提供资源与托管：
//   ① 死亡动画（DeathAnimEffect 实例列表：流体撕碎纹理 → 淡出 → 回收）
//   ② 受击染料（角色基类持有独立流体，创建时从这里取 renderer）
// 角色基类只调用静态方法，不感知管理器细节。
// 与实体完全解耦：实体销毁/掉落/结算不阻塞。

import * as THREE from 'three';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { DeathAnimEffect, type DeathAnimOptions } from './DeathAnimEffect';
import { DeathClipJob, type DeathClip } from './DeathClip';
import type { FrameAssetSource } from './AssetSource';

/**
 * ★ 死亡特效 3 散度档（用户定 2026-09-30）：**每个敌人类型缓存 3 个**（池化复用不重建），
 * 死亡随机播一档——① 小散度快推 / ② 中散度中冲 / ③ 大散度猛冲；速度随机方向、大小可调。
 * 力度比旧默认（strength -30000、impulse 20~40）整体上调，"明显"可见。
 */
/** ★★ 扩散速度倍率（2026-11-14 用户："减慢扩散速度"）。
 *  原来黑雾几百 ms 就冲到纹理边界、被边界/暗角切掉 ⇒ 观感"闪一下没了"。
 *  ★ **只改这一个数就能整体加减速**（改小更慢、改大更快）；
 *    `explodeRadius` / `explodeDuration` 保持原值不动（前者改压力场尺度、后者是包络时长）。 */
const DEATH_SPREAD_SCALE = 0.55;
/** 一次性冲量的倍率（与散度源分开：冲量是"额外一脚"，散度是"主推力"） */
const DEATH_IMPULSE_SCALE = 0.6;

/** ★★ 死亡特效 3 档（**全部是固定值，禁止随机抖动** —— 求解器对 strength/duration 敏感） */
const DEATH_VARIANTS: readonly DeathAnimOptions[] = [
  {
    explodeStrength: -30000 * DEATH_SPREAD_SCALE, explodeRadius: 0.40, explodeDuration: 0.25,
    pushForce: 20, impulseMin: 20 * DEATH_IMPULSE_SCALE, impulseMax: 70 * DEATH_IMPULSE_SCALE,
  },
  {
    explodeStrength: -48000 * DEATH_SPREAD_SCALE, explodeRadius: 0.55, explodeDuration: 0.30,
    pushForce: 35, impulseMin: 60 * DEATH_IMPULSE_SCALE, impulseMax: 150 * DEATH_IMPULSE_SCALE,
  },
  {
    explodeStrength: -65000 * DEATH_SPREAD_SCALE, explodeRadius: 0.70, explodeDuration: 0.35,
    pushForce: 55, impulseMin: 110 * DEATH_IMPULSE_SCALE, impulseMax: 220 * DEATH_IMPULSE_SCALE,
  },
];
/** 每类型池上限（= 3 档 → 每档一个实例常驻复用） */
const DEATH_POOL_SIZE = DEATH_VARIANTS.length;

/** ★★ 全局并发上限（2026-12-07 性能）：最多同时 **6 个**死亡流体在解算。
 *  为什么必须限：每个死亡实例 = 一套独立 FluidEffect（压力投影 + 平流 + LevelSet…），
 *  11 类敌人 × 每类 3 池 = **33 套**同时跑 ⇒ 每帧约 1188 次全屏 pass ⇒ draw call 卡死。
 *  现实峰值只有 3~5 个；6 足够覆盖"眼前这一片"。超出的**静默丢弃**（不排队、不抢占）。
 *  ★ 只限"同时解算"的实例数，**不减少显存**：池仍预建 33 个休眠实例（约 43MB），
 *    休眠不 step ⇒ 每帧 GPU 时间为 0。这条闸门省的是 GPU pass，不是内存。 */
const MAX_DEATH = 6;

/** ★★ 烘焙模式（2026-12-08 起**默认开**；`?bakeDeath=0` 才回退实时流体）。
 *  死亡特效改为**预烘焙图集**播放：基地按天烘、战场没烘完继续烘，运行期零解算。
 *  ★ 烘焙是 GPU 回读；每帧只推进 1~2 帧，几乎无额外开销。 */
const _BAKE_Q = typeof location !== 'undefined' ? location.search : '';
const BAKE_DEATH = !/[?&]bakeDeath=0/.test(_BAKE_Q);
/** 烘焙帧率 / 最多帧数（2.0s，覆盖完整淡出）/ 图集单边上限
 *  ★ 原来 42 帧(1.4s) 太短 ⇒ 雾没散完就断 ⇒ 观感"播放太快"。60 帧对齐寿命。 */
const BAKE_FPS = 30;
const BAKE_FRAMES = 60;
const BAKE_MAX_SIZE = 128;
/** 基地每帧烘几帧（1 帧 ≈ 一次 step + 一次回读 ≈ 0.3~0.5ms） */
const BAKE_FRAMES_PER_TICK = 2;

/** ★ 调试开关：`?fxdbg=1` 时打印每次死亡特效的时间线（排查"播得太快/闪一下"） */
const FX_DEBUG = typeof location !== 'undefined' && /[?&]fxdbg=1/.test(location.search);

export class CharacterFxManager {
  private static instance: CharacterFxManager | null = null;
  private active: DeathAnimEffect[] = [];
  /** ★ 死亡特效池（按敌人资产缓存；用户定 2026-09-30：每类 3 个、随机档、播完休眠复用） */
  private pools = new Map<unknown, DeathAnimEffect[]>();
  /** 不可池化（无流体/无原始帧）时的一次性实例（播完销毁） */
  private transient = new Set<DeathAnimEffect>();
  private scene: THREE.Scene | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  /** ★ 异步预建队列（每项 = 一个待建实例；`prewarmStep` 每帧消费一个）。
   *  烘焙模式下 `clip` 有值 ⇒ 建图集播放实例；否则建实时流体。 */
  private prewarmQueue: { asset: unknown; variant: DeathAnimOptions; clip?: DeathClip | null }[] = [];
  private prewarmFrameIndex = 0;
  private prewarmStats = { created: 0, bytes: 0, rawPx: 0 };
  /** ★ 每日烘焙队列（基地做；每项 = 一份待烘图集） */
  private bakeQueue: { asset: unknown; variantIndex: number; variant: DeathAnimOptions }[] = [];
  private bakeStats = { clips: 0, bytes: 0, frames: 0 };
  /** ★ 正在增量烘焙的任务（跨帧持有）+ 它要写回的 (asset, 档位) */
  private bakeJob: DeathClipJob | null = null;
  private bakeJobMeta: { asset: unknown; variantIndex: number } | null = null;
  /** ★ 已烘好的图集缓存（每资产 3 档；**按天**保留，跨 World 进出复用）
   *  ★ 所有权在这里：实例只引用，不 dispose（见 DeathAnimEffect.dispose）。 */
  private clips = new Map<unknown, (DeathClip | null)[]>();
  private clipsDay = -1;
  // Mobile: one canonical black-smoke atlas for all actor types, kept across days.
  // The map has ONE owning entry; the pool only borrows its textures.
  private sharedSmokeSource: unknown = null;
  /** ★ 累计新建次数（探针：验证"每类 3 个、之后全复用不再新建"） */
  private createdCount = 0;
  /** ★ 累计因全局并发闸门丢弃的死亡请求数（探针：验证 MAX_DEATH 生效） */
  private droppedCount = 0;

  /** 模式层启动时注册（scene + renderer 供受击染料/死亡动画创建网格与流体） */
  static init(scene: THREE.Scene, renderer: THREE.WebGLRenderer): void {
    const inst = CharacterFxManager.instance ?? new CharacterFxManager();
    inst.scene = scene;
    inst.renderer = renderer;
    CharacterFxManager.instance = inst;
  }

  /** ★ 角色死亡入口（CharacterBase.onDeath 自动调用；asset 需支持 createDeathFluidEffect） */
  static spawnDeathAnim(
    asset: FrameAssetSource,
    frameIndex: number,
    x: number,
    y: number,
    z: number,
    options?: DeathAnimOptions,
  ): void {
    const inst = CharacterFxManager.instance;
    if (!inst?.scene || !inst.renderer) return; // 未初始化：静默跳过
    const creator = (asset as unknown as {
      createDeathFluidEffect?: (renderer: THREE.WebGLRenderer, frameIndex: number) => unknown;
    });
    if (!creator.createDeathFluidEffect) return; // 资产不支持：跳过

    // ★ 随机散度档（3 档）+ 选项合并（worldSize 等按调用方优先）
    // ★★ 2026-11-13 用户明确：**力度/持续时间一律不动**（求解器对参数敏感，抖动会不稳）。
    //    变体差异完全由 DEATH_VARIANTS 的 3 档固定参数承担，靠"预建 3 个实例随机用"实现。
    const variant = DEATH_VARIANTS[Math.floor(Math.random() * DEATH_VARIANTS.length)]!;
    const opts: DeathAnimOptions = { ...variant, ...options };
    const poolable = typeof (asset as { getFluidFrame?: unknown }).getFluidFrame === 'function';

    const shared=MOBILE_RUNTIME&&BAKE_DEATH;
    const poolKey=shared?inst.sharedSmokeSource:asset;
    if(shared){
      if(!poolKey){inst.droppedCount++;return;}
      // All actors reuse the single canonical clip and its frame-0 silhouette.
      frameIndex=0;
    }
    let pool = inst.pools.get(poolKey);
    if (poolable && !pool && !shared) { pool = []; inst.pools.set(poolKey, pool); }

    // ★★ 全局并发闸门（2026-12-07）：在播死亡实例已达 MAX_DEATH 时，
    //   **只允许"抢同类已在播实例"**（replay 不增加在播数），新建/唤醒空闲一律拦下。
    //   超出者静默丢弃（不排队、不抢占 —— 与受击染料 MAX_CONCURRENT 同一口径）。
    const atCap = inst.active.length >= MAX_DEATH;

    if (pool) {
      // ① 空闲实例 → 复用重播（会 +1 在播数 ⇒ 受闸门限制）
      if (!atCap) {
        const idle = pool.find((a) => !a.inUse);
        if (idle && idle.replay(frameIndex, x, y, z, opts)) {
          if (!inst.active.includes(idle)) inst.active.push(idle);
          if (FX_DEBUG) {
            console.info(
              `[DeathFx] replay#${pool.indexOf(idle)} frame=${frameIndex}`
              + ` strength=${opts.explodeStrength} 预计 ${idle.plannedLifetime.toFixed(2)}s`
              + `（池 ${pool.length} 个，在用 ${pool.filter((p) => p.inUse).length}）`,
            );
          }
          return;
        }
        // ② 池未满 → 新建常驻（会 +1 在播数 ⇒ 受闸门限制）
        // ★ 烘焙模式不现场建（图集由 prewarmStep 烘好），池没满就等 / 丢
        if (!BAKE_DEATH && pool.length < DEATH_POOL_SIZE) {
          const created = new DeathAnimEffect(inst.scene, asset as never, frameIndex, inst.renderer, opts);
          created.play(x, y, z);
          pool.push(created);
          inst.active.push(created);
          inst.createdCount++;
          return;
        }
      }
      // ③ 抢"同类、已在播"里最接近播完的实例 —— **不增加在播数**，
      //    所以即使 atCap 也允许（这是闸门满时唯一还能出画面的路径）。
      const inUse = pool.filter((a) => a.inUse);
      if (inUse.length > 0) {
        let oldest = inUse[0]!;
        for (const a of inUse) if (a.elapsed > oldest.elapsed) oldest = a;
        if (oldest.replay(frameIndex, x, y, z, opts)) {
          if (!inst.active.includes(oldest)) inst.active.push(oldest);
          return;
        }
      }
    }

    // ④ 闸门满 + 无可抢的同类在播实例 ⇒ 静默丢弃（否则就是第 7 套流体）
    if (atCap) {
      inst.droppedCount++;
      if (FX_DEBUG) {
        console.info(
          `[DeathFx] 丢弃（在播 ${inst.active.length}/${MAX_DEATH}）frame=${frameIndex}`,
        );
      }
      return;
    }

    // ⑤ 不可池化/复用失败：一次性实例（播完销毁）
    // ★ 烘焙模式绝不现场建流体：没烘好就丢弃（等 prewarm 完成）
    if (BAKE_DEATH) {
      inst.droppedCount++;
      if (FX_DEBUG) console.info(`[DeathBake] 丢弃（图集未就绪）frame=${frameIndex}`);
      return;
    }
    const anim = new DeathAnimEffect(inst.scene, asset as never, frameIndex, inst.renderer, opts);
    anim.play(x, y, z);
    inst.transient.add(anim);
    inst.active.push(anim);
    if (FX_DEBUG) {
      console.info(
        `[DeathFx] 新建 transient（池不可复用）frame=${frameIndex}`
        + ` 预计 ${anim.plannedLifetime.toFixed(2)}s`,
      );
    }
  }

  /** ★ 渲染资源：角色表现流体（受击染料等）创建时取渲染器；未初始化返回 null */
  static get renderer(): THREE.WebGLRenderer | null {
    return CharacterFxManager.instance?.renderer ?? null;
  }

  /**
   * ★★ 开始预建（异步模式，2026-11-14）：**只入队，不建实例**。
   *  为什么要异步：单实例构造 = 分配流体场纹理 + 首批 shader 编译，10~20ms；
   *  33 个同步建完 = 300~600ms 卡在进战场那一帧。
   *  调用方在每帧 `prewarmStep()` 建 1 个 ⇒ 均匀摊到 ~33 帧（0.5s）。
   * @returns 待建实例数
   */
  static beginPrewarm(assets: readonly unknown[], frameIndex = 0): number {
    const inst = CharacterFxManager.instance;
    if (!inst?.scene || !inst.renderer) return 0;
    // 同日补注册资产可能发生在已有预热任务期间，不能清掉已排队的实例。
    if (inst.prewarmQueue.length === 0) {
      inst.prewarmFrameIndex = frameIndex;
      inst.prewarmStats = { created: 0, bytes: 0, rawPx: 0 };
    }
    if(MOBILE_RUNTIME&&BAKE_DEATH){
      const source=inst.sharedSmokeSource;
      if(!source)return inst.prewarmQueue.length;
      if(!inst.pools.has(source))inst.pools.set(source,[]);
      const clip=inst.clips.get(source)?.[0];
      if(clip)CharacterFxManager.queueSharedSmokePool(inst,source,clip);
      return inst.prewarmQueue.length;
    }
    for (const asset of assets) {
      const a = asset as {
        createDeathFluidEffect?: unknown;
        getFluidFrame?: unknown;
        getFtxFrame?: (i: number) => { bbox?: { w: number; h: number } } | undefined;
      };
      if (typeof a.createDeathFluidEffect !== 'function') continue;
      if (typeof a.getFluidFrame !== 'function') continue;
      if (inst.pools.has(asset)) continue;
      inst.pools.set(asset, []);
      const bb = a.getFtxFrame?.(frameIndex)?.bbox;
      const px = bb ? bb.w * bb.h : 0;
      // ★ 3 档各 1 个（固定参数，不抖动）：变体差异靠档位，不靠随机
      for (let vi = 0; vi < DEATH_VARIANTS.length; vi++) {
        const v = DEATH_VARIANTS[vi]!;
        if (BAKE_DEATH) {
          // ★ 用基地烘好的图集（缺 = 这次没烘完，该档本次不出死亡特效）
          const clip = inst.clips.get(asset)?.[vi] ?? null;
          if (!clip) continue;
          inst.prewarmQueue.push({ asset, variant: v, clip });
        } else {
          inst.prewarmQueue.push({ asset, variant: v });
          inst.prewarmStats.rawPx += px;
        }
      }
    }
    return inst.prewarmQueue.length;
  }

  private static queueSharedSmokePool(inst:CharacterFxManager,source:unknown,clip:DeathClip):void{
    const pool=inst.pools.get(source);if(!pool)return;
    const queued=inst.prewarmQueue.reduce((n,p)=>n+(p.asset===source?1:0),0);
    for(let i=pool.length+queued;i<MAX_DEATH;i++)inst.prewarmQueue.push({asset:source,variant:DEATH_VARIANTS[1]!,clip});
  }

  /** ★ 建 1 个待建实例（每帧调一次）；返回剩余数量（0 = 建完，已打印统计） */
  static prewarmStep(): number {
    const inst = CharacterFxManager.instance;
    if (!inst?.scene || !inst.renderer) return 0;
    const item = inst.prewarmQueue.shift();
    if (!item) {
      CharacterFxManager.reportPrewarm();
      return 0;
    }
    const pool = inst.pools.get(item.asset);
    if (pool && pool.length < (MOBILE_RUNTIME&&BAKE_DEATH?MAX_DEATH:DEATH_POOL_SIZE)) {
      const d = new DeathAnimEffect(
        inst.scene, item.asset as never, inst.prewarmFrameIndex, inst.renderer, item.variant,
        item.clip ?? undefined,
      );
      d.sleep();
      pool.push(d);
      inst.createdCount++;
      inst.prewarmStats.created++;
      inst.prewarmStats.bytes += item.clip
        ? (MOBILE_RUNTIME&&BAKE_DEATH&&pool.length>1?0:item.clip.width * item.clip.height * item.clip.frameCount)
        : d.fluidBytes;
    }
    if (inst.prewarmQueue.length === 0) CharacterFxManager.reportPrewarm();
    return inst.prewarmQueue.length;
  }

  /**
   * ★★ 基地按天烘焙（用户 2026-12-07）：清旧图集 + 入队（每资产 3 档）。
   *  同一天重复资产去重；Worker 后续加载的新资产仍可追加。`bakeClipStep()` 每帧做 1~2 帧。
   *  ★ BaseMode 调用：进入基地时调本函数，update 里调 `bakeClipStep()`。
   * @returns 待烘图集数
   */
  static bakeClipsForDay(assets: readonly unknown[], day: number): number {
    if (!BAKE_DEATH) return 0;
    const inst = CharacterFxManager.instance;
    if (!inst?.renderer) return 0;
    // 基地先显示、敌军素材后台加载：空名册不可锁定当日烘焙。
    const valid=assets.filter(asset=>{const a=asset as {createDeathFluidEffect?:unknown;getFluidFrame?:unknown}|null;return typeof a?.createDeathFluidEffect==='function'&&typeof a.getFluidFrame==='function';});
    if(!valid.length)return inst.bakeQueue.length+(inst.bakeJob?1:0);
    if(MOBILE_RUNTIME){
      if(inst.sharedSmokeSource)return inst.bakeQueue.length+(inst.bakeJob?1:0);
      // One moderate canonical variant, once per page lifetime; do not rebake at dawn.
      const asset=valid[0]!;
      inst.sharedSmokeSource=asset;inst.clipsDay=day;
      inst.clips.set(asset,[null]);
      inst.bakeQueue.push({asset,variantIndex:0,variant:DEATH_VARIANTS[1]!});
      return 1;
    }
    if(day!==inst.clipsDay){inst.resetClipsOwned();inst.clipsDay=day;}
    for(const asset of valid){
      if(inst.clips.has(asset))continue; // 同一素材同一天仅入队一次
      inst.clips.set(asset,new Array(DEATH_VARIANTS.length).fill(null));
      for(let vi=0;vi<DEATH_VARIANTS.length;vi++)inst.bakeQueue.push({asset,variantIndex:vi,variant:DEATH_VARIANTS[vi]!});
    }
    // 先确保不同兵种各有一份黑烟，再补其它变体，减少过早出击时的空白。
    inst.bakeQueue.sort((a,b)=>a.variantIndex-b.variantIndex);
    return inst.bakeQueue.length+(inst.bakeJob?1:0);
  }

  /** ★★ 基地每帧推进烘焙：只烘 1~2 帧（<1ms），几乎无额外开销。返回剩余份数 */
  static bakeClipStep(): number {
    if (!BAKE_DEATH) return 0;
    const inst = CharacterFxManager.instance;
    if (!inst?.renderer) return 0;

    // 没有进行中的任务 → 取下一份（资产无流体则跳过）
    while (!inst.bakeJob) {
      const item = inst.bakeQueue.shift();
      if (!item) {
        CharacterFxManager.reportBake();
        return 0;
      }
      const job = DeathClipJob.tryCreate(
        inst.renderer, item.asset as never, 0, item.variant,
        { fps: BAKE_FPS, frames: BAKE_FRAMES, maxSize: BAKE_MAX_SIZE },
      );
      if (!job) {
        if(MOBILE_RUNTIME){inst.clips.delete(item.asset);inst.sharedSmokeSource=null;}
        continue;
      }
      inst.bakeJob = job;
      inst.bakeJobMeta = { asset: item.asset, variantIndex: item.variantIndex };
    }

    // Mobile never blocks the main thread waiting for a GPU readback. Desktop
    // retains its established synchronous bake cadence.
    if(MOBILE_RUNTIME)inst.bakeJob.stepDeferred();
    else inst.bakeJob.step(BAKE_FRAMES_PER_TICK);

    if (inst.bakeJob.done) {
      const clip = inst.bakeJob.finish();
      const meta = inst.bakeJobMeta;
      inst.bakeJob = null;
      inst.bakeJobMeta = null;
      if (clip && meta) {
        const arr = inst.clips.get(meta.asset);
        if (arr) arr[meta.variantIndex] = clip;
        inst.bakeStats.clips++;
        inst.bakeStats.frames += clip.frameCount;
        inst.bakeStats.bytes += clip.width * clip.height * clip.frameCount;
        // ★★ 战场上继续烘（基地没烘完就出击）：烘好一份立刻补进池。
        //   基地里 pools 为空（无 World）⇒ 不会在这里建实例。
        const pool = inst.pools.get(meta.asset);
        if(MOBILE_RUNTIME){
          CharacterFxManager.queueSharedSmokePool(inst,meta.asset,clip);
        } else if (pool && pool.length < DEATH_POOL_SIZE && inst.scene) {
          const d = new DeathAnimEffect(
            inst.scene, meta.asset as never, 0, inst.renderer as THREE.WebGLRenderer,
            DEATH_VARIANTS[meta.variantIndex], clip,
          );
          d.sleep();
          pool.push(d);
          inst.createdCount++;
        }
      }
    }

    const remain = inst.bakeQueue.length + (inst.bakeJob ? 1 : 0);
    if (remain === 0) CharacterFxManager.reportBake();
    return remain;
  }

  /** 打印烘焙统计（只打一次） */
  private static reportBake(): void {
    const inst = CharacterFxManager.instance;
    if (!inst) return;
    const s = inst.bakeStats;
    if (s.clips === 0) return;
    const mb = (b: number): string => (b / 1048576).toFixed(1);
    console.info(
      `[DeathBake] 烘焙 ${s.clips} 份图集｜${s.frames} 帧｜灰度 ${mb(s.bytes)} MB`
      + `｜运行期零解算（默认开；?bakeDeath=0 回退实时流体）`,
    );
    inst.bakeStats = { clips: 0, bytes: 0, frames: 0 };
  }

  /** 打印本次预建统计（只打一次） */
  private static reportPrewarm(): void {
    const inst = CharacterFxManager.instance;
    if (!inst) return;
    const s = inst.prewarmStats;
    if (s.created === 0) return;
    const mb = (b: number): string => (b / 1048576).toFixed(1);
    if (BAKE_DEATH) {
      console.info(`[DeathFx] 建 ${s.created} 个图集播放实例｜灰度图集 ${mb(s.bytes)} MB`);
    } else {
      const rawBytes = s.rawPx * 54;
      console.info(
        `[DeathFx] 预建 ${s.created} 个死亡特效池｜流体场 ${mb(s.bytes)} MB`
        + `（未压缩需 ${mb(rawBytes)} MB，压缩 ${(rawBytes / Math.max(1, s.bytes)).toFixed(1)} 倍）`
        + '｜休眠，不参与解算',
      );
    }
    inst.prewarmStats = { created: 0, bytes: 0, rawPx: 0 };
  }

  /** ★ 同步版（探针/测试用）：入队后一次性建完 */
  static prewarmDeathPools(assets: readonly unknown[], frameIndex = 0): number {
    CharacterFxManager.beginPrewarm(assets, frameIndex);
    const inst = CharacterFxManager.instance;
    const total = (BAKE_DEATH ? inst?.bakeQueue.length : inst?.prewarmQueue.length) ?? 0;
    while (CharacterFxManager.prewarmStep() > 0) { /* 建完 */ }
    return total;
  }

  /** ★ 换日：释放所有死亡特效池（连同流体场纹理显存），下一天重新预计算 */
  static resetPools(): void {
    const inst = CharacterFxManager.instance;
    if (!inst) return;
    for (const pool of inst.pools.values()) {
      for (const d of pool) d.dispose();
    }
    inst.pools.clear();
    for (const d of inst.transient) d.dispose();
    inst.transient.clear();
    inst.active.length = 0;
    inst.createdCount = 0;
    inst.droppedCount = 0;
    inst.prewarmQueue.length = 0;
    // ★ 注意：**不动 clips / bakeQueue**（图集按天保留，跨 World 进出复用；
    //   换日由 BaseMode 的 bakeClipsForDay 负责 resetClipsOwned）。
  }

  /** ★ 池是否已就绪（World 退出会 dispose 掉池；同一天二次进战场要据此重铺） */
  static hasPools(): boolean {
    return (CharacterFxManager.instance?.pools.size ?? 0) > 0;
  }

  /** ★ 释放当天图集缓存（换日/销毁时调；实例只引用不拥有，见 DeathAnimEffect.dispose） */
  private resetClipsOwned(): void {
    if (this.bakeJob) {
      this.bakeJob.cancel();
      this.bakeJob = null;
      this.bakeJobMeta = null;
    }
    for (const arr of this.clips.values()) for (const c of arr) c?.dispose();
    this.clips.clear();
    this.bakeQueue.length = 0;
    this.bakeStats = { clips: 0, bytes: 0, frames: 0 };
  }

  /** 每帧推进死亡动画（播完移除；billboard 面相机在 update 内处理） */
  static update(dt: number, camera: THREE.Camera,frame?:import("../../fx/runtime/FxFrame").FxFrame): void {
    const inst = CharacterFxManager.instance;
    if (!inst) return;
    for (let i = inst.active.length - 1; i >= 0; i--) {
      const a = inst.active[i]!;
      if (a.update(dt, camera,frame)) {
        if (FX_DEBUG) {
          console.info(`[DeathFx] 结束 age=${a.age.toFixed(2)}s / 预计 ${a.plannedLifetime.toFixed(2)}s`);
        }
        inst.active.splice(i, 1);
        if (inst.transient.delete(a)) a.dispose();   // 一次性 → 销毁
        else a.sleep();                              // 池化 → 休眠复用（用户定 2026-09-30）
      }
    }
  }

  /** ★ 探针（__wire.fxDbg）：池/新建计数/在播数/丢弃数——验证"每类 3 个、复用不重建、闸门生效" */
  static dbg(): { created: number; transient: number; active: number; dropped: number; pools: { n: number; inUse: number }[] } {
    const inst = CharacterFxManager.instance;
    if (!inst) return { created: 0, transient: 0, active: 0, dropped: 0, pools: [] };
    return {
      created: inst.createdCount,
      transient: inst.transient.size,
      active: inst.active.length,
      dropped: inst.droppedCount,
      pools: [...inst.pools.values()].map((p) => ({ n: p.length, inUse: p.filter((a) => a.inUse).length })),
    };
  }

  /** 全部销毁（模式销毁/场景卸载时调用） */
  static dispose(): void {
    const inst = CharacterFxManager.instance;
    if (!inst) return;
    for (const a of inst.active) a.dispose();
    inst.active.length = 0;
    for (const pool of inst.pools.values()) for (const a of pool) a.dispose();
    inst.pools.clear();
    for (const a of inst.transient) a.dispose();
    inst.transient.clear();
    // ★ 不释放 clips：图集按天缓存，跨 World 进出复用（换日由 BaseMode 重烘）。
    //   页面卸载时随上下文回收，无需手动。
    inst.scene = null;
    inst.renderer = null;
  }
}
