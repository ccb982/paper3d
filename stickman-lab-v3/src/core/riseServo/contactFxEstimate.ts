import type { World } from '../world';
import { sampleMotionAcceleration } from './motionAcceleration';

interface State { t: number; fx: number; }
const _state = new WeakMap<World, State>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/**
 * 水平接触力估计：
 *   F_contact,x = m * a_com,x - F_external,x
 * 摩擦真实存在，但 Rapier 的 contactTangentImpulse 在本版本里读回 0；
 * 这里用质心加速度做总水平 GRF 估计。
 */
export function estimateContactFx(w: World, mass: number): number {
  const ma = sampleMotionAcceleration(w);
  const ext = Number((globalThis as { __SQC_EXTERNAL_FX?: number }).__SQC_EXTERNAL_FX ?? 0);
  const raw = mass * (ma.valid ? ma.comAcc[0]! : 0) - ext;
  const cap = Math.abs(num('SQC_CONTACT_FX_CAP', mass * 9.81 * 0.8));
  const target = Math.max(-cap, Math.min(cap, raw));
  let s = _state.get(w);
  if (!s) { s = { t: w.clock, fx: target }; _state.set(w, s); }
  const dt = Math.max(1e-4, Math.min(0.05, w.clock - s.t));
  s.t = w.clock;
  const tau = Math.abs(num('SQC_CONTACT_FX_LP', 0.03));
  const a = tau <= 1e-6 ? 1 : 1 - Math.exp(-dt / tau);
  s.fx += (target - s.fx) * a;
  (globalThis as { __SQC_CONTACT_FX_EST?: unknown }).__SQC_CONTACT_FX_EST = {
    t: w.clock, fx: s.fx, raw, ext, comAccX: ma.comAcc[0] ?? 0,
  };
  return s.fx;
}
