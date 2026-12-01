import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';

interface S { targetY: number; lastY: number; t: number; fz: number; copX: number; copZ: number; }
const _state = new WeakMap<World, S>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildStage1Demand(w: World, st: Stage0State, mass: number): SupportTarget {
  const hi = w.body.dofByName('hip_l', 2);
  const hipY = hi >= 0 ? w.body.dofs[hi]!.anchorWorld[1]! : st.comY;
  const now = w.clock;
  const mg = Math.max(1, mass * 9.81);
  let s = _state.get(w);
  if (!s) { s = { targetY: hipY, lastY: hipY, t: now, fz: mg, copX: st.comX, copZ: st.comZ }; _state.set(w, s); }
  const dt = Math.max(1e-4, now - s.t); s.t = now;
  const vy = (hipY - s.lastY) / dt; s.lastY = hipY;
  const kp = Math.abs(num('SQC_STAGE1_HIP_KP', 120));
  const kd = Math.abs(num('SQC_STAGE1_HIP_KD', 20));
  const a = clamp(kp * (s.targetY - hipY) - kd * vy, -3, 3);
  const fzDes = clamp(mg * (1 + a / 9.81), mg * 0.8, mg * 1.08);
  const rate = Math.abs(num('SQC_STAGE1_DEMAND_FZ_RATE', 200));
  s.fz += clamp(fzDes - s.fz, -rate * dt, rate * dt);
  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const copRate = Math.abs(num('SQC_STAGE1_DEMAND_COP_RATE', 0.01));
  s.copX += clamp(st.comX + st.comVX / omega - s.copX, -copRate * dt, copRate * dt);
  s.copZ += clamp(st.comZ + st.comVZ / omega - s.copZ, -copRate * dt, copRate * dt);
  const l = st.feet[0], r = st.feet[1];
  const al = l.contact || l.anchorActive || l.footY < 0.15;
  const ar = r.contact || r.anchorActive || r.footY < 0.15;
  let fzL = 0, fzR = 0;
  if (al && ar) {
    const dz = r.footZ - l.footZ;
    const share = Math.abs(dz) > 1e-6 ? (r.footZ - s.copZ) / dz : 0.5;
    fzL = s.fz * clamp(share, 0, 1); fzR = s.fz - fzL;
  } else if (al) fzL = s.fz; else if (ar) fzR = s.fz;
  const cop = (f: typeof l, want: number, axis: 'x' | 'z'): number => {
    const half = axis === 'x' ? f.halfX : f.halfZ;
    const c = axis === 'x' ? f.footX : f.footZ;
    return clamp(want, c - Math.abs(half), c + Math.abs(half));
  };
  const target: SupportTarget = {
    fzL, fzR,
    copL: cop(l, s.copX, 'x'), copR: cop(r, s.copX, 'x'),
    copZL: cop(l, s.copZ, 'z'), copZR: cop(r, s.copZ, 'z'),
    wrenches: [[0, fzL, 0, 0, 0, 0], [0, fzR, 0, 0, 0, 0]],
    feasible: al || ar,
  };
  (globalThis as { __SQC_STAGE1_DEMAND?: unknown }).__SQC_STAGE1_DEMAND = { hipY: +hipY.toFixed(4), targetY: +s.targetY.toFixed(4), vy: +vy.toFixed(3), fz: +s.fz.toFixed(1), fzDes: +fzDes.toFixed(1) };
  return target;
}
