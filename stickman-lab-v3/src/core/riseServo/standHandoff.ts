/**
 * Dedicated rise -> stand servo handoff layer.
 *
 * Captures the handoff posture and last applied torque, then blends the posture
 * reference from the captured (possibly "zombie") pose to the standard stand
 * pose while fading the rise torque feedforward. StandCommand owns execution.
 */
import type { World } from '../world';
import { baseAng } from '../servo/baseTable';
import type { RiseSession } from './riseSession';

export interface StandHandoffState {
  active: boolean;
  phase: 'blend' | 'settled';
  sessionId: number;
  t: number;
  duration: number;
  blend: number;
  q0: Float64Array;
  std: Float64Array;
  qRef: Float64Array;
  ff: Float64Array;
}

const _state = new WeakMap<World, StandHandoffState>();
const _stdPose = new WeakMap<World, Float64Array>();
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (u: number): number => u * u * (3 - 2 * u);

const isSpineNeck = (name: string): boolean => /^(spine\d*|neck)$/.test(name);
const isPostureDof = (name: string): boolean =>
  isSpineNeck(name) || /^(hip|knee|ankle|foot|shoulder|elbow)_/.test(name);

export function captureStandPose(w: World): void {
  if (_stdPose.has(w)) return;
  const pose = new Float64Array(w.body.dofs.length);
  for (let i = 0; i < w.body.dofs.length; i++) pose[i] = w.body.dofs[i]!.angle;
  _stdPose.set(w, pose);
}

function standardTarget(w: World, i: number, stdPose: Float64Array | null): number {
  const d = w.body.dofs[i]!;
  if (stdPose && isPostureDof(d.name) && Number.isFinite(stdPose[i])) return stdPose[i]!;
  if (isSpineNeck(d.name)) return baseAng(d.name, d.axis) ?? 0;
  if (/^(hip|knee|ankle|foot|shoulder|elbow)_/.test(d.name)) return 0;
  return d.angle;
}

function publish(w: World, s: StandHandoffState): void {
  (globalThis as { __SQC_STAND_HANDOFF?: unknown }).__SQC_STAND_HANDOFF = {
    t: +w.clock.toFixed(3), phase: s.phase, sessionId: s.sessionId,
    blend: +s.blend.toFixed(3), duration: +s.duration.toFixed(3),
    hipL: +(s.qRef[w.body.dofByName('hip_l', 2)] ?? 0).toFixed(3),
    kneeL: +(s.qRef[w.body.dofByName('knee_l', 2)] ?? 0).toFixed(3),
    armL: +(s.qRef[w.body.dofByName('elbow_l', 2)] ?? 0).toFixed(3),
    stdArmL: +(s.std[w.body.dofByName('elbow_l', 2)] ?? 0).toFixed(3),
    q0ArmL: +(s.q0[w.body.dofByName('elbow_l', 2)] ?? 0).toFixed(3),
    ffArmL: +(s.ff[w.body.dofByName('elbow_l', 2)] ?? 0).toFixed(1),
    shoulderL: +(s.qRef[w.body.dofByName('shoulder_l', 2)] ?? 0).toFixed(3),
    stdShoulderL: +(s.std[w.body.dofByName('shoulder_l', 2)] ?? 0).toFixed(3),
    sp1: +(s.qRef[w.body.dofByName('spine1', 2)] ?? 0).toFixed(3),
    stdSp1: +(s.std[w.body.dofByName('spine1', 2)] ?? 0).toFixed(3),
    sp2: +(s.qRef[w.body.dofByName('spine2', 2)] ?? 0).toFixed(3),
    stdSp2: +(s.std[w.body.dofByName('spine2', 2)] ?? 0).toFixed(3),
    sp3: +(s.qRef[w.body.dofByName('spine3', 2)] ?? 0).toFixed(3),
    stdSp3: +(s.std[w.body.dofByName('spine3', 2)] ?? 0).toFixed(3),
    neck: +(s.qRef[w.body.dofByName('neck', 2)] ?? 0).toFixed(3),
    stdNeck: +(s.std[w.body.dofByName('neck', 2)] ?? 0).toFixed(3),
  };
}

export function beginStandHandoff(w: World, sess: RiseSession): StandHandoffState {
  const n = w.body.dofs.length;
  const q0 = new Float64Array(n);
  const std = new Float64Array(n);
  const applied = new Float64Array(n);
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const d = w.body.dofs[i]!;
    q0[i] = d.angle;
    std[i] = standardTarget(w, i, _stdPose.get(w) ?? null);
    applied[i] = Number.isFinite(sess.lastApplied[i]) ? sess.lastApplied[i]! : 0;
    if (/^(hip|knee|shoulder|elbow)_/.test(d.name) || isSpineNeck(d.name)) {
      maxErr = Math.max(maxErr, Math.abs(std[i]! - q0[i]!));
    }
  }
  // Larger residual posture -> longer, gentler normalization (adaptive).
  const duration = clamp(0.35 + 0.55 * maxErr, 0.35, 1.2);
  const s: StandHandoffState = {
    active: true, phase: 'blend', sessionId: sess.id, t: 0, duration, blend: 0,
    q0, std, qRef: Float64Array.from(q0), ff: new Float64Array(n),
  };
  for (let i = 0; i < n; i++) {
    const tauMax = Math.max(1, w.body.dofs[i]!.tauMax);
    s.ff[i] = clamp(applied[i]!, -tauMax, tauMax);
  }
  _state.set(w, s);
  publish(w, s);
  return s;
}

export function stepStandHandoff(w: World, dt: number): StandHandoffState | null {
  const s = _state.get(w);
  if (!s) return null;
  s.t += Math.max(0, dt);
  const u = clamp(s.t / Math.max(1e-6, s.duration), 0, 1);
  const blend = smooth(u);
  const fade = (1 - blend) * (1 - blend);
  for (let i = 0; i < s.qRef.length; i++) {
    const d = w.body.dofs[i];
    if (!d) continue;
    s.qRef[i] = s.q0[i]! + (s.std[i]! - s.q0[i]!) * blend;
    const tauMax = Math.max(1, d.tauMax);
    // The residual ff uses the captured last-applied rise torque, faded out as
    // the stand PD takes over. No new force is invented here.
    const declared = (s.ff[i] ?? 0) * fade;
    s.ff[i] = clamp(declared, -tauMax, tauMax);
  }
  s.blend = blend;
  s.phase = u >= 1 ? 'settled' : 'blend';
  publish(w, s);
  return s;
}

export function getStandHandoff(w: World): StandHandoffState | null {
  return _state.get(w) ?? null;
}

export function isStandHandoffEngaged(w: World): boolean {
  return _state.get(w)?.active === true;
}

export function resetStandHandoff(w: World): void {
  _state.delete(w);
  (globalThis as { __SQC_STAND_HANDOFF?: unknown }).__SQC_STAND_HANDOFF = undefined;
}
