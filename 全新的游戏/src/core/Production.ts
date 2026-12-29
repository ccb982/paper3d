import cfg from '../config/weaponQuota.json';
import type { GameSession } from './Session';

export interface RelayPosition { x:number;y:number;z:number }

export interface Production {
  utility: number;
  weapon: number;
  settledDay: number;
  /** 当天生态舱实际发放量。修复只影响下一次结算。 */
  issued: number;
  /** 存档本身隔离主种子。键是全局区域坐标，不受日期和出生点影响。 */
  relays: string[];
  /** 修复时确定的世界坐标。旧档只有区域 ID 时在已加载地形中按原算法补齐。 */
  relayPositions?: Record<string,RelayPosition>;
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
  const relayPositions:Record<string,RelayPosition>={};
  for(const key of relays){
    const p=old?.relayPositions?.[key];
    if(p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z))relayPositions[key]={x:p.x,y:p.y,z:p.z};
  }
  // 新局和首次迁移均从当天开始。余额为零也代表已经领过，读档不能补回。
  return {
    utility: valid(old?.utility) ? old.utility : 0,
    weapon: valid(old?.weapon) ? old.weapon : cfg.dailyBase,
    issued: valid(old?.issued) ? old.issued : cfg.dailyBase,
    settledDay: valid(old?.weapon) && valid(old?.settledDay) ? old.settledDay : day,
    relays, ...(Object.keys(relayPositions).length?{relayPositions}:{}),
  };
}

/** 持久化成功后才使节点亮起。维修不直接发武器、不改变今日已领数量。 */
export function connectRelay(session: GameSession, key: string, save: (next: GameSession) => boolean, position?:RelayPosition): boolean {
  const { production } = session;
  if (!/^-?\d+,-?\d+$/.test(key) || production.relays.includes(key)) return false;
  const relays = [...production.relays, key];
  const relayPositions={...production.relayPositions};
  if(position){
    if(!Number.isFinite(position.x)||!Number.isFinite(position.y)||!Number.isFinite(position.z))return false;
    relayPositions[key]={x:position.x,y:position.y,z:position.z};
  }
  // 同一事务提交 ID、位置；失败绝不让节点提前获得增幅。
  const located=Object.keys(relayPositions).length?{relayPositions}:{};
  if (!save({ ...session, production: { ...production, relays, ...located } })) return false;
  production.relays = relays;if(located.relayPositions)production.relayPositions=located.relayPositions;
  return true;
}
