import cfg from '../config/manufactureQuota.json';
import type { GameSession } from './Session';

export interface RelayPosition { x:number;y:number;z:number }
/** Permanent daily output from the successful repair. Legacy nodes stay +1. */
export interface RelayReward { day:number; quota:number }

export interface Production {
  /** 唯一制造配额余额（旧档两种余额仅在读取时合并）。 */
  quota: number;
  settledDay: number;
  /** 当天自动发放量。修复只影响下一次结算。 */
  issued: number;
  /** 存档本身隔离主种子。键是全局区域坐标，不受日期和出生点影响。 */
  relays: string[];
  /** 修复时确定的世界坐标。旧档只有区域 ID 时在已加载地形中按原算法补齐。 */
  relayPositions?: Record<string,RelayPosition>;
  /** Same transaction as node ID/position. Only successful repairs count. */
  relayRewards?: Record<string,RelayReward>;
}

const quotaCosts: Readonly<Record<string, number>> = cfg.costPerItem;
export function quotaCost(id: string): number {
  return Object.prototype.hasOwnProperty.call(quotaCosts, id) ? quotaCosts[id] : 0;
}
export function relayRepairsOnDay(p: Production, day:number): number {
  let count=0;
  for(const reward of Object.values(p.relayRewards??{})) if(reward.day===day) count++;
  return count;
}
export function relayQuotaBonus(p:Production,id:string):number {
  return p.relayRewards?.[id]?.quota??cfg.perRelay;
}
export function nextRelayQuotaBonus(p:Production,day:number):number {
  return Math.min(cfg.maxPerRelay,cfg.perRelay+relayRepairsOnDay(p,day));
}
export function dailyRelayQuota(p: Production): number {
  return cfg.dailyBase + p.relays.reduce((sum,id)=>sum+relayQuotaBonus(p,id),0);
}
/** Startup stock is issued once by the new-run constructor; save migration is not a new run. */
export function newRunProduction():Production {
  return {quota:cfg.initialQuota,issued:cfg.initialQuota,settledDay:1,relays:[]};
}
export function initialProduction(day: number, old?: Partial<Production> & {weapon?: unknown; utility?: unknown}): Production {
  const valid = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
  const relays = Array.isArray(old?.relays)
    ? [...new Set(old.relays.filter(id => typeof id === 'string' && /^-?\d+,-?\d+$/.test(id)))] : [];
  const relayPositions:Record<string,RelayPosition>={};
  const relayRewards:Record<string,RelayReward>={};
  for(const key of relays){
    const p=old?.relayPositions?.[key];
    if(p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z))relayPositions[key]={x:p.x,y:p.y,z:p.z};
    const r=old?.relayRewards?.[key];
    if(r&&valid(r.day)&&r.day>=1&&r.day<=day&&valid(r.quota)&&r.quota>=cfg.perRelay&&r.quota<=cfg.maxPerRelay)
      relayRewards[key]={day:r.day,quota:r.quota};
  }
  // 早期仅有功能配额的旧档从当天开始。新余额优先，重复读档不重复合并。
  const hasBalance = valid(old?.quota) || valid(old?.weapon);
  const quota = valid(old?.quota) ? old.quota : Math.min(Number.MAX_SAFE_INTEGER,
    (valid(old?.weapon) ? old.weapon : cfg.dailyBase) + (valid(old?.utility) ? old.utility : 0));
  return {
    quota,
    issued: valid(old?.issued) ? old.issued : cfg.dailyBase,
    settledDay: hasBalance && valid(old?.settledDay) ? old.settledDay : day,
    relays, ...(Object.keys(relayPositions).length?{relayPositions}:{}),
    ...(Object.keys(relayRewards).length?{relayRewards}:{}),
  };
}

/** 持久化成功后才使节点亮起。维修不直接发放配额、不改变今日已领数量。 */
export function connectRelay(session: GameSession, key: string, save: (next: GameSession) => boolean, position?:RelayPosition): boolean {
  const { production } = session;
  if (!/^-?\d+,-?\d+$/.test(key) || production.relays.includes(key)) return false;
  const relays = [...production.relays, key];
  const relayPositions={...production.relayPositions};
  const day=session.meta.day;
  const relayRewards={...production.relayRewards,[key]:{day,quota:nextRelayQuotaBonus(production,day)}};
  if(position){
    if(!Number.isFinite(position.x)||!Number.isFinite(position.y)||!Number.isFinite(position.z))return false;
    relayPositions[key]={x:position.x,y:position.y,z:position.z};
  }
  // 同一事务提交 ID、位置、维修日与永久产量；失败不增产、不加难度。
  const located=Object.keys(relayPositions).length?{relayPositions}:{};
  if (!save({ ...session, production: { ...production, relays, relayRewards, ...located } })) return false;
  production.relays = relays;production.relayRewards=relayRewards;
  if(located.relayPositions)production.relayPositions=located.relayPositions;
  return true;
}
