import type { World } from '../world';
import { PRI } from '../proposalBus';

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
  forcePd?: boolean,
) => void;

/** 命令层唯一 PD 输入。支撑前馈也在这里，不另开 torque/ext 写手。 */
export interface PDCommand {
  target: number;
  kp: number;
  kd: number;
  cap: number;
  ff?: number;
  src: string;
  pri?: number;
}

interface MuscleState {
  a: number;
  co: number;
}

const _state = new WeakMap<World, Map<string, MuscleState>>();
export function resetPdGroups(w: World): void { _state.delete(w); }
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function getState(w: World, key: string): MuscleState {
  let m = _state.get(w);
  if (!m) { m = new Map(); _state.set(w, m); }
  let s = m.get(key);
  if (!s) { s = { a: 1, co: 0 }; m.set(key, s); }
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
  return s.a * fL * fV * (1 + s.co);
}

export class HipTaskPD {
  constructor(private readonly w: World, private readonly write: PdWriter, private readonly layer = 'squat') {}

  hip0(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passiveScale = 1, forcePd = false): void {
    this.apply(side, 'hip', 0, target, kp, kd, cap, src, ff, pri, passiveScale, forcePd);
  }

  hip1(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passiveScale = 1, forcePd = false): void {
    this.apply(side, 'hip', 1, target, kp, kd, cap, src, ff, pri, passiveScale, forcePd);
  }

  hip2Command(side: 'l' | 'r', cmd: PDCommand, forcePd = false, passiveScale = 1): void {
    this.apply(side, 'hip', 2, cmd.target, cmd.kp, cmd.kd, cmd.cap, cmd.src, cmd.ff ?? 0, cmd.pri ?? PRI.reflex, passiveScale, forcePd);
  }

  private apply(side: 'l' | 'r', joint: 'hip' | 'knee', axis: number, target: number, kp: number, kd: number, cap: number, src: string, ff: number, pri: number, passiveScale = 1, forcePd = false): void {
    const s = getState(this.w, `${this.layer}:${side}:${joint}:${axis}`);
    const i = this.w.body.dofByName(`${joint}_${side}`, axis);
    const d = i >= 0 ? this.w.body.dofs[i] : undefined;
    const angle = d?.angle ?? 0;
    const vel = d?.vel ?? 0;
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const err = target - angle;
    const u = clamp(0.85 + 0.15 * (Math.abs(err) / 0.35 + Math.abs(ff) / Math.max(1, cap)), 0.85, 1.05);
    const toneCo = Math.max(0, Math.min(0.2, Number(env.SQC_TONE_CO_HIP ?? 0)));
    const gain = stepState(this.w, s, u, err, ff, cap, angle, vel, kp, kd, toneCo);
    const supportP2 = i >= 0 ? this.w.drive.supportTorque(i) * passiveScale : 0;
    const nf = (k: string, d: number): number => {
      const v = Number(env[k]);
      return Number.isFinite(v) ? v : d;
    };
    const bBase = nf('SQC_HIP_B_MUSCLE', 2);
    const bAct = nf('SQC_HIP_B_MUSCLE_ACT', 0);
    const bForce = nf('SQC_HIP_B_MUSCLE_FF', 0);
    const bMax = Math.abs(nf('SQC_HIP_B_MUSCLE_MAX', 30));
    const bMuscle = Math.max(-bMax, Math.min(bMax, bBase + bAct * Math.abs(s.a) + bForce * Math.min(1, Math.abs(ff) / Math.max(1, cap))));
    // 神经 ff 是下行驱动：进入肌肉后按收缩状态缩放（a·fL·fV·(1+co)），
    // 默认先关（SQC_MUSCLE_FF_SCALE=1 开），避免新环路和旧增益叠加后抖动。
    const ffScaleOn = String(env.SQC_MUSCLE_FF_SCALE ?? '0') !== '0';
    const driveFf = ff * (ffScaleOn ? gain : 1);
    // forcePd：rise 直控必须使用命令原始 kp/kd，不能再乘肌肉激活 gain / 叠肌肉阻尼。
    const kpOut = forcePd ? kp : kp * gain;
    const kdOut = forcePd ? kd : kd * gain + (joint === 'hip' ? bMuscle : 0);
    this.write(this.w, `${joint}_${side}`, axis, target, kpOut, kdOut, cap, src, driveFf, pri, supportP2, forcePd);
  }
}

export class ShankTaskPD {
  constructor(private readonly w: World, private readonly write: PdWriter, private readonly layer = 'squat') {}

  knee0(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passive = 0, forcePd = false): void {
    this.apply(side, 'knee', 0, target, kp, kd, cap, src, ff, pri, passive, forcePd);
  }

  knee1(side: 'l' | 'r', target: number, kp: number, kd: number, cap: number, src: string, ff = 0, pri: number = PRI.reflex, passive = 0, forcePd = false): void {
    this.apply(side, 'knee', 1, target, kp, kd, cap, src, ff, pri, passive, forcePd);
  }

  knee2Command(side: 'l' | 'r', cmd: PDCommand, forcePd = false): void {
    this.apply(side, 'knee', 2, cmd.target, cmd.kp, cmd.kd, cmd.cap, cmd.src, cmd.ff ?? 0, cmd.pri ?? PRI.reflex, 1, forcePd);
  }

  footCommand(side: 'l' | 'r', axis: 0 | 1 | 2, cmd: PDCommand, forcePd = false): void {
    this.apply(side, 'foot', axis, cmd.target, cmd.kp, cmd.kd, cmd.cap, cmd.src, cmd.ff ?? 0, cmd.pri ?? PRI.reflex, 0, forcePd);
  }

  private apply(side: 'l' | 'r', joint: 'knee' | 'foot', axis: number, target: number, kp: number, kd: number, cap: number, src: string, ff: number, pri: number, passive = 0, forcePd = false): void {
    const s = getState(this.w, `${this.layer}:${side}:${joint}:${axis}`);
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
    // forcePd：踝 PD 是 stage1 原公式的搬迁，必须用原始 kp/kd，不能再乘肌肉激活 gain。
    const kpOut = forcePd ? kp : kp * gain;
    const kdOut = forcePd ? kd : kd * gain;
    this.write(this.w, `${joint}_${side}`, axis, target, kpOut, kdOut, cap, src, driveFf, pri, supportP2 + passive, forcePd);
  }
}



