import type { World } from '../world';
import type { Stage0State } from '../servo/pipelineTypes';

export interface SingleLegTemplateInput {
  w: World;
  st0: Stage0State;
  stance: 'l' | 'r';
  restFootZ: number;
  trunkRoll: number;
  trunkRollRate: number;
}

export interface SingleLegTemplateOutput {
  omega: number;
  dcmZ: number;
  targetComZ: number;
  copDesiredZ: number;
  copClampedZ: number;
  cpErrorZ: number;
  cpRateZ: number;
  hipStaticTorque: number;
  hipDynamicTorque: number;
  hipTorque: number;
  supportMinZ: number;
  supportMaxZ: number;
  weight: number;
  hipLever: number;
  copResidual: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
  const v = Number(env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/**
 * Reduced-order frontal-plane template (no QP):
 * LIPM + flywheel / Capture Point / CMP:
 *   omega = sqrt(g / h)
 *   dcm = com + comVel / omega
 *   dcmDot = omega * (dcm - cop)
 *   CMP = cop + Hdot / (m g)
 * CoP is clamped to Stage0 support; residual CP error drives the hip/flywheel torque.
 */
export function solveSingleLegTemplate(i: SingleLegTemplateInput): SingleLegTemplateOutput {
  const { w, st0, stance } = i;
  const foot = st0.feet[stance === 'l' ? 0 : 1]!;
  const supportMinZ = Number.isFinite(foot.supportMinZ) ? foot.supportMinZ : foot.footZ - 0.06;
  const supportMaxZ = Number.isFinite(foot.supportMaxZ) ? foot.supportMaxZ : foot.footZ + 0.06;
  const marginZ = Math.min(0.015, Math.max(0, (supportMaxZ - supportMinZ) * 0.15));
  const loZ = supportMinZ + marginZ;
  const hiZ = supportMaxZ - marginZ;
  const weight = Math.max(1, w.sk.massTotal) * 9.81;
  const h = Math.max(0.35, st0.comY);
  const omega = Math.sqrt(9.81 / h);

  const targetComZ = clamp(
    i.restFootZ * Math.abs(num('SQC_SLS_TEMPLATE_COM_FRAC', 0.85)),
    loZ, hiZ,
  );
  const dcmZ = st0.comZ + st0.comVZ / omega;
  const cpErrorZ = dcmZ - targetComZ;

  // Ankle/CoP strategy: place CoP to drive CP back to target, then clamp to support.
  const copGain = Math.abs(num('SQC_SLS_TEMPLATE_COP_GAIN', 1.0));
  const copDesiredZ = dcmZ + copGain * cpErrorZ;
  const copClampedZ = clamp(copDesiredZ, loZ, hiZ);
  const copResidual = copDesiredZ - copClampedZ;

  // CMP/flywheel (hip) strategy engages on residual CP error / saturation velocity.
  const cpRateZ = omega * (dcmZ - copClampedZ);
  const kpCp = Math.abs(num('SQC_SLS_TEMPLATE_HIP_KP', 35));
  const kdCp = Math.abs(num('SQC_SLS_TEMPLATE_HIP_KD', 8));
  const hipDynamicTorque = clamp(kpCp * cpErrorZ + kdCp * cpRateZ, -Math.abs(num('SQC_SLS_TEMPLATE_HIP_CAP', 140)), Math.abs(num('SQC_SLS_TEMPLATE_HIP_CAP', 140)));

  // Quasistatic hip abduction demand about the stance hip (Inman/Shahshahani style).
  const hipDof = w.body.dofByName(`hip_${stance}`, 0);
  const hipZ = hipDof >= 0 ? (w.body.dofs[hipDof]!.anchorWorld[2] ?? foot.footZ) : foot.footZ;
  const hipLever = Math.max(0.03, Math.abs((st0.comZ ?? foot.footZ) - hipZ));
  const hipStaticTorque = weight * hipLever;
  const hipTorque = hipStaticTorque + hipDynamicTorque;

  return {
    omega, dcmZ, targetComZ,
    copDesiredZ, copClampedZ, cpErrorZ, cpRateZ,
    hipStaticTorque, hipDynamicTorque, hipTorque,
    supportMinZ, supportMaxZ, weight, hipLever, copResidual,
  };
}
