// ============================================================
// deployableHp —— 玩家侧建造物 / 召唤物血量口径（2026-12-01 用户定调）
// ============================================================
// 统一公式：基础血量 + 主角生命上限（最终值）× 比例。
// 主角随装备 / 遗物变肉时，城墙 / 祖宗 / 墙 / 无人机同步变硬。
// 比例与基础值都只在这里调；敌人建造的掩体不走这套口径。
// ============================================================

export const DEPLOYABLE_HP = {
  /** 城墙（cover，带射击孔 + 光环；默认 300 + 1.0×100 = 400，维持旧版满值） */
  cover: { base: 300, ratio: 1.0 },
  /** 祖宗（站桩友军；默认 100 + 0.8×100 = 180） */
  sentinel: { base: 100, ratio: 0.8 },
  /** 墙（wall，实心；默认 150 + 0.6×100 = 210） */
  wall: { base: 150, ratio: 0.6 },
  /** 无人机（跟随友军；默认 40 + 0.4×100 = 80） */
  drone: { base: 40, ratio: 0.4 },
  /** 炮台（洗衣机 / 吹风机 / 合体；默认 120 + 0.9×100 = 210） */
  turret: { base: 120, ratio: 0.9 },
} as const;

export type DeployableHpKind = keyof typeof DEPLOYABLE_HP;

/** 按「基础 + 主角生命上限 × 比例」算血量（至少 1） */
export function deployableHp(kind: DeployableHpKind, playerMaxHp: number): number {
  const { base, ratio } = DEPLOYABLE_HP[kind];
  return Math.max(1, Math.round(base + ratio * Math.max(0, playerMaxHp)));
}
