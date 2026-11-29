import type { World } from '../world';
import type { Stage2State } from './stage2Detect';
import { propose, PRI } from '../proposalBus';
import { projectStage2Torque } from './stage2SupportProjection';
import { sampleFootContact } from './footContact';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export interface Stage2ExtOut {
  l: { hip: number; ankle: number };
  r: { hip: number; ankle: number };
}

export function applyStage2Ext(w: World, st: Stage2State): Stage2ExtOut {
  if (num('SQC_STAGE2_ON', 1) === 0) return { l: { hip: 0, ankle: 0 }, r: { hip: 0, ankle: 0 } };
  const hipAerr = Math.abs(num('SQC_STAGE2_HIP_AERR', 4));
  const hipGain = Math.abs(num('SQC_STAGE2_HIP_GAIN', 0.25));
  const hipCap = Math.abs(num('SQC_STAGE2_HIP_CAP', 30));
  const ankleAerr = Math.abs(num('SQC_STAGE2_ANKLE_AERR', 8));
  const ankleGain = Math.abs(num('SQC_STAGE2_ANKLE_GAIN', 0.2));
  const ankleCap = Math.abs(num('SQC_STAGE2_ANKLE_CAP', 8));
  const out: Stage2ExtOut = { l: { hip: 0, ankle: 0 }, r: { hip: 0, ankle: 0 } };
  const dbg: Record<string, unknown> = {};
  const pdbg: Record<string, unknown> = {};
  for (const side of ['l', 'r'] as const) {
    const leg = side === 'l' ? st.l : st.r;
    const push = (name: string, tau: number, passive = false): number => {
      const j = w.body.dofByName(name, 2);
      if (j < 0) return 0;
      const cap = Math.max(1, w.body.dofs[j]!.tauMax);
      const t = clamp(tau, -cap, cap);
      if (Math.abs(t) > 1e-9) propose({ dof: j, kind: 'ext', pri: PRI.direct, channel: passive ? 'passive' : 'active', tau: t, src: name.startsWith('hip') ? 'stage2.hip' : 'stage2.ankle' });
      return t;
    };
    const impedance = num('SQC_STAGE2_IMPEDANCE', 1) !== 0;
    const h = leg.hip;
    if (num('SQC_STAGE2_HIP_ON', 1) !== 0 && Math.abs(h.aErr) > hipAerr && h.aErr * h.err < 0) {
      const scale = clamp(Math.abs(h.err) / 0.1, 0.2, 1);
      const pCap = Math.abs(num('SQC_STAGE2_HIP_P_CAP', 25));
      const dCap = Math.abs(num('SQC_STAGE2_HIP_D_CAP', 20));
      const tauP = clamp(-Math.abs(num('SQC_STAGE2_HIP_KP', 120)) * h.err * scale, -pCap, pCap);
      const tauD = clamp(-Math.abs(num('SQC_STAGE2_HIP_KD', 12)) * (h.qd - h.qdRef), -dCap, dCap);
      const tau = impedance ? tauP + tauD : -hipGain * h.aErr * scale;
      const f = sampleFootContact(w, side);
      const proj = num('SQC_STAGE2_PROJ', 0) !== 0 ? projectStage2Torque({ w, side, footX: f.footX, footY: f.footY, footZ: f.footZ, tauHip: tau, tauKnee: 0, tauAnkle: 0, fz: f.fz, halfX: f.copHalfX, halfZ: f.copHalfZ, copX: f.copXFiltered, copZ: f.copZFiltered }) : { tauHip: tau, tauKnee: 0, tauAnkle: 0, scale: 1, deltaW: [0,0,0,0,0,0], dCopX: 0, dCopZ: 0, dFz: 0, dYaw: 0 };
      out[side].hip = push(`hip_${side}`, proj.tauHip, impedance);
      pdbg[side + 'Hip'] = { scale: proj.scale, dCopX: proj.dCopX, dCopZ: proj.dCopZ, dFz: proj.dFz, dYaw: proj.dYaw };
      dbg[side + 'Hip'] = { err: h.err, aErr: h.aErr, tauP, tauD, tau, hit: Math.abs(out[side].hip) > 1e-9, impedance };
    }
    const a = leg.ankle;
    if (num('SQC_STAGE2_ANKLE_ON', 1) !== 0 && Math.abs(a.aErr) > ankleAerr && a.aErr * a.err < 0) {
      const scale = clamp(Math.abs(a.err) / 0.15, 0.2, 1);
      const pCap = Math.abs(num('SQC_STAGE2_ANKLE_P_CAP', 8));
      const dCap = Math.abs(num('SQC_STAGE2_ANKLE_D_CAP', 8));
      const tauP = clamp(-Math.abs(num('SQC_STAGE2_ANKLE_KP', 50)) * a.err * scale, -pCap, pCap);
      const tauD = clamp(-Math.abs(num('SQC_STAGE2_ANKLE_KD', 4)) * (a.qd - a.qdRef), -dCap, dCap);
      const tau = impedance ? tauP + tauD : -ankleGain * a.aErr * scale;
      const f = sampleFootContact(w, side);
      const proj = num('SQC_STAGE2_PROJ', 0) !== 0 ? projectStage2Torque({ w, side, footX: f.footX, footY: f.footY, footZ: f.footZ, tauHip: 0, tauKnee: 0, tauAnkle: tau, fz: f.fz, halfX: f.copHalfX, halfZ: f.copHalfZ, copX: f.copXFiltered, copZ: f.copZFiltered }) : { tauHip: 0, tauKnee: 0, tauAnkle: tau, scale: 1, deltaW: [0,0,0,0,0,0], dCopX: 0, dCopZ: 0, dFz: 0, dYaw: 0 };
      out[side].ankle = push(`foot_${side}`, proj.tauAnkle, impedance);
      pdbg[side + 'Ankle'] = { scale: proj.scale, dCopX: proj.dCopX, dCopZ: proj.dCopZ, dFz: proj.dFz, dYaw: proj.dYaw };
      dbg[side + 'Ankle'] = { err: a.err, aErr: a.aErr, tauP, tauD, tau, hit: Math.abs(out[side].ankle) > 1e-9, impedance };
    }
  }
  (globalThis as { __SQC_STAGE2_EXT?: unknown }).__SQC_STAGE2_EXT = out;
  (globalThis as { __SQC_STAGE2_EXT_DEBUG?: unknown }).__SQC_STAGE2_EXT_DEBUG = dbg;
  (globalThis as { __SQC_STAGE2_PROJ_DEBUG?: unknown }).__SQC_STAGE2_PROJ_DEBUG = pdbg;
  return out;
}
