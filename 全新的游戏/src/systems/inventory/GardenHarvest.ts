import type {GameSession} from '../../core/Session';
import type {ItemManager} from './ItemManager';

export const POTATO_ITEM='potato';
const KEY='garden.potatoHarvestDay';
/** Saved last harvest day is the ledger. Each elapsed game day adds one crop,
 * including day one; re-entry never produces an extra crop.
 * Old saves keep their last claimed day, so skipped days since it are recovered. */
export function potatoAvailable(s:GameSession):number{
  const day=Math.max(0,Math.floor(s.meta.day));
  const last=Math.max(0,Math.floor(s.story.flags[KEY]??0));
  return Math.max(0,day-last);
}
export function potatoReady(s:GameSession):boolean{return potatoAvailable(s)>0;}
export function harvestPotato(s:GameSession,items:ItemManager,save:(s:GameSession)=>boolean):boolean{
  const count=potatoAvailable(s);
  if(!count)return false;
  const before=s.story.flags[KEY];
  const result=items.grantItem(POTATO_ITEM,count,'garden');
  if(!result.ok||!result.layer)return false;
  s.story.flags[KEY]=s.meta.day;
  if(save(s))return true;
  items.removeItem(result.layer,POTATO_ITEM,count);
  if(before===undefined)delete s.story.flags[KEY];else s.story.flags[KEY]=before;
  return false;
}
