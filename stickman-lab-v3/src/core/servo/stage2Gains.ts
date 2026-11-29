import type { Stage2State } from './stage2Detect';

export interface Stage2Gain {
  kp: number;
  kd: number;
}

const _gains = new Map<string, Stage2Gain>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function updateStage2Gains(st: Stage2State): void {
  _gains.clear();
  const pScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_ERR_SCALE', 0.15)));
  const dScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_VEL_SCALE', 1.5)));
  const pGain = Math.abs(num('SQC_STAGE2_KP_GAIN', 0.4));
  const dGain = Math.abs(num('SQC_STAGE2_KD_GAIN', 0.3));
  const minK = Math.max(0.1, Math.abs(num('SQC_STAGE2_K_MIN', 0.7)));
  const maxK = Math.max(minK, Math.abs(num('SQC_STAGE2_K_MAX', 1.5)));
  const add = (name: string, err: number, vel: number): void => {
    const fp = clamp(1 + pGain * Math.abs(err) / pScale, minK, maxK);
    const fd = clamp(1 + dGain * Math.abs(vel) / dScale, minK, maxK);
    _gains.set(name, { kp: fp, kd: fd });
  };
  for (const side of ['l', 'r'] as const) {
    const leg = side === 'l' ? st.l : st.r;
    add(`hip_${side}`, leg.hip.err, leg.hip.qd);
    add(`knee_${side}`, leg.knee.err, leg.knee.qd);
    add(`foot_${side}`, leg.ankle.err, leg.ankle.qd);
  }
  (globalThis as { __SQC_STAGE2_GAINS?: unknown }).__SQC_STAGE2_GAINS = Object.fromEntries(_gains);
}

export function stage2Gain(name: string, axis: number): Stage2Gain {
  if (axis !== 2) return { kp: 1, kd: 1 };
  return _gains.get(name) ?? { kp: 1, kd: 1 };
}
