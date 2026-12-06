import type { World } from '../world';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** 诊断用水平扰动：默认 0，不参与基线。 */
export function footGripPerturbation(w: World, t: number): void {
  (globalThis as { __SQC_EXTERNAL_FX?: number }).__SQC_EXTERNAL_FX = 0;
  const push = num('SQC_FOOT_GRIP_PUSH', 0);
  if (Math.abs(push) < 1e-9) return;
  const t0 = num('SQC_FOOT_GRIP_PUSH_T', 0.8);
  const dur = Math.max(0.01, Math.abs(num('SQC_FOOT_GRIP_PUSH_DUR', 0.15)));
  if (t < t0 || t > t0 + dur) return;
  const bi = w.body.indexByKey.get('torso');
  if (bi === undefined) return;
  (globalThis as { __SQC_EXTERNAL_FX?: number }).__SQC_EXTERNAL_FX = push;
  const rb = w.body.bodies[bi]!;
  rb.applyImpulse({ x: push * w.dt, y: 0, z: 0 }, true);
  (globalThis as { __SQC_FOOT_GRIP_PUSH?: unknown }).__SQC_FOOT_GRIP_PUSH = {
    t, clock: w.clock, push, t0, dur,
  };
}
