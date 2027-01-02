import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import { RELIC_ITEM_CONFIG } from '../../config/relics';
import items from '../../config/items.json';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import type { DialogueGrant } from '../../systems/dialogue/DialogueSystem';
import { godfatherCardAvailable, consumeGodfatherCard } from '../../services/item/NpcWaiver';

// Each successful summons raises cost permanently; fatigue is keyed to day, never to reload.
export const ZC_PRICE_STEP = 325;
export const ZC_DAILY_CHANCES = [1, .75, .5, .25, 0] as const;
export const ZC_MATERIALS = items.items.filter(x=>x.type==='material');
export const ZC_RELICS = Object.values(RELIC_ITEM_CONFIG).filter(x=>x.kind!=='boss' && !x.exclusiveSource);
export const ZC_ASSET='/characters/protagonist/zc.ftx3.gz';
type MaterialCost={itemId:string;count:number};
export type ZcAttempt='success'|'failed'|'tired'|'unfunded'|'pending'|'wrong-location';
const keys={total:'zc_summon_total',day:'zc_summon_day',daily:'zc_summon_daily_success',pending:'zc_summon_pending'};
const count=(n:number|undefined)=>Number.isSafeInteger(n)&&n!>=0?n!:0;

export class ZcSummonOrder {
  constructor(private readonly session:GameSession,readonly items:ItemManager,
    private readonly inField:()=>boolean,private readonly onGrant?:(g:DialogueGrant)=>void,
    private readonly random= Math.random) {}
  private get flags(){return this.session.story.flags;}
  get totalSuccess(){return count(this.flags[keys.total]);}
  get todaySuccess(){return this.flags[keys.day]===this.session.meta.day?count(this.flags[keys.daily]):0;}
  get price(){return ZC_PRICE_STEP*(this.totalSuccess+1);}
  get chance(){return ZC_DAILY_CHANCES[Math.min(this.todaySuccess,ZC_DAILY_CHANCES.length-1)];}
  get pending(){return this.flags[keys.pending]===1;}
  get onField(){return this.inField();}
  get waiverAvailable(){return godfatherCardAvailable(this.session);}
  get materialTotal(){return ZC_MATERIALS.reduce((s,m)=>s+this.items.accessibleCount(m.id),0);}
  attempt(cost:readonly MaterialCost[], useWaiver = false):ZcAttempt {
    if(!this.inField())return 'wrong-location';
    if(this.pending)return 'pending';
    if(this.chance===0)return 'tired';
    const price=this.price;
    if(!Number.isSafeInteger(price)||cost.reduce((sum,c)=>sum+c.count,0)!==price)return 'unfunded';
    const chance=this.chance;
    // Offering is paid for each attempt; failures do not advance either success counter.
    // 教父的卡：每天可选抵扣一次供奉材料消耗。
    if (useWaiver && godfatherCardAvailable(this.session)) consumeGodfatherCard(this.session);
    else if(!this.items.spendMaterials(cost))return 'unfunded';
    if(this.random()>=chance){SaveSystem.save(this.session);return 'failed';}
    const success=this.todaySuccess+1;
    this.flags[keys.total]=this.totalSuccess+1;
    this.flags[keys.day]=this.session.meta.day;
    this.flags[keys.daily]=success;
    this.flags[keys.pending]=1;
    SaveSystem.save(this.session);
    return 'success';
  }
  /** Exact one relic, never the boss. Pending reward survives closing/reloading the modal. */
  claim(id:string):boolean {
    if(!this.pending||!ZC_RELICS.some(r=>r.id===id))return false;
    const owned=this.session.outOfRun.owned;
    owned[id]=(owned[id]??0)+1;
    delete this.flags[keys.pending];
    SaveSystem.save(this.session);
    this.onGrant?.({kind:'relic',id,count:1,success:true});
    return true;
  }
}
