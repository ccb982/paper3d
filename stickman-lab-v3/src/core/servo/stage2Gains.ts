import type { World } from '../world';
import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';
import { stage2PostureController } from './stage2PostureController';
import { checkStage2Feasibility } from './stage2Feasibility';

export interface Stage2Gain { kp: number; kd: number; }
const _gains = new Map<string, Stage2Gain>();

export function updateStage2Gains(st: Stage2State, _dt: number, w?: World): void {
  const budget = (globalThis as { __SQC_SUPPORT_BUDGET?: SupportBudget }).__SQC_SUPPORT_BUDGET ?? null;
  const ctl = stage2PostureController(st, budget);
  _gains.clear();
  const policy: Record<string, { hip2Bias: number; knee2Bias: number }> = {};
  for (const side of ['l', 'r'] as const) {
    const p = side === 'l' ? ctl.l : ctl.r;
    _gains.set(`hip_${side}`, { kp: p.hipKpScale, kd: p.hipKdScale });
    _gains.set(`knee_${side}`, { kp: p.kneeKpScale, kd: p.kneeKdScale });
    policy[side] = { hip2Bias: p.hipBias, knee2Bias: p.kneeBias };
  }
  (globalThis as { __SQC_HIP_POLICY?: unknown }).__SQC_HIP_POLICY = policy;
  (globalThis as { __SQC_STAGE2_POSTURE?: unknown }).__SQC_STAGE2_POSTURE = ctl;
  if (w) {
    (globalThis as { __SQC_STAGE2_GAINS?: unknown }).__SQC_STAGE2_GAINS = Object.fromEntries(_gains);
    (globalThis as { __SQC_STAGE2_FEAS?: unknown }).__SQC_STAGE2_FEAS = checkStage2Feasibility(w, st);
  }
}

export function stage2Gain(name: string, axis: number): Stage2Gain {
  if (name.startsWith('foot_')) return { kp: 1, kd: 1 };
  return _gains.get(name) ?? { kp: 1, kd: 1 };
}
