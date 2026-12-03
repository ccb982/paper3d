import type { World } from '../world';
import type { FrameCommand } from '../command/frameCommand';
import { getFootAnchor } from './footGrip';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

function tiltRoll(q: { x: number; y: number; z: number; w: number }): number {
  const ux = 2 * (q.x * q.y - q.w * q.z);
  const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
  const uz = 2 * (q.w * q.x + q.y * q.z);
  return Math.atan2(uz, Math.hypot(ux, uy));
}

export function applyFootGripRoll(w: World, frame: FrameCommand): void {
  if (num('SQC_FOOT_GRIP_ROLL', 1) === 0) return;
  const anklePd = (globalThis as { __SQC_ANKLE_PD?: Record<string, unknown> }).__SQC_ANKLE_PD;
  const wrenchFoot = (globalThis as { __SQC_WRENCH_FOOT?: Record<string, unknown> }).__SQC_WRENCH_FOOT;
  if (num('SQC_LEG_TASK_SOLVER', 0) !== 0) return;
  const kp = Math.abs(num('SQC_FOOT_GRIP_ROLL_KP', 50));
  const kd = Math.abs(num('SQC_FOOT_GRIP_ROLL_KD', 5));
  const cap = Math.abs(num('SQC_FOOT_GRIP_ROLL_CAP', 60));
  const out: Record<string, unknown> = {};
  for (const side of ['l', 'r'] as const) {
    const bi = w.body.indexByKey.get(`foot_${side}`);
    if (bi === undefined) continue;
    const rb = w.body.bodies[bi]!;
    const footTask = (globalThis as { __SQC_STAGE1_FOOT_TASK?: Record<string, unknown> }).__SQC_STAGE1_FOOT_TASK?.[side];
    if (num('SQC_STAGE1_FOOT_TASK', 0) !== 0 && footTask) continue;
    const actualQ = rb.rotation() as { x: number; y: number; z: number; w: number };
    const anchor = getFootAnchor(w, side);
    const targetRoll = anchor ? tiltRoll(anchor.q) : 0;
    const roll = tiltRoll(actualQ) - targetRoll;
    const wx = rb.angvel().x;
    let best = -1;
    let bestAx = 0;
    for (const ax of [0, 1] as const) {
      const di = w.body.dofByName(`foot_${side}`, ax);
      if (di < 0) continue;
      const axx = Math.abs(w.body.dofs[di]!.axisWorld[0]!);
      if (axx > bestAx) { bestAx = axx; best = di; }
    }
    if (best < 0) continue;
    const axisX = w.body.dofs[best]!.axisWorld[0]!;
    const sgn = axisX >= 0 ? 1 : -1;
    const tau = Math.max(-cap, Math.min(cap, -sgn * (kp * roll + kd * wx)));
    frame.joints[best]!.driveTau += tau;
    out[`foot_${side}`] = { axis: w.body.dofs[best]!.axis, axisX, roll: +roll.toFixed(4), targetRoll: +targetRoll.toFixed(4), tau: +tau.toFixed(2), q0: +(w.body.dofByName(`foot_${side}`,0)>=0?w.body.dofs[w.body.dofByName(`foot_${side}`,0)]!.angle:0).toFixed(4), q1: +(w.body.dofByName(`foot_${side}`,1)>=0?w.body.dofs[w.body.dofByName(`foot_${side}`,1)]!.angle:0).toFixed(4) };
  }
  (globalThis as { __SQC_FOOT_GRIP_ROLL?: unknown }).__SQC_FOOT_GRIP_ROLL = out;
}
