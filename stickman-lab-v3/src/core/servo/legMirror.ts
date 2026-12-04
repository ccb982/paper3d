import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';
import { handoffState } from '../squatHandoffContext';

const PAIRS: Array<[string, string]> = [
  ['hip_l', 'hip_r'],
  ['knee_l', 'knee_r'],
  ['foot_l', 'foot_r'],
];

export function applyLegMirror(w: World, frame: FrameCommand): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  if (String(env.SQC_LEG_MIRROR ?? '0') !== '1') return false;
  if (!handoffState(w).handoff) return false;
  for (const [lName, rName] of PAIRS) {
    for (const ax of [0, 1, 2] as const) {
      const li = w.body.dofByName(lName, ax);
      const ri = w.body.dofByName(rName, ax);
      if (li < 0 || ri < 0) continue;
      const l = frame.joints[li]!;
      const r = frame.joints[ri]!;
      const sgn = ax === 2 ? 1 : -1;
      l.qRef = sgn * r.qRef;
      l.kp = r.kp;
      l.kd = r.kd;
      l.hasAngle = r.hasAngle;
      l.tau = sgn * r.tau;
      l.muscleTau = sgn * r.muscleTau;
      l.passive = sgn * r.passive;
      l.external = sgn * r.external;
      l.externalCap = r.externalCap;
      l.driveTau = sgn * r.driveTau;
      l.gravityTau = sgn * r.gravityTau;
      l.passiveK = r.passiveK;
      l.passiveD = r.passiveD;
      l.contact = r.contact;
      l.locked = r.locked;
    }
  }
  (globalThis as { __SQC_LEG_MIRROR?: unknown }).__SQC_LEG_MIRROR = { t: w.clock };
  return true;
}
