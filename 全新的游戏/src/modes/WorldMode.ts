import {waveIndexAt} from '../core/DayLength';
// ============================================================
// WorldMode —— 大世界模式（完全自包含）
// ============================================================
// 组合职责（架构 2.2）：
//   - 拥有私有 PhysicsWorld、DesktopBinding、EntityManager
//   - 输入流：Binding(设备) → InputActions(语义) → 本模式 → 实体管线
//   - 进入战场时创建物理/输入，返回时完整清理
//
// 核心原则："谁创建，谁销毁；谁拥有，谁负责"
// ============================================================

import * as THREE from 'three';
import type { IGameMode, IGameModeContext } from '../core/IGameMode';
import type { GameSession } from '../core/Session';
import { SaveSystem } from '../core/SaveSystem';
import { grantDeveloperReward,developerEnabled,isDeveloperPanelOpen,type DeveloperKind,type DeveloperBoss,type DeveloperDisaster,type DeveloperResult } from '../services/debug/DeveloperCommands';
import {createInputActions} from '../platform/input/InputActions';
import { RelayEncounter } from './world/RelayEncounter';
import { RegionalEncounter } from './world/RegionalEncounter';
import { ChestEncounter } from './world/ChestEncounter';
import { DisasterEncounter } from './world/DisasterEncounter';
import { FieldEffects } from '../services/fx/FieldEffects';
import {SupportZoneEffects,type SupportZone} from '../services/fx/SupportZoneEffects';
import { FtxAsset } from '../vendor/player/FtxAsset';
import { CombatItemController } from '../systems/itemPlayback/CombatItemController';
import { allyPlaybackRegistry } from '../systems/itemPlayback/AllyPlayback';
import type { Asset } from '../vendor/player';
import type { FluidEffect } from '../vendor/player/fluid/FluidEffect';
import { compositeFrameToCanvas } from '../services/item/BasicMaterialsIcons';
import { SentinelProjectile } from '../services/fx/SentinelProjectile';
import { CoverEntity, COVER_DEPLOY_BUILD_TIME, updateWallAuras, snapshotCovers, ownCoverBlocksFrom, coverCount, forEachCover } from '../entity/CoverEntity';
import {
  loadWorldState, saveWorldState, pruneWorldStates,
  type WorldStateData,
} from '../core/WorldStateCache';
import { coverBrickTexture, COVER_W, COVER_T } from '../services/render/CoverRenderer';
import { BuildingTool, buildingArc } from './world/BuildingTool';
import type { BuildPose } from './world/BuildingPlacement';
import { buildItem, buildKind, type CoverVariant } from '../config/coverGeometry';
import { DeployPreview } from '../services/fx/DeployPreview';
import {DEPLOY_ITEM_RADIUS,clampDeployPoint,makeDeployArc} from '../services/fx/DeployItemArc';
import { stepFluidShared } from '../services/fx/FluidShared';
import { CharacterBase } from '../entity/CharacterBase';
import { EntityManager } from '../entity/EntityManager';
import type { EntityBase } from '../entity/EntityBase';
import { Player , PLAYER_ANIM_MAP } from '../entity/player/Player';
import { PlayerPipeline } from '../systems/player/PlayerPipeline';
import { ShipEntity } from '../entity/ShipEntity';
import {shipHullDistance} from '../entity/ship/hullShape';
import { resolveShipDockSpawn } from '../services/ship/DockResolver';
import { applyShipDamage, damageShip, isShipDestroyed, reviveShip } from '../systems/ship/ShipState';
import travelConfig from '../config/travel.json';
import { EnemyBase } from '../entity/EnemyBase';
import { AllyBase, type AllyWorldPort, type AllyBeamShot } from '../entity/ally/AllyBase';
import { buildAllyRoster } from './world/AllyRosterSnapshot';
import {resolveAllyDamage,sessionAllySupport,resolveAllyAura,allySupportStrength,RELAY_SUPPORT_RADIUS} from '../systems/ally/AllyProgression';
import { DroneAlly } from '../entity/ally/DroneAlly';
import { SentinelAlly } from '../entity/ally/SentinelAlly';
import { TurretAlly, TURRET_CONFIG, TURRET_MERGED_HP_SCALE, type TurretKind } from '../entity/turret/TurretAlly';
import { TurretImpactFx } from '../services/fx/TurretImpactFx';
import { buildEnemyTargetCandidates } from './world/TargetCandidates';
import { landingCamera, tryStartLandingShot, updateLandingShot, playerExitPoint } from './world/LandingCamera';
import { simNow, advancePeriodicTimer, advanceCooldown } from '../services/SimClock';
import { wireCommanderPorts } from './world/CommanderWiring';
import { installEngineWiring } from './world/EngineWiring';
import { ExplorationGuardSites } from '../systems/world/ExplorationGuardSites';
import { ensureHitFxForDay } from './world/HitFxWarmup';
import { prewarmTerrainPrograms, terrainProgramsReady } from '../services/map/TerrainProgramPrewarm';
import { prewarmDeathFxForDay, stepDeathFxWarmup } from './world/DeathFxWarmup';
import { saveWorldStateNow, restoreWorldState } from './world/WorldPersistence';
import {registerWorldPlacementFactories} from './world/PlacementFactories';
import type {MapPlacementRecord} from '../core/MapPlacementRecord';
import {
  DRONE_ITEM, PLAYER_MOVE_SPEED, VEHICLE_BRIDGE_RADIUS, VEHICLE_CLIMB_SPEED,
  PLAYER_BULLET_MIN_DAMAGE, PLAYER_BULLET_ATK_RATIO, PLAYER_ATTACK_INTERVAL,
  PLAYER_BULLET_SPEED, PLAYER_BULLET_LIFETIME,
  CROSSHAIR_CONVERGE_DIST, FIREABLE_AMMO,
  SENTINEL_IMPACT_MIN_DAMAGE, SENTINEL_IMPACT_ATK_RATIO,
  SENTINEL_MINE_RANGE, SENTINEL_WAKE_R, SENTINEL_MINE_SAMPLES, HEAL_PROC_MIN_HEAL,
  TURRET_MERGE_R, TURRET_RECALL_R, TURRET_BULLET_WIDTH, TURRET_BULLET_SPEED, TURRET_BULLET_LIFETIME,
  TURRET_MUZZLE_Y,
  interpCamPose, _camMat, _camEye, _camAt, _camUp, _arcV, type WorldModeEnterContext,
} from './world/WorldConfig';
export type { WorldModeEnterContext } from './world/WorldConfig';
import { updateSuicideWarning } from '../services/ui/SuicideWarning';
import { GroundStationaryAlly } from '../entity/ally/GroundStationaryAlly';
import { allySystem } from '../systems/ally/AllySystem';
import { WaterFx } from '../systems/world/WaterFx';
import { CharacterClamp } from '../systems/world/CharacterClamp';
import { auditLodBodies } from '../systems/world/LodAuthority';
import { CombatSystem } from '../systems/combat/CombatSystem';
import { BaseScene, type BaseStation } from '../ui/base/BaseScene';
import { RoomPostFx } from '../services/render/RoomPostFx';
import { CraftingOverlay } from '../ui/base/CraftingOverlay';
import { ItemIconRegistry } from '../services/item/ItemIconRegistry';
import { createButton } from '../ui/components/Button';
import baseRoomsJson from '../config/baseRooms.json';
// ★ 敌军名册（唯一真源）：mobDefs 按 id 从这里装配
import { ENEMY_BY_ID, ENEMY_FALLBACK, type EnemyAssetEntry } from '../config/enemyRoster';
import { CameraController } from '../services/camera/CameraController';
import { renderManager } from '../services/render/RenderManager';
import { PhysicsWorld } from '../services/physics/PhysicsWorld';
import { DesktopBinding } from '../platform/input/DesktopBinding';
import type { InputBinding } from '../platform/input/InputBinding';
import { TouchBinding, isTouchDevice } from '../platform/input/TouchBinding';
import { getLookSensitivityMultiplier } from '../platform/input/CameraPreferences';
import {MOBILE_RUNTIME,MOBILE_CPU_BUDGET} from '../platform/RuntimeBudget';
import { playBgm, stopBgm } from '../services/audio/Bgm';
import { playSfx, playLoopSfx, stopLoopSfx } from '../services/audio/Sfx';
import { RasterMap, chunkKeyOf } from '../services/map/RasterMap';
import { CHUNK_SIZE } from '../services/map/ChunkGenerator';
import { ChunkManager, digPerf, type ImpactReport, type DecorPropInstance } from '../services/map/ChunkManager';
import {miningPresentationPoint} from '../services/item/MiningPresentation';
import { terrainPatch } from '../services/map/TerrainPatch';
import { seedHas325 } from '../services/map/TerrainPresets';
import { collectibleDropOf, collectibleCapOf } from '../services/map/decor/CollectibleProps';
import { resolveTileLook } from '../services/map/TileMaterials';
import { LOD_MAX_DIST, VIS_BODY_H, buildVisibility, type Visibility } from '../services/visibility';
import { setPropAtlas, plantGustAt, plantDropTryClaim, tickPlantGust, PROP_GUST_RADIUS, type ChunkGroundHost } from '../services/map/decor/MapEntityDecorBase';
import { aiSystem } from '../systems/ai/AISystem';
import type { BehaviorContext, TargetCandidate } from '../systems/ai/behaviors';
import { SwarmSystem, SWARM, type SwarmHooks } from '../systems/swarm/SwarmSystem';
import { secOfAngle } from '../systems/swarm/Sectors';
import { FORTIFY_SECTORS } from '../systems/swarm/FortifyPlanner';
import { scanBegin, scanStep } from '../systems/swarm/LandingTerrain';
import { separationPushes, type SepBody } from '../systems/swarm/EntitySeparation';
import { createRasterProbe } from '../entity/base/RasterProbe';
import { SHORE_CLIMB_MAX } from '../entity/TerrainAssist';
import { EDGE_CLIFF_BAND } from '../services/map/Refinements';
import { canShift } from '../entity/base/CharacterCore';
import { CoverLazy } from './world/CoverLazy';
import { buildEnemyCover } from './world/EnemyCoverBuild';
import { Director, type DirectorHooks } from '../systems/swarm/Director';
import { type DifficultyProfile } from '../systems/difficulty';
// ★ 击杀统计 + 每日敌人总数（2026-09-20 重做）：**蜂群引擎直管**（SwarmSystem.ledger）
//   口径：total = 引擎 beginDay 预计算并冻结；spawned/kills/recalled 三计数只增；
//   Session.dayProgress.enemies 只是存档镜像（WorldMode 每 0.1s 回写，换日清）。
import { AGENT_TIER_FAR, AIR_ALTITUDE_DEFAULT, AIR_BOB_AMP, AIR_BOB_RATE, type AgentSnapshot } from '../systems/swarm/AgentPool';
import { entityPerf } from '../entity/EntityPerf';
import { NpcEntity } from '../entity/NpcEntity';
import { VisitorNpcBase } from '../entity/VisitorNpc';
import { VisitorManager } from '../systems/visitors/VisitorManager';
import { interiorVisitors } from '../systems/visitors/InteriorVisitors';
import {
  createSolidBulletAsset, createArrowAsset, ARROW_BASE_WIDTH,
  createFireballAsset, FIREBALL_BASE_WIDTH,
} from '../services/fx/SolidBulletAsset';
import { CharacterFxManager } from '../services/fx/CharacterFxManager';
import { SceneFireHazards } from '../services/combat/SceneFireHazards';
import { SpellWallPool, SPELL_WALL } from '../services/fx/SpellWallPool';
import {PotatoFieldPool,POTATO} from '../services/fx/PotatoFieldPool';
import { BomberBursts } from '../services/combat/BomberBursts';
import { CrystalFallContact } from '../services/combat/CrystalFallContact';
import { SceneryPhysics } from '../services/map/decor/SceneryPhysics';
import { ShipLandingPresentation, emergencyLandingPose, EMERGENCY_SETTLE_SECONDS } from '../services/ship/ShipLandingPresentation';
import { DepartureSequence } from '../ui/base/DepartureSequence';
import { healthBarBatch } from '../services/fx/HealthBarBatch';
// ★ 贴片接地补偿（量素材底部透明余量；详见该文件头注释）
import { footSinkRatioOf } from '../services/fx/FootAnchor';
import { PlayerAim, gameCameraRay } from './world/PlayerAim';
import { BulletManager, type BulletHitPayload } from '../services/combat/BulletManager';
import { applyDamage } from '../services/combat/DamagePipeline';
import { scatterDir } from '../services/combat/Scatter';
import { applyHeal } from '../services/combat/Healing';
import { effectSystem } from '../services/combat/EffectSystem';
import { attackInterval, queryFinalStats } from '../services/combat/FinalStats';
import { deployableHp, DEPLOYABLE_HP } from '../config/deployableHp';
import { eventBus } from '../core/EventBus';
import { computeRelicModifiers, dailySpawnPoint } from '../core/Session';
import type { QuickSlotView } from '../services/ui/QuickSlotPanel';
import { QUICK_SLOT_TOTAL } from '../services/ui/QuickSlotPanel';
import type { WorldUIState } from '../core/WorldUIState';
import { RELIC_ITEM_CONFIG } from '../config/relics';
import { relicGrantsFor, dispatchRelicEvent, relicTimedFor, relicDeployableGrowthFor, EMPTY_DEPLOYABLE_GROWTH, type RelicDeployableGrowth } from '../core/RelicEffects';
import { DialogueView } from '../ui/shared/DialogueView';
import { DialogueCamera } from '../services/camera/DialogueCamera';
import { queryStaticObstaclesInto, type StaticObstacle } from '../services/physics/StaticObstacleRegistry';
import { pushOutOBB } from '../services/physics/Collision';
import { DialogueSystem, type DialogueGrant } from '../systems/dialogue/DialogueSystem';
import { EventSystem } from '../systems/events/EventSystem';
import { loadFtxCached } from '../services/fx/AssetCache';
import { MortonSystem } from '../systems/ally/MortonSystem';
import {RABBIT_MASK_ID} from '../services/render/FtxRegion';
import { hash2 } from '../services/map/TerrainNoise';
import { sharedWaterMaterial } from '../services/map/WaterMaterial';
import { CombatDirector } from '../services/combat/CombatDirector';
import { executeAttack } from '../services/combat/Attack';
import { ItemManager } from '../systems/inventory/ItemManager';
import { CraftingManager } from '../systems/inventory/CraftingManager';
import { InteractionManager } from '../systems/interaction/InteractionManager';
import { WorldUIManager } from '../ui/world/WorldUIManager';
import { rollDrops } from '../services/item/ItemDropPipeline';
import { startMiniGame, startMiniGameInstance, closeMiniGame, isMiniGameRunning } from '../minigames';
import { ZcSummonGame } from '../minigames/zc/ZcSummonGame';
import { ZcSummonOrder, ZC_ASSET } from '../minigames/zc/ZcSummonOrder';
import { isZcSummonField } from '../minigames/zc/ZcSummonLocation';
import { tryStartPrintingFromFlags } from '../minigames/printing/startPrinting';
import { startBattlefieldSpace, type BattlefieldSpaceSessionHandle, type SpaceResult, type SpacePlayerSystems, getSpace } from '../minigames/spaces';
import { NightEncounter } from '../boss/haimao/nightEncounter';
import { HAIMAO_START_HOUR, isNight } from '../boss/haimao/nightRules';
import { WorldSpawner, type SpawnDeps, type MobDef, SENTINEL_TAUNT_RADIUS, COVER_TAUNT_RADIUS, AGENT_SOURCE } from '../systems/spawn/WorldSpawner';

// ★ 复活倒计时阶梯 / 血量保底已下沉 systems/player/PlayerPipeline.ts（架构 §7）

// ============================================================
// WorldMode 类
// ============================================================

/** ★ 每帧性能细分（毫秒；main.ts 的 FPS HUD 读取，定位更新耗时分布） */
export const worldPerf = {
  chunks: 0, ui: 0, combat: 0, ai: 0, entity: 0, post: 0, phys: 0, total: 0,
  /** ★ 「chunks」段内部拆分（2026-11-14 持续卡顿取证）：
   *  pre = binding.update + 输入消费 + buildVisibility；world = 其余世界逻辑
   *  （UI/NPC 邻近/采集查询/指针锁/舰船）；chunks 段剩余 ≈ chunks.update */
  pre: 0, world: 0,
  drones: 0, ent: 0, water: 0, clamp: 0,
  /** ★ 蜂群数据面 / 指挥链耗时（ms；用户定 2026-09-30） */
  swarmMs: 0, engineMs: 0,
  /** ★ ai 桶细分（ms）：实体 AI（EnemyBrain）/ 降格搬运 —— 定位"AI 爆 3 秒"用 */
  aiEntMs: 0, demoteMs: 0,
  /** ★ 掩体数量（网格索引）；代理数见 nAgents */
  nCovers: 0,
  /** ★ 着陆收尾（finishDock）与 planDefense 耗时（ms；F 卡顿定位用） */
  dockMs: 0, planMs: 0, pickMs: 0, planAnalyzeMs: 0, planPassMs: 0,
  /** ★ 挖坑链路（ms）：noteMs = 挖坑帧同步（掩码窗扫+失效）；holeRebuildMs = 工事表整表重建（分片累计） */
  digNoteMs: 0, holeRebuildMs: 0,
  nEnemies: 0, nDrones: 0, nEntities: 0, nBases: 0,
  /** ★ 蜂群代理数（L1+L2；P0 度量） */
  nAgents: 0,
  /** 记录构成（HUD 诊断）：地形 trimesh / 装饰与友军碰撞体 / 其他活体 */
  nGround: 0, nDecor: 0,
  /** ★ 水体水位链路诊断（HUD 一行）：玩家所在 chunk 的 body / 成员 / body.L / 各成员唇 */
  waterDiag: '',
  /** ★ 水面网格统计（细面数 粗面数 体数） */
  waterMeshStat: '',
  /** ★ 本帧 chunk 装配耗时（ms；0=未装配） */
  assembly: 0,
  /** ★ 工兵分账（2026-11-15「工兵是不是很少挖战壕」）：掩体/战壕落地件数、
   *  战壕累计层数、从战壕线取的件数、弃件次数。层数/件数 ≪ 5 ⇒ 战壕挖一半被弃。 */
  engCovers: 0, engTrenches: 0, engDigs: 0, engLinePicks: 0, engAbandon: 0,
  /** 想挖战壕但该点挖不动 ⇒ 已降级成掩体（掩体数不该因此下降） */
  engNoDig: 0,
  /** ★ 每区敌人掩体数（逗号分隔，下标=防区号）/ 因封顶被弃的掩体件数（上限探针） */
  engSectorCovers: '', engCoverCap: 0,
  /** 挖坑调用次数 / 累计点数（0 = 工兵没走到挖掘分支） */
  engDigCalls: 0, engDigPoints: 0,
  /** 工兵小队数 / 有件 / 施工中 / 空闲（诊断工兵是否在干活） */
  engSquads: 0, engSpots: 0, engWorking: 0, engIdle: 0,
  /** 到件点最小距离（-1 无件）/ 已到位队数 / 卡住换件次数 */
  engMinDist: -1, engNear: 0, engStuck: 0,
  /** ★ 地形重建累计：挖掘重建 / 档位重建（HUD 换算成每秒，定位"整块闪"） */
  rebuilds: 0, detailRebuilds: 0,
};

/** ★ 水面 program 是否已预载（模块级：同一页面只做一次，符合「每天预载」语义） */
let waterProgramPrewarmed = false;
/** ★ 死亡实例预热完成后，补一次全场景 program 预热（死亡材质晚于航行期那次 compileAsync） */
let deathShaderPrewarmed = false;
/** ★ 卡顿取证日志节流（1s 最多一条） */
let spikeLogAt = 0;
/** ★ 进场时刻的 program 名单（落地时对比，定位"落地新编译了哪些材质"） */
let enterProgramNames: string[] = [];
/** ★ 几何缓存所属天数（「每天清前一天的」）：跨天进场先全清，防前一天的周围块占内存 */
let geometryCacheDay = -1;

export class WorldMode implements IGameMode {
  entities!: EntityManager;
  player!: Player;
  /** ★ 舰船实体（航行阶段可操控；停靠后静止，敌人索敌最优先） */
  ship!: ShipEntity;
  /** ★ 阶段：sail = 操控舰船航行（耗油/选停靠）；explore = 控制角色探索
   *  ★ 音乐只在「船内」响（用户定调 2026-09-17）：interior → 舰船曲；sail → 静音。
   *    explore（下机到野外）放的是**环境音**而不是音乐（低音量循环底噪，见 syncSceneBgm）。
   *    阶段每次赋值都必须跟一次 syncSceneBgm()（漏一处就有一段时间声音不对）。 */
  /** ★ 刷怪 / 波次 / LOD 升降格 / 威胁告警（2026-09-18 迁出 → systems/spawn/WorldSpawner） */
  private spawner!: WorldSpawner;
  private relay?: RelayEncounter;
  private regional?:RegionalEncounter;
  private chests?: ChestEncounter;
  private disasters?: DisasterEncounter;
  private fieldFx?:FieldEffects;
  private supportZoneFx?:SupportZoneEffects;
  private phase: 'sail' | 'explore' | 'interior' = 'sail';
  /**
   * ★ 当前环境（天空/云开关）：与 phase 绑定，由 `setPhase` 唯一维护。
   *   记录它是为了**幂等**——`renderManager.setEnvironment('world')` 会重置云场，
   *   不能每次 phase 赋值都无脑调一遍。
   */
  private envKind: 'ship' | 'world' = 'world';
  /** ★ 降落进近（按 F 后，2026-09-12 用户定调）：保留前进速度 + 低操控（25%）+
   *  只自动固定高度（不动角度/方向）；期间地形已切细化实时加载。
   *  approach → 触地 → settle（镜头仍跟随舰船，完整看到接地停稳）→ finishDock。 */
  private landing: {
    phase: 'approach' | 'settle';
    t: number;
    fromY: number;
    toX: number; toZ: number;
    /** 玩家下机点（舰船侧旁，beginSettle 时解析） */
    exitX: number; exitY: number; exitZ: number;
    emergency: boolean;
  } | null = null;
  /** 本帧是否触地（landingStep 结果；实体段转落稳用） */
  private landingTouchdown = false;
  /** ★ 触地期预算化布置预计算（落点键；与收尾参数一致才提交，2026-09-30） */
  private planPrepKey: { x: number; z: number; lx: number; lz: number; r: number } | null = null;
  /** ★ 世界时钟 HUD（每日进度条 + 计时；用户定 2026-09-30） */
  private clockAccum = 0;
  private dockSimS = -1;      // 落地时刻（simT；-1 未落地）
  private contactSimS = -1;   // 首敌进舰（≤24m）时刻（落地起算秒；-1 未发生）
  private assaultSimS = -1;   // 总攻开始时刻（落地起算秒；-1 未发生）
  /** 落稳段时长（秒）：镜头保持追尾，看舰船贴地/滑到安全点 */
  private static readonly LAND_SETTLE_SECONDS = 2.8;
  /** ★ 起飞段（登船后自动爬升到最低净空；期间锁输入） */
  private takeoff = false;
  /** ★ 登船半径（米）：探索期靠近舰船按 F = 再次起飞（舰船当实体载具）
   *  （4× 模型船体 ≈26m 长，半径放宽） */
  private static readonly REBOARD_RADIUS = 18;
  /** ★ 镜头调度（落地下机 / 登机上机）：机位-朝向平滑过渡，无缝衔接控制权 */
  private camBlend: {
    t: number;
    dur: number;
    fromPos: THREE.Vector3;
    fromQuat: THREE.Quaternion;
    toPos: THREE.Vector3;
    toQuat: THREE.Quaternion;
    /** 弧线插值中心（非空 → 机位绕它走球面弧，避免直线穿地形；空 = 线性） */
    pivot: THREE.Vector3 | null;
    /** 每帧刷新目标机位（跟运动目标；如起飞时舰船仍在爬升） */
    follow?: () => void;
    onDone?: () => void;
    emergencyLanding?: boolean;
  } | null = null;
  /** 登机上机镜头时长（秒；角色第三人称 → 追尾机位） */
  private static readonly CAM_BLEND_UP = 1.2;
  /** 飞行追尾相机首帧就位标记（防从舰内相机位缓慢飞入 → 黑屏感） */
  private flightCamInit = false;
  /** 舰船已毁（结算/复活等待：冻结玩法更新） */
  private shipDestroyed = false;
  /** 舰船状态 HUD 刷新节拍（0.1s） */
  private shipStatusAccum = 0;
  private readonly landingFire=new ShipLandingPresentation();
  private readonly fireHazards=new SceneFireHazards();
  private readonly spellWalls=new SpellWallPool();
  private readonly potatoFields=new PotatoFieldPool();
  private readonly mortons=new MortonSystem();
  private readonly bomberBursts=new BomberBursts();
  private readonly fireSurface=(x:number,z:number,y:number)=>this.deploySurfaceAt(x,z,y);
  private readonly crystalFall=new CrystalFallContact();
  private sceneryPhysics?:SceneryPhysics;
  private returnSequence: DepartureSequence|null=null;
  private returning=false;
  /** ★ 地图上所有杂兵（按 chunk 波次生成，逐个独立 AI） */
  enemies: EnemyBase[] = [];

  /** ★ 蜂群系统（《敌人管线设计.md》）：远层代理 + 升/降格 + 批量渲染 */
  private swarm = new SwarmSystem();
  /** 蜂群每帧回调（复用对象，避免每帧分配） */
  private swarmHooks: SwarmHooks = {
    playerX: 0, playerZ: 0,
    shipX: 0, shipZ: 0,
    camForwardX: 0, camForwardZ: 1,
    entityCount: 0,
    dayT01: 0,
    melee: () => {},
    areaMovementScale: (x,y,z)=>Math.min(this.spellWalls.speedScale(x,y,z),this.potatoFields.speedScale(x,y,z)),
  };

  /** ★ 杂兵配置条目（由 enemyAssets 按 id 查 config/enemyRoster.ts 装配；生成时按权重随机取一条） */
  private mobDefs: MobDef[] = [];
  /** ★ 敌人实例 → 其 MobDef（击杀掉落结算用；WeakMap 不阻回收） */
  private enemyDefs = new WeakMap<EnemyBase, MobDef>();
  /** ★ 出生 chunk key（玩家安全区：自己不刷怪；敌人从他处生成） */
  private spawnChunkKey = -1;
  /** ★ 新蜂群引擎装配（引擎+队长核+战术侧；《移植清单》P2） */
  private engineWire: ReturnType<typeof installEngineWiring> | null = null;
  /** ★ 工事懒物化（rts 口径）：远处只记数据，近处再物化 */
  private coverLazy: CoverLazy | null = null;
  /** ★ 实体互推（H2 闸门）探针与提示高度 */
  private sepHintY = 0;
  private sepProbe: ReturnType<typeof createRasterProbe> | null = null;
  private enemyRemovedUnsub?: () => void;
  private readonly _pv = new THREE.Vector3();
  /** ★ 模拟时钟（玩法计时唯一真源；每子步写入） */
  private simT = 0;
  /** ★ P4→日节律：战斗节奏导演（平时少量游荡 / 每天 1~2 波大举进攻 + 预警 + 按天强化） */
  private swarmDirector = new Director();
  /** 导演播报钩子（复用对象；enter 时绑定 UI） */
  private directorHooks: DirectorHooks = {};
  /** ★ 难度画像（2026-10-27 架构收敛：**唯一真源** —— 数量/强度/攻势三块同源；
   *  旧的 enemyScale + scalingInputs + threat 三份状态已合并） */
  private difficulty: DifficultyProfile | null = null;
  /** ★ 遗物周期补给（祖宗发射器：进入战斗后每 interval 秒补 1；多件更快） */
  private timedRelics: { itemId: string; interval: number; timer: number }[] = [];
  /** ★ 舰内房间（E 进舰：起飞/回家/下船；世界冻结） */
  private shipInterior: BaseScene | null = null;
  /** ★ 舰内独立场景（不画世界：彻底隔离粗块/地形/雾/天空） */
  private interiorScene: THREE.Scene | null = null;
  /** ★ 舰内房间屏幕叠加（暗角；在场景直渲之后叠加） */
  private interiorFx: RoomPostFx | null = null;
  /** ★ 舰内操作按钮条（下船/起飞/返回罗德岛号/加工台/背包） */
  /** ★ 加工台覆盖层（舰内按钮打开；懒建）与共享图标服务 */
  private craftingOverlay: CraftingOverlay | null = null;
  private iconRegistry: ItemIconRegistry | null = null;

  // ★ 事件 / 对话（2026-09-14；基地与战斗共用系统，模式内各自装配）
  private eventSystem!: EventSystem;
  private dialogue!: DialogueSystem;
  private dialogueView: DialogueView | null = null;
  private readonly talkShot = new DialogueCamera();
  private readonly talkObstacles: StaticObstacle[] = [];
  /** 探索期事件 NPC（走到近处 E 对话；走远回收） */
  private npcs: NpcEntity[] = [];
  /** 当前就近可交互 NPC（每帧判定；提示/E 键用） */
  private nearbyNpc: NpcEntity | null = null;
  /** ★ 采集物"接触即入包"节拍（0.1s 查询一次）与背包满提示冷却 */
  private autoPickAccum = 0;
  private autoPickToastCd = 0;
  /** 接触采集半径（米；碰到就自动入包，无需按键） */
  private static readonly COLLECT_TOUCH_RADIUS = 1.3;
  /** 正在对话的 NPC（结束后消失） */
  private pendingNpc: NpcEntity | null = null;
  /** 世界事件 NPC 同时存在上限 */
  private static readonly MAX_EVENT_NPCS = 2;
  // ★ 访客系统（每天 1~2 名；config/visitors.ts；抵达 → 进舰内房间）
  private visitorManager: VisitorManager | null = null;
  /** 当天是否已生成过访客（航行飞越不刷；首次探索帧生成） */
  private visitorsSpawned = false;
  /** 当前就近可交谈访客（途中 E 对话） */
  private nearbyVisitor: VisitorNpcBase | null = null;
  /** 正在对话的访客（结束统一收尾：途中续行 / 舰内离舰） */
  private pendingVisitor: VisitorNpcBase | null = null;
  private activeSpace: BattlefieldSpaceSessionHandle | null = null;
  /** 大世界中的下界传送门（进入方块世界子空间；由 finishDock 在停靠点旁生成）。 */
  private netherPortal: { group: THREE.Group; x: number; y: number; z: number; mat: THREE.MeshBasicMaterial; light: THREE.PointLight } | null = null;
  /** 本次出击天数（访客按天生成） */
  private curDay = 1;
  private protagonistAssetRef: FtxAsset | null = null;
  /** ★ Boss 战（抽到普瑞赛斯 → 四维空间；击败 = 通关） */
  private bossRun = false;
  private night?: NightEncounter;
  private practicePriestess = false;
  get departureLocked():boolean { return !!this.night?.active; }
  private get combatants():readonly EntityBase[] { return this.night?.combatants(this.enemies) ?? this.enemies; }
  private bossEntity: EnemyBase | null = null;
  private bossAsset: FtxAsset | Asset | null = null;
  /** ★ 压测：?enemies=N 开局在玩家周围铺 N 只代理（P0 度量；0 = 关） */
  private debugEnemyStress = 0;

  // ★ 私有物理世界和输入绑定（外界不可见，exit 时完整清理）
  private physics: PhysicsWorld | null = null;
  private binding: InputBinding | null = null;

  // 共享资源引用
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  /**
   * ★★ 本帧可见性判据（2026-11-07 架构重构；services/visibility.ts）。
   * ★ 架构约定：**可见性判据单一事实源** —— 实体裁剪 / 代理裁剪 / 升格降格
   *   全部消费这一份，不再各写各的（旧的 5 套判据 ⇒ 结论互相打架 ⇒ 闪烁 + 鬼影）。
   * ★ 生命周期：相机定稿后（update 末尾）构建 → 本帧 render() 与下一帧 update() 消费。
   */
  private vis: Visibility | null = null;
  /** Shared, read-only game selection for the player and all companion consumers. */
  readonly playerAim=new PlayerAim(()=>({entities:this.entities,swarm:this.swarm,player:this.player,
    entityByUid:uid=>this.spawner.entityByUid(uid),
    terrainAt:(x,z)=>this.raster.getChunkData(Math.floor(x/CHUNK_SIZE),Math.floor(z/CHUNK_SIZE))?this.raster.baseSurfaceHeightAt(x,z):null,
    skipPhysics:e=>e.camp==='player'||e.camp==='ally'||e instanceof CoverEntity,
  }));
  private renderer: THREE.WebGLRenderer | null = null;
  private session: GameSession | null = null;
  private onReturn: (() => void) | null = null;

  private cameraCtrl!: CameraController;
  /** ★ 战斗导演（战斗手感编排：hitstop/镜头冲击；事件驱动，纯表现层） */
  private director!: CombatDirector;
  private raster!: RasterMap;
  /** ★ 地图流式管理器（chunk 扩张队列/异步烘焙/看门狗/风格切换，services/map） */
  private chunks!: ChunkManager;

  /** ★ 显存 HUD：水体对象树（几何体字节按树现扫；未进世界 / 已退出时为 null） */
  get waterRoot(): THREE.Object3D | null {
    return this.chunks ? this.chunks.water.group : null;
  }

  // ★ 业务逻辑层（共享模块）
  private itemManager!: ItemManager;
  private craftingManager!: CraftingManager;
  private interactionManager!: InteractionManager;

  // ★ 战斗道具播放（装备贴片；友军走 AllyPlaybackRegistry）
  private combatItems!: CombatItemController;
  /** ★ 穿戴同步节拍（战斗中使用装备道具 → 贴片 0.5s 内刷新） */
  private syncLoadoutAccum = 0;

  // ★ UI 层（世界专属）
  private worldUIManager!: WorldUIManager;
  /** ★ UI 上下文缓存（用户定 2026-11-28：消灭每帧数组/对象分配）：
   *   实体列表复用同一数组（fillBasesInto）；弹药/友军 10Hz 重建；水体诊断字符串 1Hz。 */
  private readonly _uiEntities: EntityBase[] = [];
  private readonly _uiCtx: WorldUIState = {
    playerPosition: { x: 0, z: 0 },
    cameraYaw: 0,
    entities: this._uiEntities,
    swarm: null,
    playerStats: { hp: 0, maxHp: 0 },
    shipPosition: null,
    quickSlots: [],
    allies: [],
  };
  private _uiAmmoAccum = 0;
  private _uiAmmo: QuickSlotView[] = [];
  /** ★ 弹药栏内容（真源 = session.player.ammoSlots，enter 时绑定；null = 空）。
   *  用户定 2026-12-14：基地背包页与战场左下角共用同一份弹药栏；
   *  基础子弹不占槽——没选中任何槽时就是基础子弹 */
  private quickSlots: (string | null)[] = [];
  /** 当前选中的格位下标（0 = 未选槽 → 基础子弹；1..6 = 槽） */
  private selectedSlot = 0;
  private _uiAllyAccum = 0;
  private _uiAllies: WorldUIState['allies'] = [];
  /** ★ 水体诊断字符串重建节拍（纯 HUD 用，1Hz 足够） */
  private _waterDiagAccum = 0;
  /** ★ 角色贴地轮询节拍（远处敌人 5Hz，近处每帧；用户定 2026-11-28） */
  private _clampAccum = 0;

  private bullets!: BulletManager;
  /** ★ 敌方弹道池 · 箭（程序化箭矢：弩手） */
  private enemyBullets!: BulletManager;
  /** ★ 敌方弹道池 · 法球（程序化火球：扩音术士 / 战争术士） */
  private enemyBolts!: BulletManager;
  private bulletCooldown = 0;
  // （chunk 流式构建已下沉 services/map/ChunkManager；材质为每 chunk 独立 Canvas 外观）
  private aiCtx: BehaviorContext = {
    dt: 0, time: 0, target: null,
    areaMovementScale: (x,y,z)=>Math.min(this.spellWalls.speedScale(x,y,z),this.potatoFields.speedScale(x,y,z)),
    findTarget: () => null,
    attack: () => undefined,
  };
  // ★ 出生点/召回兜底位（seed 12345, chunk(0,1)）
  private readonly spawnPoint = { x: 50.6, z: 101.6 };
  private acc = 0;
  private damageUnsub?: () => void;
  /** ★ killed 事件订阅：杂兵死亡 → 从 enemies 列表移除 */
  private killedUnsub?: () => void;
  /** ★ 步骤 10：敌人受击 → 小队/大队警觉（自主 LOD） */
  private enemyHitUnsub?: () => void;
  /** ★ 可露希尔的无人机编队（可多架悬浮体；使用道具追加，退出时销毁）
   *  ★ 2026-09-18 起由 AllySystem 统一持有/驱动；此处只保留只读视图 */
  private get drones(): AllyBase[] { return allySystem.allies; }
  /** ★ 无人机素材（特效包/纯纹理包；enter 存入上下文引用） */
  private droneAsset: Asset | FtxAsset | null = null;
  /** ★ 祖宗素材（站桩友军；缺省回退无人机素材，美术到位后只换路径） */
  private sentinelAsset: Asset | FtxAsset | null = null;
  /** ★ 炮台素材（洗衣机+吹风机；帧 0 = 洗衣机 / 帧 1 = 吹风机） */
  private turretAsset: FtxAsset | null = null;
  /** ★ 炮台子弹池（紫色弹体；命中粉色特效；camp=ally，命中解析同玩家弹） */
  private turretBullets: BulletManager | null = null;
  /** ★ 炮台命中粉色特效（池化，纯程序化） */
  private turretImpacts: TurretImpactFx | null = null;
  private unregisterWorldFx:(()=>void)|null=null;
  /** ★ 装备提供的友军每秒回血（黍姐的XX 等；refreshPlayerStats 汇总，无人机/祖宗每帧结算） */
  private allyRegen = 0;
  /** ★ 友军伤害减免（鱼生萌萌香等装备汇总；每帧覆盖到所有友军） */
  private allyDamageReduction = 0;
  /** ★ 当前选择的快捷弹药（'default' = 普通弹药；其余 = 弹药 itemId）
   *  **滚轮切换** / 点击切换；左键发射。消耗品不进快捷栏，在背包内使用 */
  private selectedQuickItem = 'default';
  /** ★ 投送弹（祖宗弹 / 掩体弹；落地或寿命到 → 生成对应实体） */
  private sentinelShots: {
    proj: SentinelProjectile;
    /** 落地是否生成祖宗（玩家祖宗弹 true；祖宗自身攻击弹 false） */
    spawnOnLand: boolean;
    /** 命中伤害（<0 = 玩家祖宗弹：用 SENTINEL_IMPACT_* 公式现场结算） */
    damage: number;
    /** 伤害来源（伤害事件/遗物管线用） */
    source: EntityBase | null;
    /** ★ 弹种：sentinel = 祖宗弹；cover = 掩体/墙弹（不结算命中，落地生成） */
    kind: 'sentinel' | 'cover';
    /** ★ 掩体弹变体：cover = 带孔掩体；wall = 实心墙（土木老姐） */
    variant: CoverVariant;
    building?: BuildPose;
    /** ★ 落地朝向（掩体弹：墙法线 = 发射方向） */
    heading: number;
    /** ★ 掩体/墙弹的**预定落点**（预览点 = 实际落点；飞行仅视觉） */
    targetX: number;
    targetZ: number;
  }[] = [];
  /** 祖宗弹共享纹理（懒建；exit 释放） */
  private sentinelTex: THREE.CanvasTexture | null = null;
  /** ★ 祖宗共享流体（多个祖宗共用一份；每帧只步进一次，避免 N 倍求解卡顿） */
  private sentinelFluid: FluidEffect | null = null;
  /** ★ 祖宗流体步进蓄积（30Hz 节流：半速求解不可感，省 GPU 合成开销） */
  private sentinelFluidAccum = 0;
  /** ★ 治疗转伤害 proc 命中候选缓冲（复用防每帧分配） */
  private _healProcTargets: EntityBase[] = [];
  /** ★ 玩家专属每帧管线（效果队列/属性刷新/复活倒计时；《实体架构.md》§7） */
  private playerPipeline!: PlayerPipeline;
  /** ★ 遗物属性脏标记（死亡/击杀等事件可能改变遗物结算；每帧最多重算一次） */
  private statsDirty = false;
  private deployableRelicGrowth = new Map<string,RelicDeployableGrowth>();
  private growthFor(id:string){return this.deployableRelicGrowth.get(id)??EMPTY_DEPLOYABLE_GROWTH;}
  private applySentinelRelicGrowth(s:SentinelAlly):void{
    const g=this.growthFor('zuzong');s.setRelicGrowth(Math.round(DEPLOYABLE_HP.sentinel.base*g.hpBasePct),g.defenseFlat,1+g.attackBasePct);
  }
  private applyCoverRelicGrowth(c:CoverEntity):void{
    const g=this.growthFor('cover');c.setRelicGrowth(Math.round(DEPLOYABLE_HP.cover.base*g.hpBasePct),g.defenseFlat);
  }
  private refreshDeployableRelics():void{
    if(!this.session)return;
    const next=relicDeployableGrowthFor(this.session,RELIC_ITEM_CONFIG);
    const old=this.deployableRelicGrowth;
    const changed=next.size!==old.size||[...next].some(([id,v])=>{const o=old.get(id);return !o||o.hpBasePct!==v.hpBasePct||o.attackBasePct!==v.attackBasePct||o.defenseFlat!==v.defenseFlat;});
    if(!changed)return;
    this.deployableRelicGrowth=next;
    for(const ally of allySystem.allies)if(ally instanceof SentinelAlly&&!ally.dead)this.applySentinelRelicGrowth(ally);
    for(const c of this.playerCovers)if(!c.dead)this.applyCoverRelicGrowth(c);
  }
  /** ★ 祖宗召唤事件订阅（enter 注册 / exit 移除） */
  private sentinelSummonUnsub?: () => void;
  /** ★ 掩体部署订阅（遗物/道具） */
  private coverSummonUnsub?: () => void;
  /** ★ 出击槽池变动订阅（部署/卸载/替换 → 友军生成/回收；enter 注册 / exit 移除） */
  private deploymentUnsub?: () => void;
  /** ★ 存档基础属性被永久改写订阅（「训练类」消耗品加上限 → 立即重算玩家实体） */
  private playerStatsUnsub?: () => void;
  /** ★ 舰船受击订阅（UI 明显报警：横幅+红屏+状态条闪红；天气来自 damageShip 事件） */
  private shipDamagedUnsub?: () => void;
  /** ★ 入水表现系统（入水波动 + 涉水循环轨；《实体架构.md》§9.5 模式层下沉） */
  private waterFx!: WaterFx;
  /** ★ 角色贴地 / 悬停 / 掉坑结算系统（同上） */
  private charClamp!: CharacterClamp;
  /** ★ 命中解析层（P5：子弹命中 / 代理命中唯一结算入口） */
  private combatSystem!: CombatSystem;
  /** ★ 投送落点预览（祖宗/掩体弹药选中时显示） */
  private deployPreview: DeployPreview | null = null;
  private buildingTool?: BuildingTool;
  /** ★ 世界状态缓存（同种子不重建）：进入时读到的待恢复数据（地形在 chunk 生成前灌入） */
  private pendingWorldState: WorldStateData | null = null;
  private pendingPlacedObjects:MapPlacementRecord[]=[];
  private placementWakeAccum=0;
  /** ★ beforeunload 存档回调（刷新页面也保住世界状态） */
  private worldStateUnload: (() => void) | null = null;
  /** ★ 周期自动保存计时（15s；防崩溃/关页丢进度） */
  private worldSaveAccum = 0;
  /** ★ 测试地图（单 chunk 陈列馆；ctx.debug.testChunk） */
  private testChunk = false;
  /** ★ 落地名册陈列（?roster=1）：落地后每种敌人各铺一只 —— 兵种行为肉眼验收用 */

  /** ★ 调试：F9 颜色回读监听器（exit 时移除） */
  private _f9Handler: ((e: KeyboardEvent) => void) | null = null;
  /** ★ 调试：置位后本帧 render() 末尾立即回读（默认帧缓冲 swap 后读返回 0） */
  private _pendingReadback = false;

  // ============================================================
  // IGameMode 接口实现
  // ============================================================

  enter(ctx: WorldModeEnterContext): void {
    // ★ 几何缓存按天重置（用户定调 2026-11-14「每天清前一天的」）：
    //   舰船每天从新出生点出发，前一天的周围块不会再回来，留着纯占内存。
    if (geometryCacheDay !== ctx.day) {
      geometryCacheDay = ctx.day;
      terrainPatch.clearCaches();
    }
    // ★ 刷怪子系统：依赖用 getter/setter 桥接（读到的一定是实时值，写入直接落到本类字段）
    const self = this;
    const deps: SpawnDeps = {
      get enemies() { return self.enemies; },
      get enemyDefs() { return self.enemyDefs; },
      get mobDefs() { return self.mobDefs; },
      get bossEntity() { return self.bossEntity; }, set bossEntity(v) { self.bossEntity = v; },
      get bossRun() { return self.bossRun; }, set bossRun(v) { self.bossRun = v; },
      get difficulty() { return self.difficulty; }, set difficulty(v) { self.difficulty = v; },
      get spawnChunkKey() { return self.spawnChunkKey; },
      get player() { return self.player; },
      get ship() { return self.ship; },
      get entities() { return self.entities; },
      get swarm() { return self.swarm; },
      get chunks() { return self.chunks; },
      get raster() { return self.raster; },
      get session() { return self.session; },
      get scene() { return self.scene; },
      get camera() { return self.camera; },
      get drones() { return self.drones; },
      get worldUIManager() { return self.worldUIManager; },
      get testChunk() { return self.testChunk; },
      get shipDestroyed() { return self.shipDestroyed; },
      get bossAsset() { return self.bossAsset; },
      showFloatingAt: (x, y, z, text, type) => self.showFloatingAt(x, y, z, text, type),
      syncSceneBgm: () => self.syncSceneBgm(),
      returnToBase: () => self.beginReturnSequence(),
    };
    this.spawner = new WorldSpawner(deps);
    this.spawner.reset();
    this.scene = ctx.scene;
    this.camera = ctx.camera;
    this.renderer = ctx.renderer;
    this.session = ctx.session;
    this.deployableRelicGrowth=relicDeployableGrowthFor(ctx.session,RELIC_ITEM_CONFIG);
    // Landing and environmental fires belong exclusively to this sortie/day.
    this.landingFire.beginDay(ctx.day);this.fireHazards.reset();this.spellWalls.clear();this.potatoFields.clear();this.mortons.clear();this.crystalFall.reset();
    if(ctx.session.outOfRun?.owned?.morton>0)this.mortons.preload();
    this.spellWalls.preloadPresentation(renderManager.fxRuntime,this.scene);
    this.potatoFields.preloadPresentation(renderManager.fxRuntime,this.scene);
    this.bomberBursts.clear();
    this.onReturn = ctx.onReturn ?? null;

    // ---- ★ 创建私有物理世界 ----
    this.physics = new PhysicsWorld();

    // ---- ★ 创建私有输入绑定 ----
    const inputCanvas = ctx.renderer.domElement;
    this.binding = isTouchDevice() ? new TouchBinding({mode:'world',canvas:inputCanvas,onCameraSettings:()=>{if(!this.worldUIManager||this.worldUIManager.hasModalOpen||this.player.dead||this.relay?.locksPlayer)return;this.worldUIManager.openCameraSettings();this.binding?.setLockSuspended(true);}}) : new DesktopBinding(window,inputCanvas);

    // ---- ★ 统一空间层（初始 3×3 chunk，玩家驱动扩张） ----
    // ★ 当天地图种子 = 主种子 × 天数（同局同天恒同图；换天/换局换图）
    // ★ 持久世界（2026-09-19）：地图 = 主种子（不随天换）；出生点每天随机（dailySpawnPoint）
    // ★ 地形数据层一局一份（2026-11-14）：由 MapPrewarm 持有并注入 —— 地图整局固定，
    //   出击时复用同一实例（generateChunk 是纯函数，重建 = 白算一遍）。
    this.raster = ctx.raster ?? new RasterMap(ctx.session.meta.seed, ctx.session.meta.terrainVersion ?? 1);
    // ★ 世界状态缓存（同种子不重建）：把地形破坏/植被已采灌进 RasterMap（chunk 生成前）
    {
      const wst = loadWorldState(ctx.session.meta.seed);
      if (!wst) console.info(`[世界缓存] seed=${ctx.session.meta.seed} 无记录（首次进入或已清档）`);
      if (wst) {
        // ★ 恢复坑洞 + 地形记录（植被/晶体不入缓存：每天重建，资源可恢复）
        this.raster.importPersistState({
          levels: wst.levels, meteorBreaches: wst.meteorBreaches, roofDamage: wst.roofDamage, mapRecords: wst.mapRecords,
        });
        this.pendingWorldState = wst;
      }
    }
    // ★ 换天重置晶体采集量（2026-11-28 用户：晶体每天重置，不跨天缓存）
    this.raster.beginDay(ctx.day);
    this.entities = new EntityManager(this.physics, this.raster);

    // ---- ★ 地图流式管理器（地面刚体经 ChunkGroundHost 适配进实体系统） ----
    const groundHost: ChunkGroundHost = {
      createGround: (cx, cz, vertices, indices, bodyKind) => this.entities.create({
        // ★ 2026-11-07：kind 区分「地形（可挖）」与「结构件（台座 → 子弹反弹）」
        kind: bodyKind ?? 'ground',
        x: cx * CHUNK_SIZE + CHUNK_SIZE / 2, y: 0, z: cz * CHUNK_SIZE + CHUNK_SIZE / 2,
        physics: {
          type: 'fixed',
          options: { shape: { type: 'trimesh', vertices, indices } },
        },
      }).id,
      destroyGround: (id) => {
        this.entities.destroy(id);
      },
      // ★ 分区地面：首 cell 随实体创建（tileSlot 登记），其余分区挂同刚体（全同步）
      createGroundCells: (cx, cz, cells) => {
        if (cells.length === 0) return null;
        const first = cells[0];
        const e = this.entities.create({
          kind: 'ground',
          x: cx * CHUNK_SIZE + CHUNK_SIZE / 2, y: 0, z: cz * CHUNK_SIZE + CHUNK_SIZE / 2,
          physics: {
            type: 'fixed',
            options: {
              shape: { type: 'trimesh', vertices: first.vertices, indices: first.indices },
              tileSlot: first.slot,
            },
          },
        });
        const rb = e.rigidBody;
        if (rb) {
          for (let i = 1; i < cells.length; i++) {
            this.physics?.setTileCollider(rb.handle, cells[i].slot, cells[i].vertices, cells[i].indices);
          }
        }
        return e.id;
      },
      updateGroundCell: (id, slot, vertices, indices) => {
        const rb = this.entities.get(id)?.rigidBody;
        if (rb) this.physics?.setTileCollider(rb.handle, slot, vertices, indices);
      },
      // ★ 远处 chunk 封存：停用/恢复刚体（保留对象，回程零重建）
      setBodyEnabled: (id, enabled) => {const rb=this.entities.get(id)?.rigidBody;if(rb)this.physics?.setBodyEnabled(rb.handle,enabled);},
      // ★ 封存时把地形分区 collider 从物理世界摘掉（2026-12-12 内存取证）：
      //   分区 trimesh 在 Rapier 里约 0.5MB/个 × 9 分区 ≈ 5MB/chunk，
      //   而"玩家靠近才补建"的分区补建后从不回收 ⇒ 物理世界只增不减。
      //   刚体保留（句柄不丢），回程由 ChunkManager 逐分区重建。
      removeTileColliders: (id) => {const rb=this.entities.get(id)?.rigidBody;if(rb)this.physics?.removeTileColliders(rb.handle);},
      // ★ 封存锚点 = 舰船所在 chunk（2026-12-12 内存取证，用户定"只封存舰船周围"）：
      //   玩家走过、且不在舰船保留区的地方直接销毁 ⇒ 内存不随行走距离增长。
      parkAnchorChunk: () => {
        const s = this.ship?.position;
        if (!s) return null;
        return { cx: Math.floor(s.x / CHUNK_SIZE), cz: Math.floor(s.z / CHUNK_SIZE) };
      },
      // ★ 装饰物碰撞体：fixed cuboid（挡住玩家/子弹；y 为体积中心）
      //   ★ 同步登记 JS 空间索引（角色静态推挤不再走 rapier 查询）
      createPropBody: (x, y, z, r, h, rect) => {
        const id = this.entities.create({
          kind: rect?'structure':'decoration',
          x, y, z,
          physics: {
            type: 'fixed',
            options: {
              shape: { type: 'cuboid', hx: r, hy: h / 2, hz: rect?.hz??r },
              rotation:rect?{x:0,y:Math.sin(rect.yaw/2),z:0,w:Math.cos(rect.yaw/2)}:undefined,
              characterSurface:rect?'step':'block',
            },
          },
        }).id;
        return id;
      },
    };
    this.chunks = new ChunkManager(this.scene, this.raster, groundHost, {
      testChunk: ctx.debug?.testChunk ?? false,
      onChunkActivated: (cx, cz) => this.onChunkActivated(cx, cz),
    });
    this.sceneryPhysics=new SceneryPhysics(this.scene,this.entities,this.chunks);
    this.testChunk = ctx.debug?.testChunk ?? false;

    // ★ 航行期：地图两级构建的【粗加载】——大半径铺粗块（硬边/纯色/无物理/无水面/无装饰）
    this.chunks.setCoarseMode(true);
    // ★ 航行渲染：水面隐藏（不渲染水/不跑水面 FFT 着色）；
    //   云流体照常推进（2026-11-28 起，飞行时可看到并被机身速度搅动的云层）
    this.chunks.setWaterVisible(false);
    // ★ 环境基准复位（防上一局在舰内退出 → skyDome 还藏着）；
    //   phase 相关的其余副作用由下面的 setPhase('sail') 统一处理。
    this.envKind = 'world';
    renderManager.setEnvironment('world');

    // 每次出击从清晨出发，整次出击沿用离开基地时的实际累计抽数。
    renderManager.resetDay(undefined, ctx.session.gacha?.totalPulls ?? 0, ctx.day);
    sharedWaterMaterial.resetImpacts(); // ★ 清空落水扰动槽（防跨局残留）

    // ★ 出生点每天随机（2026-09-19）：由（主种子, 天数）确定性派生 → 同天重进同点
    const sp0 = dailySpawnPoint(ctx.session.meta.seed, ctx.day);
    const spawn = { x: sp0.x, z: sp0.z };
    if (ctx.session.ship) ctx.session.ship.position = { x: spawn.x, z: spawn.z };

    // ★ 每天出击满油 + 满血（2026-09-12 用户定调：船每天修满，与油同口径）
    if (ctx.session.ship) {
      ctx.session.ship.fuel = ctx.session.ship.fuelMax;
      ctx.session.ship.hp = ctx.session.ship.maxHp;
    }

    // ★ Boss 战判定（必须先于 bootstrap：直接按四维空间风格建图，避免整套重建）
    this.bossRun = !ctx.debug?.boss && !!ctx.session.outOfRun?.owned?.['priestess'] && !ctx.session.meta?.bossCleared;
    if (this.bossRun) this.chunks.setStyle(true);
    this.bossEntity = null;

    // ---- ★ 初始 chunk 数据环 + 出生区 3×3 强制构建（不等队列调度） ----
    // ★ 出生点周围的粗块由**地图预创建层**在进游戏时就铺好（见 MapPrewarm），
    //   这里由 ChunkManager 认领 → 进场即完整地形，不重复构建。
    this.chunks.bootstrap(spawn.x, spawn.z);

    // ★ 舰船：航行阶段可操控（停靠后转为静止受击目标，敌人索敌最优先）
    this.ship = new ShipEntity(this.entities, this.scene, ctx.session, spawn.x, spawn.z);
    this.setPhase('sail');        // ★ 含 BGM / 环境 / 飞行模式 / 昼夜解冻 / 粗块 / 水面
    this.shipDestroyed = false;
    this.flightCamInit = false;
    this.landing = null;
    this.landingTouchdown = false;
    this.planPrepKey = null;   // ★ 布置预计算键（世界初始化清空）
    this.takeoff = false;
    this.camBlend = null;
    landingCamera.shot = null;

    // ★ 主角
    this.protagonistAssetRef = ctx.protagonistAsset ?? null;
    this.player = new Player(this.entities, this.scene, ctx.protagonistAsset, {
      x: spawn.x, y: 0, z: spawn.z,
      animMap: PLAYER_ANIM_MAP,
      moveSpeed: PLAYER_MOVE_SPEED,
      facing: '后',
    });
    // ★ 航行期：角色隐藏 + 操作锁（停靠时落到安全出生点接管）
    this.player.controlLocked = true;

    // ★ 玩家专属每帧管线（《实体架构.md》§7）：效果/属性/复活收口，模式层只注入依赖
    //   （依赖项惰性求值：worldUIManager/ship 等稍后才建，闭包在调用时才读）
    this.playerPipeline = new PlayerPipeline({
      player: this.player,
      isStatsDirty: () => this.statsDirty,
      refreshStats: () => { this.statsDirty = false; this.refreshPlayerStats(); },
      markStatsDirty: () => { this.statsDirty = true; },
      setRespawnCountdown: (sec) => this.worldUIManager.setRespawnCountdown(sec),
      respawnPoint: () => this.ship?.position ?? this.spawnPoint,
      surfaceHeightAt: (x, z) => this.raster.surfaceHeightAt(x, z),
      snapCamera: (x, y, z) => this.cameraCtrl.snapTo(x, y, z),
      showFloating: (x, y, z, text, style) => this.showFloatingAt(x, y, z, text, style),
    });
    // ★ 每天出击重置：复活阶梯/倒计时归零（首死瞬间复活）
    this.playerPipeline.resetRun();
    // ★ 模式层下沉系统：入水表现 + 贴地/悬停/掉坑结算（行为与旧 WorldMode 私有方法一致）
    this.waterFx = new WaterFx(this.raster);
    this.charClamp = new CharacterClamp({
      onSnowStep:p=>this.regional?.step(p),
      raster: this.raster,
      player: this.player,
      clampVehicle: (d) => this.clampVehicle(d),
    });
    // ★ 投送落点预览（祖宗/城墙/墙）
    if (this.scene) this.deployPreview = new DeployPreview(this.scene,renderManager.fxRuntime);

    // ---- ★ 初始化业务逻辑层（共享模块） —— 必须先于战斗属性应用（装备属性汇总依赖 itemManager）----
    this.itemManager = new ItemManager(ctx.session);
    // ★ 注入效果执行用户：消耗品 buff 作用于玩家实体的效果队列
    this.itemManager.setEffectUser(this.player);
    this.buildingTool=new BuildingTool(this.raster,this.itemManager,text=>{
      const p=this.player.position;
      this.showFloatingAt(p.x,p.y+2,p.z,text,'pickup');
    },part=>{
      const i=this.playerCovers.indexOf(part);
      if(i>=0)this.playerCovers.splice(i,1);
      this.saveWorldStateNow();
      if(this.session)SaveSystem.save(this.session);
    });
    if(renderManager.fxRuntime){
      this.fieldFx=new FieldEffects(renderManager.fxRuntime,this.scene,()=>this.phase==='explore');
      this.supportZoneFx=new SupportZoneEffects(renderManager.fxRuntime,()=>{
        if(this.phase!=='explore'||!this.session||this.bossRun)return null;
        const centers:SupportZone[]=[];
        if(this.ship&&!this.shipDestroyed&&!isShipDestroyed(this.session))centers.push({id:'ship',position:this.ship.position,radius:sessionAllySupport(this.session).radius});
        for(const n of this.relay?.nodes??[])if(n.online)centers.push({id:n.id,position:n,radius:RELAY_SUPPORT_RADIUS});
        return centers;
      },(x,z,y)=>this.raster.surfaceHeightAtFor(x,z,y));
      this.itemManager.onFeedback=(event,id,source,point)=>this.fieldFx?.feedback(event,id,this.player.position,source,point);
    }
    // ★ 弹药栏绑定到存档（基地背包页与战场共用同一份；旧存档由 SaveSystem.sanitize 补格）
    this.quickSlots = this.itemManager.getAmmoSlots();
    this.craftingManager = new CraftingManager(ctx.session, this.itemManager, s => SaveSystem.save(s));
    this.interactionManager = new InteractionManager({
      session: ctx.session,
      itemManager: this.itemManager,
    });

    // ---- ★ 应用战斗属性：基础（存档原值）× 遗物（效果源）× 装备（效果源），统一走 EffectSystem ----
    this.refreshPlayerStats();
    // ★ 每次出击满血（上限含遗物/装备加成，不沿用上次剩余血量）
    this.player.hp = queryFinalStats(this.player).maxHp;

    // ★ 开局遗物管线（onRunStart 时机；多遗物多效果聚合）→ 普通物资默认进飞船仓库
    //   （用户定 2026-12-01：开局给的道具属于飞船物资）；**可放置的**（祖宗符/城墙/墙/无人机）
    //   仍优先玩家背包 —— 进图后要立刻能用到。飞船/背包满再依次回落。
    //   数量语义由各效果处理器决定（如 start_items：每件遗物 count × 拥有件数）
    //   ★ 落层策略统一在 ItemManager.grantItem（可放置→玩家背包优先，材料→飞船仓优先）
    for (const g of relicGrantsFor(ctx.session, RELIC_ITEM_CONFIG, 'onRunStart')) {
      this.itemManager.grantItem(g.itemId, g.count, 'relic_start');
    }

    // ---- ★ 死亡动画管线初始化 ----
    CharacterFxManager.init(this.scene, this.renderer);
    // ★ 每天预计算死亡特效池（换日释放旧池再建；同一天重复进战场零成本）
    prewarmDeathFxForDay((ctx.enemyAssets ?? []).map((e) => e.asset), ctx.session.meta.day);

    // ---- ★ 杂兵配置：唯一直源 = `config/enemyRoster.ts`（按 id 一一对应）----
    //   ★ 这里**不能**用"取模复用"（曾为 `MOB_BLUEPRINTS[i % 3]`）：
    //     素材一多，第 4 个之后的敌人会循环套用前三条数值 → 新敌人拿到错的 AI/血量/掉落。
    //   ★ 名册查不到只 warn + 回退，绝不中断（mobDefs 下标 = mobIndex，不能有空洞）。
    this.bossAsset = ctx.bossAsset ?? null;
    this.mobDefs = (ctx.enemyAssets ?? []).map(({ id, asset }) => {
      let spec = ENEMY_BY_ID.get(id);
      if (!spec) {
        console.warn(`[WorldMode] 敌军 "${id}" 未登记于 config/enemyRoster.ts → 回退 ${ENEMY_FALLBACK.id} 数值`);
        spec = ENEMY_FALLBACK;
      }
      return {
        id: spec.id, name: spec.name,
        asset,
        ai: spec.ai, hp: spec.hp, defense: spec.defense, attackPower: spec.attackPower,
        scale: spec.scale, collisionScale: spec.collisionScale,
        pack: spec.pack, weight: spec.weight, drops: spec.drops,
        // ★ 接地补偿：量出素材底透明余量（比例）× scale = 世界下沉量，再叠加名册手调
        groundSink: footSinkRatioOf(asset) * spec.scale + (spec.groundSink ?? 0),
        // ★ 空中层（2026-09-18）：名册 isAir/airAltitude → 玩法层装配；缺省高度取引擎兜底
        isAir: spec.isAir === true,
        airAltitude: spec.airAltitude ?? AIR_ALTITUDE_DEFAULT,
        // ★ 贴片朝向（2026-09-18）：缺省自动（无「后」帧 → billboard）
        billboard: spec.billboard,
        // ★ 步骤 7：名册 role/attackType 透传（同质编队/小队属性依据）
        role: spec.role,
        attackType: spec.attackType,
        // ★ 自爆标签（基类字段）
        suicide: spec.suicide,
        // ★ 步骤 7：编制模式 / 不降格 / 精英（名册透传）
        squadMode: spec.squadMode,
        noDemote: spec.noDemote, elite: spec.elite,
        // ★ 施工能力 / 逐兵种战术（与 role 解耦；名册透传）
        canBuild: spec.canBuild,
        tactics: spec.tactics,
      };
    });
    // ★ 采集物纹理图集注入（'plant' 渲染器消费；需在本帧任何 chunk 装配之前）
    for (const [key, asset] of Object.entries(ctx.plantAssets ?? {})) {
      setPropAtlas(key, asset);
    }
    // ★ 蜂群批量渲染（每兵种图集 + InstancedMesh；《敌人管线设计.md》§6）
    //   ★ 必须传接地补偿：L2 代理与 L3 实体口径不同会让"远看接地、近看悬空"
    this.swarm.buildBatch(
      this.scene!,
      this.mobDefs.map((d) => d.asset),
      this.mobDefs.map((d) => d.groundSink),
    );
    // ★ 蜂群回调（一次性绑定，避免每帧闭包分配）
    // ★ 命令器端口（造掩体/挖壕/地形脏/生成口）——新接线
    wireCommanderPorts({ data: this.swarm.data, spawner: this.spawner, raster: this.raster, mobDefs: this.mobDefs, entities: this.entities, scene: this.scene!, chunks: this.chunks, surfaceAt: (x, z) => this.deploySurfaceAt(x, z, 0), playerPos: () => ({ x: this.ship.position.x, z: this.ship.position.z }), actorPos:()=>({...this.player.position}), canSpawn: () => this.swarm.ledger.canSpawn() });
    // ★ 新引擎装配：LiveView → EngineBridge → 队长核 + 战术侧
    const guardSites=new ExplorationGuardSites(ctx.session,this.raster);
    this.engineWire = installEngineWiring({
      swarm: this.swarm, spawner: this.spawner, raster: this.raster, scene: this.scene!,
      entities: this.entities, chunks: this.chunks,
      enemies: () => this.enemies, mobDefs: () => this.mobDefs,
      player: () => ({...this.player.position}),
      ship: () => ({...this.ship.position}),
      surfaceAt: (x, z) => this.deploySurfaceAt(x, z, 0),
      explorationSites: now=>this.bossRun?[]:guardSites.scan(now,this.ship.position),
      boss:()=>this.bossRun,
    });
    // ★ 工事懒物化（rts 同口径）：buildCover 走 CoverLazy（近物化/远记数据）
    this.coverLazy = new CoverLazy((x, z, v, face) => {
      const ship = this.ship.position;
      buildEnemyCover(this.entities, this.scene!, x, this.raster.surfaceHeightAtFor(x, z, 0), z, v, this.swarm.data.defensePlan, face ?? { x: ship.x, z: ship.z });
    });
    this.swarm.data.buildCover = (x, z, v, face) => {
      const ship = this.ship.position;
      const cam = this.camera?.position ?? ship;
      this.coverLazy!.queueOrBuild(x, z, v, ship.x, ship.z, cam.x, cam.z, SWARM.COVER_LAZY_RADIUS, face);
    };
    // ★ 每防区敌人掩体数量（工兵上限的唯一统计口；用户定 2026-11-28）：
    //   存活实体（含读档恢复的）+ 懒物化待建全部计入 —— 达上限后该区只挖战壕，防实体爆炸。
    this.swarm.data.coverCountsBySector = () => {
      const counts = new Array<number>(FORTIFY_SECTORS).fill(0);
      const sx = this.ship.position.x, sz = this.ship.position.z;
      const add = (x: number, z: number): void => {
        let a = Math.atan2(z - sz, x - sx);
        if (a < 0) a += Math.PI * 2;
        counts[secOfAngle(a)]++;
      };
      forEachCover((c) => { if (c.owner === 'enemy' && c.hp > 0) add(c.position.x, c.position.z); });
      this.coverLazy?.forEachPending(add);
      return counts;
    };
    // ★ 爬坪到落点 → 强制重寻路（rts 口径）
    EnemyBase.climbLandedHook = (sid, uid) => this.swarm.forceRepathClimb(sid, uid);
    this.sepProbe = createRasterProbe(() => this.sepHintY);
    this.swarmHooks.tierPort = this.spawner;   // 升降格/回收唯一桥接（WorldSpawner 实现）
    this.swarmHooks.activeUnits = () => this.enemies;   // L3 编队 steer 的只读单位面
    this.swarmHooks.mobTactics = (mi) => this.mobDefs[mi]?.tactics ?? null;   // ★ 逐兵种战术表
    // ★ 升格判据（rts 口径）：相机视野内 → L3
    // ★★ 2026-11-07 架构重构：**与降格同源**（services/visibility.ts 的 shouldBeEntity）。
    //   旧实现：升格 = inView(NDC 投影 + 220m)，降格 = 距离 > 125m
    //     ⇒ 125~220m 带内两者结论相反 ⇒ 敌人反复升降 ⇒ 实体贴片与代理贴片交替出现
    //     ⇒ 「真身不知道在哪」+ 「一闪一闪」。
    //   现在：升格与降格共用同一个判据 + 滞回半径（PROMOTE 110 / DEMOTE 125）。
    this.swarmHooks.inView = (x: number, y: number, z: number): boolean => {
      const vis = this.vis;
      if (!vis) return false;
      // ★ y 由代理自己给（地面 = 脚底+1；空中 = 悬停高度+1）——别用地面高度判飞行兵
      return vis.shouldBeEntity(x, z, false, y);
    };
    // ★ 步骤 5：队长标记镜像（池侧选举/接任 → L3 实体）
    this.swarmHooks.onLeaderChanged = (uid, isLeader) => this.spawner.setLeaderFlag(uid, isLeader);
    // ★ 步骤 9b：命令/指令 → L3 实体（池侧写列；实体走 uid 映射推送）
    this.swarmHooks.onDirective = (uid, order, directive, until) =>
      this.spawner.applyOrderToEntity(uid, order, directive, until);
    // ★ 远程代理射击（真弹道；箭/法球按 skin 选池；源用 AGENT_SOURCE 与代理近战同口径）
    this.swarmHooks.onAgentRanged = (_tk, dmg, x, z, tx, tz, skin, speed, life, spread,oy,aimY) => {
      let dx = tx - x, dy = aimY - oy, dz = tz - z;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len; dy /= len; dz /= len;
      // ★ 散布：远距掩护性散射（不指望准）/ 近距精准（spread ≈ 0）
      if (spread > 0) {
        const s = { x: dx, y: dy, z: dz };
        scatterDir(s, spread);
        dx = s.x; dy = s.y; dz = s.z;
      }
      this.aiCtx.attack({
        type: 'projectile',
        source: AGENT_SOURCE,
        x: x + dx * 0.7, y: oy + dy * 0.7, z: z + dz * 0.7,
        dirX: dx, dirY: dy, dirZ: dz,
        speed, camp: 'enemy', lifetime: life, damage: dmg,
        bulletSkin: skin === 1 ? 'fireball' : 'arrow',
      });
    };
    this.swarmHooks.melee = (tk,dmg,x,z,y,range) => this.spawner.agentMelee(tk,dmg,x,z,y,range);
    this.swarmHooks.shipMeleeDistance=(x,y,z)=>shipHullDistance({x,y,z},this.ship.position,this.ship.headingValue);
    this.swarmHooks.nearestTaunt = (x,z,y) => this.spawner.nearestTauntSentinel(x,z,y);
    this.swarmHooks.onAgentKilled = (mobIndex, x, y, z) => this.onAgentKilled(mobIndex, x, y, z);
    this.swarmHooks.onAgentDetonated = (x,y,z,power) => this.bomberBursts.enqueue('fuse',x,y,z,power);
    // ★ 代理真离场（击杀/回收；升格换载体不触发）→ 对象仓同 uid 冻结副本已成孤儿：立即回收
    this.swarmHooks.onAgentRemoved = (uid) => this.spawner.dropStashByUid(uid);
    // ★ 友军世界端口（一次性注入所有友军；替代逐个体的 6 个回调）
    allySystem.setWorldPort({
      playerSelection:()=>this.playerAim.locked,
      rangedAttack: (from, target) => this.fireSentinelShot(from, target),
      attackDamage: from=>this.allyAttackDamage(from),
      supportAura: from=>this.allySupportAura(from),
      findAgentTarget: (x, z, r) => this.swarm.nearestAgentIndex(x, z, r),
      agentPosOf: (i) => (
        this.swarm.agentAlive(i)
          ? { x: this.swarm.agentX(i), y: this.swarm.agentY(i), z: this.swarm.agentZ(i) }
          : null
      ),
      rangedAgentAttack: (from, i) => this.fireSentinelShotAtAgent(from,i),
      mineAttack: (from) => this.sentinelMine(from),
    });
    // ★ P0 压测：?enemies=N → 开局在玩家周围 40~120m 铺 N 只代理（基线度量用）
    this.debugEnemyStress = ctx.debug?.enemyStress ?? 0;
    if (this.debugEnemyStress > 0) this.spawner.spawnStressAgents(this.debugEnemyStress);
    // ★ 出生 chunk 不刷怪（自己的 chunk 留给玩家出生/回城安全区）
    this.spawnChunkKey = chunkKeyOf(
      Math.floor(spawn.x / CHUNK_SIZE),
      Math.floor(spawn.z / CHUNK_SIZE),
    );
    // ★ P4：波次由导演控制（威胁预算 + 节奏；不再双计时器硬刷）

    // ---- 相机 ----
    this.cameraCtrl = new CameraController(this.camera);

    // ---- ★ 战斗导演（监听 damage/killed 事件编排打击反馈） ----
    this.director = new CombatDirector(this.cameraCtrl);

    // ---- ★ UI 层（世界专属） ----
    this.worldUIManager = new WorldUIManager(
      ctx.session, this.itemManager, this.interactionManager, this.raster, spawn,
      this.pendingWorldState?.explored ?? null,
    );
    this.worldUIManager.setContextInteraction(manual=>{if(this.binding instanceof TouchBinding)this.binding.requestInteract(manual);});
    if (!this.bossRun) this.relay = new RelayEncounter(ctx.scene, ctx.session, this.raster, this.spawner, this.entities,
      this.player, text => this.worldUIManager.showNotice(text, 5),()=>this.drones,renderManager.fxRuntime??undefined);
    if (!this.bossRun) this.chests = new ChestEncounter(ctx.scene, ctx.session, this.raster, this.itemManager, this.entities,
      this.player, text => this.worldUIManager.showNotice(text, 9),g=>this.onDialogueGrant(g));
    if (!this.bossRun) this.regional=new RegionalEncounter({
      scene:ctx.scene,player:this.player,raster:this.raster,entities:this.entities,swarm:this.swarm,
      chunks:this.chunks,host:groundHost,fires:this.landingFire.fires,
      notice:(text,seconds)=>this.worldUIManager.showNotice(text,seconds),
    });
    if (!this.bossRun) this.disasters = new DisasterEncounter({
      nearHeater:(x,y,z)=>this.regional?.nearHeater(x,y,z)??false,
      session:ctx.session, scene:ctx.scene, player:this.player, ship:this.ship, entities:this.entities,
      swarm:this.swarm, raster:this.raster, chunks:this.chunks, fires:this.landingFire.fires, spellWalls:this.spellWalls,
      notice:(text,seconds)=>this.worldUIManager.showNotice(text,seconds),
      flash:strength=>this.worldUIManager.flashExplosion(strength), saveWorld:()=>this.saveWorldStateNow(),
    });
    // ★ 地图标记增删 → 世界状态立即落盘（永久化存储：不放 15s 窗口里赌）
    this.worldUIManager.onMapChanged = () => this.saveWorldStateNow();
    // ★ 属性面板实时数据源（含限时 buff/遗物变化的最终属性）
    this.worldUIManager.setPlayerStatsProvider(() => queryFinalStats(this.player));
    // ★ 共享图标服务（背包/加工台同一份）
    this.iconRegistry = new ItemIconRegistry(this.itemManager);
    this.worldUIManager.setIconRegistry(this.iconRegistry);
    // ★ 飞船仓库可见性（用户定 2026-12-01）：舰内 / 航行中 = 在船上；探索期需在舰船附近。
    //   不满足时背包只出现玩家层（转移选项随之消失）。
    this.worldUIManager.setShipStashProvider(() => {
      if (this.phase === 'interior' || this.phase === 'sail') return true;
      const s = this.ship?.position;
      const p = this.player?.position;
      if (!s || !p) return false;
      return (p.x - s.x) ** 2 + (p.z - s.z) ** 2 <= WorldMode.REBOARD_RADIUS ** 2;
    });
    // ★ 战斗节奏导演：日节律（平时少量游荡 / 每天 1~2 波大举进攻）+ 预警播报 + 按天强化
    this.directorHooks.onWarning = (sec, label) => {
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      const tier = this.difficulty?.tier ?? null;
      this.worldUIManager.setAssaultBanner(
        `【预警】敌军来袭倒计时 ${mm}:${ss}　目标：${label}${tier ? `　敌军攻势：${tier.label}` : ''}　请做好准备`, true,
      );
    };
    this.directorHooks.onAssault = (label) => {
      this.worldUIManager.setAssaultBanner(`敌军来袭！目标：${label}`, true);
      this.showFloatingAt(this.player.position.x, this.player.position.y + 2.4, this.player.position.z, '敌军来袭', 'crit');
    };
    this.directorHooks.onClear = () => {
      this.worldUIManager.setAssaultBanner(null);
    };
    this.spawner.refreshDifficulty();
    this.swarmDirector.beginDay(this.directorHooks);
    // ★ 蜂群账本（引擎直管）：换日 → 引擎按威胁预计算总数并清零；同日再出击 → 存档镜像回灌
    const dp = ctx.session.dayProgress;
    if (dp.everDeparted !== ctx.session.meta.day || !dp.enemies) {
      dp.everDeparted = ctx.session.meta.day;
      dp.enemies = { total: 0, spawned: 0, alive: 0, kills: 0, recalled: 0 };
      if (this.difficulty) this.swarm.ledger.beginDay(this.difficulty);
    } else {
      const e = dp.enemies;
      this.swarm.ledger.seed({
        total: e.total ?? 0, spawned: e.spawned ?? 0, alive: e.alive ?? -1,
        kills: e.kills ?? 0, recalled: e.recalled ?? 0, eliteDeployed: e.eliteDeployed,
      });
      // 旧存档迁移 / 威胁晚到：总数缺失 → 引擎补算（幂等）
      if (this.swarm.ledger.total <= 0 && this.difficulty) this.swarm.ledger.beginDay(this.difficulty);
      else if (this.difficulty) this.swarm.ledger.raiseTotal(this.difficulty.dailyTotal);
    }
    // ★ 遗物局内周期补给（祖宗发射器等）：每间隔补 1，多件缩短间隔
    this.timedRelics = relicTimedFor(ctx.session, RELIC_ITEM_CONFIG)
      .map((g) => ({ itemId: g.itemId, interval: g.interval, timer: 0 }));
    // ★ 事件 / 对话（用户定调：事件属于基地与战斗；探索期刷 NPC + 舰内固定位）
    this.eventSystem = new EventSystem(ctx.session, 10007);
    this.dialogueView = new DialogueView(document.body);
    this.dialogue = new DialogueSystem({
      session: ctx.session,
      itemManager: this.itemManager,
      view: this.dialogueView,
      // ★ 对话给东西要上屏（访客/事件送物资、遗物 → 右上角"获得物品"播报）
      onGrant: (g) => this.onDialogueGrant(g),
      // ★ 鼠标解锁（用户定 2026-10-27）：进对话**立即**释放指针锁定，对话期间
      //   点到对话框以外的画布也不再重新锁定；关闭后交回每帧轮询决定是否恢复。
      onOpen: () => {
        this.binding?.setLockSuspended(true);
        if(this.phase==='explore')this.worldUIManager.setCombatHudVisible(false);
      },
      onLine: (speaker) => {
        const v=this.pendingVisitor;
        if (!v || speaker!==v.def.name) return;
        if (this.phase==='interior') this.shipInterior?.advanceDialogueExpression();
        else v.advanceDialogueExpression();
      },
      onClose: () => {
        this.shipInterior?.endDialogueExpression();
        this.pendingVisitor?.setDialogueTalking(false);
        this.talkShot.end();
        this.binding?.setLockSuspended(this.phase==='interior');
        if(this.phase==='explore')this.worldUIManager.setCombatHudVisible(true);
      },
      onEnd: (eventId,action) => {
        if (eventId) {
          this.eventSystem.complete(eventId);
          SaveSystem.save(ctx.session);
        }
        // ★ 小游戏请求（对话以 flag 点名要开哪局）：开了就直接返回 ——
        //   访客**暂不离舰**、玩家**保持锁定**，等结果对话播完再走下面的收尾。
        if (tryStartPrintingFromFlags(ctx.session, this.itemManager, this.iconRegistry,
          tree => this.dialogue.start(tree), g => this.onDialogueGrant(g))) {
          this.binding?.setLockSuspended(true);
          return;
        }
        if (this.tryStartMiniGameFromFlags(ctx.session)) return;
        // 通用支线空间入口：对话/事件以 action='space:<id>' 直接进入任意已注册战场子空间。
        const requestedSpace = action === 'rabbit_dps' ? 'rabbit_field'
          : (typeof action === 'string' && action.startsWith('space:') ? action.slice(6) : null);
        if (requestedSpace && !this.pendingVisitor) {
          if (this.openBattlefieldSpace(requestedSpace, null)) return;
        }
        if (action === 'open_jurassic_portal' && !this.pendingVisitor) {
          this.player.controlLocked = false;
          const sp = this.ship?.position ?? this.player.position;
          if (!this.netherPortal) this.placeNetherPortal(sp.x, sp.z);
          this.worldUIManager?.showNotice('地狱传送门已显现：走进紫色传送门前往侏罗纪', 9);
          return;
        }
        if (this.phase === 'explore') this.player.controlLocked = false;
        // 事件完成 → 消耗该 NPC；舰内则刷新固定位（once/冷却生效）
        if (this.pendingNpc) {
          this.pendingNpc.dispose();
          const i = this.npcs.indexOf(this.pendingNpc);
          if (i >= 0) this.npcs.splice(i, 1);
          this.pendingNpc = null;
        }
        // ★ 访客对话收尾：途中 → 继续赶路；舰内 → 道别离舰（移出名册 + 清到访提示）
        if (this.pendingVisitor) {
          const v = this.pendingVisitor;
          this.pendingVisitor = null;
          // 对话点名的战场子空间：rabbit_dps = 兔头检测场；space:<id> = 任意已注册支线空间。
          const spaceId = action === 'rabbit_dps' ? 'rabbit_field'
            : (typeof action === 'string' && action.startsWith('space:') ? action.slice(6) : null);
          if (spaceId) {
            v.setPaused(false);
            const asset = v.def.id === 'tutou' ? v.anim?.source ?? null : null;
            if (this.openBattlefieldSpace(spaceId, asset)) return;
          }
          if (action === 'open_jurassic_portal') {
            // 岷叔的时光机：生成/启用大世界地狱传送门，走进去前往侏罗纪。
            v.setPaused(false);
            this.player.controlLocked = false;
            const sp = this.ship?.position ?? this.player.position;
            if (!this.netherPortal) this.placeNetherPortal(sp.x, sp.z);
            this.worldUIManager?.showNotice('地狱传送门已显现：走进紫色传送门前往侏罗纪', 9);
            return;
          }
          if (action === 'dismiss') {
            this.visitorManager?.dismiss(v);
            if ((this.visitorManager?.insiders.length ?? 0) === 0) this.worldUIManager.clearVisitorNotice();
            if (this.shipInterior) this.applyShipInteriorEvents(this.shipInterior);
            return;
          }
          if (v.def.id==='tutou' && action==='stay') {
            // 暂缓仍可交谈。
            v.setPaused(false);
            return;
          }
          if (v.visitPhase === 'approaching' && !v.def.leaveAfterDialogue && !v.roomResident) {
            v.setPaused(false);
          } else {
            this.visitorManager?.dismiss(v);
            if ((this.visitorManager?.insiders.length ?? 0) === 0) {
              this.worldUIManager.clearVisitorNotice();
            }
          }
        }
        if (this.shipInterior) {
          // ★ 访客增减后重建交互站列表（功能站 + 交谈站一并重算）
          this.applyShipInteriorEvents(this.shipInterior);
        }
      },
    });
    // ★ 访客系统：每天 1~2 名访客向舰船行进（首次探索帧生成；位置取当前停靠点）
    this.curDay = ctx.day;
    this.visitorsSpawned = false;
    this.nearbyVisitor = null;
    this.pendingVisitor = null;
    this.visitorManager = new VisitorManager({
      session: ctx.session,
      entities: this.entities,
      scene: this.scene,
      getShipPosition: () => this.ship?.position ?? null,
      getCameraFrame: () => this.cameraCtrl.getFrame(),
      onArrive: (v) => {
        // 进舰（房间）提示：金色横幅 + 现场飘字
        this.worldUIManager.showVisitorNotice('神秘访客已到访，快回舰船内看看吧！');
        this.showFloatingAt(v.position.x, v.position.y + 2.6, v.position.z, '已登舰', 'heal');
      },
      onFlee: (v) => {
        this.showFloatingAt(v.position.x, v.position.y + 2.2, v.position.z, '访客被吓跑了', 'miss');
      },
    });
    // ★ 弹药栏切换：点击/按键切换当前弹药（攻击键发射）
    this.worldUIManager.setAmmoSelector((index) => { this.selectQuickSlot(index); });
    // ★ 背包页的弹药栏端口（用户定 2026-12-14）：6 格内容读写 + 手动移出
    this.worldUIManager.setQuickSlotPort({
      list: () => this.itemManager.getAmmoSlots(),
      canPut: (id) => this.isQuickSlotItem(id),
      putAt: (i, id) => {
        if (!this.itemManager.putAmmoSlot(i, id)) return;
        // 手动放入 = 认定为已装配（记录写进存档：基地里移出后出击也不会被自动塞回）
        this.itemManager.markAmmoKnown(id);
        this._uiAmmo = this.buildQuickSlots();
      },
      clearAt: (i) => {
        const id = this.itemManager.getAmmoSlots()[i] ?? null;
        if (!this.itemManager.clearAmmoSlot(i)) return;
        if (id) this.itemManager.markAmmoKnown(id);   // 手动移出 → 不自动塞回
        this._uiAmmo = this.buildQuickSlots();
      },
    });
    // ★ 航行期：停靠按钮（F 键同义）+ 隐藏战斗 HUD（停靠后才绘制）
    this.worldUIManager.setDockButton(() => this.requestDock(false));
    this.worldUIManager.setDockButtonVisible(true);
    this.worldUIManager.setCombatHudVisible(false);
    // ★ boss4D 玩家专属：真实落地模式（每次跳跃必须踩实地面，禁止悬空穿/悬浮连跳）
    this.player.controller.requireRealLanding = this.chunks.isBoss4D;

    // ---- 子弹池 ----
    this.bullets = new BulletManager(
      this.entities, this.scene,
      // ★ 2026-12-08：子弹改为**命中反弹、不清除**（用户定）⇒ 槽位只在**寿命到期**时归还
      //   （PLAYER_BULLET_LIFETIME = 3s）⇒ 池必须能装下"3 秒内的连射量"，否则会打空。
      //   10 → 24（≈8 发/秒 × 3s）。刚体很便宜（Rapier kinematic/dynamic 球体）。
      ctx.bulletAsset ?? createSolidBulletAsset(), 24,
      this.renderer,
      ctx.hitEffectAsset?.hitEffects ?? [],
      // ★ 命中解析层入口：每次碰撞开始，所有命中（敌人 / 装饰物 / 地块）都进这里分类结算
      (payload) => this.combatSystem.resolveBulletHit(payload),
      { shots:this.fieldFx?.gun('player') },
    );
    // ★ 敌方弹道池（程序化箭矢；细长弹体 → baseWidth 给小数，否则 4 倍长的方片）
    this.enemyBullets = new BulletManager(
      this.entities, this.scene,
      createArrowAsset(), 8,
      this.renderer,
      ctx.hitEffectAsset?.hitEffects ?? [],
      (payload) => this.combatSystem.resolveBulletHit(payload),
      { baseWidth: ARROW_BASE_WIDTH, shots:this.fieldFx?.gun('arrow') },
    );
    // ★ 敌方法球池（术士；正方形纹理 → 世界尺寸 = baseWidth 见方）
    //   ★ 2026-11-30 重做战争术士弹道：平面纹理三角拆分（顶点尾焰摆动）
    //     + 一份共享流体烟雾尾迹（全池子弹共用，见 SharedSmokeTrail）
    this.enemyBolts = new BulletManager(
      this.entities, this.scene,
      createFireballAsset(), 12,   // ★ 6 → 12：火球命中玩家后是**弹开**（不清除），
      //   槽位只在寿命到期（3s）归还 ⇒ 6 颗会被"齐射"瞬间占满 ⇒ 术士直接停火
      this.renderer,
      ctx.hitEffectAsset?.hitEffects ?? [],
      (payload) => this.combatSystem.resolveBulletHit(payload),
      { baseWidth: FIREBALL_BASE_WIDTH, flameDeform: true, smokeTrail: true, shots:this.fieldFx?.gun('fireball') },
    );
    // ★ 炮台子弹池（2026-12-14 用户定调：紫色子弹 + 粉色命中特效）
    //   · 弹体 = 程序化紫色光点（正方形纹理 → 世界尺寸 = baseWidth 见方）
    //   · 命中走统一的炮台裂电单体，实体、代理和地形共用同一入口。
    //   · camp = ally：与玩家/友军同队互免（BulletEntity.onCollision 唯一真源）
    this.turretBullets = new BulletManager(
      this.entities, this.scene,
      createSolidBulletAsset(64, 0.78, 0.9, 0.62), 24,
      this.renderer,
      [],
      (payload) => this.combatSystem.resolveBulletHit(payload),
      { baseWidth: TURRET_BULLET_WIDTH, shots:this.fieldFx?.gun('turret') },
    );
    this.turretImpacts = new TurretImpactFx(this.scene);
    this.unregisterWorldFx=renderManager.fxRuntime?.registerWorldPresentation((dt,camera,frame)=>{
      this.turretImpacts?.update(dt,camera,frame);
      CharacterFxManager.update(dt,camera,frame);
    },pass=>this.turretImpacts?.prewarm(pass))??null;
    // ★ 击中特效：进战场预热图集 + 出击天数变了换一组（详见 HitFxWarmup）
    ensureHitFxForDay(renderManager.fxRuntime, ctx.hitEffectAsset?.hitEffects ?? [], ctx.session.meta.day);

    // ★ 地形/侧壁 shader program 异步预热（修落地卡顿）：
    //   顶面 46KB / 侧壁 43KB 片元着色器首次编译需 5~6 秒，航行期不渲染细化地形
    //   → 首次渲染就落在落地那一帧 → three 同步查 ACTIVE_UNIFORMS → 主线程死等
    //   → 落地单帧冻结 12 秒（实测 longtask 15727ms）。
    //   这里提前用 compileAsync 让驱动在后台线程编译；编译完成前**保持粗块**
    //   （用户定调：落地粗块无所谓），就绪后自动切精细。
    //   ★ 必须在基地模式退出后调用（基地往同一 scene 加了 4 盏灯 → 灯光数不同
    //     → program 缓存键不同 → 预热失效）。
    this.chunks.closeFineGate();
    // ★ 2026-11-14 实测：此处**不能**延后。推后预热会让首帧真实渲染现场编译更多
    //   材质变体（enter 436ms → 1132ms）。保留同步 compileAsync：编译本就有硬成本，
    //   放在这里至少 compileAsync 走驱动并行、且预热的是与实战同键的 program。
    prewarmTerrainPrograms(this.renderer!, this.scene, this.camera!);
    // ★ 房间/太空材质不再单独预热（2026-07-13 用户定："基地性能开销很小，预热不预热没意义"）：
    //   真正治本的是**材质共享**（three 0.185 每材质实例一个 shaderID ⇒ 多实例 = 多 program
    //   = 多次驱动编译）—— 见 RoomDecor.createDecorMats / SpaceBackdrop 的模块级共享。
    void terrainProgramsReady().then(() => this.chunks.openFineGate());
    // ★ 2026-11-14 诊断（按 F 卡死取证）：本机 KHR_parallel_shader_compile 不支持
    //   → compileAsync 退化为同步。这里记录进场时的 program 数，落地时再打印一次，
    //   两个数字相同 = 落地没有新编译；涨了 = 有新变体（预热键不匹配）。
    console.info('[shader] 进场 programs =', this.renderer!.info.programs?.length);
    enterProgramNames = (this.renderer!.info.programs ?? []).map((p) => p.name);

    // ★ 命中解析层（P5）：子弹命中/代理命中的唯一结算入口（掉落/友军/水面由本类注入）
    if (!this.bossRun) this.night = new NightEncounter({
      scene:this.scene, camera:this.camera, entities:this.entities, player:this.player, ship:this.ship,
      raster:this.raster, swarm:this.swarm, spawner:this.spawner, ui:this.worldUIManager,
      enemyShots:[this.enemyBullets,this.enemyBolts], difficulty:()=>this.difficulty,
      frameEntrance:(at,height)=>this.cameraCtrl.frameSubject(this.player.position,at,height),
      clearPending:()=>{ this.bomberBursts.clear(); this.coverLazy?.clear(); this.playerAim.clear(); },
      resumeDay:()=>this.planDefence(this.ship.position),
    });
    this.combatSystem = new CombatSystem({
      physics: this.physics,
      swarm: this.swarm,
      enemies: () => this.combatants,   // ★ LOD 兜底：可见但刚体未启用的实体
      vis: () => this.vis,           // ★ 统一可见性（锁定/命中/批量渲染同源）
      bullets: this.bullets,
      // ★ 全部子弹池（地形兜底扫掠用；玩家/友军/敌方弹走同一条判据）
      allBulletPools: [this.bullets, this.enemyBullets, this.enemyBolts, this.turretBullets],
      onGroundBreach:p=>this.regional?.breach(p.x,p.z,p.y),
      onSnowContact:(a,b,impact)=>this.regional?.snowContact(a,b,impact),
      onSceneContact: (from,to) => {
        this.landingFire.fires.touch(from,to);
        this.regional?.onShot(from,to);
      },
      chunks: this.chunks,
      spawnSentinelAt: (x, z, y) => this.spawnSentinelAt(x, z, y),
      spawnItemDrops: (impact) => this.spawnItemDrops(impact),
      agitateWaterNear: (x, z, fromPlayer) => this.waterFx.agitateNear(x, z, 0.6, fromPlayer),
      showAgentDamage: (x, y, z, dmg) => this.showFloatingAt(x, y, z, String(dmg), 'normal'),
      // ★ 地形高度采样（数据层唯一真源；角色贴地走同一份高度场）
      //   未加载的 chunk → null（判为未知，不判命中）
      terrainHeightAt: (x, z) => {
        const cx = Math.floor(x / CHUNK_SIZE);
        const cz = Math.floor(z / CHUNK_SIZE);
        if (!this.raster.getChunkData(cx, cz)) return null;
        return this.raster.baseSurfaceHeightAt(x, z);
      },
    });
    // ★ 路由：敌方弹按 `bulletSkin` 选池（箭 / 法球）；其余（玩家/友军）→ 玩家池
    this.aiCtx.attack = (opts) => {
      if (opts.type === 'aoe' && opts.camp === 'enemy') {
        if(opts.bomber)this.chunks.vegetation.blast(opts);
        renderManager.fxRuntime?.spawn({ kind: 'explosion', x: opts.x, y: opts.y, z: opts.z, radius: opts.radius });
        // ★ 近处爆炸：全屏橙白闪（随距离衰减）
        const pp = this.player.position;
        const dx = opts.x - pp.x, dz = opts.z - pp.z;
        const d = Math.hypot(dx, dz);
        if (d < 18) this.worldUIManager?.flashExplosion((1 - d / 18) * .32);
      }
      if (opts.type === 'projectile' && opts.camp === 'enemy') {
        // ★ 敌掩体非孔部分：背面豁免敌弹（方向判定；用户定 2026-09-29）
        //   源位置缺失（如池代理）→ 退弹出生点
        const sp = (opts.source as { position?: { x: number; z: number } } | undefined)?.position;
        (opts as { ignoreOwnCovers?: boolean }).ignoreOwnCovers =
          !ownCoverBlocksFrom(sp?.x ?? opts.x, sp?.z ?? opts.z, opts.dirX, opts.dirZ, 'enemy');
        executeAttack(
          this.entities,
          opts.bulletSkin === 'fireball' ? this.enemyBolts : this.enemyBullets,
          opts,
        );
        return;
      }
      if (opts.type === 'projectile') {
        // ★ 城墙背面豁免玩家弹（方向判定；用户定 2026-09-29）；源缺失→退弹出生点
        const sp = (opts.source as { position?: { x: number; z: number } } | undefined)?.position;
        (opts as { ignoreOwnCovers?: boolean }).ignoreOwnCovers =
          !ownCoverBlocksFrom(sp?.x ?? opts.x, sp?.z ?? opts.z, opts.dirX, opts.dirZ, 'player');
      }
      executeAttack(this.entities, this.bullets, opts);
    };
    // ★ 敌人索敌优先级队列：祖宗（吸仇恨）＞ 玩家 ＞ 一般友军（无人机）
    this.aiCtx.targetCandidates = (e) => this.enemyTargetCandidates(e);
    this.aiCtx.attackDesire=(e)=>this.bossRun?1:this.swarm.attackDesireFor(e.swarmUid);

    // ---- ★ 战斗道具播放：装备贴片（挂主角 mesh） ----
    this.combatItems = new CombatItemController(
      ctx.session,
      this.scene,
      this.player.rendererMesh
        ?? (() => { const o = new THREE.Object3D(); this.scene!.add(o); return o; })(),
      () => this.player.facing,
      () => this.player.controller.anim.currentFrameName(),
    );
    this.combatItems.syncLoadout();

    // ★ 友军播放注册表：可露希尔的无人机 → 空中的 DroneEntity（跟随/攻击/损毁回收）
    allyPlaybackRegistry.set(DRONE_ITEM, {
      kind: 'drone',
      spawn: ({ itemId, slotIndex, spawnDroneNearPlayer }) => spawnDroneNearPlayer(slotIndex, itemId),
    });

    // ---- ★ 无人机素材（特效包优先；道具召唤用） ----
    this.droneAsset = ctx.droneAsset ?? null;
    // ★ 祖宗素材（缺省回退无人机素材 → 美术到位前管线可跑）
    this.sentinelAsset = ctx.sentinelAsset ?? null;
    // ★ 炮台素材（洗衣机 + 吹风机；缺失时无法放置，会给出提示）
    this.turretAsset = ctx.turretAsset ?? null;
    // ★ 友军部署推迟到停靠（航行操船期不绘制友军；停靠/出舱时 syncSlotAllies 全量同步）

    // ---- ★ 调试：F9 回读最终绘制颜色（游标指向像素 + 中心网格；诊断警示贴画偏色用） ----
    const onF9 = (e: KeyboardEvent) => {
      if (e.key !== 'F9' || !this.renderer || !this.renderer.domElement) return;
      // ★ 不在 keydown 里直接 readPixels——three 默认缓冲已 swap，会读到全 0；
      //   置位后由本帧 render() 末尾在 render 紧后同步读。
      this._pendingReadback = true;
    };
    window.addEventListener('keydown', onF9);
    this._f9Handler = onF9;

    // ---- ★ 订阅伤害事件，显示浮动数字 ----
    //   ★ 2026-09-11：改静态 import 同步注册——原先动态 import().then 存在竞态：
    //   enter() 后立刻 exit() 时 promise resolve 晚于 exit → 订阅悬空、跨局累积
    this.damageUnsub = eventBus.on('damage', (payload) => {
      const target = payload.target;
      const pos = target.position;
      // ★ 遗物伤害时机管线：玩家受伤 / 造成伤害（与显示 LOD 无关，先派发再显示）
      if (this.session) {
        const kind = target.entity.kind;
        // ★ 舰船受击不算"造成/受到伤害"遗物时机（伤害由 ShipState 结算）
        if (kind !== 'ship' && (kind === 'player' || payload.source !== null)) {
          dispatchRelicEvent(this.session, RELIC_ITEM_CONFIG, kind === 'player' ? 'onDamageTaken' : 'onDamageDealt', {
            damage: payload.damage, crit: payload.crit, blocked: payload.blocked, dodged: payload.dodged,
          });
        }
      }
      // ★ 伤害显示 LOD：距相机 >20m 不显示（近战/远射数字只在眼前出现，不刷屏）
      //   ★ 例外：主角自己的攻击（子弹多为远距离命中）不受此限，保证打击反馈
      if (payload.source?.camp !== 'player') {
        const camP = this.camera!.position;
        const dx = pos.x - camP.x, dz = pos.z - camP.z;
        if (dx * dx + dz * dz > 20 * 20) return;
      }
      // 将世界坐标投影到屏幕
      const vec = new THREE.Vector3(pos.x, pos.y + 1.0, pos.z);
      vec.project(this.camera!);
      const x = (vec.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-vec.y * 0.5 + 0.5) * window.innerHeight - (payload.type === 'dawn_burst' ? 26 : 0);
      // 只显示实际造成的伤害（大于0），并且没有被闪避/格挡免疫
      if (payload.damage > 0) {
        const friendly = target === this.player || target.camp === 'ally' || target.camp === 'player';
        const type = friendly ? 'hurt' : payload.crit ? 'crit' : 'normal';
        this.worldUIManager.showFloatingText(x, y - 30, friendly ? `−${payload.damage}` : String(payload.damage), type);
      } else if (payload.dodged) {
        this.worldUIManager.showFloatingText(x, y - 30, '闪避', 'miss');
      } else if (payload.blocked) {
        this.worldUIManager.showFloatingText(x, y - 30, '格挡', 'block');
      }
    });
    // ★ 击杀结算：无人机与杂兵分流（无人机损毁 = 清空槽位 + 从编队移除）
    this.killedUnsub = eventBus.on('killed', (payload) => {
      // ★ 玩家死亡：累计永久死亡次数（遗物"每次死亡全属性 +5%"的驱动）
      if (payload.target === this.player) {
        const s = this.session;
        if (!s) return;
        s.meta.deaths = (s.meta.deaths ?? 0) + 1;
        // ★ 遗物死亡时机管线
        dispatchRelicEvent(s, RELIC_ITEM_CONFIG, 'onPlayerDeath', {});
        // ★ 复活倒计时 + 属性标脏（管线收口：PlayerPipeline）
        this.playerPipeline.onPlayerDeath();
        return; // 玩家不算杂兵、不掉落
      }
      const drone = payload.target as AllyBase;
      if (allySystem.remove(drone)) {
        // ★ 无人机损毁 = 彻底没了（2026-09-13 用户定调：不再有残骸/维修）
        if (drone.slotIndex >= 0) this.itemManager?.clearSlot(drone.slotIndex);
        // ★ 炮台（洗衣机/吹风机/合体）损毁：不返还道具，只报损毁
        const label = drone instanceof TurretAlly ? `${TURRET_CONFIG[drone.kind].name}损毁` : '无人机损毁';
        this.showFloatingAt(drone.position.x, drone.position.y, drone.position.z, label, 'crit');
        return; // 不参与杂兵掉落结算
      }
      if (this.night?.killed(payload.target)) return;
      const enemy = payload.target as EnemyBase;
      if (enemy.suicide) {
        const {x,y,z}=enemy.position;
        this.bomberBursts.enqueue('destroyed',x,y,z,enemy.attackPower);
      }
      // ★ 击败普瑞赛斯 = 通关
      if (enemy === this.bossEntity) {
        this.bossEntity = null;
        this.spawner.onBossDefeated(this.practicePriestess);
        this.practicePriestess = false;
      }
      const raider = this.swarm.raidTarget(enemy.swarmUid);
      if (!raider) this.rollEnemyDrops(enemy);
      const idx = this.enemies.indexOf(enemy);
      if (idx !== -1) this.enemies.splice(idx, 1);
      // ★ 步骤 9：实体阵亡 → uid 注销 + 小队注销（全灭才上报；单人只下调评分）
      this.spawner.forgetEntity(enemy);
      this.swarm.onEntityKilled(enemy.swarmUid);
      if (raider) return;
      // ★ 遗物击杀时机管线（脏标记：击杀类属性遗物统一在本帧重算）
      if (this.session && enemy.camp==='enemy') {
        this.dispatchEnemyKillRelics(enemy.position);
        this.statsDirty = true;
      }
    });
    // ★ 非击杀离场（判官回收/清场，rts 口径）：实数组摘除 + spawner 忘掉（防僵尸引用）
    this.enemyRemovedUnsub = eventBus.on('enemy_removed', (payload) => {
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        if (this.enemies[i]!.swarmUid === payload.uid) { this.enemies.splice(i, 1); break; }
      }
      const e = this.spawner.entityByUid(payload.uid);
      if (e) this.spawner.forgetEntity(e);
    });
    // ★ 真击杀统计：蜂群引擎直接消费 `enemy_killed`（SwarmLedger），WorldMode 不重复计数
    // ★ 步骤 10：敌人受击（实体侧广播）→ 小队/大队警觉（免降格 + 倾盆而出）
    this.enemyHitUnsub = eventBus.on('enemy_hit', (payload) => {
      this.swarm.noteHit(payload.squadId, simNow());   // ★ 模拟时钟（与判官同源）
    });
    // ★ 无人机召唤订阅**已移除**（2026-07-21 用户定）：无人机是**手动装备的友军**，
    //   放进 12 个出击槽之一 → 出战由 syncSlotAllies 按槽位自动生成（槽位空了会回收）。
    // ★ 舰船受击（damageShip 统一发）：明显 UI 报警 + 舰船头顶飘伤害数字
    this.shipDamagedUnsub = eventBus.on('ship_damaged', (payload) => {
      this.worldUIManager?.triggerShipAlert(payload.damage, payload.destroyed);
      const sp = this.ship?.position;
      if (sp) this.showFloatingAt(sp.x, sp.y + 3.2, sp.z, `−${payload.damage}`, 'hurt');
    });
    // ★ 祖宗放置：使用「祖宗」→ 从枪口沿准星发射祖宗弹，命中/落地生成站桩友军
    this.sentinelSummonUnsub = eventBus.on('sentinel_summon', () => {
      this.launchSentinelProjectile();
    });
    // ★ 城墙/墙部署：使用「城墙 / 墙」→ 沿准星发射投送弹，落点生成
    this.coverSummonUnsub = eventBus.on('cover_summon', (payload) => {
      this.launchCoverProjectile(payload.variant ?? 'cover');
    });
    // ★ 出击槽池变动（装备/友军增删换）：2026-09-14 修复"舰内换装不刷新"
    this.deploymentUnsub = eventBus.on('deployment_changed', ({itemId}) => {
      if(itemId)this.fieldFx?.equipped(itemId,this.player.position);
      // ① 装备属性重算（穿脱/互换立即生效）
      this.refreshPlayerStats();
      // ② 舰内空间（E 进舱）用独立 BaseScene：换装立刻作用于舱内角色
      //    （贴片/跟随无人机/载具；出舱后世界侧再由 ③ 补齐）
      this.shipInterior?.refreshDeployment();
      // ③ 世界侧：探索期当场增删友军 + 立即重挂角色贴片（不等 0.5s 节拍）；
      //    航行/舰内期间不生成实体（出舱/停靠时 syncSlotAllies 统一同步）
      if (this.phase === 'explore') {
        this.syncSlotAllies();
        this.combatItems?.syncLoadout();
      }
    });
    // ★ 存档基础属性被永久改写（「训练类」消耗品，如古米的蜂蜜糖/霜星的辣味糖）：
    //   session.player 的 maxHp/attackPower/defense 是 EffectSystem 的 base 层，
    //   改了之后必须重算，否则本次出击内看不到提升（下次出击才会自然生效）。
    this.playerStatsUnsub = eventBus.on('player_stats_changed', () => {
      this.refreshPlayerStats();
    });
    // ★ 世界状态缓存：恢复墙 / 召唤友军（出击槽友军由 syncSlotAllies 自然重建）
    if(this.scene)registerWorldPlacementFactories(this.entities,this.scene,this.playerCovers,
      (x,z,y,dormant)=>this.spawnSentinelAt(x,z,y,dormant),(kind,x,z,y)=>this.spawnTurret(kind,x,z,y),c=>this.applyCoverRelicGrowth(c));
    if (this.pendingWorldState) {
      this.restoreWorldState(this.pendingWorldState);
      this.pendingWorldState = null;
    }
    // ★ 刷新页面也保住世界状态（exit 不一定被调用）
    this.worldStateUnload = () => this.saveWorldStateNow();
    window.addEventListener('beforeunload', this.worldStateUnload);
    if (ctx.debug?.boss) this.developerBoss(ctx.debug.boss);
  }

  canOpenDeveloper():boolean{return !!this.session&&!this.returning&&!this.shipDestroyed&&!this.worldUIManager?.hasModalOpen&&!this.dialogue?.isActive&&!isMiniGameRunning();}
  canDeveloperBoss():boolean {
    return developerEnabled() && this.canOpenDeveloper() && !this.activeSpace && !this.bossRun &&
      !this.departureLocked && !this.player?.dead && !this.landing && !this.takeoff && !this.camBlend &&
      !this.relay?.locksPlayer && !!this.night;
  }

  developerBoss(boss:DeveloperBoss):DeveloperResult {
    if (!this.canDeveloperBoss() || (boss!=='haimao' && boss!=='priestess'))
      return {ok:false,message:'请先结束当前战斗、转场或子空间'};
    if (boss==='priestess' && !this.bossAsset) return {ok:false,message:'普瑞赛斯资源尚未就绪'};
    if (this.phase==='interior') this.exitShipInterior();
    // 即使上次调试刚击败海猫，也允许原地再战。通过昼夜边沿重置当夜记录。
    renderManager.resetDay(12);
    this.night!.update(0,this.cameraCtrl.getFrame().forward);
    const dock = this.phase==='sail';
    if (boss==='haimao') {
      renderManager.resetDay(HAIMAO_START_HOUR);
      if (dock) this.finishDock(true);
      else this.night!.update(0,this.cameraCtrl.getFrame().forward,true);
    } else {
      this.disasters?.stopActive();
      this.practicePriestess = this.bossRun = true;
      this.chunks.setStyle(true);
      this.player.controller.requireRealLanding = true;
      if (dock) this.finishDock();
      else {
        const p=this.player.position;
        this.spawner.spawnBoss(p.x,p.z);
      }
    }
    return {ok:true,message:'首领战已开始'};
  }

  canDeveloperSpace():boolean{
    return developerEnabled() && !this.activeSpace && !!this.session && !!this.renderer && !!this.player
      && !this.dialogue?.isActive && !isMiniGameRunning() && !this.player.dead && (this.phase==='explore' || this.phase==='interior');
  }
  developerEnterSpace(spaceId:string):DeveloperResult{
    if(!developerEnabled()) return {ok:false,message:'开发者模式未开启'};
    if(this.activeSpace) return {ok:false,message:'已在子空间中，请先退出当前空间'};
    if(!this.canDeveloperSpace()) return {ok:false,message:'当前状态无法进入子空间（需已落地且无对话/小游戏）'};
    if(!getSpace(spaceId)) return {ok:false,message:`未注册的调试空间：${spaceId}`};
    // 兔头战场没有访客素材时也能进入（使用程序化身体）；方块下界自动使用主角与旧敌军素材。
    const asset = null;
    if(this.openBattlefieldSpace(spaceId, asset)) return {ok:true,message:`已进入 ${spaceId}`};
    return {ok:false,message:'子空间打开失败'};
  }
  canDeveloperNpc():boolean {
    return this.canDeveloperSpace() && this.canOpenDeveloper() && !!this.visitorManager && !this.landing &&
      !this.takeoff && !this.bossRun && !this.night?.exclusive && !this.relay?.locksPlayer;
  }

  async developerSpawnNpc(id:string):Promise<DeveloperResult> {
    if(!this.canDeveloperNpc())return {ok:false,message:'请先正常落地或进入舰内'};
    const manager=this.visitorManager, phase=this.phase;
    if(!manager)return {ok:false,message:'访客系统尚未就绪'};
    const result=await manager.spawnDebug(id,()=>{
      // 异步资源加载完成后再检查场景与位置，避免在转场后生成。
      if(this.visitorManager!==manager || this.phase!==phase || !this.canDeveloperNpc())return null;
      if(phase==='interior'){
        const p=this.ship.position;
        return {x:p.x,y:p.y,z:p.z,interior:true};
      }
      const p=this.player.position,feet=p.y-this.player.jumpHeight;
      const f=this.cameraCtrl.getFrame().forward,angle=Math.atan2(f.x,f.z);
      const obstacles:StaticObstacle[]=[];
      for(const r of [2.6,3.0,4.5,6])for(const offset of [0,.65,-.65,1.3,-1.3,Math.PI]){
        const x=p.x+Math.sin(angle+offset)*r,z=p.z+Math.cos(angle+offset)*r;
        const y=this.raster.surfaceHeightAtFor(x,z,feet);
        if(!Number.isFinite(y)||Math.abs(y-feet)>1.1||this.raster.tileDefAt(x,z).genRole==='pit')continue;
        queryStaticObstaclesInto(x,z,.75,obstacles);
        if(obstacles.some(o=>!o.supportOnly && y<o.y+o.hy-.05 && y+3.4>o.y-o.hy &&
          !!pushOutOBB(x,z,.75,o.x,o.z,o.hw??o.r,o.hl??o.r,o.yaw??0)))continue;
        if(manager.visitors.some(v=>v.def.id!==id && Math.hypot(v.position.x-x,v.position.z-z)<1.8))continue;
        return {x,y,z,interior:false};
      }
      return null;
    });
    if(result.ok && phase==='interior' && this.shipInterior)this.applyShipInteriorEvents(this.shipInterior);
    return result;
  }

  canDeveloperDisaster():boolean{return this.phase==='explore'&&!this.returning&&!this.shipDestroyed&&!this.player?.dead&&!!this.disasters;}
  developerGrant(kind:DeveloperKind,id:string,count:number):DeveloperResult {
    if(!this.session||this.returning||this.shipDestroyed)return {ok:false,message:'当前无法添加'};
    return grantDeveloperReward(this.session,this.itemManager,kind,id,count,g=>this.onDialogueGrant(g));
  }
  developerDisaster(kind:DeveloperDisaster):DeveloperResult {
    if(!developerEnabled()||!this.canDeveloperDisaster())return {ok:false,message:'仅普通战场落地后可召唤天灾'};
    if(kind==='stop')return this.disasters!.stopActive()
      ?{ok:true,message:'已结束本次天灾'}:{ok:false,message:'当前没有进行中的天灾'};
    return this.disasters!.force(kind)?{ok:true,message:'天灾已启动，请返回战场观察'}:{ok:false,message:'已有天灾正在进行，可先点击「结束天灾」'};
  }
  /** 每帧驱动（自包含：输入 → 物理 → 相机 → 实体 → AI） */
  update(dt: number): void {
    if(this.activeSpace){this.activeSpace.update(dt);return;}
    if(this.returnSequence){
      if(this.returnSequence.update(dt))this.finishReturnSequence();
      return;
    }
    if (!this.binding || !this.physics || !this.scene || !this.camera || !this.renderer) return;

    if (this.phase==='explore' && !this.shipDestroyed && !this.bossRun) this.night?.update(dt,this.cameraCtrl.getFrame().forward);
    else if (this.phase==='sail' && this.night?.exclusive) this.night.sailing();
    const _t0 = performance.now();
    this.binding.update();
    this.updateNetherPortal();
    const input = this.binding.input;
    const developerOpen=isDeveloperPanelOpen();
    const relayHelpOpen=this.worldUIManager.isRelayHelpOpen;
    if(developerOpen||relayHelpOpen)Object.assign(input,createInputActions());
    const attackPressed = this.binding.consumeAttack();
    const look = this.binding.consumeLook();
    let zoom = this.binding.consumeZoom();
    // ★★ 可见性判据 · 前置构建（2026-11-07 架构重构）
    //   为什么在这里先建一份：升格/降格判据（swarm.update / tickDemote）在**相机更新之前**
    //   就要用到可见性（它们决定敌人是实体还是代理）。
    //   相机更新后会**重建**一份（相机矩阵已变）供裁剪/表现/渲染用。
    //   ⇒ 两份都是同一份判据（Visibility），只是快照时点不同；
    //     升格/降格用「上一帧末的相机」（视觉上无感，且与人的观察一致）。
    if (this.camera) this.vis = buildVisibility(this.camera);
    // ★ 取证：前置段（输入 + 视锥构建）结束
    const _tpWorld = performance.now();
    worldPerf.pre = _tpWorld - _t0;
    // ★ 大地图打开：鼠标用于拖拽/缩放 → 丢弃视角与缩放输入（防镜头跟着转/拉）
    if (this.dialogue?.isActive || this.worldUIManager.isMapPanelOpen || this.worldUIManager.isAllyRosterOpen) {
      look.x = 0;
      look.y = 0;
      zoom = 0;
    }
    // ★★ 鼠标增量**先投递给相机**（2026-11-15「视野转的只有几帧」）：
    //   本帧相机更新可能被跳过（镜头过渡/超长帧/分支），原实现此时 look 已被
    //   consume 清零 ⇒ 这段输入永久丢失 ⇒ 视野卡一下跳一下。攒批后下次 update 全量应用。
    if (this.phase === 'explore') {
      const touch=this.binding instanceof TouchBinding;
      this.cameraCtrl.lookSensitivityMultiplier=getLookSensitivityMultiplier(touch?'touch':'mouse');
      this.cameraCtrl.addLook(look.x, look.y,touch);
    }
    // ★ 舰内房间：世界输入全部不消费（房间自己的键盘监听驱动行走）
    const inInterior = this.phase === 'interior';
    // ★ 对话中：世界输入全部不消费（指针解锁、角色站定；按键由对话视图处理）
    const talking = this.dialogue?.isActive ?? false;
    // ★ 小游戏（校队检测 alignment_trial 等）运行中：鼠标归小游戏、世界输入不消费
    const miniGameRunning = isMiniGameRunning();
    const repairing = this.relay?.locksPlayer;
    const locked = developerOpen || relayHelpOpen || inInterior || talking || miniGameRunning || repairing || !!this.player.cold?.frozen;
    const uiLocked = locked || this.player.fallen;
    if (this.phase === 'explore' && !this.shipDestroyed) {
      this.relay?.scan(dt, this.ship.position, !uiLocked && !this.worldUIManager.hasModalOpen);
      this.chests?.scan(dt, !uiLocked && !this.worldUIManager.hasModalOpen);
      this.regional?.scan(dt,!uiLocked&&!this.worldUIManager.hasModalOpen);
    }

    // ★ Tab 打开/关闭背包（舰内同样可用）；Q 打开/关闭世界地图（读持久小地图表）——用户定 2026-09-30
    if (this.binding.consumeInventory() && !repairing && !talking && !miniGameRunning) {
      this.worldUIManager.toggleInventory();
    }
    if (this.binding.consumeMap() && !uiLocked) {
      this.worldUIManager.toggleMapPanel();
    }
    const rosterPressed = this.binding.consumeAllyRoster();
    if (rosterPressed && !uiLocked && this.phase === 'explore' && !this.player.dead) this.worldUIManager.toggleAllyRoster();
    // ★ 裸滚轮 = 自动切换武器/快捷弹药（用户定 2026-09-30）；Alt+滚轮 = 缩放（在 consumeZoom 分流）
    const switchAxis = this.binding.consumeSwitchAxis();
    if (!uiLocked && !this.worldUIManager.isAllyRosterOpen && switchAxis !== 0) this.cycleQuickItem(switchAxis > 0 ? 1 : -1);
    // ★ 数字键 1-6 = 直选弹药槽（用户定 2026-12-14）；再按同一个键 = 取消选中
    const slotKey = this.binding.consumeQuickSlot();
    if (!uiLocked && !this.worldUIManager.isAllyRosterOpen && slotKey > 0) this.selectQuickSlot(slotKey);
    // ★ 右键 = 取消选中（回基础子弹）；与"再按物品键取消"同一语义
    const cancelUse = this.binding.consumeCancelUse();
    if (!uiLocked && !this.worldUIManager.isAllyRosterOpen && cancelUse) this.selectQuickSlot(0);
    // ★ 点按 Q 仍顺序切换（保留）
    // ★ F：航行期 = 停靠；探索期的消耗品请在背包（Tab）内点击使用
    if (this.binding.consumeUseItem() && !uiLocked && this.phase === 'sail') {
      this.requestDock(false);
    }

    // ★ 探索期事件 NPC / 途中访客：就近判定（E 对话优先于 E 进舰）
    this.nearbyNpc = null;
    this.nearbyVisitor = null;
    if (this.phase === 'explore' && !inInterior && !talking && !miniGameRunning && !this.player.dead
      && !this.worldUIManager.hasModalOpen) {
      const p0 = this.player.position;
      let bestD = Infinity;
      for (const npc of this.npcs) {
        const d2 = (npc.position.x - p0.x) ** 2 + (npc.position.z - p0.z) ** 2;
        if (d2 <= npc.interactRadius * npc.interactRadius && d2 < bestD) {
          bestD = d2;
          this.nearbyNpc = npc;
        }
      }
      // ★ 访客（途中可对话；优先级低于事件 NPC）
      this.nearbyVisitor = this.visitorManager?.nearestTalkable(p0.x, p0.z,p0.y) ?? null;
    }
    // ★ 采集物：接触即自动入包（2026-09-14 用户定调；0.1s 节拍省查询，JS 查 propRegistry）
    this.autoPickToastCd = Math.max(0, this.autoPickToastCd - dt);
    if (this.phase === 'explore' && !inInterior && !talking && !miniGameRunning && !this.player.dead
      && !this.worldUIManager.hasModalOpen) {
      this.autoPickAccum += dt;
      if (this.autoPickAccum >= 0.1) {
        this.autoPickAccum = 0;
        const pp0 = this.player.position;
        const c = this.chunks.queryCollectibleNear(pp0.x, pp0.z, WorldMode.COLLECT_TOUCH_RADIUS);
        if (c) this.harvestCollectible(c, true);
      }
    }
    // ★ 按 F：就近 NPC / 途中访客对话 / 进舰内（仅降落后；飞行中不进）
    //   沿触发（**不能 held**：舱内 F 出舱后，若仍 held 会当帧再次进舱 → "按 F 又进舰船里"）
    const manualRepair=this.binding.consumeManualInteract();
    if (this.binding.consumeInteract() && this.phase === 'explore' && !this.player.dead &&
        ((!this.player.cold?.frozen && !this.player.fallen) || this.relay?.busy) &&
        !this.shipDestroyed && !talking && !miniGameRunning && !this.worldUIManager.hasModalOpen && !this.relay?.interact(manualRepair) && !this.chests?.interact()) {
      // ★ 炮台收回优先（2026-12-14）：站在炮台旁按 F = 收回背包（不误触进舰）
      const p1 = this.player.position;
      const nearTurret = this.nearestTurret(p1.x, p1.z, TURRET_RECALL_R);
      if (this.tryEnterNetherPortal()) { /* 已进入方块世界子空间 */ }
      else if (nearTurret) this.recallTurret(nearTurret);
      else if (this.nearbyNpc) this.startNpcDialogue(this.nearbyNpc);
      else if (this.nearbyVisitor) this.startVisitorDialogue(this.nearbyVisitor);
      else if (!this.enterShipInterior()) {
        if (this.canSummonZcHere()) this.startZcSummon();
        else this.regional?.interact();
      }
    }
    // ★ 交互提示（对话中隐藏；炮台 > NPC/访客 > 舰船）
    {
      const s0 = this.ship?.position;
      const p0 = this.player.position;
      const nearShip = !this.worldUIManager.hasModalOpen && !!s0
        && this.phase === 'explore' && !this.player.dead
        && (p0.x - s0.x) ** 2 + (p0.z - s0.z) ** 2 <= WorldMode.REBOARD_RADIUS ** 2;
      // ★ 炮台收回提示（仅探索期；每帧查找代价极小 —— 炮台数量个位数）
      const recallable = this.phase === 'explore' && !this.player.dead
        ? this.nearestTurret(p0.x, p0.z, TURRET_RECALL_R) : null;
      const nearPortal = this.phase === 'explore' && !this.player.dead && this.isNearNetherPortal(p0.x, p0.z);
      if (relayHelpOpen || talking || miniGameRunning || this.relay?.busy || this.worldUIManager.hasModalOpen) this.worldUIManager.setBoardPrompt(false);
      else if (this.relay?.prompt) this.worldUIManager.setBoardPrompt(true,this.relay.prompt,this.relay.manualPrompt);
      else if (this.chests?.prompt) this.worldUIManager.setBoardPrompt(true, this.chests.prompt);
      else if (nearPortal) this.worldUIManager.setBoardPrompt(true, '进入下界传送门（方块世界）');
      else if (recallable) this.worldUIManager.setBoardPrompt(true, `收回${TURRET_CONFIG[recallable.kind].name}`);
      else if (this.nearbyNpc) this.worldUIManager.setBoardPrompt(true, `与${this.nearbyNpc.displayName}交谈`);
      else if (this.nearbyVisitor) this.worldUIManager.setBoardPrompt(true, `与${this.nearbyVisitor.displayName}交谈`);
      else if (nearShip) this.worldUIManager.setBoardPrompt(true);
      else if (!this.worldUIManager.hasModalOpen && this.canSummonZcHere() && !this.player.controlLocked) {
        this.worldUIManager.setBoardPrompt(true, '召唤ZC');
      } else if(this.phase==='explore'&&this.regional?.prompt&&!this.shipDestroyed) {
        this.worldUIManager.setBoardPrompt(true,this.regional.prompt);
      } else this.worldUIManager.setBoardPrompt(false);
    }

    // ★ 指针锁定唯一事实来源 = 是否有"非战斗 UI"打开：
    //   面板 / 对话 / **小游戏**（校队检测 alignment_trial 等要用鼠标操作）/ 舰内 → 释放鼠标；
    //   全部关闭（回到战场）→ 恢复锁定。
    //   · setLockSuspended 幂等：状态变化当帧就 exitPointerLock，且期间点画布也不重锁；
    //   · setPointerLock 内含冷却重试，只在状态变化时真正请求/释放。
    //   ★ 补小游戏这一项（2026-10-27）：舰船外做校队检测时鼠标仍被藏着 ——
    //     那时对话已结束(talking=false)、没开面板(hasModalOpen=false)、phase 仍 explore，
    //     三个条件全不成立就漏了；舰内因 interior 恰好躲过，所以只有舰船外复现。
    const uiOpen = developerOpen || relayHelpOpen || this.worldUIManager.hasModalOpen || this.dialogue.isActive
      || isMiniGameRunning() || this.phase === 'interior';
    this.binding.setPhase(this.phase);
    this.binding.setLockSuspended(uiOpen);
    this.binding.setPointerLock(!uiOpen);

    // ★ 舰内房间（2026-09-13）：世界冻结，只驱动房间场景（行走；操作走按钮条）
    if (this.phase === 'interior') {
      this.shipInterior?.update(dt);
      if(this.shipInterior&&this.camera&&this.visitorManager){
        const vis=buildVisibility(this.camera);
        if(this.visitorManager.recordInteriorVisible(this.shipInterior.visibleEventBodyIds((x,y,z,r)=>vis.isVisible(x,y,z,r))))
          this.applyShipInteriorEvents(this.shipInterior);
      }
      return;
    }

    // ★ 舰船已毁：冻结玩法更新（结算/复活面板接管；相机/输入不再跑）
    if (this.shipDestroyed) return;

    // ★ 访客：每日 1～3 名，仅在大地图房屋/城堡生成并游荡，不自然登舰。
    if (this.phase === 'explore' && !this.visitorsSpawned) {
      this.visitorsSpawned = true;
      this.visitorManager?.beginDay(this.curDay);
    }
    if(this.phase==='explore'&&!this.bossRun&&!this.night?.exclusive){
      const p=this.player.position;this.visitorManager?.scanRooms(dt,p.x,p.z);
    }

    // ★ 事件 NPC：走远回收（防无限世界累积；对话中的 NPC 不回收）
    if (this.npcs.length > 0) {
      const p0 = this.player.position;
      for (let i = this.npcs.length - 1; i >= 0; i--) {
        const npc = this.npcs[i];
        if (npc === this.pendingNpc) continue;
        const d2 = (npc.position.x - p0.x) ** 2 + (npc.position.z - p0.z) ** 2;
        if (d2 > 140 * 140) {
          npc.dispose();
          this.npcs.splice(i, 1);
        }
      }
    }

    // ★ 航行驾驶（飞行手感）：本帧鼠标增量交给舰船姿态，实体管线前先转向/俯仰/油门
    //   降落进近期：低操控权限（25%）+ 自动收油/下降（landingStep 驱动）
    if (this.phase === 'sail') {
      if (this.landing?.phase === 'approach') {
        this.landingTouchdown = this.ship.landingStep(dt, look.x, look.y, input.moveAxis.x);
      } else if (!this.landing && !this.takeoff) {
        this.ship.steer(look.x, look.y, input.moveAxis.x, input.moveAxis.y, dt);
      }
      // settle / 起飞段：位置由状态机驱动，输入不作用于舰船
    }

    // ★ 航行期：地形流式以舰船为焦点（优先算/建机头下方与前向）；探索期=角色
    const sailing = this.phase === 'sail';
    const shipPos = this.ship?.position;
    const shipFwd = this.ship?.forward;
    const pp = sailing && shipPos
      ? { x: shipPos.x, y: shipPos.z }
      : this.player.controllerPosition;
    const faceFw = sailing && shipFwd
      ? { x: shipFwd.x, z: shipFwd.z }
      : this.cameraCtrl.getFrame().forward;
    // ★ 取证：世界逻辑段（UI/NPC/采集/指针锁/舰船）结束
    worldPerf.world = performance.now() - _tpWorld;
    this.chunks.update(pp.x, pp.y, dt, faceFw.x, faceFw.z);
    // ★ 落稳前：布置预计算按帧推进（3ms/帧；预计算中不占收尾帧）
    if (this.planPrepKey) this.swarm.data.stepPlan(5);
    const _t1 = performance.now();

    // ★ 小地图 / UI 状态：实体列表复用数组（零分配）；弹药 / 友军 10Hz 重建（用户定 2026-11-28）
    this.entities.fillBasesInto(this._uiCtx.entities);
    const uic = this._uiCtx;
    uic.playerPosition.x = pp.x;
    uic.playerPosition.z = pp.y;
    // ★ 航行期：小地图朝向取机头前方（追尾相机不再由 cameraCtrl 驱动）
    uic.cameraYaw = this.phase === 'sail' && this.ship
      ? (() => { const f = this.ship.forward; return Math.atan2(f.x, f.z); })()
      : this.cameraCtrl.worldYaw;
    // ★ 远层代理（35m 外敌人）：小地图/大地图与实体同口径播报（≤90m）
    uic.swarm = this.swarm.pool;
    uic.relays = this.relay?.nodes;
    uic.connectedRelays = this.session?.production.relays.length??0;
    uic.allySupport = sessionAllySupport(this.session);
    uic.chests = this.chests?.nodes;
    uic.playerStats.hp = this.player.hp;
    uic.playerStats.maxHp = queryFinalStats(this.player).maxHp;
    uic.playerEffects = this.player.effects;
    // ★ 舰船世界坐标（场景方位提示：角色离舰船很远时显示方向 + 距离）
    uic.shipPosition = this.ship?.position ?? null;
    // ★ 弹药条目：背包扫描 + 归并排序较贵 → 10Hz 重建，其余帧复用
    this._uiAmmoAccum += dt;
    if (this._uiAmmoAccum >= 0.1) {
      this._uiAmmoAccum = 0;
      this._uiAmmo = this.buildQuickSlots();
    }
    uic.quickSlots = this._uiAmmo;
    // Only grounded exploration can wake historical objects. The ship and
    // player are independent anchors; camera or map visibility never wakes one.
    if(this.phase==='explore'&&this.pendingPlacedObjects.length){
      this.placementWakeAccum+=dt;
      if(this.placementWakeAccum>=.15){this.placementWakeAccum=0;this.activateNearbyMapPlacements();}
    }
    // ★ 友军列表：filter/map/sort 会分配 → 10Hz 重建，其余帧复用
    this._uiAllyAccum += dt;
    if (this._uiAllyAccum >= (MOBILE_RUNTIME&&!this.worldUIManager.isAllyRosterOpen?0.2:0.1)) {
      this._uiAllyAccum = 0;
      this._uiAllies=buildAllyRoster(this.drones,this.entities.mapPlacements,this.pendingPlacedObjects);
    }
    uic.allies = this._uiAllies;
    this.worldUIManager.update(dt, uic);
    const _t2 = performance.now();

    // ---- ★ 遗物周期补给（祖宗发射器）：进入战场后每 interval 秒补 1（背包满则保持就绪重试） ----
    for (const t of this.timedRelics) {
      // dt is the authoritative scaled simulation delta from the main loop. Inactive scenes do not earn supplies.
      t.timer = advancePeriodicTimer(t.timer, t.interval, dt, () => {
        const g = this.itemManager?.grantItem(t.itemId, 1, 'relic_tick');
        if (!g?.ok) return false;
        this.announceGrant(true, g.itemId, g.count);
        return true;
      });
    }

    // ★ 战斗道具播放：装备贴片帧动画驱动（带相机 → 影子 LOD/昼夜浓度）
    this.combatItems.update(dt, this.camera ?? undefined);
    // ★ 载具贴片跟随（圆凳；装备时贴在主角脚下，独立 billboard）
    this.player.vehicleRide.update(dt, this.camera ?? undefined);
    // ★ 出击槽池同步（背包拖入/使用装备后，贴片及时刷新；内部 diff，未变则零开销）
    this.syncLoadoutAccum += dt;
    if (this.syncLoadoutAccum >= 0.5) {
      this.syncLoadoutAccum = 0;
      this.combatItems.syncLoadout();
    }
    const _t3 = performance.now();

    // AI 上下文
    this.aiCtx.dt = dt;
    this.aiCtx.time = simNow();
    this.aiCtx.findTarget = () => ({ x: pp.x, y:this.player.position.y,z: pp.y,aimY:this.player.hitAnchorY(),actor:this.player });
    this.aiCtx.focusX = pp.x;
    this.aiCtx.focusZ = pp.y;
    // ★ 焦点瞄准高度 = 玩家受击锚点（贴片 65% 胸口）——远程弹道纵向瞄准用
    //   （focusX/Z 只是无高度的平面坐标；固定 +1.0 对高个目标会偏低）
    this.aiCtx.focusY = this.player.hitAnchorY();

    // ---- AI / 波次：仅探索阶段（航行期不刷怪、不打船） ----
    if (this.phase === 'explore') {
      this.spellWalls.advance(dt,this.landingFire.fires);this.potatoFields.advance(dt);
      const _tAiEnt = performance.now();
      if (!this.night?.exclusive) aiSystem.updateAll(dt, this.aiCtx);
      worldPerf.aiEntMs = performance.now() - _tAiEnt;
      // ---- ★ 蜂群（《敌人管线设计.md》）：远层代理升/降格 + 降频决策/移动 ----
      const camF = this.cameraCtrl.getFrame().forward;
      const hooks = this.swarmHooks;
      hooks.playerX = pp.x; hooks.playerZ = pp.y;hooks.playerY=this.player.position.y;hooks.playerAimY=this.player.hitAnchorY();
      hooks.shipX = this.ship.position.x; hooks.shipZ = this.ship.position.z;hooks.shipY=this.ship.position.y;hooks.shipAimY=this.ship.hitAnchorY();
      hooks.camForwardX = camF.x; hooks.camForwardZ = camF.z;
      hooks.entityCount = this.enemies.length;
      // 普通战斗按日出起算的全天五分钟波次推进，飞行和 HUD 共用太阳钟。
      // ★ Boss 局（用户定 2026-09-30）：**去掉事态函数**——dayT01=1 → p=1 总攻锁定、
      //   环收为一点、满额放行：落地即无脑冲家（普通局才走落地曲线）。
      hooks.dayT01 = this.bossRun ? 1 : renderManager.expeditionProgress;
      this.simT += dt;   // Active battle stopwatch, derived from the shared game delta.
      const _tSw = performance.now();
      if (!this.night?.exclusive) this.swarm.update(dt, hooks);
      worldPerf.swarmMs = performance.now() - _tSw;
      const _tEn = performance.now();
      if (!this.night?.exclusive) this.engineWire?.tick(dt);   // ★ P2：引擎拍 + 队长核 + 战术侧
      worldPerf.engineMs = performance.now() - _tEn;
      // ---- ★ 世界时钟 HUD（每日进度条 + 计时/接敌/总攻；0.25s 拍）----
      this.clockAccum += dt;
      if (this.clockAccum >= 0.25) {
        this.clockAccum = 0;
        if (this.assaultSimS < 0 && this.swarm.data.battlePosture === 'assault') {
          this.assaultSimS = Math.max(0, this.simT - this.dockSimS);
        }
        if (this.contactSimS < 0 && this.ship) {
          const sx = this.ship.position.x, sz = this.ship.position.z, r2 = 24 * 24;
          let near = false;
          for (const e of this.enemies) {
            const dx = e.position.x - sx, dz = e.position.z - sz;
            if (dx * dx + dz * dz <= r2) { near = true; break; }
          }
          if (!near) {
            const pool = this.swarm.pool;
            for (let i = 0; i < pool.count; i++) {
              const dx = pool.x[i] - sx, dz = pool.z[i] - sz;
              if (dx * dx + dz * dz <= r2) { near = true; break; }
            }
          }
          if (near) this.contactSimS = Math.max(0, this.simT - this.dockSimS);
        }
        const clk = renderManager.clock;
        this.worldUIManager.updateDayClock({
          p: this.swarm.data.postureP,
          posture: this.swarm.data.battlePosture,
          elapsedS: this.dockSimS >= 0 ? this.simT - this.dockSimS : 0,
          hour: clk.hour,
          day: clk.day,
          secondsToChange: clk.secondsToChange,
          contactS: this.contactSimS,
          assaultS: this.assaultSimS,
          boss: this.bossRun,
          night:this.night?.clockLabel,
          wave:waveIndexAt(this.swarm.data.lastT01),
        });
      }
      // ★ 自爆危急提醒（边框红晙）
      updateSuicideWarning(this.worldUIManager, this.swarm.pool, this.enemies, pp.x, pp.y, dt);
      entityPerf.swarmEntities = this.enemies.length;
      // ★ 代理命中已并入 CombatSystem.updateGroundHits（与地形同段真实轨迹），此处不再单跑
      // ---- ★ 攻势播报（M3.5：节奏唯一来源 = PostureFn；这里只把姿态变化播给 UI） ----
      if (!this.night?.exclusive) this.swarmDirector.announce(this.swarm.data.lastT01,this.bossRun,renderManager.waveIntervalSeconds);
      // ---- ★ 远距实体降格（0.25s 一拍）：实体超出 DEMOTE_RADIUS → 回代理池，
      //   代理的远距回收由 SwarmSystem 统一处理。节拍与实现都在 WorldSpawner ----
      const _tDm = performance.now();
      if (!this.night?.exclusive) this.spawner.tickDemote(dt, pp.x, pp.y, this.vis ?? undefined);
      worldPerf.demoteMs = performance.now() - _tDm;
      // ---- ★ 兵力计划耗尽 → 一次性提示（否则"野外一只敌人都没有"看着就是 bug） ----
      if (!this.night?.exclusive) this.spawner.notifyForceExhausted(dt);
    }
    // ---- ★ 统一特效运行时推进（**全阶段**：拾取粒子/爆炸播到一半切舱不该冻住） ----

    // ---- ★ 舰船遇围警示（无条件下方执行）：只要舰船活着就一直盯着，
    //   跟"大规模进攻"节奏无关（详见 updateShipGroupWarning）----
    if (!this.night?.exclusive) this.spawner.updateShipGroupWarning(dt);
    const _t4 = performance.now();

    // --------------------------------------------------
    // ★ 无人机编队 AI：按编队槽位 3D 分布跟随（左右交替/高度错层/前后错落，
    //   远离准星正前方），各自 updateAI（跟随→锁定最近敌人→贴脸攻击→返回重锁）
    //   先于实体管线，保证本帧 syncRender 使用新位置。
    const _e0 = performance.now();
    // One input-frame snapshot for both companion focus and the later player action.
    this.player.footingLocked=locked||!!this.relay?.locksPlayer||this.worldUIManager.hasModalOpen;
    const handsFree = !repairing && !this.relay?.locksPlayer && !this.player.cold?.frozen && !this.player.fallen;
    this.playerAim.beginFrame(this.camera,this.vis,this.phase==='explore'&&!this.player.dead&&!uiLocked&&handsFree&&!this.worldUIManager.isMapPanelOpen);
    if (this.drones.length > 0) {
      // ★ 祖宗共享流体：每帧只步进一次（有存活祖宗时），且 30Hz 节流省 GPU
      //   与图标动画器共用同一实例 → stepFluidShared 去重，全局每帧仅一次求解
      if (this.sentinelFluid && this.drones.some((d) => d.stationary && d.hp > 0)) {
        this.sentinelFluidAccum += dt;
        if (this.sentinelFluidAccum >= 1 / 30) {
          stepFluidShared(this.sentinelFluid, this.sentinelFluidAccum);
          this.sentinelFluidAccum = 0;
        }
      }
      const dp = this.player.position;
      // ★ 统一更新入口（AllySystem：喂编队槽位偏移 + playerPos → updateAI）
      allySystem.update(dt, {
        playerFocus:()=>this.playerAim.focusEntity(),
        gameActorInView:(e)=>!this.vis||this.vis.intersectsSphere(e.position.x,e.hitAnchorY(),e.position.z,1),
        frame: this.cameraCtrl.getFrame(),
        camera: this.camera,
        playerX: dp.x,
        playerY: dp.y,
        playerZ: dp.z,
      });
      // ★ 留存站桩友军唤醒：玩家进入 10m → 启用（重新索敌/攻击/挖矿）并加入队友列表
      // Persisted placements are now woken by activateNearbyMapPlacements, before AI.
      // 装备的全局友军回复/庇护已并入统一 aura，不再每帧覆盖局部支援属性。
    }

    // ---- 实体管线驱动 ----
    const _e1 = performance.now();
    if (this.phase === 'explore' && handsFree && attackPressed && !this.player.dead && !this.dialogue.isActive) this.player.attack();
    if (this.phase === 'sail') {
      // ★ 航行期：实体管线全免（AI/物理/动画/渲染同步都不跑）——只推进舰船
      //   降落进近：位置/姿态由 landingStep 驱动（stepFlight 跳过）
      if (this.takeoff) {
        // ★ 起飞段：自动爬升到最低净空后交还驾驶
        if (this.ship.takeoffStep(dt)) this.takeoff = false;
      } else if (!this.landing) {
        this.ship.stepFlight(dt);
      }
      // ★ 云层交互（2026-11-28）：机身水平速度注入云流体（云被气流拖拽/拉伸）；
      //   贴近云层时额外在云图对应位置留下尾迹（只改速度、不改颜色）
      {
        const fw = this.ship.forward;
        const vx = fw.x * this.ship.speedValue;
        const vz = fw.z * this.ship.speedValue;
        renderManager.setCloudWind(vx, vz);
        const shp = this.ship.position;
        renderManager.setCloudWake(shp.x, shp.y, shp.z, vx, vz);
      }
      this.entities.onEntityMoved(this.ship);
      if (this.landing?.phase === 'approach') {
        // ★ 触地 → 转落稳段（镜头仍追舰船；完整看到接地）；无超时瞬移接地
        //   只在这一帧成立（beginSettle 立刻把 phase 切成 settle）→ 着陆音不会连播
        if (this.landingTouchdown) {
          // ★ 燃油耗尽 = 紧急停靠：专属触地音（曼.mp3 已裁为前 4s）；正常停靠仍用原着陆音
          const emergency = this.landing?.emergency ?? false;
          this.beginSettle();
          if (emergency) playSfx('shipLandEmergency', 600);
          else playSfx('shipLand', 600);
        }
      } else if (this.landing?.phase === 'settle') {
        this.updateSettle(dt);
      } else if (!this.landing) {
        // 耗油/停靠推进；角色位置随舰船（小地图/相机跟随）
        this.updateSail(dt);
        const sp = this.ship.position;
        this.player.position.x = sp.x;
        this.player.position.z = sp.z;
        this.player.position.y = sp.y;
      }
    } else {
      // ★ P3 相位：Simulate（玩法相）。**Present（表现相）已后移到相机定稿之后**——
      //   它必须读到**本帧**的可见性判据，否则会用到上一帧的裁剪结果（差一帧）。
      //   见下方「★★ 可见性裁决」段（cull → present）。
      if(this.phase==='explore')this.crystalFall.beginFrame(this.player);
      this.entities.simulate(dt, handsFree ? input : this.relay?.idle, this.cameraCtrl.getFrame());
    }
    // ★ 玩家专属每帧管线：效果队列 → 属性脏刷新（基础+遗物+装备一次聚合）→ 复活倒计时
    this.playerPipeline.update(dt);
    const _e2 = performance.now();

    // ---- ★ 角色入水 → 水面剧烈波动（只加波动表现，不动角色位置/手感；航行期角色在船上） ----
    if (this.phase === 'explore') this.waterFx.entry(this.player, dt, true);
    // ★ 涉水循环轨：每帧统一裁决（非探索阶段自动淡出，防航行/舰内残留水声）
    this.waterFx.wade(dt, this.phase === 'explore', this.player);
    // ★ 投送落点预览（祖宗/城墙/墙）
    this.updateDeployPreview();
    // ★ 城墙光环：范围内墙体持续修复 + 上限（跟随玩家生命）+ 防御
    if (this.phase === 'explore') updateWallAuras(queryFinalStats(this.player).maxHp, dt);
    // ★ 周期自动保存（8s 一拍；世界状态缓存：坑洞/地形记录/探索/标记/墙/友军）
    if (this.phase === 'explore') {
      this.worldSaveAccum += dt;
      if (this.worldSaveAccum >= 8) {
        this.worldSaveAccum = 0;
        this.saveWorldStateNow();
      }
    }
    // ★ 环境音效：脚步 / 拨草（入水·涉水音在 WaterFx 内，只对玩家那次生效）
    if (this.phase === 'explore') this.updateAmbientSfx(dt);
    for (const e of this.enemies){
      if(MOBILE_RUNTIME&&e.dead)continue;
      const far=MOBILE_RUNTIME&&((e.position.x-pp.x)**2+(e.position.z-pp.y)**2>MOBILE_CPU_BUDGET.nearDistance**2);
      this.waterFx.entry(e,dt,false,far?MOBILE_CPU_BUDGET.distantWaterSampleSec:0);
    }
    const _e3 = performance.now();

    // ---- 角色地形跟随（航行期角色位置由舰船同步） ----
    // ★ 远处敌人降频（用户定 2026-11-28）：60m 内每帧；60m 外 5Hz 轮询，
    //   并把累积时间作为 dt 传入 → 贴地速率不变。远处贴地误差在视野外不可见。
    this._clampAccum += dt;
    const clampAll=this._clampAccum >= (MOBILE_RUNTIME?MOBILE_CPU_BUDGET.distantClampSec:0.2);
    const clampDt = clampAll ? this._clampAccum : dt;
    if (clampAll) this._clampAccum = 0;
    if (this.phase === 'explore') {
      this.charClamp.update(this.player, dt);
      this.crystalFall.finishFrame(this.player,dt,this.chunks);
    }
    for (const e of this.enemies) {
      const dx=e.position.x-pp.x,dz=e.position.z-pp.y;
      const far=dx*dx+dz*dz>(MOBILE_RUNTIME?MOBILE_CPU_BUDGET.nearDistance**2:3600);
      if(far&&!clampAll)continue;
      // Nearby characters already advanced every frame: don't apply accumulated remote dt again.
      this.charClamp.update(e,MOBILE_RUNTIME?(far?clampDt:dt):clampDt);
    }
    const _t5 = performance.now();
    worldPerf.drones = _e1 - _e0;
    worldPerf.ent = _e2 - _e1;
    worldPerf.water = _e3 - _e2;
    worldPerf.clamp = _t5 - _e3;
    worldPerf.nEnemies = this.enemies.length;
    worldPerf.nDrones = this.drones.length;
    worldPerf.nAgents = this.swarm.count;
    worldPerf.nCovers = coverCount();
    worldPerf.digNoteMs = this.swarm.data.digPerf.noteMs;
    // ★ 地形重建累计（HUD 换算每秒）——「整个 chunk 都闪」时看这两个谁在涨
    worldPerf.rebuilds = digPerf.rebuilds;
    worldPerf.detailRebuilds = digPerf.detail;
    worldPerf.holeRebuildMs = this.swarm.data.covers.perf.rebuildMs;
    // ★ 工兵分账（只读数字；HUD 自己拼字符串，避免每帧产出临时字符串）
    {
      const fd = this.engineWire?.bridge.engineer.fortDbg;
      if (fd) {
        worldPerf.engCovers = fd.covers; worldPerf.engTrenches = fd.trenches;
        worldPerf.engDigs = fd.trenchDigs; worldPerf.engLinePicks = fd.trenchPick;
        worldPerf.engAbandon = fd.abandon;
        worldPerf.engNoDig = fd.trenchNoDig;
        worldPerf.engSectorCovers = fd.sectorCovers; worldPerf.engCoverCap = fd.coverCap;
        worldPerf.engDigCalls = fd.digCalls; worldPerf.engDigPoints = fd.digPoints;
        worldPerf.engSquads = fd.squads; worldPerf.engSpots = fd.spots;
        worldPerf.engWorking = fd.working; worldPerf.engIdle = fd.idle;
        worldPerf.engMinDist = fd.minDist; worldPerf.engNear = fd.nearN;
        worldPerf.engStuck = fd.stuck;
      }
    }
    // ★ 口径区分（2026-09-12）：活体实体（角色/道具/子弹）vs 全部物理记录
    //   （后者含 每 chunk 地面 trimesh + 每装饰物 cuboid ——"刚进图 105"即此类）
    worldPerf.nBases = this.entities.baseCount;
    worldPerf.nEntities = this.entities.count;
    const kc = this.entities.kindCounts();
    worldPerf.nGround = kc.ground;
    worldPerf.nDecor = kc.decoration;
    // ★ 水体水位链路诊断（定位「各降各的」）：玩家所在 chunk 的 body 详情
    //   ★ 纯 HUD 诊断串：1Hz 重建即可（原先每帧拼字符串 → 每帧垃圾，用户定 2026-11-28）
    this._waterDiagAccum += dt;
    if (this._waterDiagAccum >= 1) {
      this._waterDiagAccum = 0;
      const pp = this.player.position;
      const ck = chunkKeyOf(Math.floor(pp.x / CHUNK_SIZE), Math.floor(pp.z / CHUNK_SIZE));
      worldPerf.waterDiag = this.chunks.waterDiag(ck);
      worldPerf.waterMeshStat = this.chunks.waterMeshStats;
    }

    // ---- ★ 测试地图：玩家钳在出生 chunk 内（世界只有这一块，无邻可走） ----
    if (this.testChunk && this.phase === 'explore') {
      const wp = this.player.position;
      wp.x = Math.min(CHUNK_SIZE - 1, Math.max(1, wp.x));
      wp.z = Math.min(CHUNK_SIZE - 1, Math.max(1, wp.z));
    }

    // ---- 相机 ----
    if (this.camBlend) {
      // ★ 镜头调度接管（下机/上机过渡；期间两套相机控制器都不驱动 → 无漂移）
      this.updateCamBlend(dt);
    } else if (this.phase === 'sail') {
      if (landingCamera.shot) {
        // ★ 观察机位接管：移动到定好的机位后保持不动（飞机独立降入画面）
        updateLandingShot(this.camera, dt);
      } else {
        // ★ 飞行追尾相机：机后上方平滑跟随 + 看向机头前方（不随滚转翻转地平线）
        this.updateFlightCamera(dt);
        // ★ 降到起调高度 → 一次性取景切换到观察机位
        if (this.landing?.phase === 'approach') tryStartLandingShot(this.camera, this.ship);
      }
    } else {
      // ★ position.y 现在空中含真实跳高 → height = 贴地/起跳站立面（减回跳高），
      //   jump = 跳高偏移，二者语义与 CameraController 契约一致（不重复记账）。
      const jumpOff = this.player.jumpHeight;
      this.cameraCtrl.update(dt, { x: 0, y: 0 }, zoom, {
        x: this.player.position.x, y: 0, z: this.player.position.z,
        height: this.player.position.y - jumpOff,
        jump: jumpOff,
      }, this.player.controller.isMoving);
      this.disasters?.shake(this.camera);
    }
    // 在统一可见性判定之前定稿实景镜头，第一人称进入交谈也能看到维维美。
    const closeUp=this.phase==='explore' && this.dialogue.isActive && !this.player.dead;
    if (closeUp) {
      const v=this.pendingVisitor;
      const guest=v??this.pendingNpc;
      this.talkShot.frame(this.camera,dt,
        {position:this.player.position,height:2,view:this.player.dialogueView},
        guest ? {position:guest.position,view:guest.dialogueView,
          height:v?.def.model?.height??v?.def.body?.height??(v?.def.body?3.2:2)} : undefined,
        this.dialogue.speaker==='维维美',this.talkBlocked);
    } else this.talkShot.end();
    this.player.visible = (closeUp || !this.cameraCtrl.isFirstPerson) && !this.player.dead && this.phase === 'explore';

    // ★★ 可见性判据 · 重建（2026-11-07 架构重构）：相机定稿后重建一份，
    //   供本帧的 cull → present → render 使用（**同一份快照**）。
    //   架构约定：判据单一事实源 —— 实体裁剪 / 代理裁剪 / 升格降格共用同一套判据。
    //   ★ 为什么裁剪/表现/渲染必须读**同一份**：
    //     否则「渲染说看得见 / 动画说看不见」会打架 ⇒ 敌人纹理冻住 + 贴片残留鬼影。
    if (this.camera) this.vis = buildVisibility(this.camera);

    // ★★ 可见性裁决 + 表现相（2026-11-07 架构重构）
    //   顺序：**cull（判定谁可见）→ present（推进动画/同步贴片）**
    //   ★ 为什么 present 必须在 cull 之后：
    //     旧结构是「renderAll 写 inFrustum → present 读 inFrustum」，
    //     而 present 在 update 段、renderAll 在 render 段 ⇒ present 永远读到
    //     **上一帧**的裁剪结果 ⇒ 敌人刚进视锥时动画不推进（纹理冻住）、
    //     走出视锥时贴片停在旧位置（鬼影）。现在两步同帧同源。
    //   ★ 航行期（phase==='sail'）实体管线全免 —— 跳过。
    if (this.phase !== 'sail' && this.vis) {
      this.entities.cull(this.vis);
      if(this.phase==='explore')this.visitorManager?.recordVisible();
      this.entities.present(dt);
    }

    // ---- 玩家发射（★ 默认攻击走原路径：不消耗弹药；弹药出池留待后续弹药武器接入） ----
    //    ★ 基础间隔 0.9s（2026-09-10 用户定调）× 攻速修正（装备/遗物 attackSpeed 点数）
    this.bulletCooldown = advanceCooldown(this.bulletCooldown, dt);
    if (this.phase === 'explore' && handsFree && !this.player.dead && !this.dialogue.isActive
      && !this.worldUIManager.isMapPanelOpen && !this.worldUIManager.isAllyRosterOpen // ★ 地图上拖拽/点击不触发开火
      && this.bulletCooldown <= 0 && (input.held.attack || attackPressed)) {
      this.bulletCooldown = attackInterval(queryFinalStats(this.player),PLAYER_ATTACK_INTERVAL);
      this.firePlayerBullet();
    }

    // ---- ★ 舰船状态：HUD 节拍刷新 + 毁灭判定（真结局 → 结算/复活面板） ----
    //   2026-09-16：状态条换成顶部通栏（左 敌人数量 / 右 舰船生命红字纯数字）
    this.shipStatusAccum += dt;
    if (this.shipStatusAccum >= 0.1 && this.session) {
      this.shipStatusAccum = 0;
      const s = this.session.ship;
      const L = this.swarm.ledger;
      // ★ 左段只给玩家看「今日击杀 / 今日上限」（存活是引擎内部计数，不上 HUD）
      this.worldUIManager.setShipStatus(s.hp, s.maxHp, L.kills, L.total);
      // ★ 航行油表（用户定 2026-11-28）：仅操船期显示；满油 60 = 60s 航程。
      //   每次出击（= 每天，onReturn 时 meta.day++）在 enter 重置为满。
      this.worldUIManager.setSailFuel(this.phase === 'sail' ? s.fuel : null, s.fuelMax);
      // ★ 航行高度表（用户定 2026-11-28）：**按现实合理高度显示**（1 游戏米 ≈ 25 仪表米：
      //   三层云 95/155/215m → 约 2375/3875/5375m，符合真实云底/云顶），不吃原始游戏数值。
      if (this.phase === 'sail') {
        const sp = this.ship.position;
        const ground = this.raster.surfaceHeightAt(sp.x, sp.z); // true AGL also over negative terrain
        this.worldUIManager.setSailAlt((sp.y - ground) * travelConfig.flightAltimeterMetersPerWorldUnit);
      } else {
        this.worldUIManager.setSailAlt(null);
      }
      // ★ 账本镜像到存档（引擎直管；每 0.1s 回写）
      const e = this.session.dayProgress.enemies;
      if (e) {
        e.total = L.total; e.spawned = L.spawned; e.alive = L.alive;
        e.kills = L.kills; e.recalled = L.recalled; e.eliteDeployed = L.eliteDeployed;
      }
    }
    // Advance existing fires first. Newly crossed impacts already carry their elapsed time.
    if(this.phase==='explore')this.chunks.vegetation.update(dt,this.landingFire.fires,this.spellWalls,renderManager.fxRuntime,this.vis);
    if (this.phase==='explore' && !this.returning && !this.shipDestroyed){
      this.disasters?.update(dt,this.vis);
      this.raster.snow.advance(dt,this.disasters?.snowWind??0);
    }
    if (this.session && !this.shipDestroyed && isShipDestroyed(this.session)) {
      this.shipDestroyed = true;
      // ★ 结算/复活等待期世界冻结（update 直接 return）→ 昼夜同步冻结，
      //   否则出现「敌人不动但时间照走」的割裂态（用户 2026-09-18 定调）
      renderManager.setClockPaused(true);
      this.worldUIManager.showShipDestroyedPanel(() => this.reviveShip());
    }

    // （生命回复已入 EffectSystem 队列：EntityBase.update 每帧统一结算）

    // ---- 子弹效果/死亡动画（航行期全免：只算地形） ----
    if (this.phase === 'explore') {
      this.bullets.update(dt, this.camera);
      this.enemyBullets.update(dt, this.camera);
      this.enemyBolts.update(dt, this.camera);
      // ★ 炮台子弹 + 粉色命中特效（炮台子弹走独立池：紫弹/粉特效）
      this.turretBullets?.update(dt, this.camera);
      // ★ 子弹扫掠采集物 → 顶部扭曲（2026-09-14）：角色子弹经过植被附近，
      //   触发 CPU 大摆（复用 propRegistry 索引、不另建检测体系）
      this.updatePlantGustSweep(dt);
      // ★ 祖宗弹推进（落地/寿命到 → 生成站桩祖宗）
      this.updateSentinelShots(dt);
      // ★ 治疗转伤害 proc（鱼生萌萌香/遥·幽隙栖萤）
      if (handsFree) this.updateHealProc();
      else this.player.healBuffer = 0;
      // ★ 死亡实例预热完成（队列空）→ 补一次全场景 program 预热：
      //   死亡材质是 die 前才第一次渲染的，晚于航行期那次 compileAsync ⇒ 不补就会在第一次死亡时现场编译。
      //   compileAsync 遍历 scene（含隐藏对象）、灯光取真实 scene ⇒ 键与实战一致。
      const deathRemain = stepDeathFxWarmup();
      if (deathRemain === 0 && !deathShaderPrewarmed && this.renderer && this.camera) {
        deathShaderPrewarmed = true;
        void this.renderer.compileAsync(this.scene!, this.camera).catch(() => { /* 失败不阻塞 */ });
      }
      // On mobile the nonblocking bake pipeline is also advanced in flight,
      // so exploration no longer starts with the entire background queue.
      CharacterFxManager.bakeClipStep();
      // ★ LOD 载体权威审计（可见⇔刚体；隐藏+代理⇒让出刚体）—— 0.5s 节流在模块内
      auditLodBodies(this.enemies, this.swarm, dt);
    }

    if(MOBILE_RUNTIME&&this.phase==='sail')CharacterFxManager.bakeClipStep();
    if(this.landing?.phase==='approach' && this.landing.emergency &&
       this.ship.position.y-this.raster.surfaceHeightAt(this.ship.position.x,this.ship.position.z)<90){
      this.landingFire.updateEmergencyApproach(renderManager.fxRuntime,this.ship);
    }
    if(this.phase==='explore'){
      this.bomberBursts.update(dt,this.aiCtx.attack,this.swarm,this.fireSurface,this.landingFire.fires,renderManager.fxRuntime);
      this.fireHazards.update(dt,this.landingFire.fires,this.player,this.entities,this.swarm);
      this.spellWalls.tickDamage(dt,this.combatants,this.swarm);this.potatoFields.tickDamage(dt,this.combatants,this.swarm);
      this.mortons.update(this.entities,this.scene,this.player,this.swarm,renderManager.fxRuntime);
    }
    this.landingFire.update(dt,renderManager.fxRuntime,this.vis);
    this.spellWalls.present(renderManager.fxRuntime,this.vis,this.scene);
    this.potatoFields.present(renderManager.fxRuntime,this.vis,this.scene);
    if(this.phase==='explore')
      this.regional?.present(dt,this.returning||this.shipDestroyed?null:renderManager.fxRuntime,this.vis);
    renderManager.fxRuntime?.update(dt,this.camera??undefined,this.vis,this.phase==='explore');
    const _t6 = performance.now();

    // ---- 物理固定步长（航行期无物理需求：舰船无刚体、无实体推进 → 全免） ----
    if (this.phase === 'explore') {
      // ★ 相机位置（分层 LOD 第二参照；rts 口径）
      this.swarmHooks.camX = this.camera?.position.x ?? 0;
      this.swarmHooks.camZ = this.camera?.position.z ?? 0;
      // ★ 工事懒物化：走近物化（rts 口径）
      this.coverLazy?.realize(this.player.position.x, this.player.position.z, this.camera?.position.x ?? 0, this.camera?.position.z ?? 0, SWARM.COVER_LAZY_RADIUS);
      // ★ 实体互推（H2 闸门；rts 口径）：重叠对推 + 可移位校验
      if (this.sepProbe) {
        const refs: EnemyBase[] = [];
        const bodies: SepBody[] = [];
        for (const e of this.enemies) {
          if (e.dead || e.lifeState !== 'active') continue;
          const shape = (e.collisionVolume as unknown as { shape?: Record<string, number> }).shape ?? {};
          const r = Math.max(0.3, shape['radius'] ?? Math.max(shape['hx'] ?? 0.4, shape['hz'] ?? 0.4));
          const yaw = e.faceYaw;
          refs.push(e); bodies.push({ x: e.position.x, z: e.position.z, y: e.position.y, r, dx: Math.sin(yaw), dz: Math.cos(yaw) });
        }
        const pu = separationPushes(bodies);
        for (let i = 0; i < bodies.length; i++) {
          const dx = pu.x[i] as number, dz = pu.z[i] as number;
          if (Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4) continue;
          const b = bodies[i] as SepBody;
          this.sepHintY = b.y;
          const lim = this.sepProbe.wetAt(b.x, b.z) ? SHORE_CLIMB_MAX : EDGE_CLIFF_BAND;
          if (!canShift(this.sepProbe, b.x, b.z, b.y, b.x + dx, b.z + dz, lim)) continue;
          const e = refs[i];
          if (e) { e.entity.position.x = b.x + dx; e.entity.position.z = b.z + dz; }
        }
      }
      // ★ 锁定追击：物理步之前转向（本帧物理即用新速度；只追开火时锁定的那一个）
      this.playerAim.updateProjectiles(dt,this.bullets);
      this.acc += dt;
      const FIXED = 1 / 60;
      const maxSteps=MOBILE_RUNTIME?MOBILE_CPU_BUDGET.physicsCatchupSteps:5;
      let steps = 0;
      if(this.phase==='explore'&&this.acc>=FIXED)this.sceneryPhysics?.prepare(this.player.position,
        [this.bullets,this.enemyBullets,this.enemyBolts,this.turretBullets],Math.min(this.acc,FIXED*maxSteps)+FIXED);
      while (this.acc >= FIXED && steps < maxSteps) {
        this.physics.step();
        this.acc -= FIXED;
        steps++;
      }
      // ★ 防死亡螺旋：卡帧后积压的步数不再带入下一帧。
      //   否则一帧超时 → 下帧跑满 5 步 → 更慢 → 积压更多，表现为"隔一会儿就卡一下"。
      if (this.acc > FIXED * maxSteps) this.acc = FIXED * maxSteps;
      // ★ 地形命中兜底（数据层高度场扫掠）：
      //   2026-11-28 用户定调：从"每个物理步一次"合并为"每帧一次"——
      //   轨迹段变成整帧位移，扫掠照样能抓穿越；掉帧追 5 步时省 4 次全池遍历与
      //   prevPhysPos 的逐弹分配（精度略降，仅在追帧帧生效）。物理层已报的静态命中
      //   （hitStaticByPhysics）仍在此让位，不会重复挖。
      if (steps > 0) {this.sceneryPhysics?.syncAfterPhysics();this.combatSystem.updateGroundHits();}
      if (steps >= maxSteps) this.acc = 0;
    }
    // 所有物理步及游戏地形接触均完成后统一提交；同帧所有来源共用一个地形批次。
    this.chunks.flushBulletImpactBatch();
    this.relay?.finishFrame(dt, this.phase === 'explore' && !this.shipDestroyed && !this.returning
      && (!this.relay?.locksPlayer||(!talking&&!miniGameRunning&&!this.worldUIManager.hasModalOpen)) && (this.session?.ship.hp ?? 0) > 0);

    // ★ 性能细分落账（每帧覆写；main.ts HUD 读取）
    const _t7 = performance.now();
    worldPerf.chunks = _t1 - _t0;
    worldPerf.ui = _t2 - _t1;
    worldPerf.combat = _t3 - _t2;
    worldPerf.ai = _t4 - _t3;
    worldPerf.entity = _t5 - _t4;
    worldPerf.post = _t6 - _t5;
    worldPerf.phys = _t7 - _t6;
    worldPerf.total = _t7 - _t0;
    worldPerf.assembly = this.chunks.lastAssembleMs;

    // ★ 卡顿取证（2026-11-15「一动就一卡一卡」）：单帧更新 > 20ms 打一条（1s 最多一条），
    //   直接给出各段数字，避免再靠猜测。定位完可删。
    if (worldPerf.total > 20 && _t7 - spikeLogAt > 1000) {
      spikeLogAt = _t7;
      console.info(
        `[spike] total=${worldPerf.total.toFixed(1)} chunks=${worldPerf.chunks.toFixed(1)}`
        + ` ui=${worldPerf.ui.toFixed(1)} combat=${worldPerf.combat.toFixed(1)} ai=${worldPerf.ai.toFixed(1)}`
        + ` ent=${worldPerf.entity.toFixed(1)} post=${worldPerf.post.toFixed(1)} phys=${worldPerf.phys.toFixed(1)}`
        + ` asm=${worldPerf.assembly.toFixed(1)}`
        // ★ ai 桶细分：实体AI / 蜂群 / 引擎拍 / 降格搬运 —— 定位"AI 爆几秒"用
        + ` | aiEnt=${worldPerf.aiEntMs.toFixed(1)} swarm=${worldPerf.swarmMs.toFixed(1)}`
        + ` engine=${worldPerf.engineMs.toFixed(1)} demote=${worldPerf.demoteMs.toFixed(1)}`,
      );
    }
  }

  /** 渲染：实体管线 + 场景 */
  render(): void {
    if(this.activeSpace){this.activeSpace.render();return;}
    if(this.returnSequence && this.renderer){this.returnSequence.render(this.renderer);return;}
    if (!this.scene || !this.camera || !this.renderer) return;
    // ★ 防御：任何离屏 pass（流体/月亮/云/子弹特效）若遗留 FBO，主场景渲染会与
    //   采样纹理形成 Feedback loop（GL_INVALID_OPERATION）。渲染前强制回默认帧缓冲。
    this.renderer.setRenderTarget(null);
    // ★ 舰内：只渲染独立房间场景（世界粗块/地形/天空/雾全部不参与）
    if (this.phase === 'interior' && this.interiorScene) {
      // ★ 场景照旧直渲（材质色彩空间 / 立绘深度关系零改动），随后叠暗角
      this.renderer.render(this.interiorScene, this.camera); // 场景自带背景色
      this.interiorFx?.render(this.renderer);
      return;
    }
    // ★ 地形光照视锥裁剪：只喂视野锥内 chunk 的昼夜 uniform（视锥外冻结，进视野即刷新）
    const fw = this.dialogue.isActive ? this.camera.getWorldDirection(new THREE.Vector3()) : this.cameraCtrl.getFrame().forward;
    this.chunks.markLightVisibility(this.camera.position.x, this.camera.position.z, fw.x, fw.z);
    // ★ 涟漪事件的视锥剔除（先视锥裁剪再 LOD）：视野外的涟漪不占 6 个 uniform 槽
    sharedWaterMaterial.setViewCamera(this.camera);
    // ★ 光照锚定玩家（update 后、渲染前，位置已是本帧最终值）
    if (this.player) renderManager.follow(this.player.position);
    this.entities.renderAll(this.camera);
    if(this.dialogue.isActive)this.talkShot.pose(this.camera, this.player.anim?.source.resolveFrame('前0')??0);
    // ★ 蜂群代理批量渲染（实例矩阵同步；每帧一次，与实体渲染同帧）
    //   ★ 传相机 + 玩家焦点：视野半径内的代理同时实例化画头顶血条
    //   ★ 传 vis：代理与实体共用同一份可见性判据（2026-11-07 架构重构）
    const playerP = this.player?.controllerPosition;
    this.swarm.syncRender(this.camera, playerP?.x ?? 0, playerP?.y ?? 0, this.vis ?? undefined);
    renderManager.renderWorld(this.scene, this.camera);

    // ★ 调试：F9 置位后本帧末同步回读（渲染刚完成、缓冲未 swap，读数有效）
    if (this._pendingReadback) {
      this._pendingReadback = false;
      this.finalColorReadback();
    }
  }

  /** 退出模式：完整清理所有私有资源 */
  exit(): void {
    this.night?.dispose();
    this.night=undefined;
    this.disasters?.dispose();
    this.disasters=undefined;
    this.regional?.dispose();
    this.regional=undefined;
    this.relay?.dispose();
    this.relay = undefined;
    this.chests?.dispose();
    this.chests = undefined;
    this.returnSequence?.dispose();
    this.returnSequence=null;
    this.returning=false;
    this.bomberBursts.clear();
    this.landingFire.clear();this.spellWalls.dispose();this.potatoFields.dispose();this.mortons.clear();
    // ★ 世界状态缓存：退出前落盘（同种子下次进入不重建）
    this.saveWorldStateNow();
    if (this.worldStateUnload) {
      window.removeEventListener('beforeunload', this.worldStateUnload);
      this.worldStateUnload = null;
    }
    // ---- 小游戏（若正在跑：强制关闭，别把 DOM 面板留在基地界面上） ----
    closeMiniGame();
    if(this.activeSpace){this.activeSpace.dispose();this.activeSpace=null;renderManager.setClockPaused(false);}
    this.removeNetherPortal();
    // ---- 舰内房间（若在舱内退出：释放房间场景/交互站/加工台） ----
    this.craftingOverlay?.dispose();
    this.craftingOverlay = null;
    this.shipInterior?.dispose();
    this.shipInterior = null;
    this.interiorFx?.dispose();
    this.interiorFx = null;
    this.interiorScene = null;
    // ---- 事件 / 对话（对话视图销毁 + NPC 实体回收） ----
    this.dialogue?.close();
    this.dialogueView?.dispose();
    this.dialogueView = null;
    for (const npc of this.npcs) npc.dispose();
    this.npcs = [];
    this.nearbyNpc = null;
    this.autoPickAccum = 0;
    this.pendingNpc = null;
    // ---- 访客（世界侧 + 舰内名册实体全释放；跨局防残留） ----
    this.visitorManager?.dispose();
    this.visitorManager = null;
    this.nearbyVisitor = null;
    this.pendingVisitor = null;
    this.visitorsSpawned = false;
    // ---- 蜂群：代理池 + 批量渲染资源全释放 ----
    this.swarm.dispose();
    // ---- 取消伤害事件订阅 ----
    this.damageUnsub?.();
    this.damageUnsub = undefined;
    // ---- 取消 killed 事件订阅 ----
    this.killedUnsub?.();
    this.killedUnsub = undefined;
    // ---- 取消 enemy_hit 事件订阅（自主 LOD 警觉） ----
    this.enemyHitUnsub?.();
    this.enemyHitUnsub = undefined;
    this.enemyRemovedUnsub?.();
    this.enemyRemovedUnsub = undefined;
    this.coverLazy = null;
    // ---- 取消无人机召唤事件订阅 + 销毁无人机 ----
    // ★ 2026-07-21：无人机召唤事件已移除（无人机改为**手动装备的友军**，走 12 格出击槽）
    // ---- 引擎装配（P2） ----
    this.engineWire?.dispose();
    this.engineWire = null;
    // ---- 爆炸视觉（统一运行时按效果清场；月亮/其他效果不受影响） ----
    delete (window as unknown as { __swarm?: unknown }).__swarm;
    this.sentinelSummonUnsub?.();
    this.sentinelSummonUnsub = undefined;
    this.coverSummonUnsub?.();
    this.coverSummonUnsub = undefined;
    this.deploymentUnsub?.();
    this.deploymentUnsub = undefined;
    this.playerStatsUnsub?.();
    this.playerStatsUnsub = undefined;
    this.shipDamagedUnsub?.();
    this.shipDamagedUnsub = undefined;
    allySystem.setWorldPort(null);
    this.playerAim.clear();
    allySystem.disposeAll('mode_cleanup');
    for (const s of this.sentinelShots) s.proj.dispose();
    this.sentinelShots = [];
    this.playerCovers = [];
    this.sentinelTex?.dispose();
    this.sentinelTex = null;
    this.buildingTool?.dispose();this.buildingTool=undefined;
    this.deployPreview?.dispose();
    this.deployPreview = null;
    this.droneAsset = null;
    // ---- 战斗导演退场（取消事件订阅） ----
    this.director?.dispose();

    // ---- 回写玩家血量到 Session（★ 上限不写装备临时值：避免下次出击把装备 maxHp 当基础值重复吃遗物乘算） ----
    if (this.session && this.player) {
      this.session.player.hp = Math.min(this.player.hp, this.session.player.maxHp);
    }

    // ---- 地图流式管理器（chunk 刚体移出物理世界 + 视觉销毁 + 烘焙缓存释放） ----
    this.sceneryPhysics?.clear();this.sceneryPhysics=undefined;
    this.chunks?.dispose();

    // ---- ★ 对象仓残留（收纳实体已 em.unregister，entities.clear() 遍历不到）----
    this.spawner.disposeStash();

    // ---- 实体清理 ----
    this.entities.clear();

    // ---- ★ 战斗道具播放清理 ----
    this.combatItems?.dispose();

    // ---- 准星 / UI / 子弹 ----
    this.worldUIManager?.dispose();
    this.bullets?.dispose();
    this.enemyBullets?.dispose();
    this.enemyBolts?.dispose();
    this.turretBullets?.dispose();
    this.turretBullets = null;
    this.unregisterWorldFx?.();this.unregisterWorldFx=null;
    if(this.itemManager)this.itemManager.onFeedback=undefined;
    this.fieldFx?.dispose();this.fieldFx=undefined;
    this.supportZoneFx?.dispose();this.supportZoneFx=undefined;
    this.turretImpacts?.dispose();
    this.turretImpacts = null;
    CharacterFxManager.dispose();
    healthBarBatch.dispose();

    // ---- 特效实例清场（池与 GPU 资源留在运行时，跨局复用） ----
    renderManager.fxRuntime?.resetTransient();

    // ---- ★ 入水表现系统：跨局清理 + 涉水轨必停（否则水声会跟着你进基地） ----
    this.waterFx?.reset();
    this.waterFx?.stopWade();

    // ---- ★ 销毁私有输入绑定 ----
    this.binding?.dispose();
    this.binding = null;

    // ---- ★ 移除 F9 调试回读监听 ----
    if (this._f9Handler) {
      window.removeEventListener('keydown', this._f9Handler);
      this._f9Handler = null;
    }

    // ---- ★ 销毁私有物理世界 ----
    this.physics = null;

    // ---- 清空引用 ----
    this.enemies = [];
    this.session = null;
    this.onReturn = null;
    this.scene = null;
    this.camera = null;
    this.renderer = null;
  }

  // ============================================================
  // 以下为内部方法，与重构前保持一致
  // ============================================================

  /**
   * ★ 调试：F9 回读最终绘制颜色（诊断沙土警示贴画偏色）。
   * 采样屏幕中心 5×5 网格 + 游标世界坐标射到屏幕的像素，
   * 打印 RGBA 与对应游标世界坐标（可配合 tileDefAt 对照)。
   */
  private finalColorReadback(): void {
    const r = this.renderer!;
    const gl = r.getContext();
    const canvas = r.domElement;
    const cw = canvas.width;
    const ch = canvas.height;
    const lines: string[] = ['[WorldMode] 最终颜色回读:'];

    // ★ 光照状态（判读亮度/是否夜间——夜间读数近黑无法判色相）
    const sun = renderManager.querySun();
    lines.push(`  光照 hour=${sun.hour.toFixed(1)} daylight=${sun.daylight.toFixed(3)} intensityScale=${sun.intensityScale.toFixed(3)} color=#${sun.color.toString(16).padStart(6,'0')}`);

    // 游标位置（射线方向投影到屏幕中心附近）
    let sx = Math.round(cw / 2), sy = Math.round(ch / 2);
    const aim = this.playerAim.point();
    if (aim && this.camera) {
      const v = new THREE.Vector3(aim.x, aim.y, aim.z).project(this.camera);
      sx = Math.round((v.x * 0.5 + 0.5) * cw);
      sy = Math.round((-v.y * 0.5 + 0.5) * ch);
    }

    // 游标指向的地块信息（判定位块/材质，对照 RGBA 定位偏色源）
    let tileInfo = '?';
    if (aim && this.raster) {
      const td = this.raster.tileDefAt(aim.x, aim.z);
      const look = resolveTileLook(td);
      tileInfo = `id=${td.id} key=${td.key} mat=${td.visual.material?.fnId ?? 'none'} baseHsl=${look.baseHsl.h.toFixed(3)},${look.baseHsl.s.toFixed(3)},${look.baseHsl.l.toFixed(3)}`;
    }

    // 游标 1×1 精确像素
    const one = new Uint8Array(4);
    gl.readPixels(sx, sy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
    lines.push(`  aim@(${aim ? aim.x.toFixed(1) + ',' + aim.z.toFixed(1) : '?'}) ${tileInfo}`);
    lines.push(`  aim 像素(${sx},${sy}): rgba(${one[0]},${one[1]},${one[2]},${one[3]})`);

    // 中心 5×5 网格
    const N = 2;
    const grid = new Uint8Array((2 * N + 1) * (2 * N + 1) * 4);
    gl.readPixels(cw / 2 - N, ch / 2 - N, 2 * N + 1, 2 * N + 1, gl.RGBA, gl.UNSIGNED_BYTE, grid);
    lines.push('  中心 5×5 (行从底部起):');
    for (let row = 2 * N; row >= 0; row--) {
      const cols: string[] = [];
      for (let c = 0; c <= 2 * N; c++) {
        const i = (row * (2 * N + 1) + c) * 4;
        cols.push(`${grid[i]},${grid[i + 1]},${grid[i + 2]}`);
      }
      lines.push(`    [${cols.join(' | ')}]`);
    }
    console.log(lines.join('\n'));
  }

  private cameraRay(){return gameCameraRay(this.camera!);}

  private firePlayerBullet(): void {
    if (this.relay?.locksPlayer || this.player.cold?.frozen || this.player.fallen) return;
    // ★ 弹药槽里的消耗品：攻击键 = 使用（回血/增益等；用户定 2026-12-14）
    if (this.selectedQuickItem !== 'default' && this.itemManager) {
      const arch = this.itemManager.getArchetype(this.selectedQuickItem);
      if (arch?.type === 'consumable') {
        if (this.useConsumableById(this.selectedQuickItem)) return;   // 用掉了 → 本次不开枪
        this.selectedSlot = 0;
        this.selectedQuickItem = 'default';
      }
    }
    // ★ 选中特殊弹药：消耗 1 并发射该弹药（打空/无库存自动回普通弹药）
    if (this.selectedQuickItem !== 'default' && FIREABLE_AMMO.has(this.selectedQuickItem)
      && this.itemManager?.hasItem('player', this.selectedQuickItem, 1)) {
      if(this.selectedQuickItem===POTATO.itemId){
        this.potatoFields.preloadPresentation(renderManager.fxRuntime,this.scene);
        if(!this.potatoFields.castReady)return;
        const {aim,arc}=this.throwItemPlan();
        if(this.potatoFields.cast(arc.from,aim,queryFinalStats(this.player).attackPower)){
          this.itemManager.removeItem('player',POTATO.itemId,1);
        }
        return;
      }
      if (this.selectedQuickItem === SPELL_WALL.itemId) {
        this.spellWalls.preloadPresentation(renderManager.fxRuntime,this.scene);
        if(!this.spellWalls.castReady)return; // Don't consume the item before its visible icon is loaded.
        const {aim,arc}=this.throwItemPlan(),p=this.player.position;
        if(this.spellWalls.cast(arc.from,aim,Math.atan2(aim.x-p.x,aim.z-p.z),(x,z)=>this.deploySurfaceAt(x,z,aim.y),queryFinalStats(this.player).attackPower)){
          this.itemManager.removeItem('player',SPELL_WALL.itemId,1);
          this.fieldFx?.deploy(SPELL_WALL.itemId,arc.from);
        }
        return;
      }
      const kind=buildKind(this.selectedQuickItem);
      if(kind){
        // 确定合法落点且锁定投送记录之后才扣道具，红色预览不会消耗库存。
        if(this.launchCoverProjectile(kind))this.itemManager.removeItem('player',this.selectedQuickItem,1);
        return;
      }
      this.itemManager.removeItem('player', this.selectedQuickItem, 1);
      if (this.selectedQuickItem === 'zuzong') {
        this.launchSentinelProjectile();
        return;
      }
      if (this.selectedQuickItem === 'cover') {
        this.launchCoverProjectile('cover');
        return;
      }
      // ★ 炮台道具（洗衣机 / 吹风机）：开火键 = 在准星落点放置炮台
      if (this.selectedQuickItem === 'hair_dryer') {
        this.placeTurret('dryer');
        return;
      }
      if (this.selectedQuickItem === 'washing_machine') {
        this.placeTurret('washer');
        return;
      }
    }
    if (this.selectedQuickItem !== 'default' && FIREABLE_AMMO.has(this.selectedQuickItem)) {
      this.selectedQuickItem = 'default';
    }
    const p = this.player.position;
    const muzzle = { x: p.x, y: p.y + 1.1, z: p.z };
    const plan=this.playerAim.plan(muzzle);if(!plan)return;
    const {aim,lock,offset,weakUid,weakTime,dir:{x:dx,y:dy,z:dz}}=plan;
    // ★ 子弹伤害在命中瞬间按角色最终攻击力现算（攻击公式：遗物/装备/限时效果全实时）
    executeAttack(this.entities, this.bullets, {
      type: 'projectile', source: this.player,
      x: muzzle.x + dx * offset, y: muzzle.y + dy * offset, z: muzzle.z + dz * offset,
      dirX: dx, dirY: dy, dirZ: dz,
      speed: PLAYER_BULLET_SPEED, camp: 'player', lifetime: PLAYER_BULLET_LIFETIME,
      attackFormula: { min: PLAYER_BULLET_MIN_DAMAGE, ratio: PLAYER_BULLET_ATK_RATIO },
      // Only a HUD-locked game entity uses the enlarged contact window.
      ...(lock && !lock.entity?.articulated ? {targetX: aim.x, targetY: aim.y, targetZ: aim.z} : {}),
      lockUid: lock?.uid ?? 0, weakAimUid:weakUid,weakAimTime:weakTime,
      // ★ 城墙背面豁免玩家弹（用户定 2026-09-29）
      ignoreOwnCovers: !ownCoverBlocksFrom(this.player.position.x, this.player.position.z, dx, dz, 'player'),
    });
    // ★ P2：枪声刷警戒（共享感知——附近游走的代理按个体延迟进入追击）
    this.swarm.alertAt(p.x, p.z, 16, 6);
  }

  /** ★ 脚步间距（米）：每走这么远播一步 —— 速度越快步频越高（2026-09-17） */
  private static readonly STEP_DISTANCE = 2.2;

  /** ★ 击杀掉落：按敌人 MobDef.drops 逐项掷概率 → 直接入袋 + UI 提示 */
  private rollEnemyDrops(enemy: EnemyBase): void {
    const def = this.enemyDefs.get(enemy);
    if (!def) return;
    this.rollDropsFromDef(def,{x:enemy.position.x,y:enemy.position.y+.65,z:enemy.position.z});
  }

  /** ★ 掉落结算（实体/代理共用；掉落直接入袋 + UI 提示） */
  private rollDropsFromDef(def: MobDef,point:{x:number;y:number;z:number}): void {
    if (!this.itemManager || !this.worldUIManager) return;
    for (const d of def.drops) {
      if (Math.random() >= d.chance) continue;
      const count = d.min + Math.floor(Math.random() * (d.max - d.min + 1));
      // ★ 敌人掉落（用户定 2026-12-01）：材料等不可用物资优先飞船仓库，
      //   可用道具（弹药/消耗品/装备）优先玩家背包；放不下才回落
      const g = this.itemManager.grantItem(d.itemId, count, 'enemy_drop',point);
      this.announceGrant(g.ok, g.itemId, g.count);
    }
  }

  private dispatchEnemyKillRelics(point:{x:number;y:number;z:number}):void {
    if(!this.session)return;
    dispatchRelicEvent(this.session,RELIC_ITEM_CONFIG,'onKill',{summon:(kind,copies)=>{
      if(kind==='morton')this.mortons.enqueue(point,copies,this.session?.player.slots?.filter(id=>id===RABBIT_MASK_ID).length??0);
    }});
  }

  /** ★ P2：代理被子弹击杀（掉落 + 遗物击杀统计，与实体击杀同口径） */
  private onAgentKilled(mobIndex: number, x: number, y: number, z: number): void {
    const def = this.mobDefs[mobIndex];
    if (def?.suicide) this.bomberBursts.enqueue('destroyed',x,y,z,def.attackPower);
    if (def) this.rollDropsFromDef(def,{x,y:y+.65,z});
    if (this.session) {
      this.dispatchEnemyKillRelics({x,y,z});
      this.statsDirty = true;
    }
    // ★ P4：同伴阵亡 → 附近代理狂暴（短时加速，冲上来拼命）
    this.swarm.enrageAt(x, z, SWARM.RAGE_RADIUS, SWARM.RAGE_SECONDS);
  }

  /**
   * ★ 物品掉落管线：命中报告（ImpactReport）→ 掷掉落 → 背包落账 + UI 提示。
   *   地面(固原岩) / 水面或贴水地块(酮凝集) / 耗尽原石晶体~3m(异铁)；
   *   有空间直接入袋&提示，背包满则提示失败。
   */
  private spawnItemDrops(r: ImpactReport): void {
    // ★ 晶体开采（2026-11-28 用户）：按累计采集量产出异铁（单颗 60~100 个），
    //   每采满一段掉一小块晶屑，采满整颗消失；状态每天重置。
    let crystalIron = 0;
    if (r.prop?.key === 'depleted_crystal') {
      crystalIron = this.chunks.mineCrystalProp(
        r.prop.cx, r.prop.cz, r.prop.index, r.prop.x, r.prop.y, r.prop.z,
      ).iron;
    }
    // ★ 晶体产出改为上面的定量管线 → 规则表里不再重复掷异铁
    const drops = rollDrops({
      hasGround: r.tile.role === 'ground' || r.tile.role === 'platform',
      hasWater: r.water !== 'none',
      hasCrystal: false,
    });
    if (crystalIron > 0) drops.push({ itemId: 'iron_grain', count: crystalIron });
    for (const drop of drops) {
      // ★ 采集物默认进飞船仓库（用户定 2026-12-01）；飞船满了再回落到玩家背包
      const point=drop.itemId==='iron_grain'?(miningPresentationPoint(r)??r):r;
      const g = this.itemManager.grantItem(drop.itemId, drop.count, 'gather',point);
      this.announceGrant(g.ok, g.itemId, g.count);
    }
  }

  /** ★ 生成一架无人机（追加进编队；道具可多次使用 → 多机编队）
   *  slotIndex = 友军槽位号（-1 = 道具召唤不入槽）；itemId = 来源道具（HUD 显示） */
  private spawnDroneNearPlayer(slotIndex = -1, itemId = DRONE_ITEM): void {
    if (!this.scene || !this.player || !this.droneAsset) return;
    const p = this.player.position;
    const drone = new DroneAlly(this.entities, this.scene, this.droneAsset, {
      x: p.x + (Math.random() - 0.5) * 2, y: p.y + 2.0, z: p.z + (Math.random() - 0.5) * 2,
      scale: 1.2,
    });
    drone.slotIndex = slotIndex;
    drone.itemId = itemId;
    drone.owner = this.player; // ★ 攻击时实时查询主人最终攻击力
    // ★ 血量口径（2026-12-01 用户定调）：基础血量 + 主角生命上限 × 比例
    const droneHp = deployableHp('drone', queryFinalStats(this.player).maxHp);
    drone.maxHp = droneHp;
    drone.hp = droneHp;
    allySystem.add(drone);
    this.fieldFx?.deploy('kaltsit_drone',drone.position);
    // ★ 注入主渲染器：翅膀 VAT 离屏 RT 需与主渲染器共享 WebGL 上下文（同 MoonEffect）
    if (this.renderer) drone.setRenderer(this.renderer);
  }

  /** ★ 在指定落点生成祖宗（站桩友军）：每个祖宗都是独立实体，可多个并存（列表按落地顺序追加） */
  private spawnSentinelAt(x: number, z: number, surfaceY:number, dormant = false): SentinelAlly|null {
    if (!this.scene || !this.player) return null;
    const asset = this.sentinelAsset ?? this.droneAsset;
    if (!asset) return null;
    // ★ 与主角同尺寸（主角 applyRenderScale(2.0)）；中心锚点 → 半身高贴身摆放（可调）
    const py = this.deploySurfaceAt(x,z,surfaceY) + 0.5;
    const s = new SentinelAlly(this.entities, this.scene, asset, { x, y: py, z, scale: 2.0 });
    s.slotIndex = -1;
    s.itemId = 'zuzong';
    if (dormant) s.sleep();   // ★ 留存恢复 = 休眠入场（接触唤醒）
    s.stationaryBaseY = py;
    // ★ 世界端口（远程/代理/挖矿）由 AllySystem 统一注入，不再逐个体绑定回调
    s.owner = this.player; // ★ 攻击时实时查询主人最终攻击力
    // ★ 血量口径（2026-12-01 用户定调）：基础血量 + 主角生命上限 × 比例
    const sentinelHp = deployableHp('sentinel', queryFinalStats(this.player).maxHp);
    s.maxHp = sentinelHp;
    s.hp = sentinelHp;
    this.applySentinelRelicGrowth(s);
    allySystem.add(s);
    if (this.renderer) {
      s.setRenderer(this.renderer);
      // ★ 祖宗：单帧 + 流体参数 → 启用常驻流体（魂体流动；无流体参数则自动跳过）
      s.enableAmbientFluid(this.renderer);
      // ★ 魂体渲染模式：流体裁到轮廓 + 不写深度（透明背景不挡水/子弹）
      s.enableSoulRenderMode();
      // ★ 记录共享流体实例（资产缓存同一份）→ WorldMode 每帧只步进一次
      const fxSrc = asset as unknown as {
        getFluidEffect?: (i: number, r: THREE.WebGLRenderer) => FluidEffect | null;
      };
      this.sentinelFluid ??= fxSrc.getFluidEffect?.(0, this.renderer) ?? null;
    }
    if(!dormant)this.fieldFx?.deploy('zuzong',s.position);
    return s;
  }

  // ============================================================
  // ★ 炮台（洗衣机 / 吹风机 / 合体；2026-12-14 用户定调）
  // ============================================================
  // 放置：弹药栏选中 → 开火键在准星落点直接放下（与掩体同一条"预览 = 实际"射线）。
  // 合体：新放下的单炮台若附近（≤ TURRET_MERGE_R）有另一种单炮台 → 两者消失，
  //       落点中点生成合体炮台（上吹风机纹理 / 下洗衣机纹理，两个纹理各自旋转）。
  // 收回：玩家靠近（≤ TURRET_RECALL_R）按 F → 炮台消失并返还道具（合体返还两个）。
  // ============================================================

  /** 放置一座单炮台（dryer / washer），并尝试自动合体 */
  private placeTurret(kind: Exclude<TurretKind, 'merged'>): void {
    if (!this.player || !this.scene) return;
    if (!this.turretAsset) {
      this.showFloatingAt(this.player.position.x, this.player.position.y + 2, this.player.position.z, '炮台素材缺失', 'miss');
      return;
    }
    const aim = this.deployAimPoint();
    const t = this.spawnTurret(kind, aim.x, aim.z, aim.y);
    if (!t) return;
    // ★ 自动合体：附近另一种单炮台
    const otherKind: Exclude<TurretKind, 'merged'> = kind === 'dryer' ? 'washer' : 'dryer';
    const other = this.findSingleTurret(otherKind, aim.x, aim.z, t.position.y, TURRET_MERGE_R);
    if (other) this.mergeTurrets(t, other);
    else this.fieldFx?.deploy(kind==='dryer'?'hair_dryer':'washing_machine',t.position);
  }

  /** 生成炮台实体（返回 null = 场景/素材缺失） */
  private spawnTurret(kind: TurretKind, x: number, z: number, surfaceY:number): TurretAlly | null {
    if (!this.scene || !this.player || !this.turretAsset) return null;
    const gy = this.deploySurfaceAt(x,z,surfaceY) + 0.5;
    const t = new TurretAlly(this.entities, this.scene, this.turretAsset, { x, y: gy, z, kind });
    t.stationaryBaseY = gy;
    t.owner = this.player;   // ★ 伤害按主人实时攻击力现算（与友军同口径）
    // ★ 血量口径：基础 + 主角生命上限 × 比例；合体 ×2
    const hp = Math.round(
      deployableHp('turret', queryFinalStats(this.player).maxHp)
      * (kind === 'merged' ? TURRET_MERGED_HP_SCALE : 1),
    );
    t.maxHp = hp;
    t.hp = hp;
    t.onFire = (from, tx, ty, tz) => this.fireTurretBullet(from, tx, ty, tz);
    allySystem.add(t);
    return t;
  }

  /** 半径内最近的指定形态单炮台（存活） */
  private findSingleTurret(kind: Exclude<TurretKind, 'merged'>, x: number, z: number, y:number, r: number): TurretAlly | null {
    let best: TurretAlly | null = null;
    let bestD2 = r * r;
    for (const a of allySystem.allies) {
      if (!(a instanceof TurretAlly) || a.kind !== kind || a.hp <= 0 || Math.abs(a.position.y-y)>1.5) continue;
      const dx = a.position.x - x, dz = a.position.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; best = a; }
    }
    return best;
  }

  /** 合体：两座单炮台消失，中点生成合体炮台（返还列表 = 两个道具） */
  private mergeTurrets(a: TurretAlly, b: TurretAlly): void {
    const mx = (a.position.x + b.position.x) / 2;
    const mz = (a.position.z + b.position.z) / 2;
    const my = (a.position.y + b.position.y) / 2-.5;
    allySystem.remove(a);
    a.retire('despawned');
    allySystem.remove(b);
    b.retire('despawned');
    const m = this.spawnTurret('merged', mx, mz,my);
    if (!m) return;
    this.fieldFx?.deploy('merge',m.position);
    this.showFloatingAt(mx, m.position.y + 2.6, mz, '炮台组装完成', 'heal');
  }

  /** 炮台开火：伤害来源为统一友军数值档。 */
  private fireTurretBullet(from: TurretAlly, tx: number, ty: number, tz: number): void {
    if (!this.turretBullets || !this.player) return;
    const p = from.position;
    const sx = p.x, sy = p.y + TURRET_MUZZLE_Y, sz = p.z;
    let dx = tx - sx, dy = ty - sy, dz = tz - sz;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.4) return;
    dx /= len; dy /= len; dz /= len;
    const dmg = from.attackDamage();
    // ★ 寿命随射程自适应：合体炮台射程 100m，固定 2.2s 会在半路消失
    const life = Math.max(TURRET_BULLET_LIFETIME, len / TURRET_BULLET_SPEED + 0.35);
    this.turretBullets.spawn({
      x: sx + dx * 0.7, y: sy + dy * 0.7, z: sz + dz * 0.7,
      dirX: dx, dirY: dy, dirZ: dz,
      speed: TURRET_BULLET_SPEED,
      camp: 'ally',
      lifetime: life,
      damage: dmg,
      targetX: tx, targetY: ty, targetZ: tz,
    });
  }

  /** 玩家附近可收回的炮台（F 键 / 交互提示用） */
  private nearestTurret(x: number, z: number, r: number): TurretAlly | null {
    let best: TurretAlly | null = null;
    let bestD2 = r * r;
    for (const a of allySystem.allies) {
      if (!(a instanceof TurretAlly) || a.hp <= 0) continue;
      const dx = a.position.x - x, dz = a.position.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; best = a; }
    }
    return best;
  }

  /** 收回炮台 → 返还道具进玩家背包（合体返还洗衣机 + 吹风机） */
  private recallTurret(t: TurretAlly): void {
    const x = t.position.x, y = t.position.y, z = t.position.z;
    const items = TURRET_CONFIG[t.kind].returnItems;
    allySystem.remove(t);
    t.retire('despawned');
    for (const id of items) {
      const g = this.itemManager.grantItem(id, 1, 'recall');
      this.announceGrant(g.ok, id, 1);
    }
    this.turretImpacts?.spawn(x, y + 1.2, z, 2.4);
    this.showFloatingAt(x, y + 2.4, z, `已收回${TURRET_CONFIG[t.kind].name}`, 'pickup');
  }

  /** ★ 发射祖宗弹：专属投影物（祖宗纹理、尾部朝飞行方向）；落地/寿命到 → 该处生成站桩祖宗 */
  private launchSentinelProjectile(): void {    if (!this.player || !this.scene) return;
    const tex = this.getSentinelTexture();
    if (!tex) return;
    const {arc}=this.throwItemPlan();
    this.sentinelShots.push({
      proj: SentinelProjectile.forDeployment(this.scene,tex,arc),
      spawnOnLand: true,
      damage: -1,
      source: this.player,
      kind: 'sentinel',
      variant: 'cover',
      heading: 0,
      targetX: 0, targetZ: 0,
    });
  }

  /** ★ 世界状态落盘（exit / beforeunload）：实现在 world/WorldPersistence.ts */
  private saveWorldStateNow(): void {
    this.chunks?.flushBulletImpactBatch(); // beforeunload/回航保证层数已落库
    saveWorldStateNow(this.session, this.raster, this.worldUIManager ?? null,this.entities,this.pendingPlacedObjects);
  }

  /** ★ 世界状态恢复：实现在 world/WorldPersistence.ts */
  private restoreWorldState(data: WorldStateData): void {
    this.pendingPlacedObjects=restoreWorldState(this.scene,this.entities,this.worldUIManager??null,data);
  }


  /** One world-side activation path, shared by every non-wall placement. */
  private activateNearbyMapPlacements():void{
    if(this.phase!=='explore'||!this.pendingPlacedObjects.length)return;
    const anchors:{x:number;y:number;z:number}[]=[];
    if(this.player&&!this.player.dead)anchors.push(this.player.position);
    if(this.ship&&!this.shipDestroyed)anchors.push(this.ship.position);
    const before=this.pendingPlacedObjects;
    this.pendingPlacedObjects=this.entities.mapPlacements.restoreNearby(before,anchors,SENTINEL_WAKE_R);
    if(this.pendingPlacedObjects!==before)this._uiAllyAccum=MOBILE_RUNTIME?.2:.1;
  }

  /** ★ 放置面高度：地形 / 墙顶 取最高（墙上加墙用）
   *  ★ 2026-12-01 用户：**飞船不参与放置判定** —— 在飞船下方/附近放置时，
   *    不再把舰船甲板当成放置面（否则落点会吸到船上）。 */
  private deploySurfaceAt(x: number, z: number, y: number): number {
    return this.raster.placementHeightAt(x,z,y);
  }

  /** Shared bounded game placement + authored visual arc for all three thrown items. */
  private throwItemPlan(){
    const p=this.player.position,ray=this.cameraRay();
    const cameraOffset=Math.hypot(ray.origin.x-p.x,ray.origin.z-p.z);
    const selected=this.deployAimPoint(Math.min(CROSSHAIR_CONVERGE_DIST,DEPLOY_ITEM_RADIUS+cameraOffset),ray);
    const aim=clampDeployPoint(p,selected,(x,z)=>this.deploySurfaceAt(x,z,selected.y));
    const dx=aim.x-p.x,dz=aim.z-p.z,d=Math.hypot(dx,dz),offset=Math.min(1.05,d*.25);
    const from={x:p.x+(d?dx/d*offset:0),y:p.y+1.25,z:p.z+(d?dz/d*offset:0)};
    const arc=makeDeployArc(from,{x:aim.x,y:aim.y+.18,z:aim.z});
    return {aim,arc};
  }

  /** ★ 投送落点（2026-09-19 用户定调）：**正中心一条射线**打到"放置面"的第一个交点
   *  —— 不锁敌人/代理、不做范围判定；预览与实际落点共用本函数（预览 = 实际）。
   *  放置面包含墙顶 → 允许"墙上加墙"。 */
  private deployAimPoint(maxD=CROSSHAIR_CONVERGE_DIST,ray=this.cameraRay()): { x: number; y: number; z: number } {
    // A downward probe must not step through the .6m roof layer selection band.
    const step = .45;
    let prevT = 0;
    for (let t = step; t <= maxD; t += step) {
      const x = ray.origin.x + ray.dir.x * t;
      const y = ray.origin.y + ray.dir.y * t;
      const z = ray.origin.z + ray.dir.z * t;
      if (y <= this.deploySurfaceAt(x, z, y)) {
        let lo = prevT, hi = t;
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2;
          const mx = ray.origin.x + ray.dir.x * mid;
          const my = ray.origin.y + ray.dir.y * mid;
          const mz = ray.origin.z + ray.dir.z * mid;
          if (my <= this.deploySurfaceAt(mx, mz, my)) hi = mid; else lo = mid;
        }
        const x2 = ray.origin.x + ray.dir.x * hi;
        const z2 = ray.origin.z + ray.dir.z * hi;
        return { x: x2, y: this.deploySurfaceAt(x2, z2, ray.origin.y+ray.dir.y*hi), z: z2 };
      }
      prevT = t;
    }
    const x = ray.origin.x + ray.dir.x * maxD;
    const z = ray.origin.z + ray.dir.z * maxD;
    return { x, y: this.deploySurfaceAt(x, z, ray.origin.y+ray.dir.y*maxD), z };
  }

  /** ★ 投送落点预览：选中「祖宗 / 掩体 / 炮台」时在准星落点显示投放圈/足迹（其余情况隐藏） */
  private updateDeployPreview(): void {
    const dp = this.deployPreview;
    if (!dp) return;
    const q = this.selectedQuickItem;
    const tool=this.buildingTool;
    if(this.phase!=='explore'||this.player.dead||this.player.controlLocked||this.player.cold?.frozen||this.player.fallen||
       this.relay?.locksPlayer||this.shipDestroyed||this.returning||this.dialogue?.isActive||isMiniGameRunning()||
       isDeveloperPanelOpen()||this.worldUIManager?.hasModalOpen||this.worldUIManager?.isRelayHelpOpen||
       this.worldUIManager?.isMapPanelOpen||this.worldUIManager?.isAllyRosterOpen){
      tool?.hide();dp.hide();return;
    }
    if(tool&&(buildKind(q)||this.playerCovers.length)){
      if(tool.update(dp,this.cameraRay(),this.player.position,q))return;
    }else tool?.hide();
    const isTurret = q === 'hair_dryer' || q === 'washing_machine';
    const isDeploy = q === 'zuzong' || q === 'cover' || isTurret || q===SPELL_WALL.itemId || q===POTATO.itemId;
    if(!isDeploy || !this.itemManager?.hasItem('player',q,1)){dp.hide();return;}
    dp.hideArc();
    const plan=isTurret?null:this.throwItemPlan();
    const aim=plan?.aim??this.deployAimPoint();
    if(q==='zuzong'&&plan){
      dp.showCircle(aim.x,aim.y+.06,aim.z,1.6);
      dp.showArc(plan.arc,0x8fdcff);return;
    }
    const gy = aim.y + 0.06;
    if(q===POTATO.itemId){
      if(!this.potatoFields.canPlace){dp.hide();return;}
      dp.showCircle(aim.x,gy,aim.z,POTATO.radius);
      if(plan)dp.showArc(plan.arc,0xc9334e);
      return;
    }
    if(q===SPELL_WALL.itemId){
      const p=this.player.position;
      if(!this.spellWalls.canPlace){dp.hide();return;}
      dp.showRect(aim.x,gy,aim.z,SPELL_WALL.width,SPELL_WALL.depth,Math.atan2(aim.x-p.x,aim.z-p.z),0xff718e);
      if(plan)dp.showArc(plan.arc,0xff718e);
      return;
    }
    if (isTurret) {
      // ★ 炮台：圆形占地（= 实际落点，placeTurret 用同一函数）
      dp.showCircle(aim.x, gy, aim.z, 1.4);
      return;
    }
    const p = this.player.position;
    dp.showRect(aim.x,gy,aim.z,COVER_W,COVER_T,Math.atan2(aim.x-p.x,aim.z-p.z));
    if(plan)dp.showArc(plan.arc,0xffffff);
  }

  private launchCoverProjectile(variant:CoverVariant='cover'):boolean {
    if (!this.player || !this.scene) return false;
    const p=this.player.position;
    const building=variant==='cover'?undefined:this.buildingTool?.launch(this.cameraRay(),p,variant);
    if(variant!=='cover'&&!building)return false;
    const {aim,arc}=building?{aim:building.position,arc:buildingArc(p,building)}:this.throwItemPlan();
    this.sentinelShots.push({
      proj: SentinelProjectile.forDeployment(this.scene,coverBrickTexture(),arc),
      spawnOnLand: false,
      damage: -1,
      source: this.player,
      kind: 'cover',
      variant,building,
      heading:building?.heading??Math.atan2(aim.x-p.x,aim.z-p.z),
      targetX:aim.x,targetZ:aim.z,
    });
    return true;
  }

  private playerCovers: CoverEntity[] = [];
  private spawnCoverAt(x:number,z:number,heading:number,variant:CoverVariant,surfaceY:number,building?:BuildPose):void {
    if(building)this.buildingTool?.flying.delete(building);
    if (!this.scene) return;
    // 锚点包含墙面连续标高和悬空投送，不能再以地面查询覆盖高度。
    const y = building?.position.y ?? this.deploySurfaceAt(x,z,surfaceY);
    // ★ 血量口径（2026-12-01 用户定调）：基础血量 + 主角生命上限 × 比例
    //   （player 尚未创建时按 0 计 → 只取基础值）
    const playerMaxHp = this.player ? queryFinalStats(this.player).maxHp : 0;
    const cover = new CoverEntity(this.entities, this.scene, {
      x, y, z, heading, owner: 'player', buildTime: COVER_DEPLOY_BUILD_TIME, variant, anchored:building?.anchor,
      hp: deployableHp(variant === 'cover' ? 'cover' : 'wall', playerMaxHp),
    });
    this.applyCoverRelicGrowth(cover);
    this.playerCovers.push(cover);   // ★ 不设上限（用户定 2026-09-29）：永不挤掉旧墙
    this.fieldFx?.deploy(buildItem(variant),{x,y,z});
  }

  /** 祖宗弹纹理（懒建缓存：祖宗素材第 0 帧合成） */
  private getSentinelTexture(): THREE.CanvasTexture | null {
    if (this.sentinelTex) return this.sentinelTex;
    const asset = this.sentinelAsset ?? this.droneAsset;
    if (!asset) return null;
    try {
      const canvas = compositeFrameToCanvas(asset as unknown as FtxAsset, 0);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.sentinelTex = tex;
      return tex;
    } catch (e) {
      console.warn('[WorldMode] 祖宗弹纹理合成失败:', e);
      return null;
    }
  }

  /** 每帧推进祖宗弹：命中敌人 → 伤害（玩家弹还额外落地生成祖宗）；触地/寿命到 → 按记录处理 */
  private updateSentinelShots(dt: number): void {
    if (this.sentinelShots.length === 0 || !this.camera) return;
    for (let i = this.sentinelShots.length - 1; i >= 0; i--) {
      const rec = this.sentinelShots[i];
      const shot = rec.proj;
      const land = shot.update(dt, this.camera);
      // ★ 城墙/墙弹：不结算命中（直接飞过敌人）；飞行纯视觉，到点落在**预定落点**
      if (rec.kind === 'cover') {
        if (land) {
          this.sentinelShots.splice(i, 1);
          shot.dispose();
          this.spawnCoverAt(rec.targetX, rec.targetZ, rec.heading, rec.variant,shot.sprite.position.y-.18,rec.building);
        }
        continue;
      }
      // ★ 命中敌人：结算伤害（玩家弹用 IMPACT 公式；祖宗攻击弹用发射时算好的 damage）
      const hit = land ? null : this.sentinelShotHitEnemy(shot);
      if (hit) {
        const src = rec.source ?? this.player;
        const dmg = rec.damage >= 0
          ? rec.damage
          : Math.max(SENTINEL_IMPACT_MIN_DAMAGE, Math.round(queryFinalStats(this.player).attackPower * SENTINEL_IMPACT_ATK_RATIO));
        // 玩家祖宗弹的 dmg 已含攻击力 → 不再叠加 source.attackPower（修双计）
        applyDamage(dmg, src, hit, { hitPoint: shot.sprite.position });
      }
      if (land || hit) {
        this.sentinelShots.splice(i, 1);
        const p = shot.sprite.position;
        shot.dispose();
        if (rec.spawnOnLand) this.spawnSentinelAt(p.x,p.z,p.y-(land ? .18 : 0));
      }
    }
  }

  /** ★ 子弹扫掠采集物 → 顶部扭曲 + 采收（2026-09-14）：角色子弹经过近场植被时
   *   CPU 大摆 + 随机掉落（株级冷却门 + cap 上限，到上限株消失）。
   *  只认角色子弹（player/ally）；触发源 = ChunkManager.propRegistry（与 E 键
   *  采集同一 LOD1 物品索引）。每帧 tick 衰减在当前方法尾部统一做。 */
  private updatePlantGustSweep(dt: number): void {
    if (this.chunks) {
      this.bullets.forEachActive((b) => {
        if (b.camp !== 'player' && b.camp !== 'ally') return;
        const p = b.entity.position;
        this.chunks.forEachCollectibleNear(p.x, p.z, PROP_GUST_RADIUS, (prop) => {
          // ★ 真的摇动了（该株冷却通过）才发击草音 —— 否则每颗子弹每帧都会响
          if (plantGustAt(prop.cx, prop.cz, prop.index)) playSfx('grassHit', 110);
          // ★ 射击采收：与 E 键同一条掉落/上限管线（含株级冷却 → 一发子弹一次掉落）
          this.harvestCollectible(prop, true);
        });
      });
    }
    tickPlantGust(dt);
  }

  /** 祖宗弹命中检测（球心 ≈ 弹体中心；半径 1.0m，含高度带） */
  private sentinelShotHitEnemy(shot: SentinelProjectile): EntityBase | null {
    const p = shot.sprite.position;
    for (const e of this.combatants) {
      if (e.hp <= 0) continue;
      const dx = e.position.x - p.x;
      const dy = (e.position.y + 0.9) - p.y;
      const dz = e.position.z - p.z;
      if (dx * dx + dy * dy + dz * dz <= 1.0 * 1.0) return e;
    }
    return null;
  }

  /** 敌人索敌候选的六个复用槽。
   * 候选携带实际 actor 引用与 XYZ，选择时复制槽数据，之后由每个敌人独立刷新活目标。
   * 城墙和祖宗带 radius 表示嘲讽，其余槽为普通目标。
   */
  private readonly candSlots: TargetCandidate[] = [
    { x: 0, z: 0, radius: COVER_TAUNT_RADIUS },    // 0 城墙（最高优先·吸仇恨）
    { x: 0, z: 0, radius: SENTINEL_TAUNT_RADIUS }, // 1 祖宗（吸仇恨）
    { x: 0, z: 0, radius: undefined },             // 2 墙
    { x: 0, z: 0, radius: undefined },             // 3 玩家
    { x: 0, z: 0, radius: undefined },             // 4 舰船
    { x: 0, z: 0, radius: undefined },             // 5 友军（无人机）
  ];
  /** ★ 复用输出数组（同上：零分配；targetCandidates 不会重入） */
  private candOut: TargetCandidate[] = [];
  /** ★ 复用宿主（零分配；实现拆至 modes/world/TargetCandidates.ts） */
  private readonly candHost = {
    covers: [] as CoverEntity[],
    drones: [] as AllyBase[],
    ship: null as ShipEntity | null,
    player: null as Player | null,
    explore: false, preferShip:false,
  };

  /** ★ 敌人索敌候选（优先级从高到低，2026-12-01 用户定调）：
   *  ① 城墙（TAUNT 半径内）② 祖宗（TAUNT 半径内）
   *  ③ 墙 / 玩家 / 舰船（同优先级，按距离近→远）④ 无人机（最低）
   *  条件侧按序取第一个"在该敌视野半径内"的候选 → 实现攻击优先级队列
   *  返回复用槽；选中的 actor 由各敌人独立保留，禁止跨敌共享选中目标。 */
  private enemyTargetCandidates(enemy: EnemyBase): TargetCandidate[] {
    const h = this.candHost;
    h.covers = this.playerCovers;
    h.drones = this.drones;
    h.ship = this.ship;
    h.player = this.player;
    h.explore = this.phase === 'explore';
    const squad=this.swarm.squads.squadOf(enemy.swarmUid);
    h.preferShip=!!squad&&['harass','explore-advance'].includes(this.swarm.missionOf(squad.id)??'');
    return buildEnemyTargetCandidates(this.candOut, this.candSlots, enemy, h);
  }

  /** ★ 弹药槽条目（用户定 2026-12-14 的全新设计，两天内两次修订后）：
   *   · **基础子弹不占栏**：没选中任何槽 = 基础子弹（∞）；
   *   · 共 **6 格**，放 弹药 / 消耗品 / 可放置物；空槽自动填（获得药品、放置物优先进空槽），
   *     物品用光 → 槽自动空出；
   *   · 显示在左下角（沿用旧弹药栏行样式），点击或数字键 1-6 切换。 */
  private buildQuickSlots(): QuickSlotView[] {
    // ① 已在槽里的物品如果行囊里已经没有了 → 空出该格
    const counts = new Map<string, number>();
    if (this.itemManager) {
      for (const it of this.itemManager.getItems('player')) {
        counts.set(it.itemId, (counts.get(it.itemId) ?? 0) + it.stackSize);
      }
    }
    for (let i = 0; i < this.quickSlots.length; i++) {
      const id = this.quickSlots[i];
      if (id && (counts.get(id) ?? 0) <= 0) this.quickSlots[i] = null;
    }
    // ② 自动填充（只对"首次获得"的物品）：手动从背包页 / 基地移出的物品不会被立刻塞回去
    const inSlot = new Set<string>();
    for (const id of this.quickSlots) if (id) inSlot.add(id);
    const known = this.itemManager ? this.itemManager.getAmmoKnown() : new Set<string>();
    if (this.itemManager) {
      for (const it of this.itemManager.getItems('player')) {
        if (inSlot.has(it.itemId)) continue;
        if (!this.isQuickSlotItem(it.itemId)) continue;
        if (known.has(it.itemId)) continue;   // 已经被放进过（含被手动移出）→ 不再自动塞
        const empty = this.quickSlots.indexOf(null);
        if (empty < 0) break;   // 6 格满了：剩下的弹药不显示、不可选
        this.quickSlots[empty] = it.itemId;
        this.itemManager.markAmmoKnown(it.itemId);
        known.add(it.itemId);
        inSlot.add(it.itemId);
      }
    }
    // 用光且不在槽里的物品解除"已放"标记 → 下次再捡到还能自动进槽
    for (const id of [...known]) {
      if (inSlot.has(id)) continue;
      if ((counts.get(id) ?? 0) <= 0) this.itemManager?.unmarkAmmoKnown(id);
    }
    // ③ 选中的物品用光/被换下 → 回基础子弹
    if (this.selectedSlot > 0) {
      const id = this.quickSlots[this.selectedSlot - 1];
      if (!id || (counts.get(id) ?? 0) <= 0) {
        this.selectedSlot = 0;
        this.selectedQuickItem = 'default';
      }
    }
    // ④ 组装视图（固定 6 格，顺序即格位）
    const out: QuickSlotView[] = [];
    for (let i = 0; i < this.quickSlots.length; i++) {
      const id = this.quickSlots[i];
      if (!id) {
        out.push({ id: '', name: '', count: 0, iconId: '', selected: false, key: String(i + 1) });
        continue;
      }
      const arch = this.itemManager?.getArchetype(id);
      out.push({
        id,
        name: arch?.name ?? id,
        count: counts.get(id) ?? 0,
        iconId: id,
        selected: this.selectedSlot === i + 1,
        key: String(i + 1),
      });
    }
    return out;
  }

  /** 该物品能否放进弹药槽：弹药 / 消耗品 / 可直接放置（掩体/祖宗/炮台…） */
  private isQuickSlotItem(itemId: string): boolean {
    if (!this.itemManager) return false;
    if (FIREABLE_AMMO.has(itemId)) return true;
    return this.itemManager.isQuickSlotItem(itemId);
  }

  /** ★ 按 id 使用行囊（player 层）里的消耗品；返回是否成功（弹药槽用） */
  private useConsumableById(itemId: string): boolean {
    const im = this.itemManager;
    if (!im) return false;
    for (const it of im.getItems('player')) {
      if (it.itemId !== itemId) continue;
      return im.useItem('player', it.row, it.col).success;
    }
    return false;
  }

  /** ★ 选格（点击 / 数字键 1-6；0 = 基础子弹）。
   *  点当前已选中的槽 = 取消选中（回基础子弹），因为基础子弹不占栏。 */
  private selectQuickSlot(index: number): void {
    if (this.relay?.locksPlayer || this.player.cold?.frozen || this.player.fallen) return;
    if (index <= 0 || index > this.quickSlots.length) {
      this.selectedSlot = 0;
      this.selectedQuickItem = 'default';
      return;
    }
    if (this.selectedSlot === index) {
      this.selectedSlot = 0;
      this.selectedQuickItem = 'default';
      return;
    }
    const id = this.quickSlots[index - 1] ?? null;
    if (!id) return;   // 空槽不切换
    this.selectedSlot = index;
    this.selectedQuickItem = id;
  }

  /** ★ 滚轮切换弹药槽（dir=+1 下一个 / -1 上一个；**跳过空槽**）：
   *  0 = 基础子弹（不占栏，但参与循环，保证随时能切回普通弹）。 */
  private cycleQuickItem(dir = 1): void {
    const total = QUICK_SLOT_TOTAL + 1;   // 0 = 基础子弹
    for (let step = 1; step <= total; step++) {
      const idx = (this.selectedSlot + dir * step + total * 2) % total;
      if (idx === 0) { this.selectQuickSlot(0); return; }
      if (this.quickSlots[idx - 1]) { this.selectQuickSlot(idx); return; }
    }
  }

  /** ★ 统一属性刷新（唯一入口）：基础 = 存档原值；遗物 = 'relic' 效果源；装备 = 'equipment' 效果源；
   *   限时效果 = 队列内 consumable 源。三者在 EffectSystem 一次聚合，实体字段即最终值。 */
  private refreshPlayerStats(): void {
    const s = this.session;
    if (!s || !this.player || !this.itemManager) return;
    // ---- 基础层：存档原值（派生值一律由效果源叠加） ----
    effectSystem.setBaseStats(this.player, {
      maxHp: s.player.maxHp,
      attackPower: s.player.attackPower,
      defense: s.player.defense,
      attackSpeed: 0,
      damageReduction: 0,
      hpRegen: 0,
    });
    // ---- 遗物层：复利乘区 + 加值（每次死亡/击杀后由 statsDirty 触发重算） ----
    const mods = computeRelicModifiers(s, RELIC_ITEM_CONFIG);
    this.refreshDeployableRelics();
    this.playerPipeline.setRespawnTimeMul(mods.respawnTimeMul);
    effectSystem.setSourceEffects(this.player, 'relic', [{
      id: 'relics',
      duration: Infinity,
      mul: {
        maxHp: mods.mulHp,
        attackPower: mods.mulAtk,
        defense: mods.mulDef,
      },
      flat: {
        maxHp: mods.bonusHp,
        attackPower: mods.bonusAtk,
        defense: mods.bonusDef,
        // ★ 遗物生命回复（regen 效果，如「衣服」）→ 与装备 hpRegen 加算
        hpRegen: mods.bonusRegen,
      },
    }]);
    // ---- 装备层：加算 + 加法乘区（弹药/装备/消耗品 buff 由队列各自维护） ----
    const eq = this.itemManager.getEquipmentStats();
    // ★ 友军回血（黍姐的XX）/ 友军减伤（鱼生萌萌香）：装备汇总 → 无人机/祖宗每帧结算
    this.allyRegen = eq.allyRegen;
    this.allyDamageReduction = eq.allyDamageReduction;
    effectSystem.setSourceEffects(this.player, 'equipment', [{
      id: 'equipment',
      duration: Infinity,
      flat: {
        maxHp: eq.maxHp,
        attackPower: eq.attackPower,
        defense: eq.defense,
        attackSpeed: eq.attackSpeed,
        damageReduction: eq.damageReduction,
        hpRegen: eq.hpRegen,
        critRate: eq.critRate,
        critMult: eq.critMult,
        dodgeRate: eq.dodgeRate,
        blockRate: eq.blockRate,
        blockMult: eq.blockMult,
      },
      pct: {
        attackPower: eq.attackPct,
        defense: eq.defensePct,
      },
      healProc: eq.healProc ?? undefined,
    }]);
    // ★ 载具（逻各斯的圆凳）：躺乘姿态 + 移速大提升 + 爬坡/过坑
    //   （姿态/乘数在 Player.applyVehicleStats → VehicleRide；过坑桥接见 clampVehicle）
    this.player.applyVehicleStats(eq);
    this.player.controller.moveSpeed = PLAYER_MOVE_SPEED * this.player.moveSpeedMul;
  }

  /** ★ 治疗转伤害（遥·幽隙栖萤 口径）：累计治疗量 ≥ 阈值 → 对半径内最多 N 名敌人结算
   *  伤害 = 累计治疗量 × ratio（直接扣血、不经减法防御——按法术伤害口径） */
  private updateHealProc(): void {
    const p = this.player;
    const proc = p.healProc;
    if (!proc || p.hp <= 0 || p.healBuffer < HEAL_PROC_MIN_HEAL) return;
    const heal = p.healBuffer;
    p.healBuffer = 0;
    const dmg = Math.max(1, Math.round(heal * proc.ratio));
    const r2 = proc.radius * proc.radius;
    const px = p.position.x, pz = p.position.z;
    const targets = this._healProcTargets;
    targets.length = 0;
    for (const e of this.combatants) {
      if (e.hp <= 0) continue;
      const dx = e.position.x - px;
      const dz = e.position.z - pz;
      if (dx * dx + dz * dz <= r2) targets.push(e);
    }
    if (targets.length === 0) return;
    targets.sort((a, b) => {
      const adx = a.position.x - px, adz = a.position.z - pz;
      const bdx = b.position.x - px, bdz = b.position.z - pz;
      return adx * adx + adz * adz - (bdx * bdx + bdz * bdz);
    });
    const n = Math.min(proc.maxTargets, targets.length);
    for (let i = 0; i < n; i++) {
      // ★ 法术口径：跳过减法防御（其余照常，事件统一在 applyDamage）
      applyDamage(dmg, p, targets[i], {
        type: 'arts',
        ignoreDefense: true,
        // ★ 纵向问目标自己（别写死 +1.0：对高个敌人会落到大腿）
        hitPoint: { x: p.position.x, y: targets[i].hitAnchorY(), z: p.position.z },
      });
    }
  }

  /** ★ 航行推进：耗油 + 油尽惩罚（扣当前血量一半 → 当前位置就近安全点紧急停靠） */
  private updateSail(dt: number): void {
    const s = this.session;
    if (!s || !this.ship) return;
    const sh = s.ship;
    sh.position.x = this.ship.position.x;
    sh.position.z = this.ship.position.z;
    if (!this.ship.sailable) return;
    sh.fuel = Math.max(0, sh.fuel - travelConfig.fuelDrainPerSec * dt);
    if (sh.fuel > 0) return;
    // 油尽：扣半血 + 紧急停靠（就近安全点）
    applyShipDamage(s, sh.hp * travelConfig.emergencyHpLossRatio);
    this.ship.hp = sh.hp;
    if (isShipDestroyed(s)) return; // 毁灭由结算/复活面板接管
    this.requestDock(true);
  }

  /** ★ 出击槽 ↔ 世界友军**全量同步**（增/删/换；2026-09-14 重做）：
   *  - 只处理入驻槽位的友军（slotIndex ≥ 0；道具召唤的无人机不动）
   *  - 槽位已空/换型 → 销毁对应世界实体；槽位有友军无实体 → 生成
   *  - 调用点：停靠（航行→探索）、出舱（舰内→探索）、探索期换装变化 */
  private syncSlotAllies(onEntry=false): void {
    if(onEntry)for(const id of this.session?.player.slots??[]){
      if(id)this.fieldFx?.equipped(id,this.player.position);
    }
    if (!this.droneAsset) return;
    const slots = this.itemManager?.getSlots?.() ?? [];
    const wanted = new Map<number, string>();
    for (let i = 0; i < slots.length; i++) {
      const id = slots[i];
      if (id && allyPlaybackRegistry.has(id)) wanted.set(i, id);
    }
    // ① 回收：槽位已空 / 换型 → 销毁世界实体
    for (let i = allySystem.allies.length - 1; i >= 0; i--) {
      const d = allySystem.allies[i];
      if (d.slotIndex < 0) continue;
      if (wanted.get(d.slotIndex) === d.itemId) continue;
      allySystem.remove(d);
      d.retire('recycled');
    }
    // ② 补齐：有槽位但没有实体 → 生成
    for (const [slotIndex, itemId] of wanted) {
      if (allySystem.allies.some((d) => d.slotIndex === slotIndex && d.itemId === itemId)) continue;
      allyPlaybackRegistry.get(itemId)!.spawn({
        itemId,
        slotIndex,
        spawnDroneNearPlayer: (slot, id) => this.spawnDroneNearPlayer(slot, id),
      });
    }
  }

  /** ★ 镜头调度步进：缓入缓出 + 绕注视点的球面弧（pivot 为空则线性），
   *  完成后交还控制权 */
  private updateCamBlend(dt: number): void {
    const B = this.camBlend;
    const cam = this.camera;
    if (!B || !cam) return;
    B.follow?.();
    B.t += dt;
    const hold=B.emergencyLanding?1.0:0;
    const k = Math.min(1,Math.max(0,(B.t-hold)/(B.dur-hold)));
    const e = k * k * (3 - 2 * k);
    interpCamPose(B.fromPos, B.fromQuat, B.toPos, B.toQuat, e, B.pivot, cam.position, cam.quaternion);
    if(B.emergencyLanding && k<1){
      const shake=emergencyLandingPose(B.t).shake;
      cam.position.x+=shake*Math.sin(B.t*29);
      cam.position.y+=shake*.7*Math.cos(B.t*37);
      cam.position.z+=shake*.45*Math.sin(B.t*19);
    }
    if (k >= 1) {
      this.camBlend = null;
      B.onDone?.();
    }
  }

  /** ★ 飞行追尾相机（航行期替代 CameraController）：机后上方平滑跟随 + 看向机头前方。
   *  首帧直接就位（否则从舰内相机位慢慢飞过来 → 前几秒看着黑屏/别处）。 */
  private updateFlightCamera(dt: number): void {
    const cam = this.camera;
    if (!cam || !this.ship) return;
    const sp = this.ship.position;
    const f = this.ship.forward;
    const dist = travelConfig.flightCamDist;
    const tx = sp.x - f.x * dist;
    const ty = sp.y - f.y * dist + travelConfig.flightCamUp;
    const tz = sp.z - f.z * dist;
    const k = this.flightCamInit ? 1 - Math.exp(-dt * travelConfig.flightCamDamp) : 1;
    this.flightCamInit = true;
    cam.position.x += (tx - cam.position.x) * k;
    cam.position.y += (ty - cam.position.y) * k;
    cam.position.z += (tz - cam.position.z) * k;
    cam.lookAt(sp.x + f.x * 8, sp.y + f.y * 8 + 1.2, sp.z + f.z * 8);
  }

  /** ★ 停靠请求（F/油尽）：进入**降落进近**（§19.7）——保留前进速度、低操控、
   *  自动收油下降；进近一开始就切【细化】+ 当前位置 3×3 强制构建（进近漂移量
   *  远小于细化环半径）→ 触地那刻地形已就绪。触地收尾见 finishDock。 */
  private requestDock(emergency: boolean): void {
    if (this.phase !== 'sail' || !this.session || !this.ship || this.landing
      || this.takeoff || this.camBlend) return;
    this.landing = {
      phase: 'approach', t: 0, fromY: 0, toX: 0, toZ: 0,
      exitX: 0, exitY: 0, exitZ: 0, emergency,
    };
    this.landingTouchdown = false;
    this.ship.beginLanding();
    landingCamera.shot = null; // 高空段追尾；降到起调高度再切观察机位
    // ★ 降落冲刺：立刻转细化 + 落点 3×3 强制构建 + 放开闸门；
    //   优先级（进近窗口内）= 当前块 > 机头方向下一块 > 十字臂 > 其余
    const fw = this.ship.forward;
    this.chunks.rushTerrain(this.ship.position.x, this.ship.position.z, fw.x, fw.z);
    this.worldUIManager.setDockButtonVisible(false);
  }

  /** ★ 触地 → 落稳段：记录安全落点 + 解析玩家下机点（舰船侧旁），
   *  并启动镜头调度后半程（当前机位 → 角色机位，与落稳同时结束）。 */
  private beginSettle(): void {
    const L = this.landing;
    if (!L || !this.ship) return;
    const cur = this.ship.position;
    const sp = resolveShipDockSpawn(this.raster,cur.x,cur.z,this.ship.headingValue);
    L.phase = 'settle';
    L.t = 0;
    L.fromY = cur.y;
    L.toX = sp.x;
    L.toZ = sp.z;
    // One real terrain batch at touchdown, before calculating exit height and settled pose.
    if(!this.bossRun)this.chunks.digLandingCrater(sp.x,sp.z,L.emergency);
    this.landingFire.trigger(renderManager.fxRuntime,sp.x,sp.z,this.ship.forward,
      (x,z)=>this.raster.surfaceHeightAt(x,z),L.emergency);
    landingCamera.shot = null; // 观察机位结束，交棒落稳段镜头
    // ★ 触地期预算化布置：分析表+可行表分帧预计算（落稳收尾只提交；修 F 卡顿）
    {
      const _tp = performance.now();
      const landing = this.pickEnemyLanding(sp);
      worldPerf.pickMs = performance.now() - _tp;
      const tableR = Math.min(240, Math.max(144, Math.hypot(landing.x - sp.x, landing.z - sp.z) + 60));
      this.swarm.data.preparePlan(landing.x, landing.z, tableR, sp.x, sp.z);
      this.planPrepKey = { x: sp.x, z: sp.z, lx: landing.x, lz: landing.z, r: tableR };
    }
    // 玩家下机点：舰船右舷侧旁（不在机体里）
    const exit = playerExitPoint(this.ship, this.raster, sp.x, sp.z);
    L.exitX = exit.x; L.exitY = exit.y; L.exitZ = exit.z;
    // ★ 镜头调度收尾：从当前（已预调度过半的）机位 → 角色机位；与落稳同步结束
    const cam = this.camera;
    if (!cam) return;
    const fromPos = cam.position.clone();
    const fromQuat = cam.quaternion.clone();
    this.cameraCtrl.snapTo(exit.x, exit.y, exit.z);
    this.cameraCtrl.update(1, { x: 0, y: 0 }, 0,
      { x: exit.x, y: 0, z: exit.z, height: exit.y, jump: 0 }, false);
    const toPos = cam.position.clone();
    const toQuat = cam.quaternion.clone();
    cam.position.copy(fromPos);
    cam.quaternion.copy(fromQuat);
    this.camBlend = {
      t: 0, dur: L.emergency?EMERGENCY_SETTLE_SECONDS:WorldMode.LAND_SETTLE_SECONDS,
      emergencyLanding:L.emergency,
      fromPos, fromQuat, toPos, toQuat,
      // 绕"角色焦点"的球面弧收尾（观察机位 → 角色机位，不直线穿地）
      pivot: new THREE.Vector3(exit.x, exit.y + 1.6, exit.z),
      onDone: () => { this.player.controlLocked = false; },
    };
  }

  /** ★ 落稳段步进：世界 XZ 锁在实际触地点，仅按原有动画调整高度。相机独立运行。 */
  private updateSettle(dt: number): void {
    const L = this.landing;
    if (!L || !this.ship) return;
    L.t += dt;
    const dur=L.emergency?EMERGENCY_SETTLE_SECONDS:WorldMode.LAND_SETTLE_SECONDS;
    const k = Math.min(1,L.t/dur);
    const e = k * k * (3 - 2 * k);
    const x = L.toX;
    const z = L.toZ;
    const gy = this.ship.groundSupportAt(x,z);
    if(L.emergency){
      const impact=emergencyLandingPose(L.t);
      this.ship.settleStep(x,THREE.MathUtils.lerp(L.fromY,gy,impact.sink)+impact.bounce,
        z,impact.pitch,impact.roll,.0);
    }else this.ship.settleStep(x,THREE.MathUtils.lerp(L.fromY,gy,e),z);
    if (k >= 1) this.finishDock();
  }

  /** ★ 敌方登陆点（rts 同口径）：以舰为圆心 160m 一圈 16 向找可行点（不堵/不淹） */
  /**
   * ★ 落点可达性打分（局部小洪泛，半径 r）：reach 覆盖 / pass 覆盖。
   *
   * ★★ 为什么需要（2026-11-15 实测取证）：原实现只查「非坑 + 高度 ≥ -1.0」就 return
   *   **第一个**方向 ⇒ 会选中**孤立平台**（周围 4m 内落差 > CLIMB_MAX 1.2m ⇒ S0 洪泛
   *   reach 只扩散 2 格）⇒ `analyzeScanBody` 的 coverSlots / posts / highGround /
   *   **trenchLines 全部为空**（实测该方向 coverSlots=0、trenchLines=3条0点）。
   *   ⇒ 工兵拿不到任何战壕件（战壕线取件恒 null），表现为「挖战壕链路不通」。
   *   16 方向实测：12 个正常（trenchLines 17~33 点），只有 2 个 reach≈0 的退化点，
   *   而 pickEnemyLanding 恰好总选到第一个（deg 0）。
   *
   * 成本：半径 28 ⇒ n=15 ⇒ 225 格 × 3 phase × 16 方向 ≈ 3600 格，落地一次性。
   */
  private landingReachScore(x: number, z: number, r = 24): number {
    const b = scanBegin(this.raster, x, z, r);
    // ★ 只跑到 phase 2（通行面 + 可达洪泛）就够 —— **跳过 phase 3 的宽度 BFS**
    //   （本函数只用 pass/reach；width 是给战术用的，白算）
    let guard = 0;
    while (b.phase < 2 && guard++ < 8) { scanStep(b, 1e9); }
    let passN = 0, reachN = 0;
    for (let i = 0; i < b.n * b.n; i++) {
      if (b.pass[i]) passN++;
      if (b.reach[i]) reachN++;
    }
    return passN > 0 ? reachN / passN : 0;
  }

  private pickEnemyLanding(ship: { x: number; z: number }): { x: number; z: number } {
    // ★ 不再「第一个通过就 return」：扫 16 方向，取**局部可达性最高**的（见 landingReachScore）。
    //   ★★ 但必须**早退**：本函数在 beginSettle（触地帧）同步执行，
    //     全扫 16 个方向的洪泛会把那一帧吃掉几十毫秒（按 F 卡顿的元凶）。
    //     够好（reach 覆盖 ≥ 0.5）就立刻返回，只保留"全都不好时取最好者"的兜底。
    let best: { x: number; z: number } | null = null;
    let bestScore = -1;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const x = ship.x + Math.cos(a) * 160;
      const z = ship.z + Math.sin(a) * 160;
      if (this.raster.tileDefAt(x, z).genRole === 'pit' || !this.raster.canApproach(x,z)) continue;
      if (this.raster.surfaceHeightAtFor(x, z, 0) < -1.0) continue;
      const sc = this.landingReachScore(x, z);
      if (sc >= 0.5) return { x, z };   // ★ 够好 → 早退（多数情况只跑 1~3 个方向）
      if (sc > bestScore) { bestScore = sc; best = { x, z }; }
    }
    return best ?? { x: ship.x + 160, z: ship.z };
  }

  /** ★ 触地收尾：舰船落位、角色在下机点接管、友军部署、恢复水面/云月。
   *  镜头调度已在 beginSettle 启动（与落稳同步结束），此处不再重建过渡。 */
  private finishDock(debugHaimao=false): void {
    if (!this.session || !this.ship) return;
    const _tDock = performance.now();
    const emergency = this.landing?.emergency ?? false;
    const L = this.landing;
    this.landing = null;
    this.landingTouchdown = false;
    const cur = this.ship.position;
    const sp = L ? {x:L.toX,z:L.toZ} : resolveShipDockSpawn(this.raster,cur.x,cur.z,this.ship.headingValue);
    this.setPhase('explore');     // ★ 落地停稳 = 人下机到地面（露天环境 + 恢复昼夜）
    if (this.bossRun || !this.night || !isNight(renderManager.clock.hour)) this.planDefence(sp);
    else {
      this.planPrepKey = null;
      this.swarm.data.abortPlan();
    }
    // ★ 世界时钟 HUD：落地起算计时 + 事件戳复位（接敌/总攻）
    this.dockSimS = this.simT;
    this.contactSimS = -1;
    this.assaultSimS = -1;
    // ★★ 「325 地图」彩蛋提示（2026-07-21 用户定）：种子含连续 "325" ⇒ 每个 chunk 都是 325。
    //   玩家进的是完全不同的世界 ⇒ 给一条横幅，否则会以为地形出错。
    if (seedHas325(this.raster.worldSeed)) {
      this.worldUIManager?.showNotice('欢迎进入325领域', 10);
    }
    // ★ Boss 战：落地后在舰船前方生成普瑞赛斯（一次性）
    if (this.bossRun && !this.bossEntity) this.spawner.spawnBoss(sp.x, sp.z);
    this.ship.position.x = sp.x;
    this.ship.position.z = sp.z;
    this.ship.land();
    this.entities.onEntityMoved(this.ship); // 航行期索引未逐帧刷新 → 停靠后就位
    this.session.ship.position = { x: sp.x, z: sp.z };
    this.chunks.setWaterVisible(true);      // 停靠：恢复水面渲染
    renderManager.setCloudWind(0, 0);       // 停靠：机身风场归零（云恢复自然漂移）
    // ★ 角色在下机点就位（舰船侧旁，不在飞机里）；控制权由镜头调度结束交还
    const exit = L && (L.exitX !== 0 || L.exitZ !== 0)
      ? { x: L.exitX, y: L.exitY, z: L.exitZ }
      : playerExitPoint(this.ship, this.raster, sp.x, sp.z);
    const p = this.player;
    p.controlLocked = true;
    p.position.x = exit.x;
    p.position.z = exit.z;
    p.position.y = exit.y;
    this.worldUIManager.setDockButtonVisible(false);
    this.worldUIManager.setCombatHudVisible(true); // ★ 停靠后：正式绘制战斗 HUD
    this.syncSlotAllies(true);                     // ★ 停靠后：友军出队（与出击槽全量同步）
    this.activateNearbyMapPlacements();           // 停靠位置或下机点靠近：才恢复历史放置物
    this.showFloatingAt(exit.x, exit.y + 1.6, exit.z, emergency ? '紧急停靠' : '已停靠', 'heal');
    this.placeNetherPortal(exit.x, exit.z);
    // 兜底：若镜头调度意外缺失（无相机/被取消），直接就位并交还控制
    if (!this.camBlend) {
      this.cameraCtrl.snapTo(exit.x, exit.y, exit.z);
      p.controlLocked = false;
    }
    // 在夜间停靠时，落地的这一帧就关闭航行终端和敌军投放。
    if (!this.bossRun) this.night?.update(0,this.cameraCtrl.getFrame().forward,debugHaimao);
    worldPerf.dockMs = performance.now() - _tDock;
  }

  private planDefence(sp:{x:number;z:number}):void {
    // ★ S0 勘察 + 战术布置：每次落地重做（舰船换登陆点）；展开轴=扫描走廊（掩体朝舰船，战壕脚底下）
    // ★ 完整移植（rts 同口径）：**敌方登陆点**在距舰 ~160m 的可行方向 → planDefense(落点)；
    //   事态环/防区/工事带都以**走廊**展开（不贴脸），PassTable 舰心窗罩住 舰↔落点 走廊。
    const _tPlan = performance.now();
    const landing = this.pickEnemyLanding(sp);
    worldPerf.pickMs = performance.now() - _tPlan;
    const tableR = Math.min(240, Math.max(144, Math.hypot(landing.x - sp.x, landing.z - sp.z) + 60));
    const P = this.planPrepKey;
    this.planPrepKey = null;
    const same = P !== null
      && Math.hypot(P.x - sp.x, P.z - sp.z) < 1.0
      && Math.hypot(P.lx - landing.x, P.lz - landing.z) < 1.0
      && Math.abs(P.r - tableR) < 0.5;
    if (same) {
      this.swarm.data.commitPlan(simNow());   // ★ 预计算就绪：只提交（几毫秒）
    } else {
      this.swarm.data.abortPlan();
      this.swarm.data.planDefense(landing.x, landing.z, tableR, simNow(), sp.x, sp.z);
    }
    worldPerf.planMs = performance.now() - _tPlan;
    worldPerf.planAnalyzeMs = this.swarm.data.planPerf.analyze;
    worldPerf.planPassMs = this.swarm.data.planPerf.pass;
  }

  // ============================================================
  // ★ 舰内房间（2026-09-13 用户定调）
  //   F 靠近舰船 → 进入舰内（类似基地的 3D 房间，可走动）；舱内三站：
  //   起飞（回航行）/ 返回罗德岛号 / 下船 / 加工台 / 背包。世界在舱内期间冻结（同航行期）。
  // ============================================================

  // ============================================================
  // ★ 事件 / 对话（2026-09-14）
  //   · 探索期：区块激活抽选事件 → 刷 NPC 实体，近处 E 对话
  //   · 舰内：固定锚点交互站（F 交谈），与按钮条并存
  // ============================================================

  /** ★ 区块激活：世界事件抽选 → 刷事件 NPC（探索期；位置/结果确定性：同天同块稳定） */
  private onChunkActivated(cx: number, cz: number): void {
    if (this.phase !== 'explore' || !this.scene || !this.dialogue) return;
    if (this.npcs.length >= WorldMode.MAX_EVENT_NPCS) return;
    const ev = this.eventSystem.rollWorldEvent(cx, cz);
    if (!ev) return;
    const assetUrl = ev.npc.portrait;
    if (!assetUrl) return;
    // 位置：chunk 内确定性随机点（避开坑/水/过低/玩家近旁）
    const seed = this.raster.worldSeed + 7717;
    const x = cx * CHUNK_SIZE + 4 + hash2(cx * 131 + 17, cz * 197 + 31, seed) * (CHUNK_SIZE - 8);
    const z = cz * CHUNK_SIZE + 4 + hash2(cx * 313 + 41, cz * 419 + 53, seed) * (CHUNK_SIZE - 8);
    const p = this.player?.position;
    if (p && (x - p.x) ** 2 + (z - p.z) ** 2 < 14 * 14) return;
    const role = this.raster.tileDefAt(x, z).genRole;
    if (role === 'pit' || role === 'liquid' || !this.raster.canApproach(x,z)) return;
    const y = this.raster.surfaceHeightAt(x, z);
    if (y < -1.2) return;
    void loadFtxCached(assetUrl)
      .then((asset) => {
        if (!this.scene || this.phase !== 'explore') return; // 期间模式退出/换阶段
        if (this.npcs.length >= WorldMode.MAX_EVENT_NPCS) return;
        const npc = new NpcEntity(this.entities, this.scene, asset, {
          x, y, z,
          npcId: ev.id,
          name: ev.npc.speaker,
          dialogue: ev.dialogue,
          eventId: ev.id,
        });
        this.npcs.push(npc);
        this.showFloatingAt(x, y + 2.6, z, '？', 'heal');
      })
      .catch((err) => console.warn('[事件] NPC 立绘加载失败:', assetUrl, err));
  }

  /** 只有实际生成的 325 地块允许召唤，原有登舰/访客/事件交互优先。 */
  private canSummonZcHere(): boolean {
    if (!this.session || this.phase !== 'explore' || this.player.dead || this.shipDestroyed || this.returning) return false;
    const p=this.player.position;
    return isZcSummonField(this.raster,p.x,p.z);
  }

  private startZcSummon(): void {
    if (!this.session || !this.scene || !this.canSummonZcHere() || this.player.controlLocked
      || this.worldUIManager.hasModalOpen || isMiniGameRunning()) return;
    const session=this.session;
    const scene=this.scene;
    const order=new ZcSummonOrder(session,this.itemManager,()=>this.canSummonZcHere(),g=>this.onDialogueGrant(g));
    let alive=true, requested=false, summoned:NpcEntity|null=null;
    const showNpc=()=>{
      if(requested)return;requested=true;
      void loadFtxCached(ZC_ASSET).then(asset=>{
        if(!alive||this.session!==session||this.scene!==scene||!this.canSummonZcHere())return;
        const p=this.player.position;
        const cx=Math.floor(p.x/CHUNK_SIZE),cz=Math.floor(p.z/CHUNK_SIZE);
        // Spawn beside the player without crossing out of this actual 325 chunk.
        const center=(cx+.5)*CHUNK_SIZE;
        const x=Math.min((cx+1)*CHUNK_SIZE-1,Math.max(cx*CHUNK_SIZE+1,p.x+(p.x<center?3:-3)));
        const z=Math.min((cz+1)*CHUNK_SIZE-1,Math.max(cz*CHUNK_SIZE+1,p.z));
        const y=this.raster.surfaceHeightAt(x,z);
        summoned=new NpcEntity(this.entities,scene,asset,{x,y,z,npcId:'zc_summoned',name:'ZC',dialogue:'visitor_zc'});
        this.showFloatingAt(x,y+2.6,z,'ZC 已召唤','heal');
      }).catch(err=>console.warn('[ZC] 立绘加载失败，遗物仍可正常领取',err));
    };
    const game=new ZcSummonGame(order,this.iconRegistry,{onSummoned:showNpc,onDispose:()=>{
      alive=false;summoned?.dispose();summoned=null;
    }});
    const close=()=>{
      if(this.session===session&&this.phase==='explore'){
        this.player.controlLocked=false;this.binding?.setLockSuspended(false);
      }
    };
    if(startMiniGameInstance(game,{onFinish:close,onCancel:close})){
      this.player.controlLocked=true;this.binding?.setLockSuspended(true);
    }
  }

  private talkBlocked = (x:number,y:number,z:number):boolean => {
    if(this.raster.surfaceHeightAtFor(x,z,y)>y-.1)return true;
    queryStaticObstaclesInto(x,z,.15,this.talkObstacles);
    for(const o of this.talkObstacles) {
      if(Math.abs(o.y-y)>o.hy+.12)continue;
      if(pushOutOBB(x,z,.15,o.x,o.z,o.hw??o.r,o.hl??o.r,o.yaw??0))return true;
    }
    return false;
  };

  /** ★ 开始与事件 NPC 对话（探索期；锁玩家操作，结束回调恢复） */
  private startNpcDialogue(npc: NpcEntity): void {
    if (!this.dialogue) return;
    if (!this.dialogue.start(npc.dialogueTree, { eventId: npc.eventId ?? undefined })) return;
    this.pendingNpc = npc;
    this.player.controlLocked = true;
    eventBus.emit('dialogue', { id: npc.dialogueTree });
  }

  /** ★ 途中访客对话：暂停赶路 + 看向玩家；结束由 dialogue.onEnd 续行/离舰 */
  private startVisitorDialogue(v: VisitorNpcBase): void {
    if (!this.dialogue || !this.visitorManager?.markSeen(v)) return;
    if (!this.dialogue.start(v.approachDialogue)) return;
    this.pendingVisitor = v;
    v.setPaused(true);
    v.faceToward(this.player.position.x, this.player.position.z);
    this.player.controlLocked = true;
    eventBus.emit('dialogue', { id: v.approachDialogue });
  }

  /** 子空间播放器系统桥：沿用主世界的背包、快捷栏道具与按键语义。 */
  private createSpacePlayerSystems(): SpacePlayerSystems {
    return {
      toggleInventory: () => {
        this.worldUIManager?.toggleInventory();
        return !!this.worldUIManager?.isInventoryOpen;
      },
      isInventoryOpen: () => !!this.worldUIManager?.isInventoryOpen,
      isModalOpen:()=>!!this.worldUIManager?.hasModalOpen||isDeveloperPanelOpen(),
      presentHud:(hp,maxHp,dt)=>this.worldUIManager?.updateSubspaceHud(hp,maxHp,dt,this.buildQuickSlots(),this.player.effects),
      floatingText:(x,y,text,kind)=>this.worldUIManager?.showFloatingText(x,y,text,kind==='hurt'?'hurt':kind==='knock'?'crit':'normal'),
      moveSpeed:()=>PLAYER_MOVE_SPEED*this.player.moveSpeedMul,
      getQuickSlots: () => this.buildQuickSlots().map((s) => ({
        id: s.id, name: s.name, count: s.count, selected: s.selected, key: s.key,
      })),
      selectQuickSlot: (index: number) => this.selectQuickSlot(index),
      cycleQuickItem: (dir: number) => this.cycleQuickItem(dir),
      cancelQuickSlot:()=>this.selectQuickSlot(0),
      isSelectedConsumable:()=>this.itemManager?.getArchetype(this.selectedQuickItem)?.type==='consumable',
      useSelectedItem: () => {
        const id = this.selectedSlot > 0 ? (this.quickSlots[this.selectedSlot - 1] ?? null) : null;
        if (!id) return false;
        if(this.itemManager?.getArchetype(id)?.type!=='consumable')return false;
        const used=this.useConsumableById(id);if(used)this.refreshPlayerStats();return used;
      },
      getSelectedItemId: () => this.selectedSlot > 0 ? (this.quickSlots[this.selectedSlot - 1] ?? null) : null,
      getItemCount: (itemId: string) => {
        if (!this.itemManager) return 0;
        let n = 0;
        for (const it of this.itemManager.getItems('player')) if (it.itemId === itemId) n += it.stackSize;
        return n;
      },
      grantItem: (itemId: string, count: number) => {
        if (!this.itemManager || count <= 0) return false;
        const ok = this.itemManager.addItem('player', itemId, count);
        if (ok) { this.statsDirty = true; this.worldUIManager?.flashItemAndRefresh(itemId); }
        return ok;
      },
      removeItem: (itemId: string, count: number) => {
        if (!this.itemManager || count <= 0) return false;
        return this.itemManager.removeItem('player', itemId, count);
      },
    };
  }

  /** 进入一个战场子空间（对话/支线统一入口）：共享主画布并暂停大世界。 */
  private openBattlefieldSpace(spaceId: string, asset: import('../services/fx/AssetSource').FrameAssetSource | null): boolean {
    if (!this.renderer || !this.session || !this.player) return false;
    const enemies = this.mobDefs.map((d) => ({
        id: d.id, name: d.name, asset: d.asset, hp: d.hp, attackPower: d.attackPower,
        attackType: (d.attackType === 'ranged' ? 'ranged' : 'melee') as 'melee' | 'ranged',
        scale: d.scale,
      }));
    const session = startBattlefieldSpace(spaceId, {
      renderer: this.renderer,
      binding:this.binding,
      fxSource:renderManager.fxRuntime&&this.bullets?{
        runtime:scene=>renderManager.fxRuntime!.forkScene(scene,this.renderer!),
        projectiles:(scene,capacity)=>this.bullets.forkPresentation(scene,capacity),
      }:undefined,
      stats: () => queryFinalStats(this.player),
      session: this.session,
      asset,
      protagonistAsset: this.protagonistAssetRef,
      enemies,
      systems: this.createSpacePlayerSystems(),
      onClose: (result) => this.onBattlefieldSpaceClosed(spaceId, result),
    }, this.renderer);
    if (!session) return false;
    this.setActiveSpace(session);
    return true;
  }

  private onBattlefieldSpaceClosed(spaceId: string, result: SpaceResult): void {
    this.setActiveSpace(null);
    const temporaryIds=getSpace(spaceId)?.temporaryItemIds??[];
    if (temporaryIds.length && this.session && this.itemManager) {
      // 方块道具只属于方块下界子空间：离开即从所有背包/快捷栏清除，带回主世界就没了。
      // 逐物品精确清除（同层多种方块分别扣数量）
      for (const layer of ['player', 'ship', 'base'] as const) {
        for (const id of temporaryIds) {
          const n = this.itemManager.getItems(layer).filter(it => it.itemId === id).reduce((a, b) => a + b.stackSize, 0);
          if (n > 0) this.itemManager.removeItem(layer, id, n);
        }
      }
      const slots = this.itemManager.getAmmoSlots();
      for (let i = 0; i < slots.length; i++) {
        const sid = slots[i];
        if (sid && temporaryIds.includes(sid)) { slots[i] = null; this.itemManager.unmarkAmmoKnown(sid); }
      }
      for (const id of temporaryIds) this.itemManager.unmarkAmmoKnown(id);
      this.selectedSlot = 0; this.selectedQuickItem = 'default'; this.statsDirty = true;
      SaveSystem.save(this.session);
    }
    if (spaceId === 'school_revenge' && result.outcome === 'win' && this.session) {
      // 寒哥报仇成功 → 寒哥变成特雷西娅 + 特雷西娅的祝福遗物
      this.dialogue?.start('visitor_hange_theresa_first');
      this.player.controlLocked = true;
      eventBus.emit('dialogue', { id: 'visitor_hange_theresa_first' });
      SaveSystem.save(this.session);
    }
    if (spaceId === 'jurassic' && this.session && this.itemManager) {
      const flags = this.session.story.flags;
      if (result.outcome === 'steal') {
        flags.minshu_usb = 1;
        this.worldUIManager?.showNotice('已拿到老头子的U盘！回去交给岷叔', 9);
        SaveSystem.save(this.session);
      } else if (result.outcome === 'defect') {
        flags.minshu_trex = 1;
        const grant = this.itemManager.grantItem('trex_mount', 1, 'npc');
        this.onDialogueGrant({ kind: 'item', id: 'trex_mount', count: 1, success: grant.ok });
        this.worldUIManager?.showNotice('老头子把霸王龙坐骑交给了你', 9);
        SaveSystem.save(this.session);
      }
    }
    if (result.outcome === 'win' && (result.reward||result.bonusReward) && this.session && this.itemManager) {
      // 稀有首通道具优先结算；背包没有空间时不记已领取，下一次仍可获得。
      if(result.bonusReward&&!this.session.story.flags[spaceId+'_bonus_claimed']){
        const {itemId,count}=result.bonusReward;
        const grant=this.itemManager.grantItem(itemId,count,'npc');
        if(grant.ok)this.session.story.flags[spaceId+'_bonus_claimed']=1;
        this.onDialogueGrant({kind:'item',id:itemId,count,success:grant.ok});
      }
      if(result.reward){
        const grant = this.itemManager.grantItem(result.reward.itemId, result.reward.count, 'npc');
        this.onDialogueGrant({ kind: 'item', id: result.reward.itemId, count: result.reward.count, success: grant.ok });
      }
      // 记录已通过：后续支线/重复检测可按 flag 判断。
      this.session.story.flags[`${spaceId}_cleared`] = 1;
      SaveSystem.save(this.session);
    }
    if (spaceId === 'rabbit_field' && (result.outcome === 'win' || result.outcome === 'lose')) {
      this.showTutouResultDialogue(result.outcome === 'win');
    }
  }

  /** 兔头 DPS 检测结算台词：达标 super~big~cup!!!；未达标 臭中杯。 */
  private showTutouResultDialogue(pass: boolean): void {
    if (!this.dialogue) return;
    const treeId = pass ? 'visitor_tutou_pass' : 'visitor_tutou_fail';
    if (this.dialogue.start(treeId)) {
      this.player.controlLocked = true;
      const v = this.visitorManager?.insiders.find(x => x.def.id === 'tutou');
      if (v) v.faceToward(this.player.position.x, this.player.position.z);
      eventBus.emit('dialogue', { id: treeId });
    }
  }

  // ============================================================
  // 下界传送门（进入方块世界子空间）
  // ============================================================
  private placeNetherPortal(px: number, pz: number): void {
    this.removeNetherPortal();
    if (!this.scene || !this.raster) return;
    const offsets: Array<[number, number]> = [[-5, 0], [5, 0], [0, 5], [0, -5], [-5, -4], [5, 4], [-6, 3], [6, -3]];
    let chosen: { x: number; z: number; y: number } | null = null;
    for (const [ox, oz] of offsets) {
      const x = px + ox, z = pz + oz;
      const y = this.raster.surfaceHeightAt(x, z);
      if (!Number.isFinite(y) || y < -1.2) continue;
      if (this.raster.tileDefAt(x, z).genRole === 'liquid') continue;
      chosen = { x, y, z };
      break;
    }
    if (!chosen) chosen = { x: px - 4, z: pz, y: this.raster.surfaceHeightAt(px - 4, pz) };
    const group = new THREE.Group();
    group.name = 'nether-portal';
    const obsidianMat = new THREE.MeshStandardMaterial({ color: 0x1a0f2b, roughness: 0.4, metalness: 0.35, emissive: 0x160526, emissiveIntensity: 0.8 });
    const addBar = (w: number, h: number, x: number, y: number, z: number): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.5), obsidianMat);
      m.position.set(x, y, z);
      group.add(m);
    };
    // 黑曜石框：4 宽 × 5 高（内空 2×3）
    addBar(0.5, 5.0, -1.5, 2.5, 0);
    addBar(0.5, 5.0, 1.5, 2.5, 0);
    addBar(2.5, 0.5, 0, 4.75, 0);
    addBar(2.5, 0.5, 0, 0.25, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0xb24dff, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 3.9), mat);
    plane.position.set(0, 2.5, 0);
    group.add(plane);
    // 内侧竖纹
    for (let i = -1; i <= 1; i++) {
      const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 3.8), new THREE.MeshBasicMaterial({ color: 0xe6b3ff, transparent: true, opacity: 0.75, depthWrite: false, toneMapped: false }));
      stripe.position.set(i * 0.75, 2.5, 0.02);
      group.add(stripe);
    }
    const light = new THREE.PointLight(0xa64dff, 18, 12, 2);
    light.position.set(0, 2.4, 0);
    group.add(light);
    // 朝向出生点方向，保证下机就能看到
    group.position.set(chosen.x, chosen.y, chosen.z);
    group.lookAt(px, chosen.y, pz);
    this.scene.add(group);
    this.netherPortal = { group, x: chosen.x, y: chosen.y, z: chosen.z, mat, light };
  }

  private removeNetherPortal(): void {
    const p = this.netherPortal;
    if (!p) return;
    p.group.removeFromParent();
    p.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.netherPortal = null;
  }

  private updateNetherPortal(): void {
    const p = this.netherPortal;
    if (!p) return;
    const t = simNow();
    p.mat.opacity = 0.58 + 0.22 * (0.5 + 0.5 * Math.sin(t * 3.4));
    p.light.intensity = 14 + 8 * (0.5 + 0.5 * Math.sin(t * 3.4 + 1.2));
  }

  private isNearNetherPortal(x: number, z: number): boolean {
    const p = this.netherPortal;
    if (!p) return false;
    return (x - p.x) ** 2 + (z - p.z) ** 2 <= 2.6 * 2.6;
  }

  private tryEnterNetherPortal(): boolean {
    const p = this.netherPortal;
    if (!p) return false;
    const pl = this.player.position;
    if ((pl.x - p.x) ** 2 + (pl.z - p.z) ** 2 > 2.6 * 2.6) return false;
    const flags = this.session?.story.flags ?? {};
    const questJurassic = !!flags.minshu_quest && !flags.minshu_usb && !flags.minshu_trex;
    return this.openBattlefieldSpace(questJurassic ? 'jurassic' : 'voxel_nether', null);
  }

  /** 交接共享画布期间暂停世界。回舱时保留舱内的鼠标和昼夜规则。 */
  private setActiveSpace(space: BattlefieldSpaceSessionHandle | null): void {
    if (this.activeSpace && this.activeSpace !== space) this.activeSpace.dispose();
    this.activeSpace = space;
    this.night?.setHidden(!!space || this.phase==='interior');
    const blocked = !!space || this.phase === 'interior';
    if (this.binding) {
      Object.assign(this.binding.input, createInputActions());
      this.binding.resetActions();
      this.binding.setLockSuspended(!space&&blocked);
    }
    this.player.controlLocked = blocked;
    this.worldUIManager?.setSubspaceHud(!!space);
    renderManager.setClockPaused(blocked || this.shipDestroyed);
  }

  /**
   * ★ 获得物品播报（唯一出口）：击杀掉落 / 采集 / 周期补给 都走这里。
   *   · 成功 → 右上角「获得物品」+ 背包图标闪；
   *   · 失败（背包满）→ 红字提示，不闪格子。
   */
  private announceGrant(ok: boolean, itemId: string, count: number): void {
    this.worldUIManager?.showPickupResult(itemId, ok, count);
    if (ok) this.worldUIManager?.flashItemAndRefresh(itemId);
  }

  /**
   * ★ 对话奖励上屏：对话/访客送物资或遗物时，走右上角「获得物品」播报。
   *   与击杀掉落、采集复用同一条渠道（WorldUIManager.showPickupResult），观感统一。
   *   · 背包满 → success=false → 红字「背包已满，无法拾取 X」；
   *   · 遗物不入背包 → 只播报、**不闪背包格子**（闪了也没有那个格子）。
   */
  private onDialogueGrant(g: DialogueGrant): void {
    // ★ 遗物不入背包：播报照常（success 决定文案），但不闪背包格子（本来就没有那个格子）
    this.worldUIManager?.showPickupResult(g.id, g.success, g.count);
    if (g.success && g.kind === 'item') this.worldUIManager?.flashItemAndRefresh(g.id);
    else if (g.success && g.kind==='relic' && this.session) {
      // Shared mid-sortie relic grant path: refresh stats and periodic supplies,
      // preserving existing accumulated timers rather than starting their clocks over.
      this.statsDirty=true;
      this.refreshDeployableRelics();
      const old=this.timedRelics;
      this.timedRelics=relicTimedFor(this.session,RELIC_ITEM_CONFIG).map(t=>({
        itemId:t.itemId,interval:t.interval,timer:Math.min(t.interval,old.find(o=>o.itemId===t.itemId)?.timer??0),
      }));
    }
  }

  /**
   * ★ 对话点名的「小游戏请求」：对话树把某个剧情 flag 置位表示"谈完要开局"。
   *   目前只有鹰叫王子的校队检测（flag: yjwangzi_trial_start）。
   *
   * 流程：对话结束 → 本方法检出 flag → 开局 → 结算按分数播对应结果树 →
   *   结果树结束再次进 onEnd（此时 flag 已清）→ 正常收尾（访客离舰 / 解锁输入）。
   * ★ 返回 true 表示"已接管"，onEnd 必须直接 return，**不要**再走访客离舰那套收尾 ——
   *   否则人走了、结果对话还在说话。
   */
  private tryStartMiniGameFromFlags(session: GameSession): boolean {
    const flags = session.story.flags;
    if (!flags.yjwangzi_trial_start) return false;
    flags.yjwangzi_trial_start = 0;   // ★ 先清位：小游戏/结果树期间的任何重入都不会再触发

    const ok = startMiniGame('alignment_trial', {
      onFinish: (r) => {
        const tree = r.score >= 80 ? 'yjwangzi_result_high'
          : r.score >= 50 ? 'yjwangzi_result_mid'
          : 'yjwangzi_result_low';
        console.log(`[校队检测] 得分 ${r.score}（${r.detail ?? ''}）→ ${tree}`);
        this.dialogue.start(tree);
      },
      onCancel: () => {
        // 放弃：按最低档走，剧情不断线（访客照常离舰）
        this.dialogue.start('yjwangzi_result_low');
      },
    });
    if (!ok) {
      // 开局失败（未登记/已有小游戏在跑）→ 兜底按最低档，别把对话卡死
      this.dialogue.start('yjwangzi_result_low');
      return true;
    }
    return true;
  }

  /** ★ 采集物入仓（用户定 2026-12-01）：默认进飞船仓库；飞船满了再回落到玩家背包。
   *  采集 / 采矿 / 砍伐等"从世界获取资源"的落点统一走这里（击杀掉落不在此列）。 */
  private storeGatherDrop(itemId: string, count: number,point:{x:number;y:number;z:number}): boolean {
    return this.itemManager?.grantItem(itemId, count, 'gather',point).ok === true;
  }

  /** ★ 采收（E 自动接触 / 子弹命中共享）：掉落入包 + 株采集次数 +1。
   *  · 株级冷却 → 不抽干（auto 接触每帧触发 / 快枪多弹都只按株节流）
   *  · 次数达 cap → 标记已采 + 重贴（株消失）；背包满 → 不消耗株 */
  private harvestCollectible(c: DecorPropInstance, auto = false): void {
    if (c.unavailable || !this.itemManager || !this.worldUIManager) return;
    const drop = collectibleDropOf(c.key);
    if (!drop) return;
    const cap = collectibleCapOf(c.key);
    if (cap <= 0) return; // ★ 无上限声明 = 不可采（保守防御）
    // ★ 株级冷却门：同株两次产出间隔（秒）。E auto 每帧触发 / 一条弹道数次扫掠，
    //   都只让"每次经过"消费 1 次 → 株的 cap 不被一次贴脸/一发弹幕抽干。
    if (!plantDropTryClaim(c.cx, c.cz, c.index, (drop.cooldown ?? 0.35) * 1000)) return;
    const count = drop.min + Math.floor(Math.random() * (drop.max - drop.min + 1));
    const ok = this.storeGatherDrop(drop.itemId, count,{x:c.x,y:c.y+.35,z:c.z});
    if (ok) {
      // ★ 采集次数 +1；到 cap → 株消失（重贴，从渲染与查询索引中移除）
      this.chunks.advanceCollectible(c.cx, c.cz, c.index, cap);
      // 旧金色采集光芒已移除；编辑器采集特效通过真实入库来源在植株位置播放。
      this.announceGrant(true, drop.itemId, count);
    } else if (!auto || this.autoPickToastCd <= 0) {
      this.announceGrant(false, drop.itemId, count);
      if (auto) this.autoPickToastCd = 2;
    }
  }

  /** ★ 舰内固定位事件（2026-09-16 改版）：
   *   ① 三个**固定功能站**（加工台 / 航行终端 / 下船）—— 走到地面光圈里按 E 触发；
   *      其中【起飞】与【返回罗德岛号】合成"航行终端"一件事的两个选项。
   *   ② NPC / 访客交谈站 —— 仍然注册进同一份交互站列表。
   *   功能站**排在最前面**：交互站取"最近的一个"，并列时先注册者胜 → 功能优先。 */
  private applyShipInteriorEvents(interior: BaseScene): void {
    if (!this.eventSystem || !this.dialogue) return;
    const S = WorldMode.SHIP_STATIONS;
    const stations: BaseStation[] = [
      {
        x: S.nav.x, z: S.nav.z, rx: S.nav.rx, rz: S.nav.rz, label: S.nav.label,
        cb: () => this.openNavChoice(),
      },
      {
        x: S.craft.x, z: S.craft.z, rx: S.craft.rx, rz: S.craft.rz, label: S.craft.label,
        cb: () => { void this.openShipCrafting(); },
      },
      {
        x: S.exit.x, z: S.exit.z, rx: S.exit.rx, rz: S.exit.rz, label: S.exit.label,
        cb: () => this.exitShipInterior(),
      },
    ];
    const pads = [
      { x: S.nav.x, z: S.nav.z, color: S.nav.color, radius: S.nav.pad, label: S.nav.label },
      { x: S.craft.x, z: S.craft.z, color: S.craft.color, radius: S.craft.pad, label: S.craft.label },
      { x: S.exit.x, z: S.exit.z, color: S.exit.color, radius: S.exit.pad, label: S.exit.label },
    ];
    const fixed = this.eventSystem.fixedEvents('ship');
    stations.push(...fixed.map((f) => ({
      x: f.x, z: f.z, rx: 2.4, rz: 2.0,
      label: this.eventSystem.label(f.event),
      cb: () => {
        if (this.dialogue.start(f.event.dialogue, { eventId: f.event.id })) {
          interior.focusDialogue(this.dialogue,f.x,f.z);
          this.player.controlLocked = true;
          eventBus.emit('dialogue', { id: f.event.dialogue });
        }
      },
    })));
    const quads = fixed.map((f) => ({ x: f.x, z: f.z, assetUrl: f.event.npc.portrait }));
    const guests = interiorVisitors(this.visitorManager?.insiders ?? [], (v, x, z, index) => {
      if(!this.visitorManager?.markSeen(v))return;
      if (!this.dialogue.start(v.visitDialogue)) return;
      interior.focusDialogue(this.dialogue, x, z, index);
      this.pendingVisitor = v;
      this.player.controlLocked = true;
      eventBus.emit('dialogue', { id: v.visitDialogue });
    });
    interior.setEventStations([...stations, ...guests.stations]);
    interior.setEventNpcs([...quads, ...guests.quads]);
    interior.setEventBodies(guests.bodies);
    interior.setStationPads(pads); // ★ 功能站地面光圈（玩家看得见走到哪能按键）
  }

  // ============================================================
  // ★ 环境音效（2026-09-17 用户点题：地上走 / 在水里 / 走过草丛 / 击中草丛）
  //   曲目表 src/config/sfx.ts；三条触发线：
  //     脚步 + 拨草 → updateAmbientSfx（本文件）
  //     入水/涉水   → WaterFx.entry/wade（复用水面泛波节拍）
  //     击草       → updatePlantGustSweep（plantGustAt 冷却通过才算一次）
  // ============================================================

  /** 累计水平位移（米）；达到 STEP_DISTANCE 播一步（跑得快 → 步频自然高） */
  private stepAccum = 0;
  /** 上一帧玩家坐标（算位移用） */
  private stepLastX = 0;
  private stepLastZ = 0;
  /** 草丛检测节拍累计（秒；不是每帧查——附近植被查询有开销） */
  private grassCheckAccum = 0;

  /**
   * ★ 环境音效每帧推进（仅探索期）：脚步按位移触发，草丛按 0.2s 节拍查询。
   *   水里那两条不在这里（WaterFx 已经算好了入水/泛波节拍）。
   */
  private updateAmbientSfx(dt: number): void {
    const pl = this.player;
    if (!pl || pl.dead || pl.controlLocked) return;
    const p = pl.position;
    const dx = p.x - this.stepLastX;
    const dz = p.z - this.stepLastZ;
    this.stepLastX = p.x;
    this.stepLastZ = p.z;
    const dist = Math.hypot(dx, dz);
    const speed = dt > 1e-3 ? dist / dt : 0;
    if (speed > 0.4) {
      // ---- 脚步：每走 STEP_DISTANCE 米一步 ----
      this.stepAccum += dist;
      if (this.stepAccum >= WorldMode.STEP_DISTANCE) {
        this.stepAccum = 0;
        this.playFootstep(p.x, p.z);
      }
      // ---- 拨草：脚下 1.3m 内有植被 → 沙沙声（550ms 节流防糊成一片） ----
      this.grassCheckAccum += dt;
      if (this.grassCheckAccum >= 0.2) {
        this.grassCheckAccum = 0;
        let near = false;
        this.chunks.forEachCollectibleNear(p.x, p.z, 1.3, () => { near = true; });
        if (near) playSfx('grassBrush', 550);
      }
    } else {
      this.grassCheckAccum = 0;
      // 站着别积压距离（否则一动就连响好几步）
      this.stepAccum = Math.min(this.stepAccum, WorldMode.STEP_DISTANCE * 0.6);
    }
  }

  /** ★ 单步脚步音：按脚下地块 + 附近植被选音色（水/坑不响，交给涉水音） */
  private playFootstep(x: number, z: number): void {
    const td = this.raster.tileDefAt(x, z);
    if (td.genRole === 'liquid' || td.genRole === 'pit') return;
    if (td.genRole === 'platform') { playSfx('stepStone', 120); return; }
    let hasGrass = false;
    this.chunks.forEachCollectibleNear(x, z, 1.6, () => { hasGrass = true; });
    playSfx(hasGrass ? 'stepGrass' : 'stepDirt', 120);
  }

  /**
   * ★★ 阶段切换**唯一入口**（2026-09-18 收口）：所有与 phase 绑定的副作用都在这里，
   *   调用方只管"要切到哪个阶段"。
   *
   *   为什么必须有这个：在此之前 5 个赋值点各写一遍（BGM / 环境 / 飞行模式 /
   *   昼夜冻结 / 水面 / 粗块 / 涉水轨），**每新增一条不变量就要补 5 处**，
   *   漏一处就是一段时间状态不对（syncSceneBgm 曾因此散落 10 处调用）。
   *
   *   不变量一览（phase → 副作用）：
   *   | phase    | 环境   | 室内低耗 | 昼夜冻结 | 水面 | 粗块 | 涉水轨 | 云风场 |
   *   |----------|--------|----------|----------|------|------|--------|--------|
   *   | sail     | world  | false    | false    | 隐藏 | true | 停     | 机身速度 |
   *   | explore  | world  | false    | false    | 显示 | false| 由 update 裁决 | 0 |
   *   | interior | ship   | **true** | **true** | 隐藏 | 保持 | **停** | 0 |
   *
   *   ★ 2026-11-28：航行期恢复云流体推进（低耗档只留给舰内），机身速度经
   *     renderManager.setCloudWind 注入云速度场；世界空间云层（SkyDome deck）与
   *     云流体高精度（10 次/秒）只在 sail 开启 —— 飞机可在云层上/下/中穿飞。
   *
   *   ★ 与 `shipDestroyed` 的冻结互不冲突：那条不是 phase 变化，单独维护。
   */
  private setPhase(next: 'sail' | 'explore' | 'interior'): void {
    if(next!=='explore')this.sceneryPhysics?.clear();
    if (next !== 'explore') this.disasters?.shelter();
    if (next !== 'explore') { this.relay?.leave(); this.chests?.leave(); this.regional?.leave(); }
    this.crystalFall.reset();
    this.phase = next;
    this.night?.setHidden(next!=='explore');
    if (next !== 'explore') { this.deployPreview?.hide(); this.buildingTool?.hide(); }
    const env: 'ship' | 'world' = next === 'interior' ? 'ship' : 'world';
    if (env !== this.envKind) {
      this.envKind = env;
      renderManager.setEnvironment(env);   // 内部会重置云场 → 只在真的切换时调
    }
    renderManager.setInteriorLowCost(next === 'interior');
    renderManager.setCloudFlight(next === 'sail');          // 云层/云流体高精度只给航行
    if (next !== 'sail') renderManager.setCloudWind(0, 0); // 非航行：机身风场清零
    renderManager.setClockPaused(next === 'interior');
    if (next !== 'interior') {
      this.chunks.setWaterVisible(next === 'explore');
      // ★ 2026-11-14：同步开关水面离屏法线图（renderDetailRT）。
      //   航行期跳过 → 不再用无效 program 渲染 RT，消除每帧 `useProgram` 报错
      //   ×256 造成的驱动阻塞（用户侧表现即「按 F 后整个画面卡死几秒」）。
      sharedWaterMaterial.enabled = next === 'explore';
      // ★ 切精细走闸门（2026-11-14 修落地卡顿）：program 未编译完时保持粗块，
      //   落地不等驱动编译（单帧冻结 12s）；就绪后 openFineGate 自动切入。
      //   explore 必须有精细地形（探索期物理/碰撞依赖）→ 闸门强制打开。
      if (next === 'explore') {
        // ★ 2026-11-14 用户定调：按 F 后的重活一律异步，落地先看粗块也能接受。
        //   原 forceFineMode() 会**无条件**打开闸门 → program 未编译完时现场同步
        //   编译 → 单帧冻结数秒（实测 longtask 12s+）。
        //   改为 requestFineMode()：闸门未开就继续用粗块顶着，
        //   program 就绪后 openFineGate() 自动切入精细。
        this.chunks.requestFineMode();
        // ★ 落地完成 → 降落期结束：恢复粗块+细块正常创建流程（用户定调）
        this.chunks.endLandingPhase();
        // ★ 打印落地新增的 program（材质类型 × 数量）——直指"落地现场编译了什么"
        {
          const all = this.renderer?.info.programs ?? [];
          const cnt = (a: string[]): Record<string, number> =>
            a.reduce<Record<string, number>>((m, n) => ((m[n] = (m[n] ?? 0) + 1), m), {});
          const before = cnt(enterProgramNames);
          const after = cnt(all.map((p) => p.name));
          const added = Object.keys(after)
            .filter((k) => (after[k] ?? 0) > (before[k] ?? 0))
            .map((k) => `${k}×${(after[k] ?? 0) - (before[k] ?? 0)}`);
          console.info('[shader] 落地 programs =', all.length, '新增:', added.join(', ') || '无');
          // ★ program.name 对未命名材质为空（上面的 ×9 就是）→ 补场景材质统计交叉定位
          const matStat = new Map<string, number>();
          this.scene?.traverse((o) => {
            const mm = (o as unknown as { material?: THREE.Material | THREE.Material[] }).material;
            if (!mm) return;
            for (const m of Array.isArray(mm) ? mm : [mm]) {
              const k = `${m.type}${m.name ? '/' + m.name : ''}`;
              matStat.set(k, (matStat.get(k) ?? 0) + 1);
            }
          });
          console.info('[shader] 场景材质', [...matStat].map(([k, n]) => `${k}×${n}`).join(', '));
        }
      } else {
        this.chunks.setCoarseMode(true);
        // ★ 2026-11-14 用户定调「水面着色器可以每天预载」：
        //   航行期不显示水面，但先把 program 异步编译好 → 按 F 落地时零等待。
        //   做法：临时 visible=true → compileAsync(真实 scene) → 完成后按当前模式隐藏。
        //   ⚠ 绝不能用「假 Mesh + sharedWaterMaterial」预热（上次失败的原因）：
        //     该材质依赖 FFT 渲染目标，预热时为空 → 链接失败 → three 缓存无效
        //     program → 实战每帧 useProgram 报错、驱动侧持续阻塞（卡死几秒）。
        if (!waterProgramPrewarmed && this.renderer && this.camera) {
          waterProgramPrewarmed = true;
          this.chunks.setWaterVisible(true);
          void this.renderer.compileAsync(this.scene!, this.camera)
            .catch(() => { /* 编译失败不阻塞游戏 */ })
            .finally(() => { if (!this.chunks.isFineMode()) this.chunks.setWaterVisible(false); });
        }
      }
    }
    // ★ 舰内时 update 直接 return，涉水轨不会被裁决 → 必须在这里显式停
    if (next === 'interior') this.waterFx?.stopWade();
    this.syncSceneBgm();
  }

  /**
   * ★ 场景音：只在「船内」放音乐，野外放低音量环境音（用户定调 2026-09-17）。
   *   interior（舰内舱）→ 舰船曲《生命流》
   *   explore（下机到野外）→ 环境音循环底噪（微风；不是音乐，不违背"出去不放 BGM"）
   *   sail（驾驶舰船航行）→ 静音（航行段也算「在外面」：出击进图第一件事就是停音乐）
   *   基地曲不在这里：由 main.enterBaseMode 下发。
   */
  private syncSceneBgm(): void {
    // ★ 引擎循环音（独立通道，与 BGM 互不打断）：只有航行段响，落地/进舱淡出
    //   ★ 只停引擎轨——无参 stopLoopSfx() 会连涉水轨一起停（涉水轨在 explore 段由
    //     updateWadeLoop 每帧重起，被误停会出现一瞬断音）
    if (this.phase === 'sail') playLoopSfx('shipEngine');
    else stopLoopSfx('shipEngine');
    // ① 航行段永远静音（用户定调：在外面飞就不放音乐），优先级最高
    if (this.phase === 'sail') { stopBgm(); return; }
    // ② 敌人大举入侵（近舰敌军持续超标）→ 战斗曲（WebAdapter 换曲 = 旧轨淡出 + 新轨淡入）
    if (this.spawner.warnShown) { playBgm('battle'); return; }
    // ③ 常态
    if (this.phase === 'interior') playBgm('ship');
    else playBgm('ambient'); // explore
  }

  /** 进入舰内房间（E 调用：仅探索期落地后、靠近舰船；返回是否进入） */
  private enterShipInterior(): boolean {
    // ★ 转场吃键（2026-09-30）：进舱这次 F 的边沿不再触发任何世界交互；出舱同理（见 exitShipInterior）
    this.binding?.consumeInteract();
    this.binding?.consumeUseItem();
    if (!this.ship || !this.scene || !this.camera || !this.renderer) return false;
    if (this.phase !== 'explore' || this.shipInterior) return false;
    this.camBlend = null; // ★ 进舰取消在途镜头过渡（房间 setupCamera 直接接管）
    if (this.shipDestroyed) return false;
    const sp = this.ship.position;
    const p = this.player.position;
    const d2 = (p.x - sp.x) ** 2 + (p.z - sp.z) ** 2;
    if (d2 > WorldMode.REBOARD_RADIUS ** 2) return false;
    if (!this.protagonistAssetRef) return false;

    let interior: BaseScene;
    try {
    const shipRoom = (baseRoomsJson as unknown as { shipRoom: import('../ui/base/BaseScene').RoomDef }).shipRoom;
    // ★ 独立场景：舰内只画自己（世界粗块/地形/天空/雾全部不参与）
    this.interiorScene = new THREE.Scene();
    this.interiorScene.background = new THREE.Color(0x0b1016);   // 舰内保持灰底（用户定调）
    interior = new BaseScene(this.interiorScene, {
      rooms: [shipRoom],
      onTouchInventory:()=>this.worldUIManager.toggleInventory(),
      protagonistAsset: this.protagonistAssetRef,
      droneAsset: this.droneAsset ?? undefined,
      itemManager: this.itemManager,
      renderer: this.renderer,
    });
    interior.setupCamera(this.camera);
    interior.setUiBlocking(() => isDeveloperPanelOpen() || this.dialogue?.isActive || isMiniGameRunning()
      || (this.worldUIManager?.hasModalOpen ?? false)
      || (this.craftingOverlay?.isOpen() ?? false));       // ★ 加工台打开时也要收提示（2026-09-16 修）
    } catch (err) {
      console.error('[interior] 创建失败:', err);
      return false;
    }
    this.shipInterior = interior;
    // ★ 进舱：船内环境 / 舰船 BGM / 昼夜冻结 / 关云月亮离屏 / 停涉水轨 —— 全在 setPhase 里
    this.setPhase('interior');
    // ★ 舰内屏幕叠加（暗角）；随舰内房间一起创建 / 销毁
    this.interiorFx = new RoomPostFx();
    this.player.controlLocked = true;
    this.player.visible = false;
    this.worldUIManager?.setCombatHudVisible(false);
    this.worldUIManager?.setMinimapVisible(false);
    this.worldUIManager?.setDockButtonVisible(false);
    this.worldUIManager?.setBoardPrompt(false);
    this.worldUIManager?.closePanel('map-panel');
    this.worldUIManager?.setAssaultBanner('舰内 · 驾驶舱', false);
    this.worldUIManager?.clearVisitorNotice(); // 已回舰：到访提示谢幕（人在房间里了）
    // （环境切换 / 飞行模式 / 昼夜冻结 / 涉水轨 / 水面 已由 setPhase('interior') 统一处理：
    //   舰内要关天空/云/月亮/水的离屏 pass，否则离屏 RT 与主渲染形成 feedback loop）
    // ★ 舰内操作全部事件触发式（2026-09-16 用户定调：加工台/下船/起飞/返回罗德岛号
    //   都做成走到指定区域按键触发，不再有按钮条）。
    //   ★ 按键：舱内**只用 F**（用户定调 2026-09-16）——E 是"进舱"的键，
    //     如果舱内也认 E，落地的同一次按键会连带触发舱内最近的站点。
    interior.setPromptKey('f');
    this.applyShipInteriorEvents(interior);
    return true;
  }

  /** ★ 舰内三个**固定交互站**（2026-09-16 用户定调：全部事件触发式，
   *   走到地面光圈里按 E，不再有 DOM 按钮条）。
   *   ★ 起飞 与 返回罗德岛号 **合成一件事的两个选项**（航行终端面板二选一）。
   *   坐标是驾驶舱房间本地坐标（单间 x∈[-12.6,12.6]，z∈[-8.1,7.8]），
   *   与 RoomDecor.decorateCockpit 里摆的实体座子一一对应（导航台 / 工作台 / 舱门）。 */
  private static readonly SHIP_STATIONS = {
    nav:   { x: 9.8,  z: 5.6, rx: 3.2, rz: 2.6, pad: 3.0, color: 0xffb765, label: '航行终端' },
    craft: { x: -9.8, z: 5.6, rx: 3.2, rz: 2.6, pad: 3.0, color: 0x7ce0c8, label: '加工台' },
    exit:  { x: 0,    z: 7.2, rx: 3.4, rz: 2.0, pad: 2.8, color: 0x8fd0ff, label: '下船' },
  } as const;

  /** ★ 航行终端：起飞 / 返回罗德岛号 —— 一件事的两个选项。
   *  返航代价高（结束本次出击）→ 选中后仍走一次二次确认。 */
  private openNavChoice(): void {
    const content = document.createElement('div');
    content.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:16px;padding:22px 36px;color:#eaf6ff;text-align:center;';
    const title = document.createElement('div');
    const locked=this.departureLocked;
    title.textContent = locked ? '航行终端已锁定' : '航行模式已就绪';
    title.style.cssText = 'font-size:19px;font-weight:bold;color:#ffc98a;letter-spacing:2px;';
    const sub = document.createElement('div');
    sub.textContent = locked ? '请先击败海猫。战斗期间无法起飞或返回罗德岛号。' : '舰船已加注完毕，请选择接下来的行动。';
    sub.style.cssText = 'color:#454b54;font-size:14px;line-height:1.7;';
    title.style.color = locked ? '#a23529' : '#6a5018';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:14px;flex-wrap:wrap;justify-content:center;';

    const takeoff = createButton({
      label: '起飞', style: 'primary', size: 'lg',
      onClick: () => {
        if (this.departureLocked) return;
        this.worldUIManager?.closePanel('interior-nav');
        this.exitShipInterior();
        this.tryBoardShip();
      },
    });
    const back = createButton({
      label: '返回罗德岛号', style: 'secondary', size: 'lg',
      onClick: () => {
        this.worldUIManager?.closePanel('interior-nav');
        this.openReturnConfirm();
      },
    });
    // ★ 不提供"取消"：面板自带关闭（右上角 / ESC），用户定调去掉这个按钮
    if (locked) {
      takeoff.disabled=back.disabled=true;
      row.style.opacity='.45';
    }
    row.append(takeoff, back);
    content.append(title, sub, row);
    this.worldUIManager?.openPanel({
      id: 'interior-nav',
      title: '航行终端',
      render: () => content,
      onClose: () => {},
    });
  }

  /** Both ordinary return and existing story completion use the same visual transition. */
  private beginReturnSequence(): void {
    if(this.departureLocked || this.returning || !this.onReturn)return;
    this.returning=true;
    this.bomberBursts.clear();
    this.landingFire.clear();this.spellWalls.clear();this.potatoFields.clear();this.mortons.clear();
    try{this.returnSequence=new DepartureSequence(null,'return',this.session?.ship?.techTree);}
    catch(err){console.warn('[WorldMode] 返航镜头不可用',err);this.finishReturnSequence();}
  }
  private finishReturnSequence(): void {
    const cb=this.onReturn;
    if(!this.returning||!cb)return;
    this.returnSequence?.dispose();
    this.returnSequence=null;
    this.onReturn=null;
    cb();
  }

  /** ★ 返回罗德岛号确认面板（舰内按钮触发；确认后才出舱返航） */
  private openReturnConfirm(): void {
    if (this.departureLocked) return;
    const content = document.createElement('div');
    content.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:14px;padding:22px 36px;color:#eaf6ff;font-size:14px;text-align:center;';
    const title = document.createElement('div');
    title.textContent = '返回罗德岛号？';
    title.style.cssText = 'font-size:19px;font-weight:bold;color:#8ac8ff;letter-spacing:2px;';
    const body = document.createElement('div');
    body.textContent = '将立即结束本次出击，启程返回罗德岛号（本日战斗进度不会保留）。';
    body.style.cssText = 'color:#a8c4e0;line-height:1.7;';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:14px;';
    const cancel = createButton({
      label: '取消', style: 'secondary', size: 'md',
      onClick: () => this.worldUIManager?.closePanel('interior-return'),
    });
    const confirm = createButton({
      label: '确认返航', style: 'danger', size: 'md',
      onClick: () => {
        if (this.departureLocked) return;
        this.worldUIManager?.closePanel('interior-return');
        this.exitShipInterior();
        this.beginReturnSequence();
      },
    });
    row.append(cancel, confirm);
    content.append(title, body, row);
    this.worldUIManager?.openPanel({
      id: 'interior-return',
      title: '返回罗德岛号',
      render: () => content,
      onClose: () => {},
    });
  }

  /** ★ 舰内加工台（懒建覆盖层；与基地加工台同一实现） */
  private async openShipCrafting(): Promise<void> {
    if (!this.craftingManager || !this.itemManager || !this.iconRegistry) return;
    if (!this.craftingOverlay) {
      this.craftingOverlay = new CraftingOverlay(this.craftingManager, this.itemManager, this.iconRegistry);
    }
    // ★ 等背景/模块素材加载完再开页，否则首次打开加工模块没有背景（2026-09-16 修复）
    await this.craftingOverlay.load().catch((err) => console.error('[interior] 加工台加载失败:', err));
    this.craftingOverlay.show('ship');
  }

  /** 离开舰内房间（按来源恢复：探索=回地面 / 航行=回驾驶；相机瞬移防长镜头） */
  private exitShipInterior(): void {
    if (!this.shipInterior) return;
    this.craftingOverlay?.hide();
    this.worldUIManager?.closePanel('interior-return');
    this.shipInterior.dispose();
    this.shipInterior = null;
    this.interiorFx?.dispose();
    this.interiorFx = null;
    this.interiorScene = null; // 场景随房间一并废弃（下次重建）
    this.worldUIManager?.setAssaultBanner(null);
    // 回地面：露天环境 / 静音 / 昼夜解冻 / 水面恢复 / 细化 LOD —— 全在 setPhase 里
    this.setPhase('explore');
    // ★ 舰内换装落地：出舱时与世界侧对齐（友军增删换 + 角色贴片立即重挂）
    this.syncSlotAllies(true);
    this.combatItems?.syncLoadout();
    this.player.controlLocked = false;
    this.player.visible = true;
    this.worldUIManager?.setCombatHudVisible(true);
    this.worldUIManager?.setMinimapVisible(true); // ★ 修复：舰内隐藏的小地图出舱恢复（否则一去不回）
    this.worldUIManager?.setDockButtonVisible(false);
    // ★ 转场吃键：出舱这次 F（舱内站点触发）的边沿不得留给世界 → 防"出舱当帧又进舱"
    this.binding?.consumeInteract();
    this.binding?.consumeUseItem();
    const p = this.player.position;
    this.cameraCtrl?.snapTo(p.x, p.y, p.z);
  }

  /** ★ 登船起飞（探索期靠近舰船按 F；2026-09-12 用户定调：舰船当实体载具）：
   *  收起友军 → 回航行阶段（起飞爬升段 + 追尾相机 + 航行极简帧），可继续飞行。 */
  private tryBoardShip(): boolean {
    if (this.departureLocked) return false;
    if (!this.ship || !this.session || this.camBlend) return false;
    const p = this.player.position;
    const s = this.ship.position;
    const dx = p.x - s.x, dz = p.z - s.z;
    if (dx * dx + dz * dz > WorldMode.REBOARD_RADIUS ** 2) return false;
    this.pendingPlacedObjects.push(...this.entities.mapPlacements.suspendNonWalls(entity=>{
      if(entity instanceof AllyBase)allySystem.remove(entity);
    }));
    allySystem.suspendForTravel();
    this.saveWorldStateNow(); // 原地常驻物在回航时也落盘
    this.spawner.recallAllEnemies();   // ★ 起飞统一回收：全部存活敌人撤离（不算击杀）
    this.takeoff = true;
    this.ship.beginTakeoff();
    this.setPhase('sail');        // ★ 登船起飞：静音 + 粗块 LOD + 藏水面 + 飞行模式（统一收口）
    this.player.controlLocked = true;
    this.worldUIManager.setCombatHudVisible(false);
    this.worldUIManager.setDockButtonVisible(true);
    this.showFloatingAt(s.x, s.y + 2.5, s.z, '起飞', 'heal');

    // ★ 镜头调度（上机）：角色第三人称 → 追尾机位（目标每帧跟随舰船爬升）
    const cam = this.camera;
    if (cam) {
      const follow = (): void => {
        if (!this.ship || !this.camBlend) return;
        const sp = this.ship.position;
        const f = this.ship.forward;
        const dist = travelConfig.flightCamDist;
        const tx = sp.x - f.x * dist;
        const ty = sp.y - f.y * dist + travelConfig.flightCamUp;
        const tz = sp.z - f.z * dist;
        this.camBlend.toPos.set(tx, ty, tz);
        _camMat.lookAt(
          _camEye.set(tx, ty, tz),
          _camAt.set(sp.x + f.x * 8, sp.y + f.y * 8 + 1.2, sp.z + f.z * 8),
          _camUp,
        );
        this.camBlend.toQuat.setFromRotationMatrix(_camMat);
      };
      this.camBlend = {
        t: 0, dur: WorldMode.CAM_BLEND_UP,
        fromPos: cam.position.clone(),
        fromQuat: cam.quaternion.clone(),
        toPos: new THREE.Vector3(),
        toQuat: new THREE.Quaternion(),
        pivot: null, // 上机：直线（机位相邻，无需弧线）
        follow,
        onDone: () => { this.flightCamInit = true; }, // 交还追尾相机（位置已一致 → 无跳变）
      };
      follow();
    } else {
      this.flightCamInit = false;
    }
    return true;
  }

  /** ★ 舰船复活（结算页按钮）：回满血满油，恢复探索 */
  private reviveShip(): void {
    if (!this.session || !this.ship) return;
    reviveShip(this.session);
    this.ship.hp = this.session.ship.hp;
    this.shipDestroyed = false;
    renderManager.setClockPaused(false); // ★ 复活后世界恢复 → 昼夜解冻
    this.shipStatusAccum = 1; // 下一帧立刻刷新 HUD
  }

  /** ★ 祖宗远程射击：友军弹道（复用子弹管线；数值集中此处便于调平衡） */
  /** ★ 祖宗激光命中结算（红色激光是瞬时 hitscan；光束特效由祖宗实体播放） */
  /** The landed ship and permanently connected relays share one defence support
   * profile at the ally's own position. No player attack change and no stacking. */
  private allyAttackDamage(from:AllyBase):number{
    const ship=this.phase==='explore'&&this.ship&&!this.shipDestroyed&&this.session&&!isShipDestroyed(this.session)?this.ship.position:null;
    const attack=this.player?queryFinalStats(this.player).attackPower:0;
    const installed=this.session?.ship.techTree??[];
    const support=sessionAllySupport(this.session);
    const relays=this.phase==='explore'?this.relay?.supportCenters(from.position,RELAY_SUPPORT_RADIUS):undefined;
    return resolveAllyDamage(from.damageProfileId,attack,installed,from.position,ship,support,relays,from.relicBaseAttackMultiplier);
  }
  private allySupportAura(from:AllyBase){
    if(!this.player)return null;
    const installed=this.session?.ship.techTree??[];
    const support=sessionAllySupport(this.session);
    const ship=this.phase==='explore'&&this.ship&&!this.shipDestroyed&&this.session&&!isShipDestroyed(this.session)?this.ship.position:null;
    const relays=this.phase==='explore'?this.relay?.supportCenters(from.position,RELAY_SUPPORT_RADIUS):undefined;
    const strength=allySupportStrength(support,from.position,ship,relays);
    return resolveAllyAura(support,strength,queryFinalStats(this.player),this.allyRegen,this.allyDamageReduction);
  }
  private fireSentinelShot(from:AllyBase,target:EntityBase):AllyBeamShot|null {
    if(target.camp!=='enemy'||target.dead||target.tierStashed||target.lifeState!=='active'||target.hp<=0)return null;
    const dmg=from.attackDamage();
    if(!(dmg>0&&Number.isFinite(dmg)))return null;
    const point={x:target.position.x,y:target.hitAnchorY(),z:target.position.z};
    const uid=(target as EntityBase&{swarmUid?:number}).swarmUid??0;
    const result=applyDamage(dmg,from,target,{hitPoint:point});
    // Only a real hit can stun, not a dodge or full block.
    if(result.final>0&&target instanceof EnemyBase&&target.hp>0&&target.applyStun())
      this.showFloatingAt(point.x,target.position.y+2.2,point.z,'眩晕','normal');
    return {entity:target,uid,point};
  }

  /** New relay raiders begin in the proxy pool. The first hit must use the same
   * proxy damage/number path as the rest of combat, and hold the confirmed point
   * rather than the ephemeral index that can be swapped by promotion. */
  private fireSentinelShotAtAgent(from:AllyBase,idx:number):AllyBeamShot|null {
    if(!this.swarm.agentAlive(idx))return null;
    const point={x:this.swarm.agentX(idx),y:this.swarm.agentAimY(idx),z:this.swarm.agentZ(idx)};
    const dmg=from.attackDamage();
    if(!(dmg>0&&Number.isFinite(dmg)))return null;
    const final=this.combatSystem.damageAgent(idx,dmg);
    return final>0?{point}:null;
  }

  /** ★ 祖宗自动挖矿（无敌人时）：随机在 铁（耗尽原石晶体）/ 水 / 地面 三类中找点，
   *  播激光 → 复用命中解析层掉落（只出资源，不挖坑/不改地形） */
  private sentinelMine(from: AllyBase): void {
    if (!this.itemManager || !this.worldUIManager) return;
    const p = from.position;
    const pt = this.pickMinePoint(p.x, p.z);
    if (!pt) return;
    const y = this.raster.surfaceHeightAt(pt.x, pt.z);
    const impact = this.chunks.resolveImpact(pt.x, y, pt.z);
    const point=miningPresentationPoint(impact);
    if(!point)return; // 不存在的资源地块不播放，不发放资源。
    from.playResourceEffect(point);
    this.spawnItemDrops(impact);      // 掉落：铁/水/地面 → 异铁/酮凝集/固原岩
    if (impact.water !== 'none') this.waterFx.agitateNear(pt.x, pt.z);
  }

  /** ★ 挖矿选点：三类随机优先（1/3 概率），采样不中回退其它两类；全无 → null */
  private pickMinePoint(x: number, z: number): { x: number; z: number } | null {
    const kinds = ['iron', 'water', 'ground'] as const;
    const first = kinds[(Math.random() * kinds.length) | 0];
    for (const kind of [first, ...kinds.filter((k) => k !== first)]) {
      const pt = this.sampleMinePoint(x, z, kind);
      if (pt) return pt;
    }
    return null;
  }

  /** 单类采样：环带（3m~射程）+ 随机角度丢点，命中该类地形/装饰即可 */
  private sampleMinePoint(x: number, z: number, kind: 'iron' | 'water' | 'ground'): { x: number; z: number } | null {
    const inner = 3;
    const span = Math.max(0, SENTINEL_MINE_RANGE - inner);
    for (let i = 0; i < SENTINEL_MINE_SAMPLES; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = inner + Math.random() * span;
      const px = x + Math.cos(a) * d;
      const pz = z + Math.sin(a) * d;
      if (kind === 'iron') {
        // 铁 = 耗尽原石晶体装饰物（直接瞄准晶体本体）
        const prop = this.chunks.queryPropsNear(px, pz, 3.0, 'depleted_crystal');
        if (prop) return { x: prop.x, z: prop.z };
        continue;
      }
      // 未加载 chunk 的 tileDefAt 会返回默认地块，不能当成可采集资源。
      if(!this.raster.getChunkData(Math.floor(px/CHUNK_SIZE),Math.floor(pz/CHUNK_SIZE)))continue;
      const role = this.raster.tileDefAt(px, pz).genRole;
      if (kind === 'water') {
        if (role === 'liquid') return { x: px, z: pz };
      } else if (role === 'ground' || role === 'platform') {
        return { x: px, z: pz };
      }
    }
    return null;
  }

  /** ★ 回收指定槽位友军（槽位被卸载/替换/损毁）：销毁对应无人机（池固定 12 格，索引不移位）。
   *  装备类槽位无对应实体，安全 no-op。 */
  /** 世界坐标 → 屏幕浮动文字（距相机 >20m 不显示，与伤害数字同 LOD 口径） */
  private showFloatingAt(x: number, y: number, z: number, text: string, type: 'normal' | 'crit' | 'hurt' | 'heal' | 'miss' | 'block' | 'pickup'): void {
    if (!this.camera || !this.worldUIManager) return;
    const cam = this.camera.position;
    const dx = x - cam.x, dz = z - cam.z;
    if (dx * dx + dz * dz > 20 * 20) return;
    const v = new THREE.Vector3(x, y + 1.0, z).project(this.camera);
    this.worldUIManager.showFloatingText(
      (v.x * 0.5 + 0.5) * window.innerWidth,
      (-v.y * 0.5 + 0.5) * window.innerHeight - 30,
      text, type,
    );
  }

  /** ★ 载具贴地（逻各斯的圆凳）：过坑——脚下取邻域最高面桥接（不沉坑、不判死）+ 快速爬坡 */
  private clampVehicle(dt: number): void {
    const p = this.player.position;
    const r = VEHICLE_BRIDGE_RADIUS;
    const targetY = Math.max(
      this.raster.surfaceHeightAtFor(p.x, p.z, p.y),
      this.raster.surfaceHeightAtFor(p.x + r, p.z, p.y),
      this.raster.surfaceHeightAtFor(p.x - r, p.z, p.y),
      this.raster.surfaceHeightAtFor(p.x, p.z + r, p.y),
      this.raster.surfaceHeightAtFor(p.x, p.z - r, p.y),
    );
    const dy = targetY - p.y;
    p.y += dy > 0 ? Math.min(dy, VEHICLE_CLIMB_SPEED * dt) : Math.max(dy, -30 * dt);
  }

}
