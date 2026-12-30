import { createEmptyGrid, type GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import { dailyRelayQuota } from '../../core/Production';
import { eventBus } from '../../core/EventBus';
import type { ItemManager } from '../inventory/ItemManager';
import config from '../../config/shipTech.json';
import {sessionAllySupport,shipAllySupportProgression} from '../ally/AllyProgression';
import recipes from '../../config/craftRecipes.json';

export interface TechNode {
  id: string;
  name: string;
  branch: string;
  requires: string | null;
  description: string;
  cost: { itemId: string; count: number }[];
  effect: {
    maxHp?: number;
    armor?: number;
    shield?: number;
    cargoRows?: number;
    fuelMax?: number;
    quota?: boolean | number;
    allySupportRadius?: number;
    allySupportBonus?: number;
    allyScaling?: boolean;
  };
  recipes: string[];
  retired?: boolean;
}

// Retired support purchases remain in old saves for visuals and legacy contribution,
 // but cannot be purchased again. Ordinary research advances support automatically.
export const SHIP_TECH: readonly TechNode[] = config.nodes.filter(n=>n.branch!=='舰船增伤'&&!n.retired);
/** Each route owns its own prerequisite DAG and level; no cross-tree lock. */
export const SHIP_TECH_BRANCHES:readonly string[]=[...new Set(SHIP_TECH.map(n=>n.branch))];
export function shipTechBranch(branch:string):readonly TechNode[]{return SHIP_TECH.filter(n=>n.branch===branch);}

const byId = new Map(SHIP_TECH.map(node => [node.id, node]));
const byRecipe = new Map<string, TechNode>();
const tiers = new Map<string, number>();
for (const node of SHIP_TECH) {
  // 配置按父节点在前排列，循环、悬空前置和重复配方不能静默放行。
  if (tiers.has(node.id) || (node.requires && (!tiers.has(node.requires)||byId.get(node.requires)?.branch!==node.branch))) {
    throw new Error('舰船科技前置配置错误 ' + node.id);
  }
  const tier = node.requires ? tiers.get(node.requires)! + 1 : 1;
  if (!Number.isInteger(config.relayThresholdsByTier[tier-1]) || config.relayThresholdsByTier[tier-1] < 0) throw new Error('舰船科技缺少维修节点档位 ' + node.id);
  tiers.set(node.id, tier);
  for (const id of node.recipes) {
    if (byRecipe.has(id) || !recipes.recipes.some(r => r.id === id)) throw new Error('舰船配方配置错误 ' + id);
    byRecipe.set(id, node);
  }
}
const defaultRecipes=new Set(config.defaultRecipes);
for(const recipe of recipes.recipes){
  if(defaultRecipes.has(recipe.id)===byRecipe.has(recipe.id))throw new Error('配方必须且只能属于一个研发等级 '+recipe.id);
}
export function recipeTech(id: string): TechNode | undefined { return byRecipe.get(id); }
export function recipeResearchLevel(id:string):number {const n=recipeTech(id);return n?tiers.get(n.id)??0:0;}
const quotaGain=(node:TechNode):number=>node.effect.quota===true?config.quotaPerDay:Number(node.effect.quota??0);
/** Old research payments remain valid, but the migrated route and old route never issue duplicate quota. */
function researchDaily(ids:readonly string[]):number{
  let active=0, legacy=0;
  for(const n of config.nodes)if(n.branch===config.researchBranch&&ids.includes(n.id)){
    if('retired' in n&&n.retired)legacy+=quotaGain(n);
    else active+=quotaGain(n);
  }
  return Math.max(active,legacy);
}

/** 研发日产量与中继共同汇入唯一制造配额池。保留历史已购买的收益但不重复发放。 */
export function dailyResearchQuota(ids:readonly string[]):number {
  return researchDaily(ids)+config.nodes.reduce((sum,node)=>sum+
    (node.branch!==config.researchBranch&&ids.includes(node.id)?quotaGain(node):0),0);
}
export function dailyManufactureQuota(session:GameSession):number {
  return dailyRelayQuota(session.production)+dailyResearchQuota(session.ship.techTree);
}

/** 仅在基地安全点结算。旧档当天不补发，跨落点和同日重读不会重新充能。 */
export function settleShipDay(session: GameSession): void {
  const { ship, production, meta } = session;
  if (meta.day <= production.settledDay) return;
  production.issued = dailyManufactureQuota(session);
  production.quota += production.issued;
  for (const node of config.nodes) {
    if (!ship.techTree.includes(node.id)) continue;
    if (node.effect.shield) ship.shield = Math.max(ship.shield, node.effect.shield);
  }
  production.settledDay = meta.day;
}

export class ShipTech {
  constructor(private session: GameSession, private items: ItemManager) {}

  get installed(): readonly string[] { return this.session.ship.techTree; }
  get balance(): number { return this.session.production.quota; }
  get relays(): number { return this.session.production.relays.length; }
  get support() { return sessionAllySupport(this.session); }
  get supportProgression() { return shipAllySupportProgression(this.installed,this.relays); }
  get stats() {
    const { ship, inventories } = this.session;
    return {
      maxHp: ship.maxHp, armor: ship.armor, shield: ship.shield, fuelMax: ship.fuelMax,
      cargo: inventories.ship.reduce((n, row) => n + row.length, 0),
    };
  }

  /** 等级按最深一阶计算，具体配方和改装仍逐项检查本支线前置。 */
  get level(): number {
    return 1 + Math.max(0, ...this.installed.map(id => tiers.get(id) ?? 0));
  }

  branchLevel(branch:string):number{
    return Math.max(0,...shipTechBranch(branch).filter(n=>this.installed.includes(n.id)).map(n=>tiers.get(n.id)??0));
  }

  inspect(node: TechNode) {
    const installed = this.installed.includes(node.id);
    const parent = node.requires ? byId.get(node.requires) : undefined;
    const tier = tiers.get(node.id)!;
    const prereqLocked = !installed && node.requires !== null && !this.installed.includes(node.requires);
    const requiredRelays = config.relayThresholdsByTier[tier - 1];
    const relayLocked = !installed && this.relays < requiredRelays;
    const locked = prereqLocked || relayLocked;
    const cost = node.cost.map(c => ({
      ...c, name: this.items.getArchetype(c.itemId)?.name ?? c.itemId,
      have: this.items.accessibleCount(c.itemId),
    }));
    const missing = cost.some(c => c.have < c.count);
    const reason = installed ? '已安装' : !this.items.baseAvailable ? '请返回基地'
      : prereqLocked ? '需先安装' + (parent?.name ?? '前置科技')
      : relayLocked ? '需维修配额节点 ' + this.relays + '/' + requiredRelays : missing ? '材料不足' : '';
    const unlocks = recipes.recipes.filter(r => node.recipes.includes(r.id));
    const cargoSlots = (node.effect.cargoRows ?? 0) * this.session.inventories.ship[0].length;
    return { installed, parent, tier, locked, prereqLocked, relayLocked, requiredRelays, cost, missing, reason, unlocks, cargoSlots, quotaGain:node.branch===config.researchBranch?Math.max(0,researchDaily([...this.installed,node.id])-researchDaily(this.installed))|| (installed?quotaGain(node):0):quotaGain(node) };
  }

  /** 支付、改装和存盘为一次提交。先保存候选舰体，成功后原位更新现有引用。 */
  install(id: string): { ok: boolean; message: string } {
    const node = byId.get(id);
    if (!node) return { ok: false, message: '未知科技' };
    const { reason } = this.inspect(node);
    if (reason) return { ok: false, message: reason };

    const { ship, production, inventories } = this.session;
    const result = this.items.withMaterialPayment(node.cost, () => {
      const next = { ...ship, techTree: [...ship.techTree, id] };
      const ledger = { ...production };
      const e = node.effect;
      if (e.maxHp) { next.maxHp += e.maxHp; next.hp += e.maxHp; }
      if (e.armor) next.armor += e.armor;
      if (e.fuelMax) { next.fuelMax += e.fuelMax; next.fuel += e.fuelMax; }
      if (e.shield) next.shield = Math.max(next.shield, e.shield);
      if (e.cargoRows) inventories.ship.push(...createEmptyGrid(e.cargoRows, inventories.ship[0].length));
      ledger.quota += node.branch===config.researchBranch?researchDaily(next.techTree)-researchDaily(ship.techTree):quotaGain(node);
      if (!SaveSystem.save({ ...this.session, ship: next, production: ledger })) return null;
      Object.assign(ship, next);
      Object.assign(production, ledger);
      return true;
    });
    if (!result) return { ok: false, message: '改装未保存，材料已退回' };
    eventBus.emit('tech_unlock', { nodeId: id });
    return { ok: true, message: node.name + '已安装' };
  }
}
