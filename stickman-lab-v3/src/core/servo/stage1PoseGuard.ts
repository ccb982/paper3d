import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';

export interface Stage1PoseGuardInput {
  w: World;
  st: Stage0State;
  margin: number;
}

export interface Stage1PoseGuardOutput {
  maxErr: number;
  scale: number;
  ok: boolean;
}

export function stage1PoseGuard(i: Stage1PoseGuardInput): Stage1PoseGuardOutput {
  const g = globalThis as { __SQC_FOOT_ANCHOR?: Record<string, { hip2?: number; knee2?: number; foot2?: number }> };
  let maxErr = 0;
  for (const side of ['l', 'r'] as const) {
    const a = g.__SQC_FOOT_ANCHOR?.[side];
    if (!a) continue;
    const f = side === 'l' ? i.st.feet[0] : i.st.feet[1];
    if (!f.contact) continue;
    const pairs: Array<[string, number | undefined]> = [
      [`hip_${side}`, a.hip2],
      [`knee_${side}`, a.knee2],
      [`foot_${side}`, a.foot2],
    ];
    for (const [name, ref] of pairs) {
      if (ref === undefined) continue;
      const j = i.w.body.dofByName(name, 2);
      if (j < 0) continue;
      maxErr = Math.max(maxErr, Math.abs(i.w.body.dofs[j]!.angle - ref));
    }
  }
  const m = Math.max(1e-6, i.margin);
  const scale = Math.max(0, Math.min(1, 1 - maxErr / m));
  return { maxErr, scale, ok: maxErr <= m };
}
