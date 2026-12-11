export interface CopControlInput {
  target: number;
  actual: number;
  actualVel: number;
  footX: number;
  halfX: number;
  fzEst: number;
  tauMax: number;
  kp: number;
  kd: number;
  enabled: boolean;
}

export interface CopControlOutput {
  command: number;
  error: number;
  authority: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function copControlV2(i: CopControlInput): CopControlOutput {
  const lo = i.footX - i.halfX;
  const hi = i.footX + i.halfX;
  const target = clamp(i.target, lo, hi);
  const actual = clamp(i.actual, lo, hi);
  const fb = i.enabled ? i.kp * (target - actual) - i.kd * i.actualVel : 0;
  const want = clamp(target + fb, lo, hi);
  const req = Math.abs(want - i.footX) * i.fzEst;
  const authority = Math.max(0, Math.min(1, 1 - req / Math.max(1, i.tauMax)));
  const command = i.footX + (want - i.footX) * authority;
  return { command, error: target - actual, authority };
}
