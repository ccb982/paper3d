// The existing dialogue -> mini-game -> result dialogue lifecycle is shared by
// both game modes. Inventory and presentation are injected per encounter.
import type { GameSession } from '../../core/Session';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import type { DialogueGrant } from '../../systems/dialogue/DialogueSystem';
import { SaveSystem } from '../../core/SaveSystem';
import { startMiniGameInstance } from '../index';
import { PrintingGame } from './PrintingGame';
import { PrintingOrder, type PrintingOutcome } from './PrintingOrder';

export function tryStartPrintingFromFlags(session: GameSession, itemManager: ItemManager,
  icons: ItemIconRegistry|null, dialogue: (tree:string)=>void, onGrant?: (g:DialogueGrant)=>void):boolean {
  const flags=session.story.flags;
  if(!flags.purui_print_start)return false;
  delete flags.purui_print_start;
  const order=new PrintingOrder(session,itemManager,onGrant);
  const end=(result:PrintingOutcome)=>dialogue('purui_print_'+order.end(result));
  // A visit is a single event, even across a same-day reload; paid goods are saved immediately.
  if(flags.purui_print_day===session.meta.day){SaveSystem.save(session);end('cancel');return true;}
  flags.purui_print_day=session.meta.day;
  SaveSystem.save(session);
  const ok=startMiniGameInstance(new PrintingGame(order,icons),{
    onFinish:r=>end(r.detail as PrintingOutcome),
    onCancel:()=>end('cancel'),
  });
  if(!ok)end('cancel');
  return true;
}
