import type { World } from '../world';
import { buildLegJacobian6, wrenchToJointTorques } from './contact6d';

export interface Support6dTauInput {
  w: World;
  side: 'l' | 'r';
  x: number;
  y: number;
  z: number;
  wrench: [number, number, number, number, number, number];
}

export interface Support6dTauOutput {
  dofs: number[];
  tau: number[];
}

export function support6dTau(i: Support6dTauInput): Support6dTauOutput {
  const j = buildLegJacobian6(i.w, i.side, i.x, i.y, i.z);
  const [fx, fy, fz, tx, ty, tz] = i.wrench;
  const raw = wrenchToJointTorques(j, { fx, fy, fz, tx, ty, tz });
  const tau = raw.map((v, k) => (j.names[k] ?? '').startsWith('foot_') ? v : -v);
  return { dofs: j.dofs, tau };
}
