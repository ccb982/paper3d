// ============================================================
// 难度曲线配置 —— **唯一调参入口**（2026-10-27 架构收敛）
// ============================================================
// ★ 三条轴（互不重复计账）：
//   ① 时间轴 DAY_AXIS   —— 天数：数量复利 + 强度加压 + 攻势加压
//   ② 风险轴 RISK_AXIS  —— 抽卡：数量/强度/攻势加压（★ 十连比单抽额外惩罚）
//   ③ 强度轴 POWER_AXIS —— 玩家参考属性（攻击力/生命上限/防御）：敌人强度跟随
//
// ★ 口径（用户定 2026-10-27）：**装备不影响敌人强度**。
//   参考属性 = 玩家基础属性 + 遗物（由调用方算好传进来）；
//   装备是局内贴片，**不进**参考属性。
//
// ★ 数量口径（用户定 2026-10-27）：**第 N 天 ≈ 第 1 天 × 1.1^(N-1)**（按天复利 10%）。
//   旧口径是「威胁度轴上线性插值」⇒ 每天固定 +1 只，相对增幅逐天变小，与用户口径不符。
// ============================================================

// ---------- ① 时间轴（天数）----------
export const DAY_AXIS = {
  /** 数量：每天复利（10%/天；相邻两天比值 ≈ 1.1） */
  countGrowth: 0.10,
  /**
   * 第 1 天基准每日敌人数 = round(袭击 1 场×1 波×10 只×1.35 + 环境补怪 720s/16s)
   *   = round(13.5 + 45) = 59
   */
  countBase: 59,
  /** 强度：每天的倍率增量（线性） */
  strengthGain: 0.10,
  /** 攻势：每天的压力增量 */
  structureGain: 0.35,
} as const;

// ---------- ② 风险轴（抽卡）----------
export const RISK_AXIS = {
  /** ★ 每次**十连**额外折算的抽数（=「十连比单抽更狠」的那部分）。
   *  折算口径：等效抽数 = 总抽数 + 十连次数 × 本值。 */
  tenPullEquiv: 4,
  /** 数量：每抽加压 */
  countPerPull: 0.02,
  /** 数量：每满 10 抽额外加压 */
  countPerTenBlock: 0.06,
  /** 数量：加压封顶（数量乘数 ≤ 1 + 本值） */
  countCap: 0.6,
  /** 强度：每抽加压 */
  strengthPerPull: 0.015,
  /** 强度：每满 10 抽额外加压 */
  strengthPerTenBlock: 0.06,
  /** 强度：加压封顶（进度项 ≤ 1 + 本值） */
  strengthCap: 2.6,
  /** 攻势：每抽加压 */
  structurePerPull: 0.03,
  /** 攻势：每满 10 抽额外加压 */
  structurePerTenBlock: 0.15,
} as const;

// ---------- ③ 强度轴（玩家参考属性）----------
export const POWER_AXIS = {
  /** 权重（生命上限 / 攻击力 / 防御） */
  weightHp: 0.45,
  weightAtk: 0.45,
  weightDef: 0.10,
  /** 玩家基线（与 createNewSession 首日一致） */
  baselineHp: 100,
  baselineAtk: 10,
  baselineDef: 2,
  /** 敌人强度增益（对数阻尼 ⇒ 收益递减） */
  gain: 0.4,
  /** 强度轴封顶（乘数 ≤ 1 + 本值） */
  cap: 1.6,
  /** 强度总倍率上限（强度轴 × 时间/风险进度） */
  totalCap: 5.0,
} as const;

// ---------- 攻势形态（只由压力指数插值；不再有第二套口径）----------
export const STRUCTURE = {
  /** 压力指数上限（= 旧 THREAT_MAX） */
  maxIndex: 6,
  /** 强度轴 → 压力增量（每 +1 倍基准强度） */
  powerGain: 0.6,
  /** 仇恨半径倍率区间（压力 1 → maxIndex） */
  aggro: [1, 2.2] as const,
  /** 游荡偏向玩家倍率区间 */
  bias: [0.12, 0.35] as const,
} as const;

// ---------- 硬下限（防一下秒 / 防无威胁）----------
/** 敌人血量 ≥ 角色攻击 × 该系数（1/2 → 至少两枪） */
export const HP_FLOOR_OF_ATK = 0.5;
/** 敌人攻击 ≥ 角色血量 × 该系数（1/10 → 始终有威胁） */
export const ATK_FLOOR_OF_HP = 0.1;
/** 防御加值：每点倍率增量加多少防御 */
export const DEF_PER_UNIT = 5;
/** 防御加值上限 */
export const DEF_CAP = 30;
/** 攻击倍率上限（**第二波加压在封顶之后**，故实际可到 3.5×1.15） */
export const ATK_CAP = 3.5;
/** 同日第二波袭击的攻击乘数 */
export const SECOND_ASSAULT_ATK = 1.15;
/** ★ 防御性上限：参考属性/下限封顶（Float32 代理池上限约 3.4e38；
 *  遗物复利在超高天数会指数爆炸，若不封顶 → 代理血量溢出成 Infinity → 永远打不死） */
export const MAX_REF_STAT = 1e6;
export const MAX_ENEMY_STAT = 1e6;

/** 当日节点维修压力。数量按基础日总数线性追加，仍由原账本分阶段释放。 */
export const RELAY_PRESSURE = {
  hpPerRepair: .20, attackPerRepair: .10, countPerRepair: .10,
  /** 维修事件独立缓升：每20等效抽或每修1座提升一档，每两档增加1虫/波。 */
  pullsPerTier: 20, tiersPerExtra: 2, maxExtraPerWave: 4,
  /** 第4档才从末波逐步替换少量高级兵；每次开场仍为原石虫。 */
  mixedFromTier: 4,
} as const;
