// Pure encounter logic. The UI only drives wheels and renders the quote.
import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import { CraftingManager, canPrintManufactureItem } from '../../systems/inventory/CraftingManager';
import type { DialogueGrant } from '../../systems/dialogue/DialogueSystem';
import items from '../../config/items.json';
import { RELIC_ITEM_CONFIG } from '../../config/relics';
import { godfatherCardAvailable, consumeGodfatherCard } from '../../services/item/NpcWaiver';

const PRINT_ITEMS = items.items.filter(x => x.type !== 'material' && !RELIC_ITEM_CONFIG[x.id] && canPrintManufactureItem(x.id));
export const PAYMENT_MATERIALS = items.items.filter(x => x.type === 'material').map(x => x.id);
export const PRINT_RELIC = 'ama10_hair';
export type PrintingOutcome = 'paid'|'broken'|'leave'|'cancel'|'full';
export type Price = {itemId: string; unit: number};

export class PrintingOrder {
  paid = 0;
  get rewardProgress(): number { return this.paid % 3; }
  get rewardsEarned(): number { return Math.floor(this.paid / 3); }
  itemId: string|null = null;
  quantity = 0;
  prices: Price[] = [];
  settled: PrintingOutcome|null = null;
  private delivered = false;
  private readonly crafting: CraftingManager;
  constructor(private session: GameSession, readonly items: ItemManager,
    private onGrant?: (grant: DialogueGrant)=>void) {
    this.crafting = new CraftingManager(session, items, next => SaveSystem.save(next) !== false);
  }
  /** The original is a template, not a cost. Equipment in a deployment slot
   * remains owned, but an empty shortcut or an inaccessible warehouse is not a template. */
  ownedCount(itemId: string): number {
    return this.items.accessibleCount(itemId) + this.items.getSlots().filter(id=>id===itemId).length;
  }
  get availableItems() { return PRINT_ITEMS.filter(i=>this.ownedCount(i.id)>0); }
  printLimit(itemId: string) {
    const { prohibited, limit } = this.crafting.printPermit(itemId);
    const label = prohibited ? '仅印刷L0–L3道具' : '';
    return { maximum: Math.min(limit, 6), label };
  }
  canPrint(itemId: string): boolean {
    const count = this.itemId === itemId ? Math.max(1, this.quantity) : 1;
    return PRINT_ITEMS.some(i=>i.id===itemId) && this.ownedCount(itemId)>0 && this.printLimit(itemId).maximum >= count;
  }
  choose(itemId: string): boolean {
    if (this.settled || this.itemId || !this.canPrint(itemId)) return false;
    this.itemId = itemId; this.quantity = 0; this.prices = []; this.delivered = false;
    return true;
  }
  get cost() { return this.prices.map(p=>({itemId:p.itemId,count:p.unit*this.quantity})); }
  get canPay(): boolean {
    return this.quantity > 0 && this.prices.length > 0 &&
      this.cost.every(c=>this.items.accessibleCount(c.itemId)>=c.count);
  }
  get waiverAvailable(): boolean { return godfatherCardAvailable(this.session); }
  pay(useWaiver = false): 'ok'|'reward'|'short'|'full'|'invalid' {
    if (this.settled || this.delivered || !this.itemId || !this.canPrint(this.itemId) || !this.quantity || !this.prices.length) return 'invalid';
    const waive = useWaiver && this.waiverAvailable;
    if (!waive && !this.canPay) return 'short';
    // 每连续三笔真实成交发一根毛；赠礼与成品同档提交。失败不改变成交次数。
    const reward = this.rewardProgress === 2;
    const owned = this.session.outOfRun.owned;
    const before = owned[PRINT_RELIC];
    if (reward) owned[PRINT_RELIC] = (before ?? 0) + 1;
    const cost = waive ? [] : this.cost;
    if (waive) consumeGodfatherCard(this.session);
    if (!this.crafting.print(cost,this.itemId,this.quantity)) {
      if (reward) {
        if (before === undefined) delete owned[PRINT_RELIC];
        else owned[PRINT_RELIC] = before;
      }
      return 'full';
    }
    this.delivered = true;
    this.paid++;
    this.onGrant?.({kind:'item',id:this.itemId,count:this.quantity,success:true});
    if (reward) this.onGrant?.({kind:'relic',id:PRINT_RELIC,count:1,success:true});
    this.itemId=null; this.quantity=0; this.prices=[];
    return reward ? 'reward' : 'ok';
  }
  breakWheel(): PrintingOutcome {
    if (this.settled) return this.settled;
    if (!this.itemId || !this.canPrint(this.itemId) || !this.quantity || this.delivered || this.canPay || !this.prices.length) return 'leave';
    this.delivered = true;
    const ok = this.crafting.print([],this.itemId,this.quantity);
    this.settled = ok ? 'broken' : 'full';
    this.onGrant?.({kind:'item',id:this.itemId,count:this.quantity,success:ok});
    return this.settled;
  }
  end(outcome: PrintingOutcome): PrintingOutcome {
    this.settled ??= outcome;
    SaveSystem.save(this.session);
    return this.settled;
  }
}
