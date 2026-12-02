import {
  stage2Arbitration,
  type Stage2LegCmd,
} from '../src/core/servo/stage2Arbitration';
import { stage2PostureState } from '../src/core/servo/stage2PostureState';
import { stage2Impedance } from '../src/core/servo/stage2Impedance';
import { hipBias } from '../src/core/servo/stage2HipStrategy';
import { kneeBias } from '../src/core/servo/stage2KneeStrategy';
import { resetStage2PhaseTable } from '../src/core/servo/stage2PhaseTable';
import type { Stage2State } from '../src/core/servo/stage2Detect';

const joint = (err: number, qd: number, qdd: number) => ({
  qRef: err, q: 0, qd, qdd, qddRaw: qdd, aIk: 0, err, aErr: 0,
});

const st: Stage2State = {
  l: { hip: joint(0.09, 0.4, 3), knee: joint(-0.075, -0.3, -2), ankle: joint(0, 0, 0) },
  r: { hip: joint(-0.06, -0.2, 1), knee: joint(0.055, 0.2, 2), ankle: joint(0, 0, 0) },
  hip: joint(0.09, 0.4, 3),
  knee: joint(-0.075, -0.3, -2),
  ankle: joint(0, 0, 0),
  comX: 0, comY: 0.8, comZ: 0, comVX: 0, comVZ: 0, xcomX: 0, xcomZ: 0,
  copX: 0, copZ: 0, copMarginX: 0.02, copMarginZ: 0.02, copMargin: 0.02,
  ankleSat: 0, disturbance: 0, disturbanceNorm: 0, poseErrMax: 0.09,
  trunkPitch: 0.05, trunkRoll: 0.01, trigger: 'none',
};

const expected = (): { l: Stage2LegCmd; r: Stage2LegCmd } => {
  const ctx = stage2PostureState(st, null);
  const imp = stage2Impedance(st, ctx.reserve);
  const make = (leg: Stage2State['l'], g: typeof imp.l): Stage2LegCmd => ({
    hipBias: hipBias(st, leg, ctx.state),
    kneeBias: kneeBias(st, leg, ctx.state),
    hipKpScale: g.hipKpScale,
    hipKdScale: g.hipKdScale,
    kneeKpScale: g.kneeKpScale,
    kneeKdScale: g.kneeKdScale,
    authority: ctx.reserve,
  });
  return { l: make(st.l, imp.l), r: make(st.r, imp.r) };
};

const compare = (label: string): void => {
  delete (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
  resetStage2PhaseTable();
  const got = stage2Arbitration(st, null);
  const want = expected();
  for (const side of ['l', 'r'] as const) {
    for (const key of Object.keys(want[side]) as Array<keyof Stage2LegCmd>) {
      if (!Object.is(got[side][key], want[side][key])) {
        throw new Error(`${label} ${side}.${key}: got ${got[side][key]} want ${want[side][key]}`);
      }
    }
  }
  console.log(`RESIDUAL_ZERO_OK ${label}`);
};

compare('no-policy');

(globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS = {
  rows: 19,
  cols: 8,
  w: new Array(19 * 8).fill(0),
};
compare('zero-policy');

delete (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
console.log('RESIDUAL_ZERO_ALL_OK');
