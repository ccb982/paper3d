// ============================================================
// main.ts —— 游戏入口（路由器模式）
// 职责：初始化共享资源 + 响应模式切换事件
// 不做的：物理步进、输入处理、实体管理、资源清理
// ============================================================
// 架构：BOOT → SHIP(日常) → WORLD(战斗) → 返回 SHIP → ...
// 核心原则：main.ts 只做"路由器"，不做"管家"
// 每个 Mode 拥有自己的私有领地，enter/exit 自管理
// ============================================================

import { advanceSimClock } from './services/SimClock';
import * as THREE from 'three';
import { EXPLORE_FOG } from './services/visibility';
import { formatVramLine } from './services/debug/VramHud';
import { GpuFrameTimer } from './services/debug/GpuFrameTimer';
import { walkGeometryBytes, walkGeometryStats, walkTextureStats, type GeoStats, type TexStats } from './services/debug/VramMeter';
// ★ 内存审计（HUD 第三行）：主线程地形基座缓存字节
import { incrementalCacheStats } from './services/map/IncrementalGeometry';
import { workerMemTotals } from './services/map/WorkerMem';
import { memProbes, memCounters, registerMemProbe, registerMemCounter, deepBytes, deepAuditRoots, tallyTypedArrays } from './services/map/MemProbe';
import { WebAdapter } from './platform/WebAdapter';
import { installTouchMode, isTouchDevice } from './platform/input/TouchBinding';
import { installMobileLandscape } from './platform/input/MobileLandscape';
import { configureTerrainMaterialStorage } from './services/map/TerrainMaterial';
import { setPlatformAdapter } from './platform';
import { ensureRapierReady } from './services/physics/PhysicsWorld';
import { FtxAsset } from './vendor/player/FtxAsset';
import { Asset } from './vendor/player';
import { loadAssetCached, loadFtxCached, decodeStats } from './services/fx/AssetCache';
import { createMoonSource } from './fx';
import type { IGameMode } from './core/IGameMode';
import { BaseMode } from './modes/BaseMode';
import { WorldMode, worldPerf } from './modes/WorldMode';
import { entityPerf } from './entity/EntityPerf';
import type { WorldModeEnterContext } from './modes/WorldMode';
import { SaveSystem } from './core/SaveSystem';
import { RasterMap } from './services/map/RasterMap';
import { digPerf, chunkUpPerf } from './services/map/ChunkManager';
import { setTestGroup } from './services/map/TileGroups';
import { setTestPreset } from './services/map/TerrainPresets';
import { showTestGroupPanel } from './services/map/debug/TestGroupPanel';
import { createNewSession, dailySpawnPoint, type GameSession } from './core/Session';
import { MapPrewarm } from './core/MapPrewarm';
import {CharacterFxManager} from './services/fx/CharacterFxManager';
import { clearWorldStates } from './core/WorldStateCache';
import { Minimap } from './services/ui/Minimap';
import { minimapWarmupState } from './services/ui/MinimapWarmup';
import { renderManager, LIGHT_TUNING } from './services/render/RenderManager';
import { setGameRenderer, applyShaderDebug } from './services/render/GameRenderer';
import { getDroneIconAnimator } from './services/item/DroneIcon';
import { ItemIconRegistry, registerAssetIconSource, registerDynamicIcon } from './services/item/ItemIconRegistry';
import { ItemManager } from './systems/inventory/ItemManager';
import { settleShipDay } from './systems/ship/ShipTech';
import { relicGrantsFor, dispatchRelicEvent } from './core/RelicEffects';
import { RELIC_ITEM_CONFIG } from './config/relics';
// ★ 敌军名册（唯一真源）：加载与 mobDefs 派生都从它遍历
import {
  ENEMY_ROSTER, enemyAssetUrl, type EnemyAssetEntry,
} from './config/enemyRoster';
import { createSettingsUI, type SettingsUi } from './ui/components/SettingsPanel';
import {createDeveloperPanel,type DeveloperUi} from './ui/components/DeveloperPanel';
import {developerEnabled,type DeveloperBoss} from './services/debug/DeveloperCommands';
import { playBgm } from './services/audio/Bgm';
import { stopLoopSfx } from './services/audio/Sfx';

/** 剪贴板兜底（非安全上下文/旧浏览器）：textarea 选中 + execCommand */
function fallbackCopy(text: string): void {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch { /* ignore */ }
  document.body.removeChild(ta);
}

// ============================================================
// 全局状态（最小化：只保留 shared 资源和当前模式引用）
// ============================================================

let currentMode: IGameMode | null = null;
let currentSession: GameSession | null = null;

/** 当前模式环境：ship=舰船内部（固定深空背景），world=露天战场（背景随天空变化） */
let currentEnv: 'ship' | 'world' = 'ship';

// 渲染资源（全局持有，供逐帧刷新背景/雾色）
let renderer: THREE.WebGLRenderer;
let scene: THREE.Scene;
let cameraRef: THREE.PerspectiveCamera | null = null;

/** 舰船内部固定背景色（中性深石墨；2026-09-16 极简改版：灰底换成深底，
 *  剖切房间在暗背景上"亮起来"，GTAO/暗角的对比也更干净） */
const SHIP_BG = 0x14171b;

/**
 * ★ 地图预创建层（一局一个实例；随 session 存活）。
 *   地图 = 主种子决定、整局固定 → 预创建在「进游戏」时就启动，不必等出击。
 */
let mapPrewarm: MapPrewarm | null = null;
let worldPreload:Promise<void>|null=null;
let worldReady=false;
let enteringWorld=false;

/**
 * ★ 每帧刷新背景清屏色 + 雾色（按当前模式区分）：
 *   - world：露天战场，背景用天空边界（地平线）色随昼夜渐变，雾色与之同色，
 *            远处地形融进地平线 → 与穹顶底部无缝衔接
 *   - ship：舰船内部，固定灰色背景，不受天空影响
 */
function updateSky(): void {
  if (currentEnv === 'world') {
    // 天空边界 = horizon（穹顶底部就是这个颜色，背景+雾同色保证无缝）
    const horizon = renderManager.querySky().horizon;
    renderer.setClearColor(horizon, 1);
    if (scene.fog && (scene.fog as THREE.Fog).color) {
      (scene.fog as THREE.Fog).color.setHex(horizon);
    }
  } else {
    renderer.setClearColor(SHIP_BG, 1);
    if (scene.fog && (scene.fog as THREE.Fog).color) {
      (scene.fog as THREE.Fog).color.setHex(SHIP_BG);
    }
  }
}

// 资产（全局持有，避免重复加载）
let protagonistAsset: FtxAsset;
let bulletAsset: Asset | FtxAsset;
let enemyAsset: Asset;
/** ★ 敌军素材（纯纹理包；id 对应 config/enemyRoster.ts，地图大量随机生成用） */
let mobAssets: EnemyAssetEntry[] = [];
let hitEffectAsset: Asset | null;
/** ★ 可露希尔的无人机（特效包优先，回退纯纹理包） */
let droneAsset: Asset | FtxAsset | null = null;
/** ★ 祖宗素材（站桩友军；缺失时回退无人机素材占位） */
let sentinelAsset: Asset | FtxAsset | null = null;
/** ★ 炮台素材（洗衣机 + 吹风机；一个包两帧：0 = 洗衣机 / 1 = 吹风机） */
let turretAsset: FtxAsset | null = null;
/** ★ 采集物纹理图集（key → FTX 包，每包 4 帧；'plant' 渲染器消费；缺省 = 不生成） */
const plantAssets: Record<string, FtxAsset> = {};
/** ★ 测试地图开关（boot 从 URL 参数解析；enterWorldMode 消费） */
let testChunk = false;
/** ★ P0 蜂群压测：?enemies=N 开局铺 N 只代理（0 = 关；《敌人管线设计.md》） */
let enemyStress = 0;

// ★ CPU 内存探针：启动期资产（HUD「CPU」行回读成分；2026-12-12）。
//   量的是**本模块长期持有的 Asset / FtxAsset 实例**——
//   这里统一走 services/fx/AssetCache（同一 URL + 同一 baseFormat 全进程只解包一次），
//   实例由缓存表持有，boot 这批是它们的首批使用者。
//   未加载完（undefined）时按 0 计，不会抛。
registerMemProbe('资产', () => deepBytes([
  protagonistAsset, bulletAsset, enemyAsset, mobAssets,
  hitEffectAsset, droneAsset, sentinelAsset, plantAssets,
]));

// ★ CPU 内存探针：**模式根可达总量**（2026-12-12，查"JS 堆 1.6GB 到底可归属多少"）。
//   口径 = 从当前 mode 实例出发深遍历到的字节（场景图/几何体/材质/区块容器/实体表/
//   烘焙缓存……凡是挂在模式对象上的都算）。
//   判据：
//     · 模式根 ≈ usedJSHeapSize  → 内存确实是"活对象"，按成分继续往下拆；
//     · 模式根 ≪ usedJSHeapSize  → 差额是**已经脱离引用但没回收**的孤儿
//       （典型：闭包/事件监听/定时器持有、或 V8 未及时 GC 的临时大数组）。
//   深遍历较重：10s 节流一次，读数在两次之间复用（不进每帧）。
//   ★ 实测（2026-12-12）：单次遍历撞满 1.2M 节点上限且被截断 ⇒ 总量不可信、更不可当
//     上限用。改为**一次遍历按顶层字段归属**（deepAuditRoots）：HUD「计数」行直接显示
//     前 6 大子系统的「字段名 + 节点数 + 字节」——
//     节点数才是找"海量小对象"的钥匙（deepBytes 不计普通对象自身开销）。
interface SubAudit { name: string; bytes: number; nodes: number; }
let subAudits: SubAudit[] = [];
let subAudits2: SubAudit[] = [];
let drill2: SubAudit[] = [];
let drill3: SubAudit[] = [];
/** ★ 实体数组归因（类名.字段 + 字节 × 实例数；见 tallyTypedArrays） */
let entTally: { path: string; bytes: number; count: number }[] = [];
let drill1Top = '';
let drill2Top = '';
let drill3Top = '';
let modeRootAt = 0;
let modeRootBytes = 0;
let modeRootNodes = 0;
let modeRootTrunc = 0;

/**
 * ★★ 深遍历总开关（默认**关**，URL 带 `?mem` 才开）。
 *
 * 为什么默认关（2026-12-12 用户问"探针内存开销大不大"——很大）：
 *   · `deepAuditRoots` 每 10s 建一个 `Set<object>` 装 **80~90 万个对象引用**
 *     （≈20~30MB 临时），且遍历期间**钉住整棵对象图**不让 GC；
 *   · `tallyTypedArrays` 对每个对象 `Object.keys()` 一次 ⇒ 十几 MB 临时垃圾；
 *   · 90 万节点的走查本身是几十毫秒的主线程尖峰。
 *   ⇒ 它既制造"堆锯齿"，又制造"峰值 44ms"，还会把采样到的堆读数一起抬高。
 *
 * 用法：
 *   · 常态跑图 → 不带参数（只剩 资产/地形数据/烘焙缓存 这类算术探针，零开销）；
 *   · 要按成分拆 → `?mem`（模式根 + 计数行 + 实体数组）；
 *   · 还要真实存活 → `?mem&memgc`（配合 Chrome `--js-flags=--expose-gc`）。
 */
const DEEP_AUDIT = new URLSearchParams(location.search).has('mem');

function auditModeRoot(): void {
  if (!currentMode) return;
  const mode = currentMode as unknown as Record<string, unknown>;
  // ★ 桥接对象黑名单：SpawnDeps 全是 getter（`get entities() { return self.entities }`），
  //   不跳过它，遍历会顺着 getter 钻进整个世界，归属全归给排在第一的 spawner 字段。
  const bridges = new Set<object>();
  const sp = (currentMode as unknown as { spawner?: { deps?: object } }).spawner;
  if (sp?.deps && typeof sp.deps === 'object') bridges.add(sp.deps);
  // ★ 小地图稀疏探索位图：几十万个 Map 键，会一个字段吃掉全部节点预算、遮住后面的
  //   十几个子系统（实测 110 万 / 上限 150 万）。已知泄漏（ExploredMask.sparse 只增
  //   不删），单列出来单独修，审计时只算 1 个节点不展开。
  const mm = (mode.worldUIManager as { minimap?: { explored?: { sparse?: object } } } | undefined)?.minimap;
  const sparseBits = mm?.explored?.sparse;
  if (sparseBits && typeof sparseBits === 'object') bridges.add(sparseBits);
  // ★ 顶层子系统根集合：这些对象跨字段被互相引用（WorldUIManager 的构造参数里就有
  //   raster/session/itemManager），不封住就会"谁先走到谁认领"，归属取决于字段顺序。
  const roots = new Set<object>();
  for (const k of Object.keys(mode)) {
    const v = mode[k];
    if (v != null && typeof v === 'object') roots.add(v as object);
  }
  // ★★ 深度 8 → 14（2026-12-12）：实测节点数只有 46~54 万（预算 400 万）却报截断
  //   ⇒ 截断来自 **maxDepth**，不是预算。深链（physics → world → ... 这类
  //   多层包装）走不下去，`模式根` 只是下限，"可达 vs JS 堆"的差额就没意义。
  //   放宽到 14 后，若字节数明显上跳 ⇒ 差额里有一部分其实是**可达但没走完**。
  const a = deepAuditRoots(currentMode as unknown as object, 4000000, 14, bridges, roots);
  // 下钻时把「顶层子系统根」一并当桥接跳过：实体/渲染器里常回指 `_scene`、`em`、`raster`
  //  （等于整个世界），不封住的话曾层永远显示 367MB 的 scene 而不是实体自己的数据。
  const skipAll = new Set<object>([...bridges, ...roots]);
  subAudits = a.items
    .map((it) => ({ name: it.name, bytes: it.bytes, nodes: it.nodes }))
    .sort((x, y) => y.nodes - x.nodes);
  modeRootBytes = a.bytes;
  modeRootNodes = a.nodes;
  modeRootTrunc = a.truncated ? 1 : 0;
  // 第二轮：把「字节最大的字段」往下拆一层，再拆一层（省几轮往返）。
  //   ★ 按**字节**而不是节点选：这一层要找的是几百 MB 的 typed array 归属，
  //     节点多但字节为 0 的（小地图稀疏位图那种）在这一层让位。
  const byBytes = [...subAudits].sort((x, y) => y.bytes - x.bytes);
  const top = byBytes[0];
  subAudits2 = [];
  drill2 = [];
  drill1Top = top?.name ?? '';
  drill2Top = '';
  if (top) {
    const v = mode[top.name];
    if (v != null && typeof v === 'object') {
      const b = deepAuditRoots(v as object, 900000, 12, skipAll, roots);
      subAudits2 = b.items
        .map((it) => ({ name: it.name, bytes: it.bytes, nodes: it.nodes }))
        .sort((x, y) => y.bytes - x.bytes);
      const top2 = subAudits2[0];
      if (top2) {
        const v2 = (v as Record<string, unknown>)[top2.name];
        drill2Top = `${top.name}.${top2.name}`;
        if (v2 != null && typeof v2 === 'object') {
          // 数组（实体列表）按元素下钻：标签带上构造器名，直接看出是谁在吃字节
          // ★ 实体表实际是 Map（bases = Map<number, EntityBase>）→ 必须先摊成对象，
          //   否则 Object.keys(Map) 恒为空、孙层永远读 0。
          let target: object | null = null;
          const nameOf = (x: unknown): string => {
            const c = (x as { constructor?: { name?: string } } | null)?.constructor?.name;
            // ★ 名字 + 子节点数：场景对象几乎都没起名，光看 "Group" 认不出是谁；
            //   带上 name（有的话）和 children.length（如 `Group#2401`）才能定位。
            const nm = (x as { name?: unknown } | null)?.name;
            const kids = (x as { children?: unknown } | null)?.children;
            const tag = typeof nm === 'string' && nm.length > 0 ? `(${nm})` : '';
            const n = Array.isArray(kids) ? `#${kids.length}` : '';
            return `${c ?? '空'}${tag}${n}`;
          };
          if (Array.isArray(v2)) {
            const tmp: Record<string, unknown> = {};
            for (let i = 0; i < v2.length; i++) tmp[`${i}:${nameOf(v2[i])}`] = v2[i];
            target = tmp;
          } else if (v2 instanceof Map) {
            const tmp: Record<string, unknown> = {};
            for (const [k, val] of v2) tmp[`${String(k)}:${nameOf(val)}`] = val;
            target = tmp;
          } else if (v2 instanceof Set) {
            const tmp: Record<string, unknown> = {};
            let i = 0;
            for (const val of v2) tmp[`${i++}:${nameOf(val)}`] = val;
            target = tmp;
          } else {
            target = v2 as object;
          }
          if (target) {
            const c = deepAuditRoots(target, 700000, 12, skipAll, roots);
            drill2 = c.items
              .map((it) => ({ name: it.name, bytes: it.bytes, nodes: it.nodes }))
              .sort((x, y) => y.bytes - x.bytes);
            // 第四层：把字节最大的那个实体/子对象再拆开（看清是哪个字段吃掉的）
            drill3 = [];
            drill3Top = '';
            const t1 = drill2[0];
            if (t1) {
              const el = (target as Record<string, unknown>)[t1.name];
              if (el != null && typeof el === 'object') {
                const cname = (el as { constructor?: { name?: string } }).constructor?.name ?? t1.name;
                drill3Top = cname;
                const d = deepAuditRoots(el as object, 500000, 14, skipAll, roots);
                drill3 = d.items
                  .map((it) => ({ name: it.name, bytes: it.bytes, nodes: it.nodes }))
                  .sort((x, y) => y.bytes - x.bytes);
              }
            }
          }
        }
      }
    }
  }

  // ⑤ 实体数组归因（2026-12-12）：单实例下钻会被**共享资产**污染——
  //    「从这个实体出发可达多少字节」会把同兵种共用的动画帧像素/剪影纹理
  //    在每个实体上各算一遍，于是出现"每个实体 5.7MB"的假读数。
  //    这里改成按**真正持有者**聚合：谁对象上直接挂着 typed array 就记谁，
  //    结果是「类名.字段 字节×实例数」——count>1 且字节大的才是每实例真开销。
  entTally = [];
  const em = mode.entities as unknown as { bases?: Map<number, object> } | undefined;
  if (em?.bases instanceof Map) {
    entTally = tallyTypedArrays(em.bases.values(), skipAll, 5, 600000).slice(0, 4);
  }
}

if (DEEP_AUDIT) registerMemProbe('模式根', () => {
  const now = performance.now();
  if (now - modeRootAt > 10000) {
    modeRootAt = now;
    auditModeRoot();
  }
  return modeRootBytes;
});
// ★ 以下计数探针全部依赖深遍历 ⇒ 只在 `?mem` 下注册。
//   不注册的话 `计数` 整行不会出现（VramHud 见空数组就跳过），常态零开销。
if (DEEP_AUDIT) {
registerMemCounter('根节点', () => modeRootNodes);
registerMemCounter('根截断', () => modeRootTrunc);
// 前 6 大子系统：标签 = 字段名 + 字节；数值 = 节点数（对象个数）
for (let i = 0; i < 6; i++) {
  const slot = i;
  registerMemCounter(
    `根${slot + 1}`,
    () => subAudits[slot]?.nodes ?? 0,
    () => {
      const s = subAudits[slot];
      return s ? `${s.name} ${(s.bytes / 1048576).toFixed(1)}MB` : `根${slot + 1}`;
    },
  );
}
// 字节最大字段的内部拆分（标签 = 字段.子字段 + 字节）
for (let i = 0; i < 4; i++) {
  const slot = i;
  registerMemCounter(
    `子${slot + 1}`,
    () => subAudits2[slot]?.nodes ?? 0,
    () => {
      const s = subAudits2[slot];
      return s ? `${drill1Top}.${s.name} ${(s.bytes / 1048576).toFixed(1)}MB` : `子${slot + 1}`;
    },
  );
}
// 再下一层（标签 = 字段.子字段.孙字段 + 字节）
for (let i = 0; i < 3; i++) {
  const slot = i;
  registerMemCounter(
    `孙${slot + 1}`,
    () => drill2[slot]?.nodes ?? 0,
    () => {
      const s = drill2[slot];
      return s ? `${drill2Top}.${s.name} ${(s.bytes / 1048576).toFixed(1)}MB` : `孙${slot + 1}`;
    },
  );
}
// 第四层：单个实体内部（标签 = 类名.字段 + 字节）
for (let i = 0; i < 4; i++) {
  const slot = i;
  registerMemCounter(
    `曾${slot + 1}`,
    () => drill3[slot]?.nodes ?? 0,
    () => {
      const s = drill3[slot];
      return s ? `${drill3Top}.${s.name} ${(s.bytes / 1048576).toFixed(1)}MB` : `曾${slot + 1}`;
    },
  );
}


// ★ 实体数组归因（`类名.字段 字节×实例数`）：孙/曾两层是"单实例可达"口径，
//   会被共享资产污染；这一行按「谁对象上直接挂着 typed array」聚合 ⇒
//   count>1 且字节大的项才是**每实例真开销**（例如 `SentinelAlly._shdBase 2.1MB×17`）。
registerMemCounter(
  '实体数组',
  () => entTally[0]?.count ?? 0,
  () => {
    if (entTally.length === 0) return '实体数组';
    return entTally
      .map((t) => `${t.path} ${(t.bytes / 1048576).toFixed(1)}MB×${t.count}`)
      .join('  ');
  },
);
}

// ============================================================
// 启动引导
// ============================================================

async function boot() {
  // ---- 1. 平台初始化 ----
  installTouchMode();
  const mobileLandscape = installMobileLandscape(isTouchDevice());
  const adapter = new WebAdapter();
  setPlatformAdapter(adapter); // ★ 供业务层取平台能力（音频/存储）；勿在业务层直接 new Audio
  const canvas = adapter.createCanvas();
  canvas.style.position = 'fixed';
  canvas.style.inset = '0';
  canvas.style.zIndex = '0';
  document.body.appendChild(canvas);

  const rendererLocal = new THREE.WebGLRenderer({ canvas, antialias: true });
  configureTerrainMaterialStorage(rendererLocal.capabilities.maxFragmentUniforms,isTouchDevice());
  // ★ 着色器错误校验默认关闭：three 默认 true 会让每个 program 链接后同步回读
  //   驱动日志（getProgramInfoLog，强制 GPU 同步），实测 CPU 占比 ~66%，
  //   是"进入世界/停靠"长任务主因。排查 GLSL 错误用 ?shadercheck=1。
  applyShaderDebug(rendererLocal);
  renderer = rendererLocal;
  // ★ UI 离屏烘焙（背包/加工台无人机图标）复用主渲染器，与战斗共用纹理绘制路径
  setGameRenderer(rendererLocal);
  rendererLocal.setSize(window.innerWidth, window.innerHeight);
  // ★ 像素比上限：高 DPI 屏（dpr=2）全渲染 = 4 倍像素，是低帧率最大单点开销；
  //   压到 1.25（原 1.5）→ 像素数再降约 30%，画布由 CSS 拉伸，观感几乎无差
  // Near FTX characters need real framebuffer pixels, not only full source textures.
  // Keep one shared depth buffer (water/characters/terrain), limit mobile pixel count independently of material LOD.
  const scenePixelRatio=()=>isTouchDevice()?Math.max(1,Math.min(window.devicePixelRatio||1,2,Math.sqrt(1600000/Math.max(1,window.innerWidth*window.innerHeight)))):Math.min(adapter.info.dpr,1.25);
  rendererLocal.setPixelRatio(scenePixelRatio());
  rendererLocal.setClearColor(0xcccccc, 1);
  // ★ 实时光照包：电影级色调滚降（所有颜色统一进 ACES 管线）
  rendererLocal.toneMapping = THREE.ACESFilmicToneMapping;
  rendererLocal.toneMappingExposure = LIGHT_TUNING.exposure;

  const sceneLocal = new THREE.Scene();
  scene = sceneLocal;
  // ★ 雾：远处融进背景色，遮 chunk 加载边缘 + 大气氛围（舰船内部距离小，不受影响）
  sceneLocal.fog = new THREE.Fog(0xcccccc, EXPLORE_FOG.near, EXPLORE_FOG.far);
  // ★ 光照词汇表：半球光(天/地双色) + 太阳平行光（实体影子走 SilhouetteShadow 解析剪影，不用 shadow map）
  // （实时阴影管线已移除：全项目无 castShadow 者，shadow map 是纯空转开销——2026-08-26 清理）
  renderManager.setup(sceneLocal, rendererLocal);

  const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 500);
  cameraRef = camera;
  window.addEventListener('resize', () => {
    const dpr=scenePixelRatio();if(rendererLocal.getPixelRatio()!==dpr)rendererLocal.setPixelRatio(dpr);
    rendererLocal.setSize(window.innerWidth, window.innerHeight);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  });

  // ---- 2. 物理引擎初始化（一次性；必须在进入战斗前完成，
  //      否则 rapier 的 wasm 绑定未就绪 → rawintegrationparameters_new undefined）----
  await ensureRapierReady();

  // ---- 2.5 测试地图（可选；素材填充调试用）----
  //   URL 参数：?group=crystal        → 单组世界 + 单 chunk 陈列馆 + 地块名标注
  //             ?single=1             → 仅单 chunk 陈列馆（组正常随机）
  //   控制台：  setTestGroup('ashen') / setTestGroup(null) 运行时换组
  //   （运行中换组只影响之后新生成的 chunk；刷新页面完整生效）
  const urlParams = new URLSearchParams(location.search);
  const testGroup = urlParams.get('group');
  if (testGroup) setTestGroup(testGroup); // 未知 key 在 setTestGroup 内抛错（fail-fast）
  // ★ 地形结构预设调试：?preset=maze|plain|lake|plateau|ridges|ruins|pitfield|terraces|corridor
  const testPreset = urlParams.get('preset');
  if (testPreset) setTestPreset(testPreset); // 未知 key 抛错（fail-fast）
  testChunk = testGroup !== null || urlParams.get('single') === '1';
  enemyStress = Math.max(0, Math.min(200, Number(urlParams.get('enemies') ?? 0) || 0));

  // ★ 测试组面板延后到存档就绪（需当天地图种子 = 主种子 × 天数）再显示
  // 控制台换组时联动刷新面板
  (window as unknown as { setTestPreset?: (k: string | null) => void }).setTestPreset = (k) => {
    setTestPreset(k);
    location.reload(); // 结构化地形需重建：直接刷新
  };
  (window as unknown as { setTestGroup: (k: string | null) => void }).setTestGroup = (k) => {
    setTestGroup(k);
    if (testChunk) {
      showTestGroupPanel(
        k ?? undefined,
        currentSession ? currentSession.meta.seed : undefined,
      );
    }
  };
  // ★ ?perf=1 → 暴露性能采样钩子（scripts/perf/* 采集用，默认零足迹）
  //   ★ P1：同时打开 entityPerf 计时采样；性能 HUD 开启时也会打开（见 applyHudVisible）
  const perfHook = urlParams.get('perf') === '1';
  entityPerf.enabled = perfHook;
  if (perfHook) {
    (window as unknown as { __ppMode?: () => unknown }).__ppMode = () => currentMode;
    (window as unknown as { __ppWp?: unknown }).__ppWp = worldPerf;
    (window as unknown as { __ppEp?: unknown }).__ppEp = entityPerf;
    // ★ 打坑链路分项耗时（累计 ms / 计数；脚本按段 reset() 采样）
    (window as unknown as { __ppDig?: unknown }).__ppDig = digPerf;
    // ★ 区块管线每帧分段（chunkUpPerf 是覆写值 → 探针逐帧快照求均值）
    (window as unknown as { __ppCu?: unknown }).__ppCu = chunkUpPerf;
    // ★ 小地图预加载状态（拿它验证"抽卡页预热 → 进世界交接"是否生效）
    (window as unknown as { __mmWarm?: () => unknown }).__mmWarm = () => minimapWarmupState();
    // ★ 图标烘焙探针（缓存/共享是否有效）：paints/paintMs/canvases/groups
    (window as unknown as { __iconDbg?: () => unknown }).__iconDbg = () => ({ drone: getDroneIconAnimator().perf, ...ItemIconRegistry.iconDbg() });
    // ★ 2026-11-14 长任务记录器（真实浏览器取证：按 F 降落卡死几秒）
    //   探针跑的是 headless Chrome，GPU/驱动路径与玩家浏览器不同，测不到 shader
    //   编译冻结。这里在**真实环境**记录 >150ms 的长任务，直接指出卡在哪个函数。
    const longTasks: { at: number; ms: number; name: string; attr: string }[] = [];
    (window as unknown as { __ppLongTasks?: unknown }).__ppLongTasks = longTasks;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.duration < 150) continue;
          const attr = (e as unknown as { attribution?: { containerType?: string; containerName?: string }[] }).attribution;
          const a = attr && attr[0]
            ? `${attr[0].containerType ?? ''}:${attr[0].containerName ?? ''}`
            : e.name;
          longTasks.push({ at: +e.startTime.toFixed(0), ms: +e.duration.toFixed(0), name: e.name, attr: a });
          if (longTasks.length > 200) longTasks.shift();
          console.warn(`[longtask] ${e.duration.toFixed(0)}ms @${e.startTime.toFixed(0)} — ${a}`);
        }
      }).observe({ entryTypes: ['longtask'] });
    } catch { /* 浏览器不支持 longtask 时静默跳过 */ }
    (window as unknown as { __ppEnterWorld?: () => void }).__ppEnterWorld = () => {
      if (!currentSession) return;
      // ★ 探针直进世界等同出击：停掉出生点后台预创建，否则测量混入它的开销
      mapPrewarm?.cancelSpawnJob();
      // ★ 进场耗时打点（2026-11-14 黑屏取证）：区分「模式初始化」与「首帧渲染」
      const t0 = performance.now();
      enterWorldMode(scene, camera, renderer, currentSession.meta.day);
      (window as unknown as { __ppEnterCost?: unknown }).__ppEnterCost = {
        enter: +(performance.now() - t0).toFixed(1),
      };
    };
    // ★ 粗块诊断（2026-11-14）：预创建是否生效 / 正前方覆盖情况
    (window as unknown as { __ppCoarse?: () => unknown }).__ppCoarse = () => {
      const m = currentMode as unknown as { chunks?: { coarseMeshes: Map<number, unknown> } } | null;
      const chunks = m?.chunks;
      const flagged: { key: number; visible: boolean }[] = [];
      for (const c of scene.children) {
        const k = (c.userData as Record<string, unknown>)?.coarseChunk;
        if (typeof k === 'number') flagged.push({ key: k, visible: c.visible });
      }
      const sp = currentSession
        ? dailySpawnPoint(currentSession.meta.seed, currentSession.meta.day)
        : null;
      const pcx = sp ? Math.floor(sp.x / 60) : 0;
      const pcz = sp ? Math.floor(sp.z / 60) : 0;
      // 出生点正前方（按**船头朝向**逐格）——固定 +Z 方向是错的
      const ship = (m as unknown as { ship?: { forward: { x: number; z: number } } } | null)?.ship;
      const fwd = ship?.forward ?? { x: 0, z: 1 };
      const fl = Math.hypot(fwd.x, fwd.z) || 1;
      const fx = fwd.x / fl, fz = fwd.z / fl;
      const forward: boolean[] = [];
      for (let d = 0; d <= 12; d++) {
        const bx = Math.round(pcx + fx * d);
        const bz = Math.round(pcz + fz * d);
        const key = (bx + 4096) * 8192 + (bz + 4096);
        forward.push(chunks?.coarseMeshes.has(key) ?? false);
      }
      // 出生点脚下 ±8 邻域覆盖统计
      let near = 0;
      for (let dz = -8; dz <= 8; dz++) {
        for (let dx = -8; dx <= 8; dx++) {
          const key = (pcx + dx + 4096) * 8192 + (pcz + dz + 4096);
          if (chunks?.coarseMeshes.has(key)) near++;
        }
      }
      return {
        env: currentEnv,
        mode: currentMode?.constructor?.name ?? null,
        rasterCurrent: !!RasterMap.current,
        flaggedCount: flagged.length,
        flaggedVisible: flagged.filter((f) => f.visible).length,
        coarseMeshes: chunks ? chunks.coarseMeshes.size : -1,
        spawn: sp ? [sp.x, sp.z] : null,
        spawnChunk: [pcx, pcz],
        shipFwd: [fx, fz],
        near8: near,
        forward,
      };
    };
    // ★ 自动化取证：直接设昼夜时刻（跳过长模拟；?perf=1 才有，默认零足迹）
    (window as unknown as { __ppSetHour?: (h: number) => void }).__ppSetHour = (h) => {
      renderManager.resetDay(h);
    };
    // ★ 手动推进模拟（绕过 headless 下 rAF 被节流 → 墙秒≈0.1 模拟秒的老问题）：
    //   __ppRun(sec) 以 0.1s 步进直接跑 update（同时推进 renderManager 昼夜钟）。
    //   自动化取证/长模拟专用；正常游玩不要调用。
    (window as unknown as {
      __ppRun?: (sec: number) => number;
      __ppLastError?: () => string | null;
    }).__ppRun = (sec: number): number => {
      let lastError: string | null = null;
      let tm = 0, tu = 0, tf = 0;
      let left = sec;
      while (left > 0) {
        const dt = Math.min(0.1, left);
        let tn = performance.now();
        renderManager.update(dt);
        const gameDt = renderManager.scaledDt;
        if (currentMode) advanceSimClock(gameDt);
        tm += performance.now() - tn;
        if (currentMode) {
          tn = performance.now();
          try { currentMode.update(gameDt); }
          catch (err) {
            lastError = (err as Error)?.message ?? String(err);
          }
          tu += performance.now() - tn;
        }
        left -= dt;
      }
      const per = (sec - left);
      (window as unknown as { __ppLastError?: () => string | null }).__ppLastError = () => lastError;
      (window as unknown as { __ppTime?: () => unknown }).__ppTime = () =>
        ({ rmMs: Math.round(tm), upMs: Math.round(tu), frames: Math.round(per / 0.1),
           rmPerMs: +(tm / (per / 0.1) * 1e3).toFixed(2), upPerMs: +(tu / (per / 0.1) * 1e3).toFixed(2), gcf: tf });
      return per;
    };
  }

  // ---- 3. 加载资产 ----
  protagonistAsset = await loadFtxCached('/characters/protagonist/维维美.ftx3.gz', { baseFormat: 'u8' });

  bulletAsset = await loadAssetCached('/fx/bullets/维什戴尔子弹.scene.zip', { baseFormat: 'u8' });
  // ★ 常规子弹动态图标：统一走 DynamicIconAnimator（VAT + 流体离屏 + 循环）
  registerDynamicIcon('bullet_default', bulletAsset);

  enemyAsset = await loadAssetCached('/characters/enemies/普瑞赛斯.scene.zip', { baseFormat: 'u8' });
  registerDynamicIcon('priestess', enemyAsset); // ★ 6★ 普瑞赛斯图标（卡池/遗物面板）

  // ---- ★ 可露希尔的无人机（正式特效包） ----
  droneAsset = await loadAssetCached('/fx/可露希尔的无人机.scene.zip', { baseFormat: 'u8' });
  // ★ 预热无人机动态图标（主渲染器离屏烘焙；背包/加工台从 this 取动画帧）
  getDroneIconAnimator().warm(droneAsset);

  // ---- ★ 祖宗素材（站桩友军）：正式特效包不可读时仅用已加载素材占位 ----
  try {
    sentinelAsset = await loadAssetCached('/fx/祖宗.scene.zip', { baseFormat: 'u8' });
  } catch {
    console.warn('[boot] 祖宗素材加载失败，暂用无人机素材占位');
    sentinelAsset = droneAsset;
  }
  // ★ 祖宗图标路径：注册资产图标源（背包/加工台/友军列表统一由此合成贴图）
  if (sentinelAsset) registerAssetIconSource('zuzong', sentinelAsset);

  // ---- ★ 炮台素材（洗衣机 + 吹风机）：放置型弹药/炮台实体共用 ----
  try {
    turretAsset = await loadFtxCached('/fx/洗衣机+吹风机.ftx3.gz', { baseFormat: 'u8' });
  } catch {
    console.warn('[boot] 炮台素材缺失：/fx/洗衣机+吹风机.ftx3.gz（吹风机/洗衣机将无法放置）');
    turretAsset = null;
  }

  // ---- ★ 鱼生萌萌香（头部装备）：3 帧动态图标统一走 DynamicIconAnimator 通用线 ----
  try {
    const yushengAsset = await loadFtxCached('/fx/鱼生萌萌香.ftx3.gz', { baseFormat: 'u8' });
    registerDynamicIcon('yusheng_mengmengxiang', yushengAsset);
  } catch {
    console.warn('[boot] 鱼生萌萌香素材缺失，图标回退色块');
  }

  // ---- 3. 读取或创建存档（?wipe=1 → 先删档再开新档） ----
  if (new URLSearchParams(location.search).get('wipe') === '1') {
    try {
      localStorage.removeItem('arknights_rogue_save');
      clearWorldStates();        // ★ 世界状态缓存一并清空（2026-09-19）
      Minimap.clearPersistMask(); // ★ 页内探索缓存（仅删档清）
      console.warn('[boot] 已删档（?wipe=1）：旧存档与世界缓存清除，将创建新档');
    } catch (e) {
      console.error('[boot] 删档失败:', e);
    }
  }
  currentSession = SaveSystem.load();
  if (!currentSession) {
    // ★ 新局种子（2026-09-19）：?seed=123 优先；其次设置面板"新局种子"暂存值；否则随机
    let seedOverride: number | undefined;
    try {
      const urlSeed = new URLSearchParams(location.search).get('seed');
      const pending = localStorage.getItem('arknights_rogue_next_seed');
      localStorage.removeItem('arknights_rogue_next_seed');
      const raw = urlSeed ?? pending;
      if (raw !== null && /^\d+$/.test(raw.trim())) {
        const v = Number(raw.trim());
        if (Number.isFinite(v) && v > 0) seedOverride = v >>> 0;
      }
    } catch { /* 隐私模式等：忽略，走随机 */ }
    currentSession = createNewSession(seedOverride);
    SaveSystem.save(currentSession);
  }
  // ★ 测试组面板（调试）：存档就绪后用当天地图种子（主种子 × 天数）统计实际 chunk
  if (testChunk) {
    showTestGroupPanel(testGroup ?? undefined, currentSession.meta.seed);
  }

  // ★ 调试：?priestess=1 直接获得普瑞赛斯（验证四维空间 Boss 流程用）
  if (new URLSearchParams(location.search).get('priestess') === '1' && currentSession) {
    if (!currentSession.outOfRun) currentSession.outOfRun = { owned: {} };
    if (!currentSession.outOfRun.owned) currentSession.outOfRun.owned = {};
    currentSession.outOfRun.owned.priestess = 1;
    currentSession.meta.bossCleared = false;
    SaveSystem.save(currentSession);
    console.warn('[boot] 调试：已直接获得普瑞赛斯（?priestess=1）');
  }

  // ★★★★★ 修复：如果标志为 true 但游戏刚启动，说明上次出击未正常执行 ★★★★★
  if (currentSession && currentSession.dayProgress.hasDepartedToday) {
    console.warn('[boot] 检测到未完成的出击（hasDepartedToday=true），战斗未正常执行，维持当天存档');
    currentSession.dayProgress.hasDepartedToday = false;
    SaveSystem.save(currentSession);
  }

  // ---- 4. 启动主循环 ----
  const clock = new THREE.Clock();
  const gpuFrameTimer=new GpuFrameTimer(rendererLocal.getContext() as WebGL2RenderingContext);
  let cpuFrameSum=0,cpuFramePeak=0;

  // ★ 调试 HUD（坐标 + 帧率技术统计）：默认隐藏，右上角「性能」按钮开关
  //   （控制台 setHudVisible(true/false)；__PP_HUD=true 可让启动即显示；
  //    __PP_COORD_HUD=false 只关坐标块，__PP_FPS_HUD=false 只关帧率块）
  //   「复制位置」按钮一键复制帧率 + 坐标
  const hudWrap = document.createElement('div');
  hudWrap.id = 'performance-hud';
  // ★ 调试 HUD 可见性：默认隐藏，由右上角「性能」按钮切换（控制台 setHudVisible(true) 亦可）
  //   hidden 时整段统计代码跳过 → 零累加、零 DOM 写入，不存在后台白烧
  let hudVisible = (globalThis as { __PP_HUD?: boolean }).__PP_HUD !== false;   // ★ 默认开启（用户定 2026-09-30；?__PP_HUD=false 可关）
  hudWrap.style.cssText =
    'position:fixed;top:38px;right:8px;z-index:999;display:none;flex-direction:column;gap:4px;align-items:flex-end;pointer-events:none';
  const hudEl: HTMLDivElement = document.createElement('div');
  let hudAcc = 0;
  hudEl.style.cssText =
    'color:#fff;background:rgba(0,0,0,0.55);'
    + 'padding:6px 10px;font:14px Consolas,monospace;white-space:pre;border-radius:6px';
  hudEl.textContent = '...';
  const hudBtn = document.createElement('button');
  hudBtn.textContent = '复制位置';
  hudBtn.style.cssText =
    'pointer-events:auto;color:#fff;background:rgba(20,80,200,0.75);border:none;border-radius:6px;'
    + 'padding:4px 10px;font:13px "Microsoft YaHei",sans-serif;cursor:pointer';
  hudBtn.addEventListener('click', () => {
    // ★ 复制内容含帧率技术统计（FPS/绘制/更新/渲染）+ 坐标，便于定位性能问题
    const txt = `${fpsEl.textContent ?? ''}\n${hudEl.textContent ?? ''}`;
    const done = () => {
      hudBtn.textContent = '已复制 ✓';
      setTimeout(() => { hudBtn.textContent = '复制位置'; }, 1200);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(txt).then(done).catch(() => { fallbackCopy(txt); done(); });
    } else { fallbackCopy(txt); done(); }
  });
  // Panel-owned close button: same visibility gate as Settings (including sampling).
  const hudClose = document.createElement('button');
  hudClose.type = 'button';
  hudClose.textContent = '关闭 ×';
  hudClose.title = '关闭性能面板';
  hudClose.setAttribute('aria-label','关闭性能面板');
  hudClose.style.cssText =
    'pointer-events:auto;color:#fff;background:rgba(26,30,38,.88);border:1px solid rgba(255,255,255,.45);border-radius:4px;'
    + 'padding:5px 12px;font:600 13px "Microsoft YaHei",sans-serif;cursor:pointer';
  hudClose.addEventListener('pointerdown',e=>e.stopPropagation());
  hudClose.addEventListener('mousedown',e=>e.stopPropagation());
  hudClose.addEventListener('click',e=>{
    e.preventDefault();e.stopPropagation();applyHudVisible(false);
  });
  hudWrap.appendChild(hudClose);
  hudWrap.appendChild(hudEl);
  hudWrap.appendChild(hudBtn);
  document.body.appendChild(hudWrap);

  function applyHudVisible(v: boolean): void {
    if(v!==hudVisible)resetFramePerfWindow();
    hudVisible = v;
    gpuFrameTimer.setEnabled(v);
    // ★ P1：HUD 关闭且无 ?perf=1 → entityPerf 计时关采样（热路径零 performance.now）
    entityPerf.enabled = v || perfHook;
    hudWrap.style.display = v ? 'flex' : 'none';
  }
  // ★ 设置面板（左上角白齿轮）：性能面板开关 + 删档
  applyHudVisible(hudVisible);
  developerUi=createDeveloperPanel({
    canOpen:()=>currentMode instanceof BaseMode||currentMode instanceof WorldMode ? currentMode.canOpenDeveloper():false,
    grant:(kind,id,count)=>currentMode instanceof BaseMode||currentMode instanceof WorldMode?currentMode.developerGrant(kind,id,count):{ok:false,message:'游戏尚未就绪'},
    canNpc:()=>currentMode instanceof WorldMode&&currentMode.canDeveloperNpc(),
    spawnNpc:id=>currentMode instanceof WorldMode?currentMode.developerSpawnNpc(id):Promise.resolve({ok:false,message:'请先出击落地或进入舰内'}),
    canDisaster:()=>currentMode instanceof WorldMode&&currentMode.canDeveloperDisaster(),
    disaster:kind=>currentMode instanceof WorldMode?currentMode.developerDisaster(kind):{ok:false,message:'请先出击落地'},
    canBoss:()=>!enteringWorld && !!currentSession && (currentMode instanceof BaseMode ||
      (currentMode instanceof WorldMode && currentMode.canDeveloperBoss())),
    enterBoss:boss=>{
      if(!developerEnabled()||!currentSession||enteringWorld)return {ok:false,message:'暂时无法进入首领战'};
      if(currentMode instanceof WorldMode)return currentMode.developerBoss(boss);
      if(!(currentMode instanceof BaseMode))return {ok:false,message:'请在基地或普通战场中使用'};
      void enterWorldMode(scene,camera,renderer,currentSession.meta.day,boss);
      return {ok:true,message:'正在准备首领战'};
    },
    canSpace:()=>currentMode instanceof WorldMode&&currentMode.canDeveloperSpace(),
    enterSpace:spaceId=>currentMode instanceof WorldMode?currentMode.developerEnterSpace(spaceId):{ok:false,message:'请先进入战场模式'},
  });
  settingsUi = createSettingsUI({
    isHudVisible: () => hudVisible,
    setHudVisible: applyHudVisible,
    getSeed: () => currentSession?.meta.seed ?? null,
    isDeveloperEnabled:developerEnabled,
    setDeveloperEnabled:v=>developerUi?.setEnabled(v),
    openDeveloper:()=>developerUi?.open(),
  });
  // 控制台逃生口：setHudVisible(true/false) / toggleSettings()
  (globalThis as { setHudVisible?: (v: boolean) => void }).setHudVisible = applyHudVisible;
  (globalThis as { toggleSettings?: () => void }).toggleSettings = () => settingsUi?.toggle();
  // ★ 齿轮分两级控制：
  //   settingsAllowed  —— 模式级（只有基地允许出现齿轮）
  //   settingsSuppressed —— 页面级（加工台等全屏页打开时临时压制，避免挡住左上角返回键）
  (globalThis as { setSettingsSuppressed?: (v: boolean) => void }).setSettingsSuppressed = (v: boolean) => {
    settingsSuppressed = v;
    applySettingsVisible();
  };
  applySettingsVisible();

  // ★ 帧率技术统计（FPS / 帧时峰值 / 主渲染器绘制调用与三角数 / 更新与渲染耗时）
  // ★★ 换行（2026-12-12 用户反馈"看不到内存那行了"）：原来是 `white-space:pre`，
  //   而 HUD 是**右对齐**在右上角的 —— 长行（几何拆/纹理拆/计数，带探针标签能有
  //   几百字符）不折行就一路往左伸，超出屏幕的部分直接被裁掉，
  //   于是"整行消失"（内存那行最长，最先没）。
  //   改成 pre-wrap + max-width + overflow-wrap：保留我发的 \n，超宽自动折行。
  const fpsEl = document.createElement('div');
  fpsEl.style.cssText =
    'color:#9fe8ff;background:rgba(0,0,0,0.55);'
    + 'padding:6px 10px;font:13px Consolas,monospace;white-space:pre-wrap;'
    + 'overflow-wrap:anywhere;max-width:calc(100vw - 24px);line-height:1.35;border-radius:6px';
  fpsEl.textContent = '-- FPS';

  /** ★ 地形重建速率（次/秒）跨帧状态（2026-11-15「整个 chunk 都闪」取证）：
   *  挖掘重建只会改坑附近；档位换档会**整块几何全变**。
   *  看这两个速率谁在涨，就能定死闪的是哪一类。 */
  const rebuildRate = { rb: 0, detail: 0, t: performance.now() };
  /** ★★ 增长榜快照（2026-12-12）：用户反馈「GC 后最小值一路 800→900 在爬」⇒
   *  不是"谁最大"，而是"谁在涨"。每 ≥15s 存一版探针读数，下次报正的差额。 */
  let probeSnap = new Map<string, number>();
  let probeSnapAt = 0;
  // The default mobile performance HUD must not become the bottleneck itself.
  // Detailed object-graph memory analysis is explicitly opt-in on mobile.
  const fullMemDiagnostics=!isTouchDevice()||urlParams.get('memdetail')==='1';
  /**
   * ★★ `?memgc` 强制 GC（2026-12-12）：回答"JS 堆 1.5GB 到底是活对象还是垃圾"。
   *   需要 Chrome 带 `--js-flags=--expose-gc` 启动（否则 globalThis.gc 不存在，本开关静默无效）。
   *   开了之后每次读堆前先跑一次完整 GC ⇒ HUD 的 `JS堆` 就是**真正存活**：
   *     · 掉到 ~400MB ⇒ 之前那些是垃圾，不是泄漏，别在 JS 层面继续找；
   *     · 仍停在 1.2GB+ ⇒ 有活引用在，按堆快照继续查。
   *   ★ 2s 节流：完整 GC 是同步的、几十到上百 ms，每次刷新都做会把帧率打坏。
   */
  const wantGc = new URLSearchParams(location.search).has('memgc');
  const gcFn = (globalThis as { gc?: () => void }).gc;
  let lastGcAt = 0;
  hudWrap.insertBefore(fpsEl,hudEl);

  /** 帧率统计窗口（0.25s 聚合一次；_FPS_HUD=false 可隐藏文本） */
  let fpsFrames = 0;
  let fpsAcc = 0;
  let fpsWorstMs = 0;
  let updMsSum = 0;
  let rendMsSum = 0;
  /** ★ 窗口内 update / render 的**单帧峰值**（2026-11-15「按 F 卡死」取证）：
   *  平均值会把偶发卡死帧稀释掉；峰值能直接区分是哪一侧：
   *  · 渲染峰 ≫ 更新峰 ⇒ 着色器同步编译（驱动侧 glLinkProgram/反射查询）
   *  · 更新峰 ≫ 渲染峰 ⇒ CPU 同步重活（地形流式/物理 cooking/AI） */
  let updMaxMs = 0;
  let rendMaxMs = 0;
  let callsSum = 0;
  let trisSum = 0;
  // ★ 世界更新拆项也按同窗口平均（否则与"更新 ms"对不上账：拆项瞬时值看不到装配尖峰）
  let wpChunksSum = 0, wpUiSum = 0, wpCombatSum = 0, wpAiSum = 0;
  let wpEntSum = 0, wpPostSum = 0, wpPhysSum = 0;
  let wpDronesSum = 0, wpEntSubSum = 0, wpWaterSum = 0, wpClampSum = 0;
  let wpSwarmSum = 0, wpEngineSum = 0;
  /** ★ 窗口内 chunk 装配峰值（确认走路卡顿是否来自交付尖峰） */
  let wpAsmMax = 0;
  /** ★ 区块段内的再拆分（窗口累加；chunkUpPerf 是每帧覆写值 ⇒ 这里自己做平均） */
  const cuSum = {
    head: 0, waterTier: 0, waterRebuild: 0, patch: 0, sync: 0, prefetch: 0,
    drain: 0, ground: 0, decor: 0, coarse: 0, lod: 0, sweep: 0, total: 0,
  };
  /** ★ 「区块」段的两段拆分（同样是覆写值）：pre = 输入+视锥；world = UI/NPC/指针锁/舰船 */
  let wpPreSum = 0, wpWorldSum = 0;
  // ★ 实体管线阶段耗时（EntityBase.update 聚合；同窗口平均）
  let epBehSum = 0, epPhysSum = 0, epAnimSum = 0;
  let epRenderSum = 0, epMovedSum = 0, epShadowSum = 0;
  /** ★ 行为细分（移动/角色推挤/静态推挤/染料） */
  let epMoveSum = 0, epSepOtherSum = 0, epSepStaticSum = 0, epDyeSum = 0;
  /** ★ 蜂群分项（P0 度量） */
  let epSwarmSum = 0, epSwarmSepSum = 0, epSwarmRenderSum = 0;
  function resetFramePerfWindow():void {
    fpsFrames = 0;
    cpuFrameSum=cpuFramePeak=0;
    fpsAcc = 0;
    fpsWorstMs = 0;
    updMsSum = 0;
    rendMsSum = 0;
    updMaxMs = 0;
    rendMaxMs = 0;
    callsSum = 0;
    trisSum = 0;
    wpChunksSum = 0; wpUiSum = 0; wpCombatSum = 0; wpAiSum = 0;
    wpEntSum = 0; wpPostSum = 0; wpPhysSum = 0;
    wpDronesSum = 0; wpEntSubSum = 0; wpWaterSum = 0; wpClampSum = 0;
    wpSwarmSum = 0; wpEngineSum = 0;
    wpAsmMax = 0;
    wpPreSum = 0; wpWorldSum = 0;
    cuSum.head = 0; cuSum.waterTier = 0; cuSum.waterRebuild = 0; cuSum.patch = 0;
    cuSum.sync = 0; cuSum.prefetch = 0; cuSum.drain = 0; cuSum.ground = 0;
    cuSum.decor = 0; cuSum.coarse = 0; cuSum.lod = 0; cuSum.sweep = 0; cuSum.total = 0;
    epBehSum = 0; epPhysSum = 0; epAnimSum = 0;
    epRenderSum = 0; epMovedSum = 0; epShadowSum = 0;
    epMoveSum = 0; epSepOtherSum = 0; epSepStaticSum = 0; epDyeSum = 0;
    epSwarmSum = 0; epSwarmSepSum = 0; epSwarmRenderSum = 0;
  }
  const cameraPos = camera.position;

  // ★ 显存扫描（约每秒一次）：几何体 VBO/IBO 只能按对象树现扫
  //  （chunk/水体的几何体创建销毁点太多，逐个记账必漏）；遍历开销不进每帧
  let vramScanAt = 0;
  let vramScanSceneGeo = 0;
  let vramScanWaterGeo = 0;
  /** ★ 场景几何体明细（属性拆分；1Hz 扫描结果，供"几何拆"那行） */
  let vramGeoStats: GeoStats | null = null;
  /** ★ 场景纹理明细（按类型+尺寸分类；1Hz 扫描结果，供"纹理拆"那行） */
  let vramTexStats: TexStats | null = null;

  let lastFrameWall = 0;
  const mobileFrameInterval = isTouchDevice() ? 1000 / 30 : 0;
  let nextMobileFrame = 0;
  function animate() {
    requestAnimationFrame(animate);
    // ★ 长帧自检（用户 2026-12-01：来袭后偶发周期性卡死，仅遇到两次，无法复现）：
    //   相邻两帧的墙钟间隔 > 800ms 就记一条现场（阶段/实体数/代理数/模拟时钟），
    //   存到 window.__ppStutter 并在控制台告警 —— 下次卡住后把这条发出来即可定位。
    const wall = performance.now();
    // Throttle the whole frame. Clock delta on accepted frames preserves wall-time cadence.
    if (mobileFrameInterval) {
      if (wall + 0.6 < nextMobileFrame) return;
      if (!nextMobileFrame || wall - nextMobileFrame >= mobileFrameInterval) nextMobileFrame = wall;
      nextMobileFrame += mobileFrameInterval;
    }
    const gap = lastFrameWall > 0 ? wall - lastFrameWall : 0;
    lastFrameWall = wall;
    if (gap > 800) {
      const m = currentMode as unknown as
        { phase?: string; enemies?: unknown[]; swarm?: { count?: number }; simT?: number } | null;
      // simT=0 是进世界前的加载阻塞（地图生成），不是游戏中卡顿 → 不记
      if ((m?.simT ?? 0) > 1) {
        const rec = {
          gapMs: Math.round(gap),
          phase: m?.phase ?? null,
          enemies: m?.enemies?.length ?? null,
          proxies: m?.swarm?.count ?? null,
          simT: m?.simT ?? null,
          at: Date.now(),
        };
        const w = globalThis as unknown as { __ppStutter?: typeof rec[] };
        (w.__ppStutter ??= []).push(rec);
        if (w.__ppStutter.length > 20) w.__ppStutter.shift();
        console.warn('[长帧]', JSON.stringify(rec));
      }
    }
    const dt = Math.min(clock.getDelta(), 0.1);
    // Do not advance game time or GPU rendering while a mobile device is held vertically.
    if(mobileLandscape.blocked)return;
    gpuFrameTimer.begin();

    // 角色世界坐标 HUD（世界米，与 chunk 原点 0,0 同系）
    if (hudVisible && (globalThis as { __PP_COORD_HUD?: boolean }).__PP_COORD_HUD !== false) {
      hudAcc += dt;
      if (hudAcc > 0.15) {
        hudAcc = 0;
        const p = cameraPos;
        // ★ 种子权威来源 = 存档（主种子 × 天数）；RasterMap.current 极端情况
        //   （HMR/模块换代）可能为空 → 用 dailyMapSeed 回退，保证 HUD 恒有数值
        const dailySeed = RasterMap.current?.worldSeed
          ?? (currentSession ? currentSession.meta.seed : null);
        hudEl.textContent =
          `${currentEnv === 'world' ? '世界' : '基地'}  seed ${dailySeed ?? '?'}\n`
          + `x ${p.x.toFixed(1)}  z ${p.z.toFixed(1)}\n`
          + `chunk (${Math.floor(p.x / 60)},${Math.floor(p.z / 60)})`;
      }
    }

    // ★ 实时渲染域先推进（昼夜时间 + hitstop 时间缩放）→ 世界用缩放时间驱动
    renderManager.update(dt);
    const gameDt = renderManager.scaledDt;
    if (currentMode) advanceSimClock(gameDt);

    // ★ 天空/雾色跟随昼夜（放在 update 之后、render 之前，保证用的是本帧时间）
    updateSky();

    if (currentMode) {
      // ★ 实体阶段计时清零（该帧无实体更新 → 全 0，不显示陈旧值）
      entityPerf.behavior = 0; entityPerf.phys = 0; entityPerf.anim = 0;
      entityPerf.render = 0; entityPerf.moved = 0; entityPerf.shadow = 0;
      entityPerf.move = 0; entityPerf.sepOther = 0; entityPerf.sepStatic = 0; entityPerf.dye = 0;
      entityPerf.count = 0;
      // ★ 蜂群分项同样逐帧清零（此前只读不清 → HUD 显示的是跨帧累计和，越跑越大）
      entityPerf.swarmBrain = 0; entityPerf.swarmMove = 0; entityPerf.swarmSep = 0;
      entityPerf.swarmRender = 0; entityPerf.swarmTier = 0;
      const u0 = performance.now();
      // ★ 帧级异常兜底：update/render 抛错不再中断 rAF 循环（错误上屏，见 showRuntimeError）
      try {
        currentMode.update(gameDt);
        const u1 = performance.now();
        currentMode.render();
        const r1 = performance.now();
        const du = u1 - u0, dr = r1 - u1;
        if(hudVisible){
          updMsSum += du;rendMsSum += dr;
          if (du > updMaxMs) updMaxMs = du;
          if (dr > rendMaxMs) rendMaxMs = dr;
        }
      } catch (err) {
        showRuntimeError('[frame]', err);
      }
    } else {
      const r0 = performance.now();
      renderer.render(scene, camera);
      if(hudVisible)rendMsSum += performance.now() - r0;
    }

    gpuFrameTimer.end();
    // CPU wall time includes command submission and any driver waits; do not call it GPU time.
    if(hudVisible){const cpu=performance.now()-wall;cpuFrameSum+=cpu;cpuFramePeak=Math.max(cpuFramePeak,cpu);}
    // ★ 性能 HUD 关闭时整段跳过：零累加、零 DOM 写入（默认关闭，右上角「性能」按钮开启）
    if (hudVisible) {
      // ★ 帧率技术统计：主渲染器本帧绘制调用 / 三角数（读在 render 紧后，不受离屏烘焙污染）
      const rinfo = rendererLocal.info.render;
      callsSum += rinfo.calls;
      trisSum += rinfo.triangles;
      // ★ 世界拆项只在世界模式累加（舰船模式下 worldPerf 是上一局旧值 → 会误导）
      const inWorldEnv = currentEnv === 'world';
      if (inWorldEnv) {
        wpChunksSum += worldPerf.chunks;
        wpUiSum += worldPerf.ui;
        wpCombatSum += worldPerf.combat;
        wpAiSum += worldPerf.ai;
        wpEntSum += worldPerf.entity;
        wpPostSum += worldPerf.post;
        wpPhysSum += worldPerf.phys;
        wpDronesSum += worldPerf.drones;
        wpEntSubSum += worldPerf.ent;
        wpWaterSum += worldPerf.water;
        wpClampSum += worldPerf.clamp;
        wpSwarmSum += worldPerf.swarmMs;
        wpEngineSum += worldPerf.engineMs;
        if (worldPerf.assembly > wpAsmMax) wpAsmMax = worldPerf.assembly;
        wpPreSum += worldPerf.pre; wpWorldSum += worldPerf.world;
        cuSum.head += chunkUpPerf.head; cuSum.waterTier += chunkUpPerf.waterTier;
        cuSum.waterRebuild += chunkUpPerf.waterRebuild; cuSum.patch += chunkUpPerf.patch;
        cuSum.sync += chunkUpPerf.sync; cuSum.prefetch += chunkUpPerf.prefetch;
        cuSum.drain += chunkUpPerf.drain; cuSum.ground += chunkUpPerf.ground;
        cuSum.decor += chunkUpPerf.decor; cuSum.coarse += chunkUpPerf.coarse;
        cuSum.lod += chunkUpPerf.lod; cuSum.sweep += chunkUpPerf.sweep;
        cuSum.total += chunkUpPerf.total;
        epBehSum += entityPerf.behavior;
        epPhysSum += entityPerf.phys;
        epAnimSum += entityPerf.anim;
        epRenderSum += entityPerf.render;
        epMovedSum += entityPerf.moved;
        epShadowSum += entityPerf.shadow;
        epMoveSum += entityPerf.move;
        epSepOtherSum += entityPerf.sepOther;
        epSepStaticSum += entityPerf.sepStatic;
        epDyeSum += entityPerf.dye;
        epSwarmSum += entityPerf.swarmBrain + entityPerf.swarmMove + entityPerf.swarmTier;
        epSwarmSepSum += entityPerf.swarmSep;
        epSwarmRenderSum += entityPerf.swarmRender;
      }
      fpsFrames++;
      // Actual display cadence is wall time; sim dt is capped at 100ms and hides long stalls.
      const realDt=gap>0?gap/1000:dt;
      fpsAcc += realDt;
      if (realDt > fpsWorstMs) fpsWorstMs = realDt;
      if (fpsAcc >= 0.25) {
        // ★ 重建速率（次/秒）
        const _tR = performance.now();
        const _dtR = Math.max(0.05, (_tR - rebuildRate.t) / 1000);
        const rbRate = (worldPerf.rebuilds - rebuildRate.rb) / _dtR;
        const dtRate = (worldPerf.detailRebuilds - rebuildRate.detail) / _dtR;
        rebuildRate.rb = worldPerf.rebuilds; rebuildRate.detail = worldPerf.detailRebuilds; rebuildRate.t = _tR;
        // ★ 显存：几何体按树现扫（1Hz）；水体单列（水面几何 vs 场景其余几何）
        if (fullMemDiagnostics && _tR - vramScanAt > 900) {
          vramScanAt = _tR;
          const waterRoot = currentMode instanceof WorldMode ? currentMode.waterRoot : null;
          vramScanWaterGeo = walkGeometryBytes(waterRoot);
          vramGeoStats = walkGeometryStats(scene);
          vramScanSceneGeo = vramGeoStats.total;
          vramTexStats = walkTextureStats(scene);
        }
        // ★ ?memgc：读堆之前强制一次完整 GC（2s 节流）⇒ JS堆 = 真正存活
        if (wantGc && gcFn && _tR - lastGcAt > 2000) { lastGcAt = _tR; gcFn(); }
        // ★★ 增长榜：只报**净增**（≥15s 窗口、单项 ≥256KB）。
        //   常驻大项（资产/烘焙缓存）一直就在，涨不涨才是泄漏判据。
        const probesNow = fullMemDiagnostics ? memProbes() : undefined;
        const growth: { name: string; bytes: number }[] = [];
        if (probesNow && probeSnapAt > 0 && _tR - probeSnapAt >= 15000) {
          for (const p of probesNow) {
            const d = p.bytes - (probeSnap.get(p.name) ?? p.bytes);
            if (d > 262144) growth.push({ name: p.name, bytes: d });
          }
          growth.sort((a, b) => b.bytes - a.bytes);
          probeSnap = new Map(probesNow.map((p) => [p.name, p.bytes]));
          probeSnapAt = _tR;
        }
        if ((globalThis as { __PP_FPS_HUD?: boolean }).__PP_FPS_HUD !== false) {
          fpsEl.textContent =
            `${(fpsFrames / fpsAcc).toFixed(1)} FPS   ${((fpsAcc / fpsFrames) * 1000).toFixed(1)} ms (峰值 ${(fpsWorstMs * 1000).toFixed(0)})\n`
            + `CPU 主线程 ${(cpuFrameSum/fpsFrames).toFixed(1)}ms(峰 ${cpuFramePeak.toFixed(0)}) | ${gpuFrameTimer.label()}\n`
            + `绘制 ${Math.round(callsSum / fpsFrames)} 调用   三角 ${Math.round(trisSum / fpsFrames)}\n`
            + formatVramLine(rendererLocal, {
              sceneGeo: fullMemDiagnostics?vramScanSceneGeo:undefined, waterGeo: fullMemDiagnostics?vramScanWaterGeo:undefined, geo: vramGeoStats ?? undefined,
              tex: vramTexStats ?? undefined,
              ...(() => { const s = incrementalCacheStats(); return { geoCacheBytes: s.bytes, geoCacheCount: s.count }; })(),
              workerMem: workerMemTotals(),
              cpuProbes: probesNow,
              cpuGrowth: fullMemDiagnostics?growth:undefined,
              cpuCounters: fullMemDiagnostics?memCounters():undefined,
            }) + '\n'
            + `CPU 更新 ${(updMsSum / fpsFrames).toFixed(2)} ms(峰 ${updMaxMs.toFixed(0)})   渲染提交 ${(rendMsSum / fpsFrames).toFixed(2)} ms(峰 ${rendMaxMs.toFixed(0)})\n`
            + `区块 ${(wpChunksSum / fpsFrames).toFixed(1)}  装配峰 ${wpAsmMax.toFixed(1)}  界面 ${(wpUiSum / fpsFrames).toFixed(1)}  贴片 ${(wpCombatSum / fpsFrames).toFixed(1)}  AI ${(wpAiSum / fpsFrames).toFixed(1)}\n`
            + `实体 ${(wpEntSum / fpsFrames).toFixed(1)}  后段 ${(wpPostSum / fpsFrames).toFixed(1)}  物理 ${(wpPhysSum / fpsFrames).toFixed(1)}\n`
            + `子项 无人机 ${(wpDronesSum / fpsFrames).toFixed(1)}  实体更新 ${(wpEntSubSum / fpsFrames).toFixed(1)}  入水 ${(wpWaterSum / fpsFrames).toFixed(1)}  贴地 ${(wpClampSum / fpsFrames).toFixed(1)}\n`
            + `阶段 行为 ${(epBehSum / fpsFrames).toFixed(1)}  物理 ${(epPhysSum / fpsFrames).toFixed(1)}  动画 ${(epAnimSum / fpsFrames).toFixed(1)}  渲染 ${(epRenderSum / fpsFrames).toFixed(1)}  索引 ${(epMovedSum / fpsFrames).toFixed(1)}  影子 ${(epShadowSum / fpsFrames).toFixed(1)}\n`
            + `行为拆 移动 ${(epMoveSum / fpsFrames).toFixed(1)}  推挤 ${(epSepOtherSum / fpsFrames).toFixed(1)}  静态 ${(epSepStaticSum / fpsFrames).toFixed(1)}  染料 ${(epDyeSum / fpsFrames).toFixed(1)}\n`
            + `蜂群 决策 ${(epSwarmSum / fpsFrames).toFixed(2)}  分离 ${(epSwarmSepSum / fpsFrames).toFixed(2)}  批渲 ${(epSwarmRenderSum / fpsFrames).toFixed(2)}\n`
            + `数据面 ${(wpSwarmSum / fpsFrames).toFixed(2)}  指挥链(引擎+队长核+战术) ${(wpEngineSum / fpsFrames).toFixed(2)}  挖改通知 ${worldPerf.digNoteMs.toFixed(1)}ms 工事重建 ${worldPerf.holeRebuildMs.toFixed(0)}ms\n`
            + `区块拆 前段 ${(wpPreSum / fpsFrames).toFixed(2)} 世界 ${(wpWorldSum / fpsFrames).toFixed(2)} 管线 ${(cuSum.total / fpsFrames).toFixed(2)} 帧首杂 ${(cuSum.head / fpsFrames).toFixed(2)}\n`
            + `管线拆 水巡检 ${(cuSum.waterTier / fpsFrames).toFixed(2)} 水重建 ${(cuSum.waterRebuild / fpsFrames).toFixed(2)} 坑 ${(cuSum.patch / fpsFrames).toFixed(2)} 同步 ${(cuSum.sync / fpsFrames).toFixed(2)} 预烘 ${(cuSum.prefetch / fpsFrames).toFixed(2)} 装配 ${(cuSum.drain / fpsFrames).toFixed(2)} 分区 ${(cuSum.ground / fpsFrames).toFixed(2)} 装饰 ${(cuSum.decor / fpsFrames).toFixed(2)} 粗块 ${(cuSum.coarse / fpsFrames).toFixed(2)} LOD ${(cuSum.lod / fpsFrames).toFixed(2)} 封存 ${(cuSum.sweep / fpsFrames).toFixed(2)}\n`
            + (decodeStats.length > 0
              ? `解码 ${decodeStats.map((s) => `${s.name.replace(/\.(ftx3|scene)\.(gz|zip)$/, '').slice(0, 6)} ${(s.peak / 1048576).toFixed(0)}/${(s.keep / 1048576).toFixed(0)}`).join('  ')}\n`
              : '')
            + (inWorldEnv
              ? `实体数 ${worldPerf.nBases} (敌 ${worldPerf.nEnemies} 代理 ${worldPerf.nAgents} 掩体 ${worldPerf.nCovers} 机 ${worldPerf.nDrones})  重建 ${rbRate.toFixed(1)}/s 换档 ${dtRate.toFixed(1)}/s  收尾 ${worldPerf.dockMs.toFixed(0)}/布置 ${worldPerf.planMs.toFixed(0)}/选点 ${worldPerf.pickMs.toFixed(0)}ms  `
                + `刚体记录 ${worldPerf.nEntities} = 地形 ${worldPerf.nGround} + 装饰/友军 ${worldPerf.nDecor}`
                + ` + 其他 ${worldPerf.nEntities - worldPerf.nGround - worldPerf.nDecor}`
                + `\n工兵 队 ${worldPerf.engSquads} 件 ${worldPerf.engSpots} 干 ${worldPerf.engWorking} 闲 ${worldPerf.engIdle}`
                + ` | 掩 ${worldPerf.engCovers}/壕 ${worldPerf.engTrenches}(层 ${worldPerf.engDigs}) 就近件 ${worldPerf.engLinePicks} 弃 ${worldPerf.engAbandon} 不动 ${worldPerf.engNoDig}`
                + ` 封顶弃 ${worldPerf.engCoverCap} 区掩 ${worldPerf.engSectorCovers || '-'}`
                + ` 挖坑 ${worldPerf.engDigCalls} 次/${worldPerf.engDigPoints} 点`
                + ` 距件 ${worldPerf.engMinDist < 0 ? '-' : worldPerf.engMinDist.toFixed(1)}m 到位 ${worldPerf.engNear} 卡 ${worldPerf.engStuck}`
              : `（舰船模式：世界统计暂停）`)
            + `\n水体 ${worldPerf.waterDiag} | ${worldPerf.waterMeshStat}`;
        }
        resetFramePerfWindow();
      }
    }
  }

  // ---- 5. 进入 BaseMode（基地，默认模式；2026-09-12 从 ShipMode 独立归属） ----
  enterBaseMode(scene, camera, renderer);

  animate();
  const beginWorldPreload=()=>{if(!worldPreload){worldPreload=prepareWorldAssets(sceneLocal,rendererLocal,camera);void worldPreload.catch(err=>console.error('[world preload]',err));}};
  // A base frame is presented before starting nonessential battle resources.
  requestAnimationFrame(()=>setTimeout(beginWorldPreload,0));
}

async function prepareWorldAssets(sceneLocal:THREE.Scene,rendererLocal:THREE.WebGLRenderer,camera:THREE.PerspectiveCamera){
  renderManager.fxRuntime?.startPreload();
  const mapJob=Promise.resolve().then(()=>{
    if(!currentSession)return;
    mapPrewarm=new MapPrewarm(currentSession.meta.seed,sceneLocal,rendererLocal,camera,currentSession.meta.terrainVersion ?? 1);
    const sp=dailySpawnPoint(currentSession.meta.seed,currentSession.meta.day);
    mapPrewarm.warmSpawn(sp.x,sp.z,false,false);
    // Terrain program keys depend on world lighting; WorldMode warms them on entry.
  });
  const assetJob=(async()=>{
  // ---- ★ 敌军名册（唯一真源 src/config/enemyRoster.ts）：地图大量随机生成用 ----
  //   ★ 顺序 = ENEMY_ROSTER 顺序 = mobIndex（代理池/图集/掉落按此回查）。
  //   ★ 单个素材缺失只跳过该兵种（warn），不阻断启动；缺谁在控制台可见。
  const loadedMobs = await Promise.all(
    ENEMY_ROSTER.map(async (spec): Promise<EnemyAssetEntry | null> => {
      try {
        return { id: spec.id, asset: await loadFtxCached(enemyAssetUrl(spec), { baseFormat: 'u8' }) };
      } catch (err) {
        console.warn(`[boot] 敌军素材缺失：${enemyAssetUrl(spec)}（${spec.name} / ${spec.id} 本次不生成）`, err);
        return null;
      }
    }),
  );
  mobAssets = loadedMobs.filter((m): m is EnemyAssetEntry => m !== null);
  console.log(
    `[boot] 敌军注册 ${mobAssets.length}/${ENEMY_ROSTER.length}：`
    + mobAssets.map((m) => m.id).join(', '),
  );

  // ---- ★ 采集物纹理图集（每 key 一包 4 帧；替代程序化模型，直接贴图）----
  for (const [key, file] of [
    ['herb_grass', '草'], ['flower_bloom', '花'],
    ['berry_bush', '浆果丛'], ['young_tree', '树'],
  ] as const) {
    try {
      plantAssets[key] = await loadFtxCached(`/textures/${file}.ftx3.gz`, { baseFormat: 'u8' });
    } catch {
      console.warn(`[boot] 采集物纹理缺失：/textures/${file}.ftx3.gz（${key} 将不生成）`);
    }
  }

  try {
    hitEffectAsset = await loadAssetCached('/fx/bullets/主角子弹击中特效.scene.zip', { baseFormat: 'u8' });
    renderManager.fxRuntime?.preloadHitEffects({shapes:hitEffectAsset.hitEffects??[]});
  } catch {
    hitEffectAsset = null;
  }


  if(currentSession)CharacterFxManager.bakeClipsForDay(mobAssets.map(e=>e.asset),currentSession.meta.day);
  })();
  const moonJob=(async()=>{
  // ---- ★ 月亮贴图：加载大猫哥月亮素材包（特效播放器解码），替换天空程序化月相 ----
  try {
    const moonAsset = await loadAssetCached('/characters/大猫哥的月亮.scene.zip', { baseFormat: 'u8' });
    const pair = moonAsset.getFramePair(0);
    const ftx = moonAsset.getFtxFrame(0);
    if (pair && ftx && moonAsset.frameCount > 0) {
      // 检查素材包是否有 regionEntities（VAT 数据），有就接入统一运行时（src/fx）完整管线
      const f0 = moonAsset.frames[0];
      if (f0 && f0.regionEntities && f0.regionEntities.length > 0) {
        // ★ 唯一播放器 src/fx：数据由 MoonSourceFromAsset 适配，播放/RT 归运行时
        const binding = createMoonSource(moonAsset);
        renderManager.attachMoon(binding.source, binding.backend);
      } else {
        // 只有静态纹理 → 用旧模式直接采样
        renderManager.setMoonTexture(pair.base, pair.residual);
      }
    } else {
      renderManager.setMoonEffect(null);
      console.warn('[boot] 大猫哥月亮素材包缺帧数据，回退程序化月相');
    }
  } catch (e) {
    renderManager.setMoonEffect(null);
    console.warn('[boot] 大猫哥月亮素材包加载失败，回退程序化月相:', e);
  }


  })();
  await Promise.all([mapJob,assetJob,moonJob]);
  const fx=renderManager.fxRuntime;
  if(fx&&!(await fx.finishPreload(true)))console.warn('[world preload] some GPU programs were not prewarmed');
  worldReady=true;
}

// ============================================================
// 模式切换函数（main.ts 的唯一额外职责）
// ============================================================

/** 进入基地模式（返回后 / 启动默认） */
function enterBaseMode(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
): void {
  // 1. 如果有旧模式，彻底清理
  if (currentMode instanceof WorldMode && currentMode.departureLocked) return;
  developerUi?.setAvailable(false);
  currentMode?.exit();
  currentMode = null;
  settingsAllowed = true;       // ★ 仅基地模式提供设置入口（左上角齿轮）
  applySettingsVisible();

  if (currentSession) {
    settleShipDay(currentSession);
    SaveSystem.save(currentSession);
  }

  // 3. 创建新 BaseMode（基地内部：3D 剖切空间 + 主按钮 + 覆盖层）
  const base = new BaseMode();
  try {
    base.enter({
      scene, camera, renderer,
      session: currentSession!,
      protagonistAsset, // ★ 基地内部行走立绘（维维美）
      droneAsset: droneAsset ?? undefined, // 基地盟友跟随（无人机；祖宗为弹药消耗品不绘制）
      enemyAssets: mobAssets,              // ★ 死亡特效图集按天在基地预烘
      bossAsset: enemyAsset,              // ★ 普瑞赛斯：基地星空彩蛋用
      onDepart: (day: number) => {
        enterWorldMode(scene, camera, renderer, day);
      },
    });
  } catch (err) {
    showRuntimeError('[enterBase]', err);
    return;
  }
  currentMode = base;
  developerUi?.setAvailable(true);
  currentEnv = 'ship';
  renderManager.setEnvironment('ship');
  // ★ BGM：基地曲（曲目表 src/config/bgm.ts；同曲重复调用不会重头播放）
  playBgm('base');
  // ★ 循环音效通道：从航行段直接回基地时，引擎轰鸣不会自己停（WorldMode.exit 不碰音频）
  stopLoopSfx();
}

/** 出击到世界模式 */
async function enterWorldMode(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
  day: number,
  developerBoss?: DeveloperBoss,
): Promise<void> {
  if (enteringWorld || (currentMode instanceof WorldMode && currentMode.departureLocked)) return;
  enteringWorld=true;
  if(!worldReady){
    const wait=document.createElement('div');wait.id='world-preload-wait';wait.textContent='正在准备战场资源…';wait.style.cssText='position:fixed;inset:0;z-index:1200;display:grid;place-items:center;background:#080c14c0;color:#fff;font:600 18px sans-serif;pointer-events:auto';document.body.append(wait);
    try{worldPreload??=prepareWorldAssets(scene,renderer,camera);await worldPreload;}
    catch(err){showRuntimeError('[world preload]',err);worldPreload=null;if(currentSession){currentSession.dayProgress.hasDepartedToday=false;SaveSystem.save(currentSession);}enterBaseMode(scene,camera,renderer);return;}
    finally{wait.remove();enteringWorld=false;}
  }
  enteringWorld=false;
  if(currentSession){const p=dailySpawnPoint(currentSession.meta.seed,day);mapPrewarm?.warmSpawn(p.x,p.z,true,false);mapPrewarm?.cancelSpawnJob();}
  // 1. 清理旧模式
  developerUi?.setAvailable(false);
  currentMode?.exit();
  currentMode = null;
  settingsAllowed = false;      // ★ 世界模式不提供设置入口（左上角小地图占用）
  applySettingsVisible();

  // 2. 创建 WorldMode（完全自包含：PhysicsWorld/DesktopBinding 内部创建）
  const world = new WorldMode();
  const ctx: WorldModeEnterContext = {
    scene, camera, renderer,
    session: currentSession!,
    day,
    protagonistAsset,
    bulletAsset,
    enemyAssets: mobAssets,
    bossAsset: enemyAsset, // ★ 普瑞赛斯（Boss 战）
    hitEffectAsset: hitEffectAsset ?? undefined,
    droneAsset: droneAsset ?? undefined,
    sentinelAsset: sentinelAsset ?? undefined,
    turretAsset: turretAsset ?? undefined,
    plantAssets,
    debug: { testChunk, enemyStress, boss:developerBoss },
    // ★ 注入地图预创建层持有的地形数据层（一局一份，整局复用）
    raster: mapPrewarm?.raster,
    onReturn: () => {
      if (currentMode !== world || world.departureLocked) return;
      // 返回时：★ 行囊（弹药背包）保持原样——不转移祖宗，随存档原样落盘
      //   → 遗物"返回/天数"时机管线 → 推进天数 → BaseMode（内部 SaveSystem.save）
      if (currentSession) {
        const im = new ItemManager(currentSession, { baseAvailable: true });
        // ★ 遗物「返回」时机（可授予道具；落层策略与开局发放同口径 → ItemManager.grantItem）
        for (const g of relicGrantsFor(currentSession, RELIC_ITEM_CONFIG, 'onRunEnd')) {
          im.grantItem(g.itemId, g.count, 'relic_return');
        }
        currentSession.meta.day++;
        currentSession.meta.totalDaysSurvived++;
        currentSession.dayProgress.hasDepartedToday = false;
        // ★ 遗物「天数推进」时机
        dispatchRelicEvent(currentSession, RELIC_ITEM_CONFIG, 'onDayAdvance', {});
      }
      enterBaseMode(scene, camera, renderer);
      // ★ 回基地 → 天数推进 → 新一天的出生点变了 → 预创建层补建新出生点粗块
      //   （建好先不显示：基地渲染的就是室外 scene，可见会穿帮；
      //     出击瞬间 onDepart 再点亮 + 载入 GPU）。
      if (currentSession) {
        const sp = dailySpawnPoint(currentSession.meta.seed, currentSession.meta.day);
        mapPrewarm?.warmSpawn(sp.x, sp.z, false, false);
      }
    },
  };
  try {
    world.enter(ctx);
  } catch (err) {
    showRuntimeError('[enterWorld]', err);
    return; // 进图失败：错误上屏（不再留下"空世界 + 冻结 HUD"的无提示状态）
  }
  currentMode = world;
  developerUi?.setAvailable(true);
  currentEnv = 'world';
  renderManager.setEnvironment('world');
  // ★ BGM：这里**不下发**曲目 —— 世界模式自己按阶段切曲（在舰船上播 / 下机出去静音），
  //   见 WorldMode.syncShipBgm（舰船曲目仍是 src/config/bgm.ts 的 'ship' 一条真源）。
}

// ★ 开发调试口（自动冒烟/联调）：控制台 __game.enterWorld() / __game.enterBase()
(globalThis as unknown as { __game?: unknown }).__game = {
  enterWorld: (day = 1): void => { void (async () => { await ensureRapierReady(); enterWorldMode(scene, cameraRef!, renderer, day); })(); },
  enterBase: (): void => enterBaseMode(scene, cameraRef!, renderer),
  preloadState:()=>({worldReady,worldStarted:!!worldPreload,fx:renderManager.fxRuntime?.preloadStats}),
};

// ============================================================
// ★ 运行期异常上屏（进图/模式切换/帧更新抛错不再无声空屏）
// ============================================================

let runtimeErrShown = 0;
function showRuntimeError(tag: string, err: unknown): void {
  console.error(tag, err);
  if (runtimeErrShown >= 6) return; // 防刷屏（同一异常每帧抛也只显示前几条）
  runtimeErrShown++;
  let el = document.getElementById('__pp_err');
  if (!el) {
    el = document.createElement('div');
    el.id = '__pp_err';
    el.style.cssText =
      'position:fixed;bottom:8px;left:8px;right:8px;max-height:45vh;overflow:auto;'
      + 'color:#ff9090;background:rgba(25,0,0,0.9);padding:8px 10px;'
      + 'font:12px/1.5 Consolas,monospace;white-space:pre-wrap;z-index:99999;'
      + 'border:1px solid #a33;border-radius:6px;pointer-events:auto';
    document.body.appendChild(el);
  }
  const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
  el.textContent += `${tag} ${msg}\n\n`;
}
// ★ 忽略浏览器扩展异常（钱包 inpage.js 等注入脚本的 promise 拒绝会冒泡到页面；
//   不是游戏错误，不上屏；标识：堆栈/来源命中 inpage/扩展协议/已知扩展报错文案）
function isExtensionError(data: unknown, source?: string): boolean {
  const text = `${source ?? ''}
${data instanceof Error ? (data.stack ?? data.message) : String(data)}`;
  return /inpage\.js|contentscript|chrome-extension:\/\/|moz-extension:\/\/|safari-extension:|callback id:|func sseError not found/i.test(text);
}
window.addEventListener('error', (e) => {
  const data = e.error ?? e.message;
  if (isExtensionError(data, e.filename)) return;
  showRuntimeError('[error]', data);
});
window.addEventListener('unhandledrejection', (e) => {
  if (isExtensionError(e.reason)) return;
  showRuntimeError('[reject]', e.reason);
});


// ============================================================
// 设置面板句柄（实现见 ui/components/SettingsPanel.ts）
// ============================================================

/** boot 内创建；enterBaseMode/enterWorldMode 调 setVisible 切换入口显隐 */
let settingsUi: SettingsUi | null = null;
let developerUi:DeveloperUi|null=null;
/** 模式级允许（只有基地 true） */
let settingsAllowed = false;
/** 页面级压制（加工台等全屏页打开 → 齿轮隐藏，让出左上角给返回键） */
let settingsSuppressed = false;

/** 统一刷新齿轮显隐（模式允许 && 未被页面压制） */
function applySettingsVisible(): void {
  settingsUi?.setVisible(settingsAllowed && !settingsSuppressed);
}

// ============================================================
// 启动
// ============================================================

boot().catch((err) => {
  console.error('[boot] 启动失败:', err);
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;top:8px;left:8px;color:#f66;background:#000;padding:8px;z-index:99;font:12px monospace;white-space:pre;max-width:90vw';
  d.textContent = '启动失败: ' + (err as Error).message + '\n' + String(err);
  document.body.appendChild(d);
});
