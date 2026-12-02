import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';
import { stage2PostureState, type PostureState } from './stage2PostureState';
import { stage2Impedance } from './stage2Impedance';
import { hipBias } from './stage2HipStrategy';
import { kneeBias } from './stage2KneeStrategy';
import { stage2Policy } from './stage2Policy';
import { getStage2PhaseTable, stage2PhaseOf } from './stage2PhaseTable';

export interface Stage2LegCmd {
  hipBias: number;
  kneeBias: number;
  hipKpScale: number;
  hipKdScale: number;
  kneeKpScale: number;
  kneeKdScale: number;
  authority: number;
}
export interface Stage2PostureCmd {
  l: Stage2LegCmd;
  r: Stage2LegCmd;
  state: PostureState;
}

export function stage2Arbitration(st: Stage2State, budget: SupportBudget | null, world?: object): Stage2PostureCmd {
  const ctx = stage2PostureState(st, budget);
  const imp = stage2Impedance(st, ctx.reserve, world);
  const learned = stage2Policy(st, ctx.reserve, ctx.state);
  const phase = getStage2PhaseTable(world)[stage2PhaseOf(ctx.state)];
  const make = (leg: Stage2State['l'], g: typeof imp.l): Stage2LegCmd => {
    const side = leg === st.l ? 'l' : 'r';
    const lr = learned?.[side];
    return {
      hipBias: hipBias(st, leg, ctx.state, world) + phase.hip.bias + (lr?.hipBias ?? 0),
      kneeBias: kneeBias(st, leg, ctx.state, world) + phase.knee.bias + (lr?.kneeBias ?? 0),
      hipKpScale: g.hipKpScale * phase.hip.kpScale + (lr?.hipKpScale ?? 0),
      hipKdScale: g.hipKdScale * phase.hip.kdScale + (lr?.hipKdScale ?? 0),
      kneeKpScale: g.kneeKpScale * phase.knee.kpScale + (lr?.kneeKpScale ?? 0),
      kneeKdScale: g.kneeKdScale * phase.knee.kdScale + (lr?.kneeKdScale ?? 0),
      authority: ctx.reserve,
    };
  };
  return { l: make(st.l, imp.l), r: make(st.r, imp.r), state: ctx.state };
}
