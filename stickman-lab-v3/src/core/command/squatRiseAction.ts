import type { Phase } from '../program';

export function squatRisePhases(riseT = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQR_T ?? 1.5)): Phase[] {
  return [
    {
      name: '站起',
      timeout: riseT + 5,
      enter: (ctx) => { ctx.bal.opt.gravityComp = false; },
      update: () => {},
      done: () => (globalThis as { __SQC_RISE_CMD?: { done?: number } }).__SQC_RISE_CMD?.done === 1,
    },
    {
      name: '收尾',
      timeout: 0.8,
      enter: (ctx) => { ctx.bal.opt.gravityComp = true; },
      update: () => {},
      done: () => true,
    },
  ];
}
