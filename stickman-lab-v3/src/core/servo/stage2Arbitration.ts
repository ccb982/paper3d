import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';
import { stage2PostureState, type PostureState } from './stage2PostureState';
import { stage2Impedance } from './stage2Impedance';
import { hipBias } from './stage2HipStrategy';
import { kneeBias } from './stage2KneeStrategy';
import { stage2Policy } from './stage2Policy';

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
  const learned = stage2Policy(st, ctx.reserve);
  const make = (leg: Stage2State['l'], g: typeof imp.l): Stage2LegCmd => ({
    hipBias: learned ? (leg === st.l ? learned.l.hipBias : learned.r.hipBias) : hipBias(st, leg, ctx.state, world),
    kneeBias: learned ? (leg === st.l ? learned.l.kneeBias : learned.r.kneeBias) : kneeBias(st, leg, ctx.state, world),
    hipKpScale: learned ? (leg === st.l ? learned.l.hipKpScale : learned.r.hipKpScale) : g.hipKpScale,
    hipKdScale: learned ? (leg === st.l ? learned.l.hipKdScale : learned.r.hipKdScale) : g.hipKdScale,
    kneeKpScale: learned ? (leg === st.l ? learned.l.kneeKpScale : learned.r.kneeKpScale) : g.kneeKpScale,
    kneeKdScale: learned ? (leg === st.l ? learned.l.kneeKdScale : learned.r.kneeKdScale) : g.kneeKdScale,
    authority: ctx.reserve,
  });
  return { l: make(st.l, imp.l), r: make(st.r, imp.r), state: ctx.state };
}
