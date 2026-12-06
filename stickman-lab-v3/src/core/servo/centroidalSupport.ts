import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';

export interface CentroidalNet {
  fx: number;
  fy: number;
  mz: number;
  ax: number;
  ay: number;
  copX: number;
  confidence: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildCentroidalNet(w: World, st: Stage0State, mass: number): CentroidalNet {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const kpX = Math.abs(Number(env.SQC_STAGE1_CENT_KP_X ?? 12));
  const kdX = Math.abs(Number(env.SQC_STAGE1_CENT_KD_X ?? 3));
  const kpY = Math.abs(Number(env.SQC_STAGE1_CENT_KP_Y ?? 0));
  const kdY = Math.abs(Number(env.SQC_STAGE1_CENT_KD_Y ?? 0));
  const capX = Math.abs(Number(env.SQC_STAGE1_CENT_ACC_CAP_X ?? 3));
  const capY = Math.abs(Number(env.SQC_STAGE1_CENT_ACC_CAP_Y ?? 3));
  const ax = clamp(-kpX * st.comX - kdX * st.comVX, -capX, capX);
  const ay = clamp(-kpY * (st.comY - st.comY) - kdY * st.comVY, -capY, capY);
  const fy = mass * (9.81 + ay);
  const fx = mass * ax;
  const copX = st.comX;
  return { fx, fy, mz: copX * fy, ax, ay, copX, confidence: 1 };
}
