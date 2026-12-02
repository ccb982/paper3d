import type { Stage2State } from './stage2Detect';
import type { PostureState } from './stage2PostureState';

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

const nrm = (v: number, s: number): number => Math.max(-3, Math.min(3, v / Math.max(1e-6, s)));

export function policyFeatures(st: Stage2State, reserve: number, phase?: PostureState): number[] {
  return [
    1,
    nrm(st.l.hip.err, 0.30), nrm(st.r.hip.err, 0.30),
    nrm(st.l.knee.err, 0.30), nrm(st.r.knee.err, 0.30),
    nrm(st.l.hip.qd, 3.0), nrm(st.r.hip.qd, 3.0),
    nrm(st.l.knee.qd, 3.0), nrm(st.r.knee.qd, 3.0),
    nrm(st.l.hip.qdd, 120), nrm(st.r.hip.qdd, 120),
    nrm(st.l.knee.qdd, 120), nrm(st.r.knee.qdd, 120),
    nrm(st.trunkPitch, 0.30), nrm(st.trunkRoll, 0.30),
    nrm(st.disturbanceNorm, 0.50), nrm(reserve, 1.0),
    phase === 'hold' ? 1 : 0,
    phase === 'recover' ? 1 : 0,
  ];
}

export function stage2Policy(st: Stage2State, reserve: number, phase?: PostureState): Stage2PolicyAction | null {
  const p = weights();
  if (!p) return null;
  const x = policyFeatures(st, reserve, phase);
  if (p.rows !== x.length || p.cols !== 8 || p.w.length !== p.rows * p.cols) return null;
  const y = new Array<number>(8).fill(0);
  for (let r = 0; r < p.rows; r++) {
    const xr = x[r]!;
    if (xr === 0) continue;
    for (let c = 0; c < p.cols; c++) y[c]! += xr * p.w[r * p.cols + c]!;
  }
  const bip = (v: number): number => 0.08 * Math.tanh(v);
  const gain = (v: number): number => 0.40 * Math.tanh(v);
  const mk = (h: number, k: number, hg: number, kg: number) => ({
    hipBias: clamp(bip(h), -0.08, 0.08),
    kneeBias: clamp(0.75 * bip(k), -0.06, 0.06),
    hipKpScale: gain(hg),
    hipKdScale: gain(hg),
    kneeKpScale: gain(kg),
    kneeKdScale: gain(kg),
  });
  return { l: mk(y[0]!, y[1]!, y[2]!, y[3]!), r: mk(y[4]!, y[5]!, y[6]!, y[7]!) };
}

export const STAGE2_POLICY_ROWS = 19;
export const STAGE2_POLICY_COLS = 8;
