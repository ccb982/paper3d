// ============================================================
// ItemIconRegistry —— 物品图标服务（物品 ID → 可视图标纹理）
// ============================================================
// 职责：根据 itemId 返回 THREE.Texture（优先从 ftx 加载，无则
// 用 SolidBulletAsset 生成色块兜底）。
// 与 ItemManager 配合，是配置层 → 表现层的桥梁。
// ============================================================

import { ItemManager } from '../../systems/inventory/ItemManager';
import { SLAB_ICON_URL } from '../../config/coverGeometry';
import {clipFtxIcon,RABBIT_HEAD_ASSET,RABBIT_HEAD_REGION,RABBIT_MASK_ID} from '../render/FtxRegion';
import { loadSixBrotherIcons, compositeFrameToCanvas } from './BasicMaterialsIcons';
import { loadGatherIcons } from './GatherIcons';
import { getDroneIconAnimator, DroneIconAnimator } from './DroneIcon';
import { getFluidIconAnimator } from './FluidIconAnimator';
import { getDynamicIconAnimator } from './DynamicIconAnimator';
import { loadFtxCached } from '../fx/AssetCache';
import { FtxAsset } from '../../vendor/player/FtxAsset';
import type { Asset } from '../../vendor/player';

/** ★ 运行时注册的资产图标源（itemId → scene.zip/FTX 资产；取指定帧合成静态图标）。
 *  如「祖宗」：唯一图标出口 = 这里注册，背包/加工台/友军列表自动共享。 */
const assetIconSources = new Map<string, Asset | FtxAsset>();

/** ★ 注册资产图标源（boot 加载完素材后调用；重复注册覆盖） */
export function registerAssetIconSource(itemId: string, asset: Asset | FtxAsset): void {
  assetIconSources.set(itemId, asset);
}

/** ★ 动态离屏图标源（itemId → 素材 + 帧号）：统一走 DynamicIconAnimator
 *  （VAT 区域实体 + 流体 + 循环播放）；如常规子弹图标。 */
const dynamicIconSources = new Map<string, { asset: Asset | FtxAsset; frameIndex: number }>();

/** ★ 注册动态离屏图标（boot 后调用；多帧素材自动按帧渲染） */
export function registerDynamicIcon(itemId: string, asset: Asset | FtxAsset, frameIndex = 0): void {
  dynamicIconSources.set(itemId, { asset, frameIndex });
}



/** ★ 直绘 FTX 图标源（itemId → .ftx3 URL；解包后第 0 帧合成，ID→画布失效则回退色块）
 *
 *  ★★ 2026-09-16 重要：这是遗物图标的**实际唯一真源**（relics.ts 里的 `texture`
 *     字段没有任何消费者）。**新增遗物必须在这里补一条**，否则图标空白。
 *
 *  ★ 曾试图改成 `import { RELIC_ITEM_CONFIG } from '../../config/relics'` 自动派生
 *    → **当场把全部遗物图标干成空白**：relics.ts 是 `import type` 才看起来"零依赖"，
 *    但打包后 ItemIconRegistry 会被拖进 core 层初始化链，运行时报错/环。
 *    **结论：这里保持显式声明，不要自动派生。** */
// Ordinary static image icons are not FTX animation assets. Keep the URL explicit
// here (the registry must not import the relic configuration at runtime).
const STATIC_IMAGE_ICON_SOURCES: Record<string, string> = {
  ama10_hair: '/ui/ama10_hair.svg',
};

const staticImageCanvases = new Map<string, { canvas: HTMLCanvasElement; ready: Promise<HTMLCanvasElement> }>();

function getStaticImageIcon(itemId: string): { canvas: HTMLCanvasElement; ready: Promise<HTMLCanvasElement> } | undefined {
  const url = STATIC_IMAGE_ICON_SOURCES[itemId];
  if (!url) return undefined;
  const existing = staticImageCanvases.get(url);
  if (existing) return existing;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ready = new Promise<HTMLCanvasElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(canvas);
    };
    image.onerror = () => {
      staticImageCanvases.delete(url);
      reject(new Error('Static icon failed: ' + url));
    };
    image.src = url;
  });
  // Synchronous getIcon callers retain the same canvas; the async load fills it.
  // An isolated image error should not cause an unhandled rejection.
  void ready.catch(() => {});
  const entry = { canvas, ready };
  staticImageCanvases.set(url, entry);
  return entry;
}
const FTX_ICON_SOURCES: Record<string, string> = {
  floor_slab: SLAB_ICON_URL,
  [RABBIT_MASK_ID]:RABBIT_HEAD_ASSET,
  potato: '/fx/土豆.ftx3.gz',
  monster_cat: '/fx/魔爪小猫.ftx3.gz',
  ifrit_residual_flame: '/fx/小火龙的残焰.ftx3.gz',
  shu_jie_xx: '/fx/黍姐的XX.ftx3.gz',
  yuandeng: '/fx/圆凳.ftx3.gz',
  // ★ 消耗品（2026-09-15）：古米的蜂蜜糖 / 霜星的辣味糖，各自的 FTX 纹理直绘
  gummy_honey_candy: '/fx/古米的蜂蜜糖.ftx3.gz',
  frostnova_spicy_candy: '/fx/霜星的辣味糖.ftx3.gz',
  // 遗物（抽卡/遗物查看与背包同一条"服务 + 播放"管线的回退）：
  black_crown: '/fx/魔王的黑冠.ftx3.gz',
  school_team_badge: '/characters/protagonist/鹰叫王子.ftx3.gz',
  godfather_card: '/characters/protagonist/教父.ftx3.gz',
  theresa_blessing: '/characters/protagonist/寒哥.ftx3.gz',
  gravel_love: '/fx/砾小姐的爱.ftx3.gz',
  zuzong_launcher: '/fx/祖宗发射器.ftx3.gz',
  kaltsit_coat: '/fx/衣服.ftx3.gz',
  morton: '/fx/莫尔顿.ftx3.gz',
  // ★ 喜羊羊（2026-09-16）：闪灵的遗物
  xiyangyang: '/fx/喜羊羊.ftx3.gz',
  // ★ 死仇时代的恨意（2026-09-19）：不许笑的脸（复用访客立绘资产）
  grudge_hatred: '/characters/protagonist/不许笑.ftx3.gz',
  // ★ 掩体弹药（子弹列表图标）：同样用不许笑的脸
  cover: '/characters/protagonist/不许笑.ftx3.gz',
  // ★ 土木老姐弹药（子弹列表图标）：土木老姐的脸（资产在 public/fx/）
  tumu_laojie: '/fx/土木老姐.ftx3.gz',
  // ★ 炮台道具（2026-12-14）：同一资产两帧 —— 帧 0 = 洗衣机 / 帧 1 = 吹风机，
  //   具体取哪一帧见 FTX_ICON_DEFAULT_FRAME
  hair_dryer: '/fx/洗衣机+吹风机.ftx3.gz',
  washing_machine: '/fx/洗衣机+吹风机.ftx3.gz',
};

/** ★ 多帧 FTX 包中「该道具固定取哪一帧」（缺省 0）。
 *  例：洗衣机+吹风机 一个包两帧，静态图标必须各取各的帧，否则吹风机图标会显示成洗衣机。 */
const FTX_ICON_DEFAULT_FRAME: Record<string, number> = {
  hair_dryer: 1,
};

/** ★ 直绘 FTX 图标资产（itemId → FtxAsset）：**全模块共享，只解包一次**。
 *  范式与「六区兄弟 / 采集物」一致（模块级共享 Promise）。
 *  ItemIconRegistry 会被反复 new（WorldMode / BaseMode / AmmoPanel / AllyHud /
 *  WorldUIManager / InventoryGridRenderer），以前每个实例都在构造函数里
 *  解包这 18 份 FTX，是 JS 堆的主要来源之一。 */
let sharedFtxIconsPromise: Promise<Map<string, FtxAsset>> | null = null;

function loadSharedFtxIcons(): Promise<Map<string, FtxAsset>> {
  if (sharedFtxIconsPromise) return sharedFtxIconsPromise;
  const entries = Object.entries(FTX_ICON_SOURCES);
  sharedFtxIconsPromise = Promise.all(
    entries.map(async (entry): Promise<[string, FtxAsset] | null> => {
      const [id, url] = entry;
      try {
        // ★ 同一 URL（如「不许笑」同时给 grudge_hatred / cover 两个 key）共享一次解包
        return [id, await loadFtxCached(url)];
      } catch (err) {
        console.warn(`[ItemIconRegistry] ${id} FTX 图标载入失败，回退色块:`, err);
        return null;
      }
    }),
  ).then((list) => {
    const map = new Map<string, FtxAsset>();
    for (const e of list) if (e) map.set(e[0], e[1]);
    return map;
  });
  // 失败后允许下次重试
  sharedFtxIconsPromise.catch(() => { sharedFtxIconsPromise = null; });
  return sharedFtxIconsPromise;
}

function itemFtxIcon(itemId:string,asset:FtxAsset,frame:number):HTMLCanvasElement {
  const c=compositeFrameToCanvas(asset,frame);
  return itemId===RABBIT_MASK_ID?clipFtxIcon(c,RABBIT_HEAD_REGION):c;
}

/** Non-inventory display customers may bake a real static icon without fallback,
 *  using the same canonical source table and shared decoded FTX asset. */
export async function loadStaticFtxIconCanvas(itemId: string, frameIndex = 0): Promise<HTMLCanvasElement | null> {
  const url = FTX_ICON_SOURCES[itemId];
  if (!url) return null;
  return itemFtxIcon(itemId,await loadFtxCached(url),FTX_ICON_DEFAULT_FRAME[itemId]??frameIndex);
}

/** Canonical static icon canvas for callers that need decoded pixels, including SVG. */
export async function loadStaticItemIconCanvas(itemId: string, frameIndex = 0): Promise<HTMLCanvasElement | null> {
  const staticImage = getStaticImageIcon(itemId);
  return staticImage ? staticImage.ready : loadStaticFtxIconCanvas(itemId, frameIndex);
}

export class ItemIconRegistry {
  /** ★ 探针（__iconDbg）：图标动画器的烘焙次数/耗时/活跃画布（用户定 2026-09-30） */
  static iconDbg(): { fluid: unknown; dynamic: unknown } {
    return { fluid: getFluidIconAnimator().perf, dynamic: getDynamicIconAnimator().perf };
  }

  private cache = new Map<string, HTMLCanvasElement>();
  private sixBrothers: Map<string, HTMLCanvasElement> | null = null;
  /** ★ 采集物图标（道具图标.ftx3.gz：草药/花/木/浆果） */
  private gatherIcons: Map<string, HTMLCanvasElement> | null = null;
  /** 无人机动态图标动画器（播放器路径：离屏 VAT 渲染） */
  private droneAnimator: DroneIconAnimator | null = null;
  /** ★ 直绘 FTX 图标源（解包完的 FtxAsset；getIcon 按需取帧渲染）
   *  ★ 指向**模块级共享 Map**（只读，不要在此增删） */
  private ftxAssets: Map<string, FtxAsset> = new Map<string, FtxAsset>();
  /** (id:frame) → 渲染画布缓存 */
  private ftxFrameCache = new Map<string, HTMLCanvasElement>();
  /** ★ FTX 素材未加载完成时创建的占位 img（加载完成后自动替换 src，避免"开面板早=永远色块"） */
  private pendingFtxImgs = new Map<string, { img: HTMLImageElement; frameIndex: number }[]>();

  /** 进入基地后立即打开科技树时，材料图标也可能还在异步解包。 */
  private refreshPending(loaded: ReadonlyMap<string, unknown>): void {
    for (const id of loaded.keys()) {
      this.cache.delete(id);
      for (const p of this.pendingFtxImgs.get(id) ?? []) {
        try { p.img.src = this.getIcon(id, p.frameIndex).toDataURL(); } catch { /* 保持占位 */ }
      }
      this.pendingFtxImgs.delete(id);
    }
  }

  constructor(private itemManager: ItemManager) {
    // ★ 2026-11-14 进场黑屏优化（用户定调：先出主角，其余资源随后异步）：
    //   六区兄弟 / 采集物 / FTX 直绘图标三者都是「FTX 解码 + 逐像素合成 + toDataURL」，
    //   原先在构造时立即发起 → 微任务抢在首帧渲染前占主线程（CDP profile 合计 ~27%）。
    //   统一推迟 400ms：首帧先出地形与主角，图标先显示色块兜底、加载完自动升级。
    setTimeout(() => {
      loadSixBrotherIcons()
        .then((map) => { this.sixBrothers = map; this.refreshPending(map); })
        .catch((err) => console.warn('[ItemIconRegistry] 六区兄弟图标载入失败，回退色块:', err));
      loadGatherIcons()
        .then((map) => { this.gatherIcons = map; this.refreshPending(map); })
        .catch((err) => console.warn('[ItemIconRegistry] 采集物图标载入失败，回退色块:', err));
      // ★ 18 份直绘 FTX 图标：模块级共享解包（多实例复用同一批 FtxAsset）
      loadSharedFtxIcons()
        .then((map) => {
          this.ftxAssets = map;
          this.refreshPending(map);
        })
        .catch((err) => console.warn('[ItemIconRegistry] FTX 图标载入失败，回退色块:', err));
    }, 400);
  }

  /** 获取物品图标画布（六区兄弟来自 FTX 纹理，其余为色块兜底）。frameIndex 用于多帧纹理（如砾小姐的爱按拥有数换帧）。 */
  getIcon(itemId: string, frameIndex = 0): HTMLCanvasElement {
    const staticImage = getStaticImageIcon(itemId);
    if (staticImage) return staticImage.canvas;
    if (itemId === 'kaltsit_drone') {
      // ★ 动态图标：播放器路径驱动翅膀抖动；每次调用注册独立画布
      this.droneAnimator ??= getDroneIconAnimator();
      return this.droneAnimator.register(this.itemManager);
    }
    // ★ 运行时注册的资产图标（如祖宗 scene.zip）：取帧合成静态配色图
    const assetIcon = assetIconSources.get(itemId);
    if (assetIcon) {
      const akey = itemId + ':' + frameIndex;
      let canvas = this.ftxFrameCache.get(akey);
      if (!canvas) {
        try {
          canvas = compositeFrameToCanvas(assetIcon as unknown as FtxAsset, frameIndex);
          this.ftxFrameCache.set(akey, canvas);
        } catch (e) {
          console.warn(`[ItemIconRegistry] ${itemId} 资产图标合成失败，回退色块:`, e);
          canvas = this.makeFallbackCanvas(itemId);
        }
      }
      return canvas;
    }
    if (this.sixBrothers?.has(itemId)) return this.sixBrothers.get(itemId)!;
    if (this.gatherIcons?.has(itemId)) return this.gatherIcons.get(itemId)!;
    // ★ 直绘 FTX 图标（尚未载入完成 → 走色块兜底，载入后即真实纹理）
    const asset = this.ftxAssets.get(itemId);
    if (asset) {
      // ★ 多帧包按道具固定帧取（洗衣机/吹风机共用一个包）
      const fi = FTX_ICON_DEFAULT_FRAME[itemId] ?? frameIndex;
      const key = itemId + ':' + fi;
      let canvas = this.ftxFrameCache.get(key);
      if (!canvas) {
        try {
          canvas = itemFtxIcon(itemId,asset,fi);
          this.ftxFrameCache.set(key, canvas);
        } catch (e) {
          console.warn(`[ItemIconRegistry] ${itemId} 帧 ${fi} 渲染失败，回退色块:`, e);
          canvas = this.makeFallbackCanvas(itemId);
        }
      }
      return canvas;
    }
    if (this.cache.has(itemId)) return this.cache.get(itemId)!;
    const canvas = this.makeFallbackCanvas(itemId);
    this.cache.set(itemId, canvas);
    return canvas;
  }

  /** ★ 统一图标出口：返回可直接挂载的独立显示元素（背包/加工台同一条绘制路径）。
   *  静态（六兄弟/色块兜底）→ 独立 <img>(dataURL)，与背包一致；
   *  动态（无人机）→ 活动画布（register 每次建新画布，翅膀动画播放）。 */
  createIconElement(itemId: string, frameIndex = 0): HTMLCanvasElement | HTMLImageElement {
    const imageUrl = STATIC_IMAGE_ICON_SOURCES[itemId];
    if (imageUrl) {
      const image = document.createElement('img');
      image.src = imageUrl;
      image.style.objectFit = 'contain';
      // Warm the shared canvas path for other widgets without delaying this img.
      getStaticImageIcon(itemId);
      return image;
    }
    if (itemId === 'kaltsit_drone') return this.getIcon(itemId, frameIndex);
    // ★ 资产流体图标（如祖宗）：活体画布直接返回（保持流体求解动画）
    const assetSrc = assetIconSources.get(itemId);
    if (assetSrc) {
      const live = getFluidIconAnimator().register(assetSrc, frameIndex);
      if (live) return live;
    }
    // ★ 动态离屏图标（如常规子弹）：VAT + 流体通用生产线（循环播放）
    const dyn = dynamicIconSources.get(itemId);
    if (dyn) {
      const live = getDynamicIconAnimator().register(dyn.asset, dyn.frameIndex);
      if (live) return live;
    }
    // ★ FTX 图标素材未加载完成：先给色块占位，加载完成后自动替换 src
    const waitingForMaterial = (!this.sixBrothers || !this.gatherIcons) && this.itemManager.getArchetype(itemId)?.type === 'material'
      && !this.sixBrothers?.has(itemId) && !this.gatherIcons?.has(itemId);
    if (waitingForMaterial || (FTX_ICON_SOURCES[itemId] && !this.ftxAssets.has(itemId))) {
      const img = document.createElement('img');
      img.src = this.makeFallbackCanvas(itemId).toDataURL();
      img.style.objectFit = 'contain';
      let list = this.pendingFtxImgs.get(itemId);
      if (!list) { list = []; this.pendingFtxImgs.set(itemId, list); }
      list.push({ img, frameIndex });
      return img;
    }
    const src = this.getIcon(itemId, frameIndex);
    const img = document.createElement('img');
    img.src = src.toDataURL();
    img.style.objectFit = 'contain';
    return img;
  }

  /** 色块兜底图标（装弹器/药水等无专用纹理物品） */
  private makeFallbackCanvas(itemId: string): HTMLCanvasElement {
    const arch = this.itemManager.getArchetype(itemId);
    const color = arch?.color || { h: 0.55, s: 0.8, l: 0.6 };
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    const fill = `hsl(${color.h * 360}, ${color.s * 100}%, ${color.l * 100}%)`;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 64, 64);
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(32, 32, 27, 0, Math.PI * 2);
    ctx.stroke();
    return canvas;
  }
}
