import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import type { FootLoadPlan } from './footLoadAllocator';
import type { PdSupportFeedforward } from './pdSupportFeedforward';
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
 * Stage1B: standalone per-leg support controller.
 *
 * No buildPdSupportFeedforward, no QP. It converts desired fz/CoP + the actual
 * foot sensor into hip/knee/ankle torques, and adds a small qRef posture PD so
 * the leg does not collapse when contact is momentarily lost.
 */
export function buildStage1B(input: Stage1BInput): Stage1BCommand {
  const { w, st, target, qRef } = input;
  const cmd: Stage1BCommand = {
    valid: true,
    hipL: 0, hipR: 0, kneeL: 0, kneeR: 0,
    footL: [0, 0, 0], footR: [0, 0, 0],
    footPdL: null, footPdR: null,
    trunkFf: [0, 0, 0],
    gripL: 'lost', gripR: 'lost',
  };

  const kpHip = Math.abs(num('SQC_STAGE1B_POSTURE_HIP_KP', 80));
  const kdHip = Math.abs(num('SQC_STAGE1B_POSTURE_HIP_KD', 8));
  const kpKnee = Math.abs(num('SQC_STAGE1B_POSTURE_KNEE_KP', 80));
  const kdKnee = Math.abs(num('SQC_STAGE1B_POSTURE_KNEE_KD', 8));
  const kpFoot = Math.abs(num('SQC_STAGE1B_POSTURE_FOOT_KP', 40));
  const kdFoot = Math.abs(num('SQC_STAGE1B_POSTURE_FOOT_KD', 4));

  for (const side of ['l', 'r'] as const) {
    const f = st.feet[side === 'l' ? 0 : 1];
    if (!f) continue;
    const fzTgt = side === 'l' ? target.fzL : target.fzR;
    const copX = side === 'l' ? target.copL : target.copR;
    const copZ = side === 'l' ? target.copZL : target.copZR;
    const id = solveStaticLegTorques(
      w, side,
      { ...f.sensor, copX, copZ },
      Math.max(0, fzTgt),
      {}, {}, [], 0,
    );
    const pd = (name: string, axis: number, kp: number, kd: number): number => {
      const i = w.body.dofByName(name, axis);
      if (i < 0 || !qRef || !Number.isFinite(qRef[i])) return 0;
      const q = w.body.dofs[i]!.angle;
      const qd = w.body.dofs[i]!.vel;
      return kp * (qRef[i]! - q) - kd * qd;
    };
    const hip = id.hip + pd(`hip_${side}`, 2, kpHip, kdHip);
    const knee = id.knee + pd(`knee_${side}`, 2, kpKnee, kdKnee);
    const ankle = id.ankle + pd(`foot_${side}`, 2, kpFoot, kdFoot);
    if (side === 'l') {
      cmd.hipL = hip; cmd.kneeL = knee; cmd.footL[2] = ankle;
      cmd.gripL = f.gripLevel;
    } else {
      cmd.hipR = hip; cmd.kneeR = knee; cmd.footR[2] = ankle;
      cmd.gripR = f.gripLevel;
    }
    (globalThis as { __SQC_STAGE1B_ID?: unknown }).__SQC_STAGE1B_ID = {
      t: w.clock, side, contact: f.contact ? 1 : 0, state: f.state,
      fzTgt: +fzTgt.toFixed(1), footY: +f.footY.toFixed(3), sensorFz: +f.sensor.fz.toFixed(1),
      id: { hip: +id.hip.toFixed(1), knee: +id.knee.toFixed(1), ankle: +id.ankle.toFixed(1) },
      out: { hip: +hip.toFixed(1), knee: +knee.toFixed(1), ankle: +ankle.toFixed(1) },
    };
  }
  return cmd;
}
