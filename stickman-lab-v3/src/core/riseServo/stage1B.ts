import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import type { FootLoadPlan } from './footLoadAllocator';
import { buildPdSupportFeedforward, type PdSupportFeedforward } from './pdSupportFeedforward';
import { solveStaticLegTorques } from './legInverseDynamics';

export type Stage1BCommand = PdSupportFeedforward;

export interface Stage1BInput {
  w: World;
  st: Stage0State;
  target: SupportTarget;
  plan?: FootLoadPlan;
  qRef?: Float64Array;
  qdRef?: Float64Array;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/**
 * Stage1B: per-leg support + posture fallback.
 *
 * It never proposes. It never calls QP. It returns one command for RiseCommand.
 * When a foot momentarily loses contact, the old support path returns zero for
 * that leg; use a bounded posture PD so the leg does not collapse and can
 * re-establish contact.
 */
export function buildStage1B(input: Stage1BInput): Stage1BCommand {
  const { w, st, target, plan, qRef, qdRef } = input;
  const cmd = buildPdSupportFeedforward(w, st, target, plan);
  if (!qRef) return cmd;

  const kpHip = Math.abs(num('SQC_STAGE1B_POSTURE_HIP_KP', 80));
  const kdHip = Math.abs(num('SQC_STAGE1B_POSTURE_HIP_KD', 8));
  const kpKnee = Math.abs(num('SQC_STAGE1B_POSTURE_KNEE_KP', 80));
  const kdKnee = Math.abs(num('SQC_STAGE1B_POSTURE_KNEE_KD', 8));
  const kpFoot = Math.abs(num('SQC_STAGE1B_POSTURE_FOOT_KP', 40));
  const kdFoot = Math.abs(num('SQC_STAGE1B_POSTURE_FOOT_KD', 4));

  for (const side of ['l', 'r'] as const) {
    const idx = side === 'l' ? 0 : 1;
    const f = st.feet[idx];
    if (!f) continue;
    // If contact is healthy, Stage1B support owns the leg. Only fill in the
    // momentary no-contact case (or when the support path left the leg at zero).
    const contact = f.contact && f.state !== 'airborne';
    const pd = (name: string, axis: number): number => {
      const i = w.body.dofByName(name, axis);
      if (i < 0 || !Number.isFinite(qRef[i])) return 0;
      const q = w.body.dofs[i]!.angle;
      const qd = w.body.dofs[i]!.vel;
      const qdRefVal = qdRef && Number.isFinite(qdRef[i]) ? qdRef[i]! : 0;
      return (axis === 2 ? (name.startsWith('hip') ? kpHip : name.startsWith('knee') ? kpKnee : kpFoot) : 0) * (qRef[i]! - q)
        - (axis === 2 ? (name.startsWith('hip') ? kdHip : name.startsWith('knee') ? kdKnee : kdFoot) : 0) * (qd - qdRefVal);
    };
    // Always add the posture/anchor PD; support ID is added on top.
    const h = pd(`hip_${side}`, 2);
    const k = pd(`knee_${side}`, 2);
    const a = pd(`foot_${side}`, 2);
    const fzTgt = side === 'l' ? target.fzL : target.fzR;
    const copX = side === 'l' ? target.copL : target.copR;
    const copZ = side === 'l' ? target.copZL : target.copZR;
    const id = solveStaticLegTorques(w, side, { ...f.sensor, copX, copZ }, Math.max(0, fzTgt), {}, {}, [], 0);
    (globalThis as { __SQC_STAGE1B_ID?: unknown }).__SQC_STAGE1B_ID = {
      t: w.clock, side, contact: f.contact ? 1 : 0, state: f.state,
      fzTgt: +fzTgt.toFixed(1), copX: +copX.toFixed(3), copZ: +copZ.toFixed(3),
      footY: +f.footY.toFixed(3), sensorFz: +f.sensor.fz.toFixed(1),
      sensorCopX: +f.sensor.copX.toFixed(3), sensorCopZ: +f.sensor.copZ.toFixed(3),
      id: { hip: +id.hip.toFixed(1), knee: +id.knee.toFixed(1), ankle: +id.ankle.toFixed(1) },
      pd: { hip: +h.toFixed(1), knee: +k.toFixed(1), ankle: +a.toFixed(1) },
    };
    if (side === 'l') {
      cmd.hipL += h + id.hip; cmd.kneeL += k + id.knee; cmd.footL[2] += a + id.ankle;
    } else {
      cmd.hipR += h + id.hip; cmd.kneeR += k + id.knee; cmd.footR[2] += a + id.ankle;
    }
    cmd.valid = true;
    (globalThis as { __SQC_STAGE1B_FALLBACK?: unknown }).__SQC_STAGE1B_FALLBACK = {
      t: w.clock, side, contact: contact ? 1 : 0,
      tau: { hip: +(h + id.hip).toFixed(1), knee: +(k + id.knee).toFixed(1), ankle: +(a + id.ankle).toFixed(1) },
    };
  }
  return cmd;
}
