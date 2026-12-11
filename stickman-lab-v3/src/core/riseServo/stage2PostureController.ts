import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';
import { stage2Arbitration, type Stage2PostureCmd } from './stage2Arbitration';
export type { Stage2LegCmd, Stage2PostureCmd } from './stage2Arbitration';
export type { PostureState } from './stage2PostureState';

export function stage2PostureController(st: Stage2State, budget: SupportBudget | null, world?: object): Stage2PostureCmd {
  return stage2Arbitration(st, budget, world);
}
