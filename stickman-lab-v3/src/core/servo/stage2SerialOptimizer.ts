import type { Stage2State } from './stage2Detect';
import type { Stage2PostureCmd } from './stage2Arbitration';
import type { SupportBudget } from './supportBudget';
import { evaluateSupportCandidate } from './stage1SupportFeasibility';
import type { World } from '../world';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const _last = new WeakMap<object, number>();

export interface SerialCandidate {
  hip: number;
  knee: number;
  cost: number;
  feasible: boolean;
}

export function optimizeStage2Serial(
  st: Stage2State,
  base: Stage2PostureCmd,
  budget: SupportBudget | null,
  world?: World,
): Stage2PostureCmd {
  if (num('SQC_STAGE2_SERIAL', 0) === 0) return base;
  const requireStage1 = num('SQC_STAGE2_SERIAL_REQUIRE_STAGE1', 1) !== 0;
  const cent = (globalThis as { __SQC_STAGE1_CENTROIDAL?: { applied?: number; sol?: { feasible?: boolean } } }).__SQC_STAGE1_CENTROIDAL;
  if (requireStage1 && (!cent || cent.applied !== 1 || cent.sol?.feasible === false)) return base;
  if (world) {
    const interval = Math.max(0.01, Math.abs(num('SQC_STAGE2_SERIAL_INTERVAL', 0.08)));
    const last = _last.get(world) ?? -1e9;
    if (world.clock - last < interval) return base;
    _last.set(world, world.clock);
  }
  const supportScale = budget ? Math.min(budget.supportScale, budget.preLossScaleL, budget.preLossScaleR) : 1;
  const minScale = Math.abs(num('SQC_STAGE2_SERIAL_MIN_SCALE', 0.35));
  const copMin = Math.abs(num('SQC_STAGE2_SERIAL_COP_MIN', 0.005));
  const ankleMax = Math.abs(num('SQC_STAGE2_SERIAL_ANKLE_MAX', 0.85));
  const step = Math.abs(num('SQC_STAGE2_SERIAL_STEP', 0.04));
  const range = Math.abs(num('SQC_STAGE2_SERIAL_RANGE', 0.08));
  const baseHip = 0.5 * (base.l.hipBias + base.r.hipBias);
  const baseKnee = 0.5 * (base.l.kneeBias + base.r.kneeBias);
  const hipErr = Math.max(Math.abs(st.l.hip.err), Math.abs(st.r.hip.err));
  const kneeErr = Math.max(Math.abs(st.l.knee.err), Math.abs(st.r.knee.err));
  const copErr = Math.abs(st.xcomX - st.copX);
  const backward = Math.max(0, -st.comVX);
  const trunk = Math.abs(st.trunkPitch);
  const hardOk = supportScale >= minScale && st.copMargin >= copMin && st.ankleSat <= ankleMax;
  const candidates: SerialCandidate[] = [];
  let best = { hip: baseHip, knee: baseKnee, cost: Infinity, feasible: hardOk };
  for (let ih = -2; ih <= 2; ih++) {
    const hip = clamp(baseHip + ih * step, baseHip - range, baseHip + range);
    for (let ik = -2; ik <= 2; ik++) {
      const knee = clamp(baseKnee + ik * step, baseKnee - range, baseKnee + range);
      const predHipErr = Math.abs(hip - st.l.hip.qRef) + Math.abs(hip - st.r.hip.qRef);
      const predKneeErr = Math.abs(knee - st.l.knee.qRef) + Math.abs(knee - st.r.knee.qRef);
      let supportOk = true;
      let supportCop = st.copX;
      let supportScale = 1;
      if (world && hardOk) {
        const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ footX: number; footY: number; footZ: number; supportMinX: number; supportMaxX: number; sensor?: { fz?: number } }> } }).__SQC_STAGE0;
        const evalSide = (side: 'l' | 'r', k: 0 | 1, bias: number): boolean => {
          const f = st0?.feet?.[side === 'l' ? 0 : 1];
          if (!f) return true;
          const r = evaluateSupportCandidate({
            w: world, side, foot: { x: f.footX, y: f.footY, z: f.footZ },
            qBias: [bias, k === 1 ? knee - baseKnee : 0],
            kp: [Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE2_SERIAL_KP_HIP ?? 30)), Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE2_SERIAL_KP_KNEE ?? 40))],
            fz: Math.max(1, f.sensor?.fz ?? 1), copX: st.copX, copMin: f.supportMinX, copMax: f.supportMaxX,
          });
          if (!r.feasible) supportOk = false;
          supportCop = r.copX;
          supportScale = Math.min(supportScale, r.supportScale);
          return r.feasible;
        };
        evalSide('l', 0, hip - baseHip);
        evalSide('r', 0, hip - baseHip);
        evalSide('l', 1, knee - baseKnee);
      }
      const cost = 1.0 * copErr + 1.5 * backward + 0.4 * trunk
        + 0.3 * (predHipErr + predKneeErr) + 0.05 * (hip * hip + knee * knee)
        + 2.0 * Math.abs(supportCop - st.copX)
        + 1.0 * (1 - supportScale);
      const feasible = hardOk && supportOk && cost < Infinity;
      candidates.push({ hip, knee, cost, feasible });
      if (feasible && cost < best.cost) best = { hip, knee, cost, feasible };
    }
  }
  if (!Number.isFinite(best.cost)) return base;
  const dh = best.hip - baseHip;
  const dk = best.knee - baseKnee;
  if (Math.abs(dh) < 1e-9 && Math.abs(dk) < 1e-9) return base;
  const apply = (leg: 'l' | 'r') => {
    const src = leg === 'l' ? base.l : base.r;
    return { ...src, hipBias: src.hipBias + dh, kneeBias: src.kneeBias + dk };
  };
  const out: Stage2PostureCmd = { ...base, l: apply('l'), r: apply('r') };
  (globalThis as { __SQC_STAGE2_SERIAL?: unknown }).__SQC_STAGE2_SERIAL = {
    on: 1, supportScale, copErr, backward, trunk, hardOk,
    base: { hip: baseHip, knee: baseKnee }, best: { hip: best.hip, knee: best.knee, cost: best.cost },
    delta: { hip: dh, knee: dk }, candidates: candidates.length,
  };
  return out;
}
