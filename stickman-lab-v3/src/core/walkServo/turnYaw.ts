/**
 * 行走/站立命令层 · 支撑脚固定时的髋/踝 yaw 旋转能力（纯函数 + 目标分配）
 *
 * 执行器始终是 PD：本模块只输出/分配关节目标角与能力余量，不写力矩、不引入第二执行器。
 *
 * 标定（probe-stand-turn，双脚固定、髋 yaw 目标 40°）：
 *   ankleYawShare(assist)   hipDelta   ankleYaw   torsoYaw
 *        0                  39.4°      -2.2°      -35.9°
 *       +0.15 (comp)        39.5°      -7.9°      -30.5°
 *       -0.15 (assist)      39.3°      +3.8°      -41.6°
 *       -0.25 (assist)      39.3°      +6.9°      -44.7°
 *   ⇒ torsoYaw ≈ -K · (ΔhipYaw + ΔankleYaw)，K ≈ 0.965
 *   ⇒ 踝必须是“同向助力”才增加净身体转角；反向只抵消（旧 +share 是补偿/平贴）。
 *
 * 硬限：髋 yaw ±40°，踝 yaw ±10°。本模块默认踝助力上限取 ≤0.14rad(≈8°)，
 * 并在髋到限后把余量回给踝（仍不越踝限）；剩余部分作为 residual 交给落点/下一步。
 */

export const DEG = Math.PI / 180;

/** 实测：躯干 yaw 变化 / (髋 + 踝 yaw 变化之和)（符号：关节 +delta → 躯干负 yaw/CCW）。 */
export const PLANTED_YAW_TORSO_PER_JOINT = 0.965;

/** 关节硬限（rad）。 */
export const PLANTED_YAW_HIP_LIMIT = 40 * DEG;
export const PLANTED_YAW_ANKLE_LIMIT = 10 * DEG;

/** 安全可用上限（留余量；踝 assist ~8° 仍在硬限 10° 内，公用一套上限）。 */
export const PLANTED_YAW_HIP_MAX = 36 * DEG;
export const PLANTED_YAW_ANKLE_MAX = 8 * DEG;

/** 行走/站立/转向公用的髋踝转向能力（唯一来源；各模式不得再自写限值/默认值）。 */
export const PLANTED_YAW_CAPABILITY = Object.freeze({
  hipLimit: PLANTED_YAW_HIP_LIMIT,
  hipMax: PLANTED_YAW_HIP_MAX,
  ankleLimit: PLANTED_YAW_ANKLE_LIMIT,
  ankleMax: PLANTED_YAW_ANKLE_MAX,
  torsoPerJoint: PLANTED_YAW_TORSO_PER_JOINT,
  maxPlantTwist: 0.60,
  defaultAnkleShare: 0.2,
  defaultAnkleRollComp: 0.5,
  defaultDoubleLeadFrac: 0.45,
});

export interface TurnYawAuthority {
  /** 相对骨盆-脚 yaw 差中由踝 yaw 承担的份额（0..1）。 */
  ankleShare: number;
  /** 踝 yaw 承担上限（rad，受公用安全上限约束）。 */
  ankleMax: number;
  /** 踝 roll 平贴补偿增益。 */
  ankleRollComp: number;
  /** 双脚固定时骨盆相对支撑脚可用的最大安全 yaw 扭转（rad）。 */
  maxPlantTwist: number;
  /** 双支撑阶段 yaw 提前量比例（相对下一步 Δψ）。 */
  doubleLeadFrac: number;
  /** 髋 yaw 承担上限（rad，受公用安全上限约束）。 */
  hipMax: number;
}

export const TURN_YAW_AUTHORITY_DEFAULT: Readonly<TurnYawAuthority> = Object.freeze({
  ankleShare: PLANTED_YAW_CAPABILITY.defaultAnkleShare,
  ankleMax: PLANTED_YAW_CAPABILITY.ankleMax,
  ankleRollComp: PLANTED_YAW_CAPABILITY.defaultAnkleRollComp,
  maxPlantTwist: PLANTED_YAW_CAPABILITY.maxPlantTwist,
  doubleLeadFrac: PLANTED_YAW_CAPABILITY.defaultDoubleLeadFrac,
  hipMax: PLANTED_YAW_CAPABILITY.hipMax,
});

const numOr = (v: unknown, d: number): number => (Number.isFinite(Number(v)) ? Number(v) : d);

/** 公用能力解析：把任意覆盖值夹到髋/踝硬限与安全上限内（所有模式共用）。 */
export function resolveYawAuthority(part?: Partial<TurnYawAuthority>): TurnYawAuthority {
  const cap = PLANTED_YAW_CAPABILITY;
  return {
    ankleShare: clamp(numOr(part?.ankleShare, cap.defaultAnkleShare), 0, 1),
    ankleMax: clamp(numOr(part?.ankleMax, cap.ankleMax), 0.02, cap.ankleMax),
    ankleRollComp: clamp(numOr(part?.ankleRollComp, cap.defaultAnkleRollComp), 0, 1),
    maxPlantTwist: clamp(numOr(part?.maxPlantTwist, cap.maxPlantTwist), 0.20, cap.torsoPerJoint * (cap.hipMax + cap.ankleMax)),
    doubleLeadFrac: clamp(numOr(part?.doubleLeadFrac, cap.defaultDoubleLeadFrac), 0, 0.8),
    hipMax: clamp(numOr(part?.hipMax, cap.hipMax), 0.02, cap.hipMax),
  };
}

/** 公用髋/踝相对 yaw 分工（turnLegHeading/IK heading 用）：踝先按 share 限幅，髋上限后余量进 residual。 */
export function splitRelativeYaw(rel: number, authority: TurnYawAuthority): { hipPart: number; anklePart: number; residual: number } {
  const anklePart = clamp(authority.ankleShare * rel, -authority.ankleMax, authority.ankleMax);
  const hipPart = clamp(rel - anklePart, -authority.hipMax, authority.hipMax);
  return { hipPart, anklePart, residual: clamp(rel - hipPart - anklePart, -Math.PI, Math.PI) };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export interface PlantedYawAllocationInput {
  /** 期望躯干世界 yaw 变化（rad；CCW/左转 < 0），相对起始站姿。 */
  desiredTorsoYawDelta: number;
  /** 踝 yaw 在所需关节 yaw 和中的份额（0..1，同向助力）。 */
  ankleShare?: number;
  /** 踝助力上限（rad，缺省 PLANTED_YAW_ANKLE_MAX；硬限 ≤10°）。 */
  ankleMax?: number;
  /** 髋上限（rad，缺省 PLANTED_YAW_HIP_MAX；硬限 ≤40°）。 */
  hipMax?: number;
  /** 可选：当前已用髋/踝 yaw（相对起始），用于剩余能力计算；缺省从 0 起算。 */
  hipDeltaUsed?: number;
  ankleDeltaUsed?: number;
}

export interface PlantedYawAllocation {
  /** 髋 yaw 目标增量（rad，双侧同向；正 → 躯干负 yaw/CCW）。 */
  hipDelta: number;
  /** 踝 yaw 目标增量（rad，双侧同向；正 → 与髋同向助力）。 */
  ankleDelta: number;
  /** 预计能达到的躯干 yaw 变化（世界 yaw，CCW<0）。 */
  torsoYawAchieved: number;
  /** 未达成的躯干 yaw（desired − achieved；需由落点/下一步/接触矩补齐）。 */
  residual: number;
  saturated: boolean;
}

/**
 * 把“期望躯干 yaw 变化”分配成髋/踝关节 yaw 目标增量（同向助力）。
 * 顺序：按 ankleShare 给踝 → 髋拿剩余 → 髋到限则余量回给踝 → 仍不够则 residual。
 */
export function allocatePlantedYaw(input: PlantedYawAllocationInput): PlantedYawAllocation {
  const K = PLANTED_YAW_TORSO_PER_JOINT;
  const desired = Number.isFinite(input.desiredTorsoYawDelta) ? input.desiredTorsoYawDelta : 0;
  const share = clamp(Number.isFinite(input.ankleShare) ? input.ankleShare! : PLANTED_YAW_CAPABILITY.defaultAnkleShare, 0, 1);
  const ankleMax = clamp(
    Number.isFinite(input.ankleMax) ? input.ankleMax! : PLANTED_YAW_ANKLE_MAX,
    0,
    PLANTED_YAW_ANKLE_LIMIT * 0.9,
  );
  const hipMax = clamp(
    Number.isFinite(input.hipMax) ? input.hipMax! : PLANTED_YAW_HIP_MAX,
    0,
    PLANTED_YAW_HIP_LIMIT * 0.95,
  );
  const needJointSum = -desired / K;
  let ankleDelta = clamp(needJointSum * share, -ankleMax, ankleMax);
  let hipDelta = clamp(needJointSum - ankleDelta, -hipMax, hipMax);
  // 髋到限：剩余同向余量回给踝（不超过踝上限）
  const rem = needJointSum - hipDelta - ankleDelta;
  if (Math.abs(rem) > 1e-12) {
    ankleDelta = clamp(ankleDelta + rem, -ankleMax, ankleMax);
    hipDelta = clamp(needJointSum - ankleDelta, -hipMax, hipMax);
  }
  const torsoYawAchieved = -K * (hipDelta + ankleDelta);
  const residual = wrapPi(desired - torsoYawAchieved);
  return {
    hipDelta,
    ankleDelta,
    torsoYawAchieved,
    residual,
    saturated: Math.abs(residual) > 1e-3,
  };
}

/** 踝同向助力目标：share>0 与髋同向（增加净转角）；share<0 反向补偿（仅平贴需要时用）。 */
export function ankleYawAssist(hipDelta: number, share: number, ankleMax = PLANTED_YAW_ANKLE_MAX): number {
  const cap = clamp(ankleMax, 0, PLANTED_YAW_ANKLE_LIMIT * 0.9);
  return clamp((Number.isFinite(share) ? share : 0) * hipDelta, -cap, cap);
}

/** 由髋/踝 yaw 增量估计净躯干 yaw 变化（用于诊断/门控）。 */
export function plantedYawFromJoints(hipDelta: number, ankleDelta: number): number {
  return -PLANTED_YAW_TORSO_PER_JOINT * (hipDelta + ankleDelta);
}


export interface YawJointReading {
  current: number;
  min: number;
  max: number;
}

export interface YawRomBudget {
  hip: { positive: number; negative: number };
  ankle: { positive: number; negative: number };
  torso: { positive: number; negative: number };
}

const yawHeadroom = (j: YawJointReading, safeMax: number): { positive: number; negative: number } => {
  const hi = Math.min(j.max, safeMax);
  const lo = Math.max(j.min, -safeMax);
  return {
    positive: Math.max(0, hi - j.current),
    negative: Math.max(0, j.current - lo),
  };
};

/**
 * 从“当前髋/踝 yaw 实际角度 + 关节限位”计算还能朝正/负方向转多少（rad）。
 * 同时把两条腿都纳入：骨盆相对双脚 yaw 变化由两腿同向关节增量共同承担，
 * 可用量取两腿同向余量的最小值，再按 K 折算到躯干 yaw。
 * 供 turn planner / stand turn / 命令层统一使用，避免只按静态 ±36°/±8° 上限误判。
 */
export function measureYawRomBudget(input: {
  hipL: YawJointReading;
  hipR: YawJointReading;
  ankleL: YawJointReading;
  ankleR: YawJointReading;
  hipSafeMax?: number;
  ankleSafeMax?: number;
}): YawRomBudget {
  const hipSafe = Math.min(PLANTED_YAW_HIP_MAX, Math.abs(input.hipSafeMax ?? PLANTED_YAW_HIP_MAX));
  const ankleSafe = Math.min(PLANTED_YAW_ANKLE_MAX, Math.abs(input.ankleSafeMax ?? PLANTED_YAW_ANKLE_MAX));
  const hL = yawHeadroom(input.hipL, hipSafe);
  const hR = yawHeadroom(input.hipR, hipSafe);
  const aL = yawHeadroom(input.ankleL, ankleSafe);
  const aR = yawHeadroom(input.ankleR, ankleSafe);
  const hipPositive = Math.min(hL.positive, hR.positive);
  const hipNegative = Math.min(hL.negative, hR.negative);
  const anklePositive = Math.min(aL.positive, aR.positive);
  const ankleNegative = Math.min(aL.negative, aR.negative);
  const K = PLANTED_YAW_TORSO_PER_JOINT;
  return {
    hip: { positive: hipPositive, negative: hipNegative },
    ankle: { positive: anklePositive, negative: ankleNegative },
    torso: {
      positive: K * (hipPositive + anklePositive),
      negative: K * (hipNegative + ankleNegative),
    },
  };
}


/** 将躯干 yaw 目标按当前实际 ROM 余量收口（不改控制器参考，只用于可行性门控/诊断）。 */
export function clampTorsoYawTargetToRom(
  currentTorsoYaw: number,
  targetTorsoYaw: number,
  rom: YawRomBudget,
  marginFrac = 0.05,
): { target: number; clamped: boolean; available: number } {
  const delta = wrapPi(targetTorsoYaw - currentTorsoYaw);
  const m = clamp(marginFrac, 0, 0.5);
  const available = delta >= 0 ? rom.torso.positive * (1 - m) : rom.torso.negative * (1 - m);
  const mag = Math.abs(delta);
  if (mag <= available) return { target: currentTorsoYaw + delta, clamped: false, available };
  return { target: currentTorsoYaw + Math.sign(delta) * available, clamped: true, available };
}


export interface TurnDoubleYawAssistInput {
  desiredTorsoYawDelta: number;
  assistGain: number;
  authority?: Partial<TurnYawAuthority>;
  hipMax?: number;
}

/** 双支撑 yaw 闭环补正：把剩余 yaw 误差按公用髋/踝能力分给 qRef（PD 执行）。 */
export function resolveTurnDoubleYawAssist(input: TurnDoubleYawAssistInput): PlantedYawAllocation {
  const auth = resolveYawAuthority(input.authority);
  return allocatePlantedYaw({
    desiredTorsoYawDelta: input.desiredTorsoYawDelta * Math.max(0, input.assistGain),
    ankleShare: auth.ankleShare,
    ankleMax: auth.ankleMax,
    hipMax: Math.min(auth.hipMax, Math.max(0.02, input.hipMax ?? auth.hipMax)),
  });
}
