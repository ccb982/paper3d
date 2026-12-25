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
  const kp = Math.abs(num('SQC_FOOT_GRIP_ROLL_KP', 50));
  const kd = Math.abs(num('SQC_FOOT_GRIP_ROLL_KD', 5));
  const cap = Math.abs(num('SQC_FOOT_GRIP_ROLL_CAP', 60));
  const stage0On = num('SQC_FOOT_GRIP_ROLL_STAGE0', 1) !== 0;
  const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<{ contact: boolean; footRollTargetError: number; footAngularVelocity: [number, number, number]; gripState?: string }> } }).__SQC_STAGE0;
  const out: Record<string, unknown> = {};
  for (const side of ['l', 'r'] as const) {
    const bi = w.body.indexByKey.get(`foot_${side}`);
    if (bi === undefined) continue;
    const rb = w.body.bodies[bi]!;
    const actualQ = rb.rotation() as { x: number; y: number; z: number; w: number };
    const anchor = getFootAnchor(w, side);
    const targetRoll = anchor ? tiltRoll(anchor.q) : 0;
    let roll = tiltRoll(actualQ) - targetRoll;
    let wx = rb.angvel().x;
    const f0 = st0?.feet?.[side === 'l' ? 0 : 1];
    if (stage0On && f0?.contact) {
      // 与所有动作共用 Stage0 既算好的目标 roll 误差/脚角速度（err = target - actual）。
      roll = -f0.footRollTargetError;
      wx = f0.footAngularVelocity[0]!;
    }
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
