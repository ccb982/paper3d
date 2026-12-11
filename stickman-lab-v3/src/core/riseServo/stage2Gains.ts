import type { World } from '../world';
import type { Stage2State } from './stage2Detect';
import type { SupportBudget } from './supportBudget';
import { stage2PostureController } from './stage2PostureController';
import { checkStage2Feasibility } from './stage2Feasibility';
import { getSupportBudget } from './supportBudgetContext';
import { optimizeStage2Serial } from './stage2SerialOptimizer';

export interface Stage2Gain { kp: number; kd: number; acc: number; }
const _gains = new Map<string, Stage2Gain>();
const _gainsByWorld = new WeakMap<World, Map<string, Stage2Gain>>();
const _hipPolicyByWorld = new WeakMap<World, Record<'l' | 'r', { hip2Bias: number; knee2Bias: number; hip0Bias: number; hip1Bias: number }>>();
const _postureByWorld = new WeakMap<World, unknown>();

export function updateStage2Gains(st: Stage2State, _dt: number, w?: World): void {
  const budget = w ? getSupportBudget(w) : ((globalThis as { __SQC_SUPPORT_BUDGET?: SupportBudget }).__SQC_SUPPORT_BUDGET ?? null);
  const ctl = optimizeStage2Serial(st, stage2PostureController(st, budget, w), budget, w);
  const gains = w ? (() => { let m = _gainsByWorld.get(w); if (!m) { m = new Map(); _gainsByWorld.set(w, m); } m.clear(); return m; })() : _gains;
  _gains.clear();
  const policy: Record<string, { hip2Bias: number; knee2Bias: number; hip0Bias: number; hip1Bias: number }> = {};
  for (const side of ['l', 'r'] as const) {
    const p = side === 'l' ? ctl.l : ctl.r;
    gains.set(`hip_${side}`, { kp: p.hipKpScale, kd: p.hipKdScale, acc: p.hipAccDamp });
    gains.set(`knee_${side}`, { kp: p.kneeKpScale, kd: p.kneeKdScale, acc: p.kneeAccDamp });
    policy[side] = { hip2Bias: p.hipBias, knee2Bias: p.kneeBias, hip0Bias: p.hip0Bias, hip1Bias: p.hip1Bias };
  }
  if (w) {
    _hipPolicyByWorld.set(w, policy);
    _postureByWorld.set(w, ctl);
  }
  (globalThis as { __SQC_HIP_POLICY?: unknown }).__SQC_HIP_POLICY = policy;
  (globalThis as { __SQC_STAGE2_POSTURE?: unknown }).__SQC_STAGE2_POSTURE = ctl;
  if (w) {
    (globalThis as { __SQC_STAGE2_GAINS?: unknown }).__SQC_STAGE2_GAINS = Object.fromEntries(gains);
    (globalThis as { __SQC_STAGE2_FEAS?: unknown }).__SQC_STAGE2_FEAS = checkStage2Feasibility(w, st);
  }
}

export function stage2Gain(name: string, axis: number, w?: World): Stage2Gain {
  if (name.startsWith('foot_')) return { kp: 1, kd: 1, acc: 0 };
  const m = w ? _gainsByWorld.get(w) : _gains;
  return m?.get(name) ?? { kp: 1, kd: 1, acc: 0 };
}

export function stage2AccDamp(name: string, axis: number, w?: World): number {
  if (name.startsWith('foot_') || axis !== 2) return 0;
  return stage2Gain(name, axis, w).acc;
}

export function stage2HipPolicy(w?: World): Record<'l' | 'r', { hip2Bias: number; knee2Bias: number; hip0Bias: number; hip1Bias: number }> | undefined {
  return w ? _hipPolicyByWorld.get(w) : undefined;
}

export function stage2PostureFor(w?: World): unknown {
  return w ? _postureByWorld.get(w) : undefined;
}
