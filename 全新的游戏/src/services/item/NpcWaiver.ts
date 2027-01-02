// 教父的卡：每天可选择抵消一次 NPC 交互产生的物资消耗（ZC 供奉 / 普瑞印刷等）。
import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';

export const GODFATHER_CARD_ID = 'godfather_card';
export function ownsGodfatherCard(session: GameSession): boolean {
  return (session.outOfRun.owned[GODFATHER_CARD_ID] ?? 0) > 0;
}
export function godfatherCardAvailable(session: GameSession): boolean {
  return ownsGodfatherCard(session) && session.story.flags.godfather_card_day !== session.meta.day;
}
export function consumeGodfatherCard(session: GameSession): boolean {
  if (!godfatherCardAvailable(session)) return false;
  session.story.flags.godfather_card_day = session.meta.day;
  SaveSystem.save(session);
  return true;
}
