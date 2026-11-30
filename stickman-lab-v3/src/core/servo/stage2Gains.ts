import type { World } from '../world';
import type { Stage2State } from './stage2Detect';
import { sampleFootContact } from './footContact';
import { stage2Policy } from './stage2Policy';
import { stage2HumanPosture } from './stage2HumanPosture';
import { stage2PostureControl } from './stage2PostureControl';
import type { SupportBudget } from './supportBudget';

export interface Stage2Gain {
  kp: number;
  kd: number;
}

const _gains = new Map<string, Stage2Gain>();
const _state = new Map<string, Stage2Gain>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function updateStage2Gains(st: Stage2State, dt: number, w?: World): void {
  const pScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_ERR_SCALE', 0.15)));
  const dScale = Math.max(0.01, Math.abs(num('SQC_STAGE2_VEL_SCALE', 1.5)));
  const pGain = Math.abs(num('SQC_STAGE2_KP_GAIN', 0.4));
  const dGain = Math.abs(num('SQC_STAGE2_KD_GAIN', 0.3));
  const minK = Math.max(0.1, Math.abs(num('SQC_STAGE2_K_MIN', 0.7)));
  const maxK = Math.max(minK, Math.abs(num('SQC_STAGE2_K_MAX', 1.5)));
  const deadP = Math.max(0, Math.abs(num('SQC_STAGE2_DEAD_Q', 0.03)));
  const deadD = Math.max(0, Math.abs(num('SQC_STAGE2_DEAD_QD', 0.3)));
  const tauK = Math.max(1e-3, Math.abs(num('SQC_STAGE2_K_TAU', 0.25)));
  const tauD = Math.max(1e-3, Math.abs(num('SQC_STAGE2_D_TAU', 0.15)));
  const slewK = Math.max(1e-3, Math.abs(num('SQC_STAGE2_K_SLEW', 0.5)));
  const slewD = Math.max(1e-3, Math.abs(num('SQC_STAGE2_D_SLEW', 0.8)));
  const priority = num('SQC_STAGE2_PRIORITY', 1) !== 0;
  const a = 1 - Math.exp(-Math.max(0, dt) / tauK);
  const b = 1 - Math.exp(-Math.max(0, dt) / tauD);
  const next = new Map<string, Stage2Gain>();
  for (const side of ['l', 'r'] as const) {
    const leg = side === 'l' ? st.l : st.r;
    const items = [
      [`hip_${side}`, leg.hip.err, leg.hip.qd] as const,
      [`knee_${side}`, leg.knee.err, leg.knee.qd] as const,
      [`foot_${side}`, leg.ankle.err, leg.ankle.qd] as const,
    ];
    const hot = priority
      ? items.reduce((best, cur) => Math.abs(cur[1]) > Math.abs(best[1]) ? cur : best, items[0]!)[0]
      : '';
    for (const [name, err, vel] of items) {
      const active = !priority || name === hot;
      const tp = active && Math.abs(err) > deadP ? 1 + pGain * clamp(Math.abs(err) / pScale, 0, 1) : 1;
      const td = active && Math.abs(vel) > deadD ? 1 + dGain * clamp(Math.abs(vel) / dScale, 0, 1) : 1;
      const prev = _state.get(name) ?? { kp: 1, kd: 1 };
      const kp0 = prev.kp + (tp - prev.kp) * a;
      const kd0 = prev.kd + (td - prev.kd) * b;
      const kp = clamp(kp0, Math.max(prev.kp - slewK * dt, minK), Math.min(prev.kp + slewK * dt, maxK));
      const kd = clamp(kd0, Math.max(prev.kd - slewD * dt, minK), Math.min(prev.kd + slewD * dt, maxK));
      const v = { kp, kd };
      _state.set(name, v);
      next.set(name, v);
    }
  }
  if (w) {
    const ti = w.body.indexByKey.get('torso');
    const av = ti !== undefined ? w.body.bodies[ti]!.angvel() : { x: 0, y: 0, z: 0 };
    const pelvisOmega = Math.hypot(av.x, av.z);
    const budget = (globalThis as { __SQC_SUPPORT_BUDGET?: SupportBudget }).__SQC_SUPPORT_BUDGET ?? null;
    const pol = stage2Policy(st, budget, pelvisOmega, st.trunkPitch);
    const humanOn = num('SQC_STAGE2_HUMAN', 1) !== 0;
    if (humanOn) {
      const hp = stage2HumanPosture(st);
      const pc = stage2PostureControl(st);
      pol.l.hip2Bias = hp.l.hipBias; pol.l.knee2Bias = hp.l.kneeBias;
      pol.r.hip2Bias = hp.r.hipBias; pol.r.knee2Bias = hp.r.kneeBias;
      pol.l.hipKp *= pc.l.hipKpScale; pol.l.hipKd *= pc.l.hipKdScale;
      pol.l.kneeKp *= pc.l.kneeKpScale; pol.l.kneeKd *= pc.l.kneeKdScale;
      pol.r.hipKp *= pc.r.hipKpScale; pol.r.hipKd *= pc.r.hipKdScale;
      pol.r.kneeKp *= pc.r.kneeKpScale; pol.r.kneeKd *= pc.r.kneeKdScale;
      (globalThis as { __SQC_HUMAN_POSTURE?: unknown }).__SQC_HUMAN_POSTURE = { ...hp, control: pc };
    }
    (globalThis as { __SQC_HIP_POLICY?: unknown }).__SQC_HIP_POLICY = pol;
    for (const side of ['l', 'r'] as const) {
      const p = side === 'l' ? pol.l : pol.r;
      const pairs = [
        [`hip_${side}`, p.hipKp, p.hipKd],
        [`knee_${side}`, p.kneeKp, p.kneeKd],
      ] as const;
      for (const [name, tp, td] of pairs) {
        const prev = _state.get(name) ?? { kp: 1, kd: 1 };
        const kp = clamp(prev.kp + (tp - prev.kp) * a, Math.max(prev.kp - slewK * dt, 1), Math.min(prev.kp + slewK * dt, maxK));
        const kd = clamp(prev.kd + (td - prev.kd) * b, Math.max(prev.kd - slewD * dt, 1), Math.min(prev.kd + slewD * dt, maxK));
        const v = { kp, kd };
        _state.set(name, v);
        next.set(name, v);
      }
      const bias = _state.get(`hip_${side}.bias`) ?? { kp: 0, kd: 0 };
      bias.kp = p.hip2Bias;
      _state.set(`hip_${side}.bias`, bias);
    }
  }
  _gains.clear();
  for (const [k, v] of next) _gains.set(k, v);
  (globalThis as { __SQC_STAGE2_GAINS?: unknown }).__SQC_STAGE2_GAINS = Object.fromEntries(_gains);
}

export function stage2Gain(name: string, axis: number): Stage2Gain {
  if (name.startsWith('foot_')) return { kp: 1, kd: 1 };
  return _gains.get(name) ?? { kp: 1, kd: 1 };
}
