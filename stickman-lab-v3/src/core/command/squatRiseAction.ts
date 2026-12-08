import type { Phase } from '../program';

export function squatRisePhases(riseT = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQR_T ?? 1.5)): Phase[] {
  let t = 0;
  return [
    {
      name: '站起',
      timeout: riseT + 5,
      enter: (ctx) => { t = 0; ctx.bal.opt.gravityComp = false; },
      update: (_ctx, dt) => { t += dt; },
      done: () => {
        const d = (globalThis as { __SQC_RISE_CMD?: { done?: number } }).__SQC_RISE_CMD;
        return d?.done === 1 || t >= riseT + 5;
      },
    },
    {
      name: '收尾',
      timeout: 0.8,
      enter: (ctx) => { ctx.bal.opt.gravityComp = true; },
      update: (_ctx, dt) => { t += dt; },
      done: () => true,
    },
  ];
}
