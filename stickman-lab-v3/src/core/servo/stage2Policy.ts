import type { Stage2State } from './stage2Detect';

export interface Stage2PolicyAction {
  l: { hipBias: number; kneeBias: number; hipKpScale: number; hipKdScale: number; kneeKpScale: number; kneeKdScale: number };
  r: { hipBias: number; kneeBias: number; hipKpScale: number; hipKdScale: number; kneeKpScale: number; kneeKdScale: number };
}

export interface Stage2PolicyWeights {
  rows: number;
  cols: number;
  w: number[];
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function weights(): Stage2PolicyWeights | null {
  const g = (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
  if (g && typeof g === 'object' && Array.isArray((g as Stage2PolicyWeights).w)) return g as Stage2PolicyWeights;
  const s = (globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE2_POLICY_JSON;
  if (!s) return null;
  try {
    const p = JSON.parse(s) as Stage2PolicyWeights;
    return Array.isArray(p.w) ? p : null;
  } catch { return null; }
}

export function policyFeatures(st: Stage2State, reserve: number): number[] {
  return [
    1,
    st.l.hip.err, st.r.hip.err,
    st.l.knee.err, st.r.knee.err,
    st.l.hip.qd, st.r.hip.qd,
    st.l.knee.qd, st.r.knee.qd,
    st.l.hip.qddRaw, st.r.hip.qddRaw,
    st.l.knee.qddRaw, st.r.knee.qddRaw,
    st.trunkPitch, st.trunkRoll,
    st.disturbanceNorm, reserve,
  ];
}

export function stage2Policy(st: Stage2State, reserve: number): Stage2PolicyAction | null {
  const p = weights();
  if (!p) return null;
  const x = policyFeatures(st, reserve);
  if (p.rows !== x.length || p.cols !== 8 || p.w.length !== p.rows * p.cols) return null;
  const y = new Array<number>(8).fill(0);
  for (let r = 0; r < p.rows; r++) {
    const xr = x[r]!;
    if (xr === 0) continue;
    for (let c = 0; c < p.cols; c++) y[c]! += xr * p.w[r * p.cols + c]!;
  }
  const bip = (v: number): number => Math.tanh(v);
  const gain = (v: number): number => 1 + 0.8 * (Math.tanh(v) * 0.5 + 0.5);
  const mk = (h: number, k: number, hg: number, kg: number) => ({
    hipBias: clamp(0.08 * bip(h), -0.08, 0.08),
    kneeBias: clamp(0.06 * bip(k), -0.06, 0.06),
    hipKpScale: gain(hg),
    hipKdScale: gain(hg),
    kneeKpScale: gain(kg),
    kneeKdScale: gain(kg),
  });
  return { l: mk(y[0]!, y[1]!, y[2]!, y[3]!), r: mk(y[4]!, y[5]!, y[6]!, y[7]!) };
}

export const STAGE2_POLICY_ROWS = 17;
export const STAGE2_POLICY_COLS = 8;
