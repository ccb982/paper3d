import type {GameSession} from '../../core/Session';
import type {ItemManager} from './ItemManager';

export const POTATO_ITEM='potato';
const KEY='garden.potatoHarvestDay';
/** No generation on room re-entry: the saved day is the one claim authority. */
export function potatoReady(s:GameSession):boolean{return (s.story.flags[KEY]??0)<s.meta.day;}
export function harvestPotato(s:GameSession,items:ItemManager,save:(s:GameSession)=>boolean):boolean{
  if(!potatoReady(s))return false;
  const before=s.story.flags[KEY];
  const result=items.grantItem(POTATO_ITEM,1,'garden');
  if(!result.ok||!result.layer)return false;
  s.story.flags[KEY]=s.meta.day;
  if(save(s))return true;
  items.removeItem(result.layer,POTATO_ITEM,1);
  if(before===undefined)delete s.story.flags[KEY];else s.story.flags[KEY]=before;
  return false;
}
