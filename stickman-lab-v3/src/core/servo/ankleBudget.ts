export interface AnkleBudgetInput {
  support: number;
  foot: number;
  pd: number;
  cap: number;
}

export interface AnkleBudgetOutput {
  support: number;
  foot: number;
  pd: number;
  total: number;
  saturated: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Fixed-priority ankle torque budget, no QP.
 * support > foot wrench > ankle PD.
 * The budget is a torque envelope, not a posture strategy.
 */
export function allocateAnkleBudget(i: AnkleBudgetInput): AnkleBudgetOutput {
  const cap = Math.max(1, Math.abs(i.cap));
  const support = clamp(i.support, -cap, cap);
  let remaining = Math.max(0, cap - Math.abs(support));
  const foot = clamp(i.foot, -remaining, remaining);
  remaining = Math.max(0, remaining - Math.abs(foot));
  const pd = clamp(i.pd, -remaining, remaining);
  const total = support + foot + pd;
  return {
    support,
    foot,
    pd,
    total,
    saturated: Math.abs(i.support) > cap + 1e-9 || Math.abs(i.foot) > cap + 1e-9 || Math.abs(i.pd) > cap + 1e-9,
  };
}
