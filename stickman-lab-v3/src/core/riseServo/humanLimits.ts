export interface LimitedGain {
  kp: number;
  kd: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function limitPoseGain(name: string, kp: number, kd: number): LimitedGain {
  if (name.startsWith('foot_')) {
    return { kp: clamp(kp, 0, Math.abs(num('SQC_HUMAN_ANKLE_KP_MAX', 600))), kd: clamp(kd, 0, Math.abs(num('SQC_HUMAN_ANKLE_KD_MAX', 40))) };
  }
  if (name.startsWith('knee_')) {
    return { kp: clamp(kp, 0, Math.abs(num('SQC_HUMAN_KNEE_KP_MAX', 400))), kd: clamp(kd, 0, Math.abs(num('SQC_HUMAN_KNEE_KD_MAX', 30))) };
  }
  if (name.startsWith('hip_')) {
    return { kp: clamp(kp, 0, Math.abs(num('SQC_HUMAN_HIP_KP_MAX', 800))), kd: clamp(kd, 0, Math.abs(num('SQC_HUMAN_HIP_KD_MAX', 50))) };
  }
  return { kp, kd };
}


export function limitJointTorque(name: string, tau: number): number {
  const cap = name.startsWith('hip_') ? Math.abs(num('SQC_HUMAN_HIP_TAU_MAX', 800))
    : name.startsWith('knee_') ? Math.abs(num('SQC_HUMAN_KNEE_TAU_MAX', 450))
    : name.startsWith('foot_') ? Math.abs(num('SQC_HUMAN_ANKLE_TAU_MAX', 600))
    : Math.abs(num('SQC_HUMAN_JOINT_TAU_MAX', 150));
  return clamp(tau, -cap, cap);
}
