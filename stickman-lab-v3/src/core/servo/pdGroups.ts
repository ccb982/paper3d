import type { World } from '../world';
import { PRI, propose } from '../proposalBus';

export type PdWriter = (
  w: World,
  name: string,
  axis: number,
  target: number,
  kp: number,
  kd: number,
  cap: number,
  src: string,
  ff?: number,
  pri?: number,
  passive?: number,
) => void;

interface MuscleState {
  a: number;
  co: number;
  tension: number;
}

const _state = new WeakMap<World, Map<string, MuscleState>>();
export function resetPdGroups(w: World): void { _state.delete(w); }
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function getState(w: World, key: string): MuscleState {
  let m = _state.get(w);
  if (!m) { m = new Map(); _state.set(w, m); }
  let s = m.get(key);
  if (!s) { s = { a: 1, co: 0, tension: 0 }; m.set(key, s); }
  return s;
}

function stepState(
  w: World, s: MuscleState, u: number, err: number, ff: number,
  cap: number, angle: number, vel: number, kp: number, kd: number, toneCo = 0,
): number {
  const dt = Math.max(0, Math.min(0.05, w.dt));
  s.a += (u - s.a) * Math.min(1, dt / 0.08);
  const coTarget = clamp(Math.max(0, Math.min(0.2, toneCo)) + 0.15 * Math.abs(ff) / Math.max(1, cap) + 0.1 * Math.abs(err) / 0.35, 0, 0.2);
  s.co += (coTarget - s.co) * Math.min(1, dt / 0.12);
  const fL = clamp(1 - 0.1 * Math.pow(Math.abs(angle) / 1.2, 2), 0.9, 1.05);
  const fV = clamp(1 - 0.1 * Math.abs(vel), 0.9, 1.05);
  s.tension = Math.abs(ff) + Math.abs(kp * err) + Math.abs(kd * vel);
  return s.a * fL * fV * (1 + s.co);
}

export class HipTaskPD {
  constructor(private readonly w: World, private readonly write: PdWriter) {}

  hip0(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passiveScale = 1): void {
    this.apply(side, 'hip', 0, target, kp, kd, cap, src, ff, pri, passiveScale);
  }

  hip1(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex): void {
    this.apply(side, 'hip', 1, target, kp, kd, cap, src, ff, pri);
  }

  hip2(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex): void {
    this.apply(side, 'hip', 2, target, kp, kd, cap, src, ff, pri);
  }

  tension(side: 'l' | 'r', joint: 'hip' | 'knee'): number {
    return getState(this.w, `${side}:${joint}:2`).tension;
  }

  private apply(side: 'l' | 'r', joint: 'hip' | 'knee', axis: number, target: number, kp: number, kd: number, cap: number, src: string, ff: number, pri: number, passiveScale = 1): void {
    const s = getState(this.w, `${side}:${joint}:${axis}`);
    const i = this.w.body.dofByName(`${joint}_${side}`, axis);
    const d = i >= 0 ? this.w.body.dofs[i] : undefined;
    const angle = d?.angle ?? 0;
    const vel = d?.vel ?? 0;
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const dt = Math.max(0, Math.min(0.05, this.w.dt));
    const err = target - angle;
    const u = clamp(0.85 + 0.15 * (Math.abs(err) / 0.35 + Math.abs(ff) / Math.max(1, cap)), 0.85, 1.05);
    const toneCo = Math.max(0, Math.min(0.2, Number(env.SQC_TONE_CO_HIP ?? 0)));
    const gain = stepState(this.w, s, u, err, ff, cap, angle, vel, kp, kd, toneCo);
    const supportP2 = i >= 0 ? this.w.drive.supportTorque(i) * passiveScale : 0;
    const bNum = (k: string, d: number): number => {
      const v = Number(env[k]);
      return Number.isFinite(v) ? v : d;
    };
    const bBase = bNum('SQC_HIP_B_MUSCLE', 2);
    const bAct = bNum('SQC_HIP_B_MUSCLE_ACT', 0);
    const bForce = bNum('SQC_HIP_B_MUSCLE_FF', 0);
    const bMax = Math.abs(bNum('SQC_HIP_B_MUSCLE_MAX', 30));
    const bMuscle = Math.max(-bMax, Math.min(bMax, bBase + bAct * Math.abs(s.a) + bForce * Math.min(1, Math.abs(ff) / Math.max(1, cap))));
    // 神经 ff 是下行驱动：进入肌肉后按收缩状态缩放（a·fL·fV·(1+co)），
    // 默认先关（SQC_MUSCLE_FF_SCALE=1 开），避免新环路和旧增益叠加后抖动。
    const ffScaleOn = String(env.SQC_MUSCLE_FF_SCALE ?? '0') !== '0';
    const driveFf = ff * (ffScaleOn ? gain : 1);
    this.write(this.w, `${joint}_${side}`, axis, target, kp * gain, kd * gain + (joint === 'hip' ? bMuscle : 0), cap, src, driveFf, pri, supportP2);
  }
}

export class ShankTaskPD {
  constructor(private readonly w: World, private readonly write: PdWriter) {}

  knee0(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passive = 0): void {
    this.apply(side, 'knee', 0, target, kp, kd, cap, src, ff, pri, passive);
  }

  knee1(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex): void {
    this.apply(side, 'knee', 1, target, kp, kd, cap, src, ff, pri);
  }

  knee2(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex): void {
    this.apply(side, 'knee', 2, target, kp, kd, cap, src, ff, pri);
  }

  tension(side: 'l' | 'r', joint: 'knee' | 'foot'): number {
    return getState(this.w, `${side}:${joint}:0`).tension;
  }

  private apply(side: 'l' | 'r', joint: 'knee' | 'foot', axis: number, target: number, kp: number, kd: number, cap: number, src: string, ff: number, pri: number, passive = 0): void {
    const s = getState(this.w, `${side}:${joint}:${axis}`);
    const i = this.w.body.dofByName(`${joint}_${side}`, axis);
    const d = i >= 0 ? this.w.body.dofs[i] : undefined;
    const angle = d?.angle ?? 0;
    const vel = d?.vel ?? 0;
    const err = target - angle;
    const u = clamp(0.85 + 0.15 * (Math.abs(err) / 0.35 + Math.abs(ff) / Math.max(1, cap)), 0.85, 1.05);
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const toneCo = joint === 'knee' ? Math.max(0, Math.min(0.2, Number(env.SQC_TONE_CO_KNEE ?? 0))) : 0;
    const gain = stepState(this.w, s, u, err, ff, cap, angle, vel, kp, kd, toneCo);
    const supportP2 = i >= 0 && String(env.SQC_SHANK_P2 ?? '0') === '1' ? this.w.drive.supportTorque(i) : 0;
    // 神经 ff 进肌肉后按收缩状态缩放（架构 §11.4）；默认关，A/B 用 SQC_MUSCLE_FF_SCALE=1。
    const ffScaleOn = String(env.SQC_MUSCLE_FF_SCALE ?? '0') !== '0';
    const driveFf = ff * (ffScaleOn ? gain : 1);
    this.write(this.w, `${joint}_${side}`, axis, target, kp * gain, kd * gain, cap, src, driveFf, pri, supportP2 + passive);
  }
}

const _ffLp = new WeakMap<World, Map<number, number>>();
export function muscleFootFf(
  w: World, side: 'l' | 'r', axis: 0 | 1 | 2, ff: number, cap: number, src: string, pri: number = PRI.direct,
): void {
  const i = w.body.dofByName(`foot_${side}`, axis);
  if (i < 0) return;
  let tau = Math.max(-Math.abs(cap), Math.min(Math.abs(cap), ff));
  const lp = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_MUSCLE_FOOT_LP ?? 0));
  if (lp > 1e-6) {
    let m = _ffLp.get(w);
    if (!m) { m = new Map(); _ffLp.set(w, m); }
    const prev = m.get(i);
    if (prev === undefined) m.set(i, tau);
    else {
      const a = 1 - Math.exp(-w.dt / lp);
      tau = prev + (tau - prev) * a;
      m.set(i, tau);
    }
  }
  if (Math.abs(tau) <= 1e-9) return;
  propose({ dof: i, kind: 'ext', pri, channel: 'support', tau, src });
}

export function muscleJointFf(
  w: World, name: string, axis: number, ff: number, cap: number, src: string, pri: number = PRI.direct,
): void {
  const i = w.body.dofByName(name, axis);
  if (i < 0) return;
  const tau = Math.max(-Math.abs(cap), Math.min(Math.abs(cap), ff));
  if (Math.abs(tau) <= 1e-9) return;
  propose({ dof: i, kind: 'ext', pri, channel: 'support', tau, src });
}
