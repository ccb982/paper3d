export interface AnkleBudgetInput {
  support: number;
  foot: number;
  pd: number;
  cap: number;
  keepSupport?: boolean;
  footReserve?: number;
}

export interface AnkleBudgetOutput {
  support: number;
  foot: number;
  pd: number;
  total: number;
  saturated: boolean;
  footBlocked: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function allocateAnkleBudget(i: AnkleBudgetInput): AnkleBudgetOutput {
  const cap = Math.max(1, Math.abs(i.cap));
  const support = clamp(i.support, -cap, cap);
  let remaining = Math.max(0, cap - Math.abs(support));
  const footRaw = clamp(i.foot, -remaining, remaining);
  let foot = footRaw;
  let footBlocked = false;
  const reserve = Math.max(0, Math.abs(i.footReserve ?? 0));
  if (i.keepSupport !== false && support !== 0 && footRaw * support < 0) {
    const allowed = Math.min(Math.abs(footRaw), reserve, remaining);
    foot = Math.sign(footRaw) * allowed;
    footBlocked = Math.abs(footRaw) > allowed + 1e-9;
  }
  remaining = Math.max(0, remaining - Math.abs(foot));
  const pd = clamp(i.pd, -remaining, remaining);
  const total = support + foot + pd;
  return {
    support,
    foot,
    pd,
    total,
    saturated: Math.abs(i.support) > cap + 1e-9 || Math.abs(i.foot) > cap + 1e-9 || Math.abs(i.pd) > cap + 1e-9,
    footBlocked,
  };
}
