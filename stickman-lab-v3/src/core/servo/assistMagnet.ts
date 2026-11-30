import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function applyAssistMagnet(w: World, frame: FrameCommand): void {
  if (num('SQC_ASSIST_MAGNET', 1) === 0) return;
  const st = (globalThis as { __SQC_STAGE2_STATE?: { l?: Record<string, { qRef?: number; qd?: number }>; r?: Record<string, { qRef?: number; qd?: number }> } }).__SQC_STAGE2_STATE;
  const ik = (globalThis as { __SQC_WORLD_IK?: Record<string, { qRef?: { hip2?: number; knee2?: number } }> }).__SQC_WORLD_IK;
  if (!st && !ik) return;
  const out: Record<string, number> = {};
  for (const key of ['hip', 'knee'] as const) {
    const dl = w.body.dofByName(`${key}_l`, 2);
    const dr = w.body.dofByName(`${key}_r`, 2);
    if (dl < 0 || dr < 0) continue;
    const ikL = ik?.l?.qRef; const ikR = ik?.r?.qRef;
    const rl = key === 'hip' ? (ikL?.hip2 ?? st?.l?.hip?.qRef) : (ikL?.knee2 ?? st?.l?.knee?.qRef);
    const rr = key === 'hip' ? (ikR?.hip2 ?? st?.r?.hip?.qRef) : (ikR?.knee2 ?? st?.r?.knee?.qRef);
    if (!Number.isFinite(rl) || !Number.isFinite(rr)) continue;
    const ref = ((rl ?? 0) + (rr ?? 0)) * 0.5;
    const q = (w.body.dofs[dl]!.angle + w.body.dofs[dr]!.angle) * 0.5;
    const rawErr = ref - q;
    const dead = Math.abs(num(`SQC_ASSIST_${key.toUpperCase()}_DEAD`, 0.01));
    const err = Math.sign(rawErr) * Math.max(0, Math.abs(rawErr) - dead);
    if (Math.abs(err) < 1e-9) continue;
    const kp = Math.abs(num(`SQC_ASSIST_${key.toUpperCase()}_KP`, key === 'knee' ? 400 : 200));
    const cap = Math.abs(num(`SQC_ASSIST_${key.toUpperCase()}_CAP`, Math.min(w.body.dofs[dl]!.tauMax, w.body.dofs[dr]!.tauMax)));
    const tau = clamp(kp * err, -cap, cap);
    if (Math.abs(tau) < 1e-9) continue;
    frame.joints[dl]!.driveTau += tau;
    frame.joints[dr]!.driveTau += tau;
    out[key] = +tau.toFixed(1);
  }
  (globalThis as { __SQC_ASSIST_MAGNET?: unknown }).__SQC_ASSIST_MAGNET = out;
}
