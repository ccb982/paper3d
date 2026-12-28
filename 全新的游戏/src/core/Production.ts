import cfg from '../config/weaponQuota.json';
import type { GameSession } from './Session';

export interface Production {
  utility: number;
  weapon: number;
  settledDay: number;
  /** 当天生态舱实际发放量。修复只影响下一次结算。 */
  issued: number;
  /** 存档本身隔离主种子。键是全局区域坐标，不受日期和出生点影响。 */
  relays: string[];
}

const weaponCosts: Readonly<Record<string, number>> = cfg.costPerItem;
export function weaponCost(id: string): number {
  return Object.prototype.hasOwnProperty.call(weaponCosts, id) ? weaponCosts[id] : 0;
}
export function dailyWeaponLimit(p: Production): number {
  return cfg.dailyBase + p.relays.length * cfg.perRelay;
}
export function initialProduction(day: number, old?: Partial<Production>): Production {
  const valid = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
  const relays = Array.isArray(old?.relays)
    ? [...new Set(old.relays.filter(id => typeof id === 'string' && /^-?\d+,-?\d+$/.test(id)))] : [];
  // 新局和首次迁移均从当天开始。余额为零也代表已经领过，读档不能补回。
  return {
    utility: valid(old?.utility) ? old.utility : 0,
    weapon: valid(old?.weapon) ? old.weapon : cfg.dailyBase,
    issued: valid(old?.issued) ? old.issued : cfg.dailyBase,
    settledDay: valid(old?.weapon) && valid(old?.settledDay) ? old.settledDay : day,
    relays,
  };
}

/** 持久化成功后才使节点亮起。维修不直接发武器、不改变今日已领数量。 */
export function connectRelay(session: GameSession, key: string, save: (next: GameSession) => boolean): boolean {
  const { production } = session;
  if (!/^-?\d+,-?\d+$/.test(key) || production.relays.includes(key)) return false;
  const relays = [...production.relays, key];
  if (!save({ ...session, production: { ...production, relays } })) return false;
  production.relays = relays;
  return true;
}
