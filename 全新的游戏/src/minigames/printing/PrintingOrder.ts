// Pure encounter logic. The UI only drives wheels and renders the quote.
import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import type { DialogueGrant } from '../../systems/dialogue/DialogueSystem';
import items from '../../config/items.json';
import { RELIC_ITEM_CONFIG } from '../../config/relics';

const PRINT_ITEMS = items.items.filter(x => x.type !== 'material' && !RELIC_ITEM_CONFIG[x.id]);
export const PAYMENT_MATERIALS = items.items.filter(x => x.type === 'material').map(x => x.id);
export const PRINT_RELIC = 'ama10_hair';
export type PrintingOutcome = 'paid'|'broken'|'leave'|'cancel'|'full';
export type Price = {itemId: string; unit: number};

export class PrintingOrder {
  paid = 0;
  itemId: string|null = null;
  quantity = 0;
  prices: Price[] = [];
  settled: PrintingOutcome|null = null;
  private delivered = false;
  constructor(private session: GameSession, readonly items: ItemManager,
    private onGrant?: (grant: DialogueGrant)=>void) {}
  /** The original is a template, not a cost. Equipment in a deployment slot
   * remains owned, but an empty shortcut or an inaccessible warehouse is not a template. */
  ownedCount(itemId: string): number {
    return this.items.accessibleCount(itemId) + this.items.getSlots().filter(id=>id===itemId).length;
  }
  get availableItems() { return PRINT_ITEMS.filter(i=>this.ownedCount(i.id)>0); }
  canPrint(itemId: string): boolean {
    return PRINT_ITEMS.some(i=>i.id===itemId) && this.ownedCount(itemId)>0;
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
  pay(): 'ok'|'reward'|'short'|'full'|'invalid' {
    if (this.settled || this.delivered || !this.itemId || !this.canPrint(this.itemId) || !this.quantity || !this.prices.length) return 'invalid';
    if (!this.canPay) return 'short';
    const result = this.items.exchangeMaterials(this.cost,this.itemId,this.quantity);
    if (!result.ok) return 'full';
    this.delivered = true;
    this.paid++;
    this.onGrant?.({kind:'item',id:this.itemId,count:this.quantity,success:true});
    const reward = this.paid === 3;
    if (reward) {
      const owned = this.session.outOfRun.owned;
      owned[PRINT_RELIC] = (owned[PRINT_RELIC]??0)+1;
      this.onGrant?.({kind:'relic',id:PRINT_RELIC,count:1,success:true});
    }
    SaveSystem.save(this.session);
    this.itemId=null; this.quantity=0; this.prices=[];
    return reward ? 'reward' : 'ok';
  }
  breakWheel(): PrintingOutcome {
    if (this.settled) return this.settled;
    if (!this.itemId || !this.canPrint(this.itemId) || !this.quantity || this.delivered || this.canPay || !this.prices.length) return 'leave';
    this.delivered = true;
    const result = this.items.exchangeMaterials([],this.itemId,this.quantity);
    this.settled = result.ok ? 'broken' : 'full';
    this.onGrant?.({kind:'item',id:this.itemId,count:this.quantity,success:result.ok});
    SaveSystem.save(this.session);
    return this.settled;
  }
  end(outcome: PrintingOutcome): PrintingOutcome {
    this.settled ??= outcome;
    SaveSystem.save(this.session);
    return this.settled;
  }
}
