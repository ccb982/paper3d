// ============================================================
// CraftingManager.ts —— 合成管理（共享业务逻辑层）
// 无 UI 依赖，只操作 Session 数据 + ItemManager。
// ShipMode 和 WorldMode 共用同一个类，各自实例化。
// ============================================================

import type { GameSession } from '../../core/Session';
import { weaponCost } from '../../core/Production';
import type { ItemManager, InventoryLayer } from './ItemManager';
import { recipeTech, recipeResearchLevel } from '../ship/ShipTech';
import { RELIC_ITEM_CONFIG } from '../../config/relics';
import craftingRecipes from '../../config/craftRecipes.json';

export interface Recipe {
  id: string;
  name: string;
  inputs: { itemId: string; count: number }[];
  output: { itemId: string; count: number };
  station: 'ship' | 'portable';
  /** 每件成品的功能配额消耗。非武器，非永久强化。 */
  utilityPerItem?: number;
  /** 新道具独立累计探索门槛，旧档已解锁研发也不能绕过。 */
  minRelays?: number;
  /** ★ 展示排序权重覆盖（可选；缺省按产出类型分档：原料 100 / 消耗品 200 / 装备 300 / 其它 900） */
  sort?: number;
}

const recipes = craftingRecipes.recipes as Recipe[];
const prohibitedManufacture = new Set<string>(craftingRecipes.nonManufacturable);
export function canManufactureItem(id:string):boolean {return !prohibitedManufacture.has(id);}
export const PRINT_MAX_LEVEL=3;
/** 必须有明确的研发档位，未分级的奖励物不能自动当作L0复制。 */
export function canPrintManufactureItem(id:string):boolean {
  const recipe=recipes.find(r=>r.output.itemId===id);
  return !!recipe&&canManufactureItem(id)&&recipeResearchLevel(recipe.id)<=PRINT_MAX_LEVEL;
}

export class CraftingManager {
  private readonly recipes = recipes;

  constructor(
    private session: GameSession,
    private itemManager: ItemManager,
    private save?: (session: GameSession) => boolean,
  ) {}

  /** ★ 配方展示排序基准（2026-09-14 用户定）：原料 → 消耗品 → 穿戴装备 → 其它（垫底）；
   *  单个配方可用 `sort` 覆盖（如无人机 250：排在消耗品之后、装备之前）。 */
  private static readonly RECIPE_TIER_BASE: Record<string, number> = {
    material: 100,
    consumable: 200,
    equip: 300,
  };

  /** 获取当前合成台可用的配方（★ 按权重升序排序；同权重保持配置顺序；网格横排阅读序） */
  getAvailableRecipes(station: 'ship' | 'portable'): Recipe[] {
    const list = this.recipes.filter(r => r.station === station || r.station === 'ship');
    const score = (r: Recipe): number =>
      r.sort ?? CraftingManager.RECIPE_TIER_BASE[this.itemManager.getArchetype(r.output.itemId)?.type ?? ''] ?? 900;
    return list
      .map((r, i) => ({ r, i }))
      .sort((a, b) => (score(a.r) - score(b.r)) || (a.i - b.i))
      .map((x) => x.r);
  }

  researchLevel(recipeId:string):number {return recipeResearchLevel(recipeId);}

  get utility(): number { return this.session.production.utility; }
  get weapon(): number { return this.session.production.weapon; }
  get balances(): string { return '武器配额  ' + this.weapon + '　·　功能配额  ' + this.utility; }

  /** 加工受研发、节点、配额约束；NPC印刷只检查道具档位与交易资格。 */
  private permit(recipe?: Recipe, id = recipe?.output.itemId ?? '', mode:'craft'|'print'='craft') {
    const isCraft=mode==='craft';
    const tech = recipe && recipeTech(recipe.id);
    const researchLocked = isCraft && !!tech && !this.session.ship.techTree.includes(tech.id);
    const requiredRelays=isCraft?(recipe?.minRelays??0):0;
    const relayLocked=this.session.production.relays.length<requiredRelays;
    const locked = researchLocked || relayLocked;
    const weapon = weaponCost(id);
    const key = weapon ? 'weapon' as const : 'utility' as const;
    const label = weapon ? '武器配额' : '功能配额';
    const balance = this.session.production[key];
    const unit = isCraft ? (weapon || recipe?.utilityPerItem || 0) : 0;
    const prohibited = isCraft ? !canManufactureItem(id) : !canPrintManufactureItem(id);
    const limit = locked || prohibited ? 0 : unit ? Math.floor(balance / unit) : Number.MAX_SAFE_INTEGER;
    return { tech, locked, researchLocked, relayLocked, requiredRelays, prohibited, unit, limit, key, label, balance };
  }

  /** 列表、数量窗和提交都使用同一份检查。 */
  inspect(recipeId: string, layer: InventoryLayer = 'player') {
    const recipe = this.recipes.find(r => r.id === recipeId);
    if (!recipe) throw new Error('未知配方 ' + recipeId);
    const { tech, locked, researchLocked, relayLocked, requiredRelays, unit, limit, label, balance } = this.permit(recipe);
    const perBatch = unit * recipe.output.count;
    const materials = Math.min(...recipe.inputs.map(c => Math.floor(this.itemManager.countTotal(c.itemId) / c.count)));
    const space = this.getOutputDestination(recipeId, layer) !== null;
    const reasons: string[] = [];
    if (researchLocked) reasons.push('需解锁 L' + recipeResearchLevel(recipeId) + ' · ' + tech!.name);
    if (relayLocked) reasons.push('需修复节点 ' + this.session.production.relays.length + '/' + requiredRelays);
    if (!materials) reasons.push('材料不足');
    if (balance < perBatch) reasons.push(label + '不足');
    if (!space) reasons.push('背包空间不足');
    const max = space ? Math.min(materials, Math.floor(limit / recipe.output.count)) : 0;
    return { tech, researchLevel:recipeResearchLevel(recipeId), locked, perBatch, balance, label, max, reasons };
  }

  canCraft(recipeId: string, _srcLayer: keyof GameSession['inventories']): boolean {
    return this.recipes.some(r => r.id === recipeId) && this.inspect(recipeId).max > 0;
  }

  /** 材料复用 ItemManager 的公共入库路径；其它产出保留调用者目的层。 */
  getOutputDestination(recipeId: string, dstLayer: keyof GameSession['inventories']): keyof GameSession['inventories'] | null {
    const recipe = this.recipes.find(r => r.id === recipeId);
    if (!recipe) return null;
    const { itemId, count } = recipe.output;
    return this.itemManager.isMaterial(itemId)
      ? this.itemManager.findGrantDestination(itemId, count, 'craft')
      : this.itemManager.hasSpace(dstLayer, itemId, count) ? dstLayer : null;
  }

  /** 原有单份调用与批量制作共用一次事务。 */
  craft(
    recipeId: string,
    _srcLayer: InventoryLayer,
    dstLayer: InventoryLayer,
    batches = 1,
  ): boolean {
    const recipe = this.recipes.find(r => r.id === recipeId);
    if (!recipe || !Number.isSafeInteger(batches) || batches < 1 || batches > this.inspect(recipeId, dstLayer).max) return false;
    const destination = this.getOutputDestination(recipeId, dstLayer);
    if (destination === null) return false;
    const cost = recipe.inputs.map(c => ({ itemId: c.itemId, count: c.count * batches }));
    return this.produce(recipe, cost, recipe.output.itemId, recipe.output.count * batches, destination);
  }

  printPermit(itemId: string) {
    return this.permit(this.recipes.find(r => r.output.itemId === itemId), itemId, 'print');
  }

  print(cost: Recipe['inputs'], itemId: string, count: number): boolean {
    if (this.itemManager.isMaterial(itemId) ||
        !(this.itemManager.accessibleCount(itemId) || this.itemManager.getSlots().includes(itemId))) return false;
    const recipe = this.recipes.find(r => r.output.itemId === itemId);
    return this.produce(recipe, cost, itemId, count, null);
  }

  /** 印刷只支付报价材料，损坏赠送免费；加工沿用三层扣料与配额。 */
  private produce(recipe: Recipe | undefined, cost: Recipe['inputs'], id: string, count: number,
    destination: InventoryLayer | null): boolean {
    const { unit, limit, key } = this.permit(recipe, id, destination===null?'print':'craft');
    if (!this.itemManager.getArchetype(id) || RELIC_ITEM_CONFIG[id] ||
        !Number.isSafeInteger(count) || count < 1 || count > limit) return false;
    const ledger = this.session.production;
    return this.itemManager.withMaterialPayment(cost, () => {
      const added = destination ? this.itemManager.addItem(destination, id, count)
        : this.itemManager.grantItem(id, count, 'npc').ok;
      if (!added) return null;
      if(destination===null)return !this.save||this.save(this.session)?true:null;
      const next = { ...ledger, [key]: ledger[key] - unit * count };
      if (this.save && !this.save({ ...this.session, production: next })) return null;
      ledger[key] = next[key];
      return true;
    }, destination ? 'craft' : 'print') === true;
  }
}
