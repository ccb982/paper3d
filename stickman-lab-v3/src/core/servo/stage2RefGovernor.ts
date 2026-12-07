import type { World } from '../world';

export interface Stage2RefCmd {
  hip: number;
  knee: number;
}

interface State {
  hip: number;
  knee: number;
  t: number;
}

const _state = new WeakMap<World, Map<'l' | 'r', State>>();

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function resetStage2RefGovernor(w: World): void {
  _state.delete(w);
}

/**
 * Stage2 reference governor:
 *   qRef_IK -> slow qRef_cmd -> PD target
 * 只过滤 hip/knee，不碰 ankle/foot，也不碰 Stage1 support FF。
 */
export function governStage2Ref(
  w: World, side: 'l' | 'r', ikHip: number, ikKnee: number, hipBudget = 1, kneeBudget = 1,
): Stage2RefCmd {
  let m = _state.get(w);
  if (!m) { m = new Map(); _state.set(w, m); }
  let s = m.get(side);
  const hipDof = w.body.dofByName(`hip_${side}`, 2);
  const kneeDof = w.body.dofByName(`knee_${side}`, 2);
  const qHip = hipDof >= 0 ? w.body.dofs[hipDof]!.angle : 0;
  const qKnee = kneeDof >= 0 ? w.body.dofs[kneeDof]!.angle : 0;
  if (!s) {
    s = { hip: qHip, knee: qKnee, t: w.clock };
    m.set(side, s);
  }
  const dt = Math.max(1e-5, Math.min(0.05, w.clock - s.t));
  s.t = w.clock;
  const tau = Math.max(0.05, Math.abs(num('SQC_STAGE2_IK_TAU', 0.4)));
  const maxRate = Math.max(0.05, Math.abs(num('SQC_STAGE2_IK_RATE', 0.8)));
  const alpha = 1 - Math.exp(-dt / tau);
  const hb = clamp(hipBudget, 0, 1);
  const kb = clamp(kneeBudget, 0, 1);
  const hStep = clamp(alpha * (ikHip - s.hip), -maxRate * dt * hb, maxRate * dt * hb);
  const kStep = clamp(alpha * (ikKnee - s.knee), -maxRate * dt * kb, maxRate * dt * kb);
  s.hip += hStep;
  s.knee += kStep;
  if (hipDof >= 0) s.hip = clamp(s.hip, w.body.dofs[hipDof]!.min, w.body.dofs[hipDof]!.max);
  if (kneeDof >= 0) s.knee = clamp(s.knee, w.body.dofs[kneeDof]!.min, w.body.dofs[kneeDof]!.max);
  (globalThis as { __SQC_STAGE2_REF?: unknown }).__SQC_STAGE2_REF = {
    ...((globalThis as { __SQC_STAGE2_REF?: Record<string, unknown> }).__SQC_STAGE2_REF ?? {}),
    [side]: {
      ikHip: +ikHip.toFixed(4), ikKnee: +ikKnee.toFixed(4),
      cmdHip: +s.hip.toFixed(4), cmdKnee: +s.knee.toFixed(4),
      qHip: +qHip.toFixed(4), qKnee: +qKnee.toFixed(4),
      hb: +hb.toFixed(3), kb: +kb.toFixed(3), tau, rate: maxRate, t: w.clock,
    },
  };
  return { hip: s.hip, knee: s.knee };
}
