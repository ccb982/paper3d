import type { World } from '../world';
import { propose, PRI } from '../proposalBus';
import { baseState } from '../servo/baseTable';
import type { FootAnkleTargets } from '../servo/footAnkleModule';
import { contactPostureHold } from './contactGate';
import { setPoseRef } from '../servo/poseLayer';

export function proposeFootPosture(w: World, a: FootAnkleTargets, src: string): void {
  if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_SUPPORT_ONLY_CHAIN ?? '0') === '1') return;
  const down = (globalThis as { __SQC_SQUAT_DOWN?: boolean }).__SQC_SQUAT_DOWN === true;
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const n = (k: string, d: number): number => { const v = Number(env[k]); return Number.isFinite(v) ? v : d; };
  for (const side of ['l', 'r'] as const) {
    for (const ax of [0, 1, 2] as const) {
      const i = w.body.dofByName(`foot_${side}`, ax);
      if (i < 0) continue;
      let kp = a.kp[i]!;
      let kd = a.kd[i]!;
      if (baseState() === 'squat' && !down && ax === 2) {
        const pasBase = Math.max(0, n('SQC_ANKLE_PAS_K', 150));
        const pasGain = n('SQC_ANKLE_PAS_GAIN', 0);
        const pasMax = Math.max(0, n('SQC_ANKLE_PAS_MAX', 200));
        const e = a.qRef[i]! - (w.body.dofs[i]?.angle ?? 0);
        kp += Math.max(0, Math.min(pasMax, pasBase + pasGain * e));
        kd += Math.max(0, n('SQC_ANKLE_PAS_B', 6));
      }
      const hold = contactPostureHold(side);
      const use6d = String(env.SQC_6D_FOOT_QREF ?? '0') === '1';
      const q6 = (globalThis as { __SQC_6D_QREF?: Record<string, { qRef?: Record<string, number> }> }).__SQC_6D_QREF?.[side]?.qRef;
      const rad6 = q6?.[`foot_${side}/${ax}`];
      const anc = (globalThis as { __SQC_FOOT_ANCHOR?: Record<string, Record<string, number>> }).__SQC_FOOT_ANCHOR?.[side];
      const ancQ = anc ? (ax === 0 ? anc.foot0 : ax === 1 ? anc.foot1 : anc.foot2) : undefined;
      let rad = hold ? (w.body.dofs[i]?.angle ?? a.qRef[i]!) : (ancQ !== undefined ? ancQ : use6d && rad6 !== undefined ? rad6 : a.qRef[i]!);
      const flatK = Math.abs(n('SQC_FOOT_FLAT_QREF_K', 0));
      if (baseState() === 'squat' && flatK > 0 && (ax === 0 || ax === 2)) {
        const st0 = (globalThis as {
          __SQC_STAGE0?: { feet?: Array<{ contact: boolean; footRefReady: boolean; footPitchError: number; footRollError: number }> };
        }).__SQC_STAGE0?.feet?.[side === 'l' ? 0 : 1];
        if (st0?.contact && st0.footRefReady) {
          const err = ax === 2 ? st0.footPitchError : st0.footRollError;
          const dead = Math.abs(n('SQC_FOOT_FLAT_QREF_DEAD', 0.03));
          if (Math.abs(err) > dead) {
            const sg = n('SQC_FOOT_FLAT_QREF_SIGN', 1) >= 0 ? 1 : -1;
            const radBefore = rad;
            rad -= sg * flatK * err;
            const d = w.body.dofs[i]!;
            if (Number.isFinite(d.min) && Number.isFinite(d.max)) rad = Math.max(d.min, Math.min(d.max, rad));
            const g = globalThis as { __SQC_FOOT_FLAT_QREF?: Record<string, unknown> };
            g.__SQC_FOOT_FLAT_QREF = g.__SQC_FOOT_FLAT_QREF ?? {};
            g.__SQC_FOOT_FLAT_QREF[`${side}/${ax}`] = { flatK, err, radBefore, rad, min: d.min, max: d.max, t: w.clock };
          }
        }
      }
      if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_POSEREF ?? '1') === '1') setPoseRef(w, { dof: i, rad, kp, kd, src, pri: PRI.direct });
      else propose({ dof: i, kind: 'angle', pri: PRI.direct, rad, kp, kd, src });
    }
  }
}
