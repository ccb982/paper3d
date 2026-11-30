import type { World } from '../world';
import type { Stage0State, Stage0FootState, SupportTarget } from './pipelineTypes';
import { buildSupportTarget } from './stage1';

interface PressureState {
  init: boolean;
  fzL: number; fzR: number;
  copL: number; copR: number; copZL: number; copZR: number;
  tgtFzL: number; tgtFzR: number;
  tgtCopL: number; tgtCopR: number; tgtCopZL: number; tgtCopZR: number;
  lastSolve: number;
  lastT: number;
}

const _state = new WeakMap<World, PressureState>();
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

function safeBox(f: Stage0FootState, axis: 'x' | 'z'): { min: number; max: number } {
  const half = axis === 'x' ? f.halfX : f.halfZ;
  const frac = clamp(Math.abs(num('SQC_STAGE1_PRESSURE_SAFE_FRAC', 0.65)), 0.2, 0.9);
  const c = axis === 'x' ? f.footX : f.footZ;
  return { min: c - Math.abs(half) * frac, max: c + Math.abs(half) * frac };
}

function active(f: Stage0FootState): boolean {
  if (f.contact || f.anchorActive) return true;
  return f.footY < Math.abs(num('SQC_SUPPORT_GROUND_Y', 0.09));
}

function humanTarget(st: Stage0State, mass: number): Pick<PressureState, 'tgtFzL' | 'tgtFzR' | 'tgtCopL' | 'tgtCopR' | 'tgtCopZL' | 'tgtCopZR'> {
  const b = buildSupportTarget(st, mass);
  return {
    tgtFzL: b.fzL, tgtFzR: b.fzR,
    tgtCopL: b.copL, tgtCopR: b.copR,
    tgtCopZL: b.copZL, tgtCopZR: b.copZR,
  };

}

export function allocateStage1Pressure(w: World, st: Stage0State, mass: number): SupportTarget {
  const [l, r] = st.feet;
  const al = active(l); const ar = active(r);
  let s = _state.get(w);
  const now = w.clock;
  const target = humanTarget(st, mass);
  if (!s) {
    s = {
      init: true,
      fzL: al ? (ar ? target.tgtFzL : Math.max(1, mass * 9.81)) : 0,
      fzR: ar ? (al ? target.tgtFzR : Math.max(1, mass * 9.81)) : 0,
      copL: target.tgtCopL, copR: target.tgtCopR, copZL: target.tgtCopZL, copZR: target.tgtCopZR,
      tgtFzL: target.tgtFzL, tgtFzR: target.tgtFzR,
      tgtCopL: target.tgtCopL, tgtCopR: target.tgtCopR, tgtCopZL: target.tgtCopZL, tgtCopZR: target.tgtCopZR,
      lastSolve: now, lastT: now,
    };
    _state.set(w, s);
  }
  const dt = Math.max(1e-4, now - s.lastT);
  s.lastT = now;
  s.tgtFzL = target.tgtFzL; s.tgtFzR = target.tgtFzR;
  s.tgtCopL = target.tgtCopL; s.tgtCopR = target.tgtCopR;
  s.tgtCopZL = target.tgtCopZL; s.tgtCopZR = target.tgtCopZR;
  s.lastSolve = now;
  const total = Math.max(1, mass * 9.81);
  const maxDfz = Math.abs(num('SQC_STAGE1_PRESSURE_DFZ', 10)) * Math.max(0.5, dt / (1 / 200));
  const maxDcop = Math.abs(num('SQC_STAGE1_PRESSURE_DCOP', 0.0015)) * Math.max(0.5, dt / (1 / 200));
  const deadFz = Math.abs(num('SQC_STAGE1_PRESSURE_DEAD_FZ', 3));
  const deadCop = Math.abs(num('SQC_STAGE1_PRESSURE_DEAD_COP', 0.0005));
  const step = (cur: number, tgt: number, maxD: number, dead: number): number => {
    const e = tgt - cur;
    if (Math.abs(e) <= dead) return cur;
    return cur + clamp(e, -maxD, maxD);
  };
  const snapFz = Math.abs(num('SQC_STAGE1_PRESSURE_SNAP_FZ', 30));
  const snapCop = Math.abs(num('SQC_STAGE1_PRESSURE_SNAP_COP', 0.01));
  s.fzL = clamp(Math.abs(s.fzL - s.tgtFzL) > snapFz ? s.tgtFzL : step(s.fzL, s.tgtFzL, maxDfz, deadFz), 0, total);
  s.fzR = clamp(Math.abs(s.fzR - s.tgtFzR) > snapFz ? s.tgtFzR : step(s.fzR, s.tgtFzR, maxDfz, deadFz), 0, total);
  if (al && ar) {
    const sum = s.fzL + s.fzR;
    if (sum > 1e-6) { s.fzL = s.fzL / sum * total; s.fzR = s.fzR / sum * total; }
  }
  s.copL = Math.abs(s.copL - s.tgtCopL) > snapCop ? s.tgtCopL : step(s.copL, s.tgtCopL, maxDcop, deadCop);
  s.copR = Math.abs(s.copR - s.tgtCopR) > snapCop ? s.tgtCopR : step(s.copR, s.tgtCopR, maxDcop, deadCop);
  s.copZL = Math.abs(s.copZL - s.tgtCopZL) > snapCop ? s.tgtCopZL : step(s.copZL, s.tgtCopZL, maxDcop, deadCop);
  s.copZR = Math.abs(s.copZR - s.tgtCopZR) > snapCop ? s.tgtCopZR : step(s.copZR, s.tgtCopZR, maxDcop, deadCop);
  const bl = safeBox(l, 'x'); const br = safeBox(r, 'x');
  const bzl = safeBox(l, 'z'); const bzr = safeBox(r, 'z');
  s.copL = clamp(s.copL, bl.min, bl.max); s.copR = clamp(s.copR, br.min, br.max);
  s.copZL = clamp(s.copZL, bzl.min, bzl.max); s.copZR = clamp(s.copZR, bzr.min, bzr.max);
  const result: SupportTarget = {
    fzL: al ? s.fzL : 0,
    fzR: ar ? s.fzR : 0,
    copL: s.copL, copR: s.copR, copZL: s.copZL, copZR: s.copZR,
    wrenches: [[0, al ? s.fzL : 0, 0, 0, 0, 0], [0, ar ? s.fzR : 0, 0, 0, 0, 0]],
    feasible: al || ar,
  };
  (globalThis as { __SQC_STAGE1_PRESSURE?: unknown }).__SQC_STAGE1_PRESSURE = {
    fzL: +result.fzL.toFixed(2), fzR: +result.fzR.toFixed(2),
    tgtFzL: +s.tgtFzL.toFixed(2), tgtFzR: +s.tgtFzR.toFixed(2),
    copL: +s.copL.toFixed(4), copR: +s.copR.toFixed(4),
    copZL: +s.copZL.toFixed(4), copZR: +s.copZR.toFixed(4),
    tgtCopL: +s.tgtCopL.toFixed(4), tgtCopR: +s.tgtCopR.toFixed(4),
    tgtCopZL: +s.tgtCopZL.toFixed(4), tgtCopZR: +s.tgtCopZR.toFixed(4),
    lastSolve: +s.lastSolve.toFixed(3),
  };
  return result;
}
