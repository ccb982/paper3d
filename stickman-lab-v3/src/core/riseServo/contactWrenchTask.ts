import type { Stage0FootState } from './pipelineTypes';

export interface FootWrenchTaskOutput {
  active: boolean;
  mx: number;
  mz: number;
  residual: number;
  scale: number;
  requestShank: boolean;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/**
 * Foot orientation as a contact-wrench task.
 *
 * The task is NOT projected into a contact nullspace: a foot can only
 * right itself by changing the contact moment. The result is clamped by
 * the local support half-width/length and then fed to the leg ID.
 */
export function footOrientationWrench(
  f: Stage0FootState,
  fz: number,
  rollRate: number,
  pitchRate: number,
): FootWrenchTaskOutput {
  const gripOn = num('SQC_GRIP_GATE', 0) !== 0;
  if (num('SQC_WRENCH_FOOT_TASK', 1) === 0 || !f.contact || (gripOn && (!f.footOrientationAllowed || f.gripFootWeight <= 0))) {
    return { active: false, mx: 0, mz: 0, residual: 0, scale: 0, requestShank: false };
  }
  const kpBase = Math.abs(num('SQC_WRENCH_FOOT_KP', 4));
  const kpBig = Math.abs(num('SQC_WRENCH_FOOT_KP_BIG', 8));
  const errNorm = Math.min(1, Math.max(Math.abs(f.footRollTargetError), Math.abs(f.footPitchTargetError)) / Math.max(1e-6, Math.abs(num('SQC_WRENCH_FOOT_ERR_SCALE', 0.15))));
  const kp = kpBase + kpBig * errNorm;
  const kd = Math.abs(num('SQC_WRENCH_FOOT_KD', 0.5));
  const sign = num('SQC_WRENCH_FOOT_SIGN', 1);
  const scale = gripOn ? Math.max(0, Math.min(1, f.gripFootWeight)) : 1;
  // x moment -> pitch (normal tilts in z), z moment -> roll (normal tilts in x).
  const mxDes = sign * scale * (kp * f.footPitchTargetError - kd * pitchRate);
  const mzDes = sign * scale * (kp * f.footRollTargetError - kd * rollRate);
  const force = Math.max(1, fz);
  const mxMax = Math.abs(f.halfZ) * force;
  const mzMax = Math.abs(f.halfX) * force;
  const mx = Math.max(-mxMax, Math.min(mxMax, mxDes));
  const mz = Math.max(-mzMax, Math.min(mzMax, mzDes));
  const residual = Math.hypot(mxDes - mx, mzDes - mz) / Math.max(1, Math.hypot(mxMax, mzMax));
  return {
    active: true,
    mx,
    mz,
    residual,
    scale,
    requestShank: residual > Math.abs(num('SQC_WRENCH_FOOT_RESIDUAL', 0.15)),
  };
}
