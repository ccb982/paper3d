import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
// ============================================================
// SwarmConfig —— 蜂群参数（《RTS架构.md》§8：参数集中可调）
// ============================================================
// SWARM    分层/回收/战斗节拍；AUTONOMY 自主 LOD/大队警戒。
// 从 SwarmSystem 外置（护栏行数）；原路径 re-export 兼容旧引用。
// ============================================================

export const GAME_MIN = 12;
/** 工兵在施工范围内可继续接近件位；施工停留不触发卡滞救援。 */
export const ENGINEER_WORK_R = 8;

/** ★ 可达核验（用户定 2026-09-25）：长途用 **BFS**（可行路径）；≤ 此距离用 **LOS 快筛**（LOS 或 BFS 任一） */

/** 分层/回收参数（§9；集中可调）★ 2026-09-21 扩大 LOD：L3 45m/36；L2 120m；L1 190m；降格 55m */
export const SWARM = {
  /** L3 实体层：升格半径 / 实体上限（★ 用户定 2026-09-26：放大便于总攻整波可见）
   *  ★ 2026-12-08 收到 **70**：与 `visibility.TIER_PROMOTE_DIST` 同源——
   *    L3 只留给"眼前近的 + 刚被打的"，其余停在 L2 代理档。 */
  L3_RADIUS: 70,
  L3_CAP: MOBILE_RUNTIME ? 36 : 128,
  /** 掩体懒建半径（米）——★ 与 L3_RADIUS **解耦**：
   *  掩体按"看得见的范围"建，不跟实体档位半径绑在一起（否则改 L3 会连累掩体）。 */
  COVER_LAZY_RADIUS: 110,
  /** L2 代理层半径（L3~L2 = 代理半频）
   *  ★ 2026-12-08 收敛：**对齐 LOD_MAX_DIST（140）**——超过 140 不渲染/不锁定/不可命中，
   *    所以不能再让 140~260 的"不可见代理"参与任何战斗结算。 */
  L2_RADIUS: 140,
  /** L1 远群半径（超出即回收） */
  L1_RADIUS: 420,
  /** 降格半径（实体 > 此距离 → 回代理（滞后升格，防抖）） */
  DEMOTE_RADIUS: 85,
  /** 升格预算（每帧最多几只；防一圈同时升级的尖刺）
   *  ★ 2026-12-08：6 → 4（换载体=小队重算+寻路，代价高；也符合"大多数停在 L2"） */
  PROMOTE_PER_FRAME: MOBILE_RUNTIME ? 2 : 4,
  /** 决策频率（Hz）：索引 = tier（1/2）
   *  ★ L1 用 0.5Hz 粗行军（不渲染/不锁定/不可命中），别真冻死——波次从 144~170m 刷出。 */
  THINK_HZ: [0, 0.5, 5],
  /** 移动积分频率（Hz）：索引 = tier（1/2） */
  MOVE_HZ: [0, 1, 20],
  /** ★ E4a：L3 实体编队 steer 下发频率（Hz；《RTS架构.md》§9.4） */
  STEER_HZ: 10,
  /** 近战额外射程余量（米；进入即停下挥击） */
  MELEE_PAD: 0.4,
  /** 攻击冷却区间（秒） */
  ATTACK_CD_MIN: 0.8,
  ATTACK_CD_SPAN: 0.4,
  /** 危险地形（坑）前瞻距离（米；仅非流场方向使用） */
  HAZARD_PROBE: 1.8,
  /** ★ 2026-09-14 敌群地形限制：深水判定（水深 > 此值视为不可涉水） */
  DEEP_WATER: 0.8,
  /** ★ 高台立面陡升阈值（米；配合"不延续"判定区分墙与插值坡） */
  MOVE_STEP_MAX: 0.6,

  // ---- P2：流场 / 攻击槽 / 警戒场 ----
  /** 流场重建频率（Hz） */
  FLOW_HZ: 3,
  /** 流场前瞻距离（米；用方向取前瞻点，保证收敛） */
  FLOW_LOOKAHEAD: 8,
  /** 攻击槽：环上扇区数 / 环半径 */
  SLOT_ANGLES: 10,
  SLOT_RADIUS: 1.7,
  /** 距目标多近开始占槽（米） */
  SLOT_COMMIT: 25,
  /** 同一目标同时挥击上限（攻击令牌数） */
  ATTACK_TOKENS: 3,
  /** 令牌/挥击保持窗口（秒） */
  ATTACK_HOLD: 0.3,
  /** ★ P4 士气：狂暴速度倍率与时长 */
  RAGE_SPEED: 1.25,
  RAGE_SECONDS: 5,
  RAGE_RADIUS: 12,
  /** ★ 无命令自主交战保底半径（米；《RTS架构.md》§5.12） */
  AUTONOMY_ENGAGE_R: 16,
  /** 警戒场：持续时间 / 反应延迟区间 / 察觉时刷出的半径 / 挥击时刷出的半径 */
  ALERT_SECONDS: 6,
  ALERT_DELAY_MIN: 0.2,
  ALERT_DELAY_SPAN: 1.3,
  ALERT_PAINT_RADIUS: 12,
  ALERT_PAINT_RADIUS_ATTACK: 10,
  /** ★ L2 令执行到位半径（米；用户定 2026-09-27：池队在地图上按令走，到此半径内=到点停）。
   *  必须**小于**引擎换标阈值（规划 5m / 持守 8m）——否则停在阈值外，永不换标（死锁）。 */
  L2_EXEC_ARRIVE_R: 2,
} as const;

/** ★ 自主 LOD / 大队警戒参数（2026-09-19；《RTS架构.md》§5.10；集中可调） */
export const AUTONOMY = {
  /** 单位被击免降格窗口（秒） */
  UNIT_HOLD_S: 6,
  /** 小队警觉窗口（秒；任一成员被击 → 全队） */
  SQUAD_ALERT_S: 8,
  /** 大队警觉统计窗口（秒） */
  BATTALION_WINDOW_S: 12,
  /** 触发倾盆而出所需“不同小队被击”数 */
  COUNTER_SQUADS: 3,
  /** 倾盆而出持续（秒） */
  COUNTER_S: 20,
  /** 倾盆而出全图警戒半径（米） */
  COUNTER_ALERT_R: 220,
  /** 倾盆而出动态算力：L3 上限 / 每帧升格 加成 */
  L3_CAP_BOOST: MOBILE_RUNTIME ? 6 : 15,
  PROMOTE_BOOST: MOBILE_RUNTIME ? 2 : 4,
} as const;

/** ★ 卡死回收（用户定调 2026-09-21）：代理/队长长时间停在"很小范围"→ 自动回收（归还编制）。
 *  **口径从严（宁可错杀，不能放过）**：唯一命令豁免 = 驻守（garrison）；交火期（被击 8s 内）豁免。
 *  施工/巡逻等不豁免——它们靠"窗口内有实际位移（包围盒 > BBOX_R）"自然逃逸。
 *  原地左右摇摆（净活动范围 < BBOX_R）同样清除。 */
export const STUCK = {
  /** 判定节拍（秒） */
  CHECK_S: 1,
  /** 窗口包围盒上限（米；净活动范围不超过它 = 被困/原地摇摆） */
  BBOX_R: 4,
  /** 持续时长（秒；连续超时 → 回收） */
  HOLD_S: 25,
} as const;

/** ★ 命令稳定门（用户定 2026-09-24）：**换令**（kind/目标变）需"现令进度 ≥PROGRESS 或 长时间静止（无净推进 ≥STUCK_S 实秒）"。
 *  治"mission/target 微变即重发"——常规命令至少维持到过半或卡住。 */
export const ORDER_STABLE = { PROGRESS: 0.5, STUCK_S: 25 } as const;
