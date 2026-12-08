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
  const stage1Use = (globalThis as { __SQC_USE_STAGE1?: { use?: number } }).__SQC_USE_STAGE1;
  const stage1Target = (globalThis as { __SQC_STAGE1?: { feasible?: boolean } }).__SQC_STAGE1;
  const stage1OwnsFoot2 = String(env.SQC_STAGE1_OWNS_FOOT2 ?? '1') !== '0'
    && (baseState() === 'squat' || stage1Use?.use === 1 || !!stage1Target);
  const stage1OwnsFoot0 = String(env.SQC_STAGE1_OWNS_FOOT0 ?? '0') !== '0';
  const stage1OwnsFoot1 = String(env.SQC_STAGE1_OWNS_FOOT1 ?? '0') !== '0';
  for (const side of ['l', 'r'] as const) {
    for (const ax of [0, 1, 2] as const) {
      if (ax === 2 && stage1OwnsFoot2) continue;
      if (ax === 0 && stage1OwnsFoot0) continue;
      if (ax === 1 && stage1OwnsFoot1) continue;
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
      const st0 = (globalThis as {
        __SQC_STAGE0?: { feet?: Array<{ contact: boolean; footRefReady: boolean; footTarget?: [number, number, number] }> };
      }).__SQC_STAGE0?.feet?.[side === 'l' ? 0 : 1];
      if (baseState() === 'squat' && st0?.contact && st0.footRefReady) {
        const off = st0.footTarget?.[ax] ?? 0;
        if (Math.abs(off) > 1e-9) {
          rad += off;
          const d = w.body.dofs[i]!;
          if (Number.isFinite(d.min) && Number.isFinite(d.max)) rad = Math.max(d.min, Math.min(d.max, rad));
          const g = globalThis as { __SQC_STAGE0_FOOT_TARGET?: Record<string, unknown> };
          g.__SQC_STAGE0_FOOT_TARGET = g.__SQC_STAGE0_FOOT_TARGET ?? {};
          g.__SQC_STAGE0_FOOT_TARGET[`${side}/${ax}`] = { off, rad, min: d.min, max: d.max, t: w.clock };
        }
      }
      const fp = globalThis as { __SQC_FOOT_POSTURE?: Record<string, unknown> };
      fp.__SQC_FOOT_POSTURE = fp.__SQC_FOOT_POSTURE ?? {};
      fp.__SQC_FOOT_POSTURE[`${side}/${ax}`] = {
        rad: +rad.toFixed(5), kp: +kp.toFixed(1), kd: +kd.toFixed(1),
        hold: hold ? 1 : 0, ancQ: ancQ ?? null, base: +(a.qRef[i] ?? 0).toFixed(5), t: w.clock,
      };
      if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_POSEREF ?? '1') === '1') setPoseRef(w, { dof: i, rad, kp, kd, src, pri: PRI.direct });
      else propose({ dof: i, kind: 'angle', pri: PRI.direct, rad, kp, kd, src });
    }
  }
}
