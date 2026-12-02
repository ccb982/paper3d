import type { World } from '../world';
import { sampleFootContact } from './footContact';
import type { Stage0FootState, Stage0State } from './pipelineTypes';
import { estimateFootPose } from './footPose';

const _footRef = new WeakMap<World, Partial<Record<'l' | 'r', { roll: number; pitch: number }>>>();

export function resetFootPoseRefs(w: World): void { _footRef.delete(w); }

export interface Stage0Ctl {
  sensors: { com: Float64Array; comVel: Float64Array };
}

export function buildStage0(w: World, ctl: Stage0Ctl): Stage0State {
  const q = new Float64Array(w.body.dofs.length);
  const qd = new Float64Array(w.body.dofs.length);
  for (let i = 0; i < q.length; i++) { q[i] = w.body.dofs[i]!.angle; qd[i] = w.body.dofs[i]!.vel; }
  const anchors = (globalThis as { __SQC_FOOT_ANCHOR?: Record<string, { active?: number; err?: number }> }).__SQC_FOOT_ANCHOR;
  const foot = (side: 'l' | 'r'): Stage0FootState => {
    const fc = sampleFootContact(w, side);
    const pose = estimateFootPose(w, side);
    let refs = _footRef.get(w);
    if (!refs) { refs = {}; _footRef.set(w, refs); }
    if (!refs[side] && fc.flat) refs[side] = { roll: pose.worldRoll, pitch: pose.worldPitch };
    const ref = refs[side];
    const footRollError = ref ? pose.worldRoll - ref.roll : 0;
    const footPitchError = ref ? pose.worldPitch - ref.pitch : 0;
    const a = anchors?.[side];
    const anchorError = a?.err ?? 0;
    const copMargin = fc.contact
      ? Math.min(fc.copHalfX - Math.abs(fc.copXFiltered - fc.footX), fc.copHalfZ - Math.abs(fc.copZFiltered - fc.footZ))
      : -1;
    const permitReason: string[] = [];
    if (!fc.contact) permitReason.push('no-contact');
    if (fc.state !== 'loaded') permitReason.push(`state:${fc.state}`);
    if (!fc.copValid) permitReason.push('cop-invalid');
    if (!fc.flat) permitReason.push('foot-not-flat');
    if (pose.worldTilt > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_WORLD_TILT ?? 0.30))) permitReason.push('world-tilt');
    const rollGate = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_ROLL_ERR ?? 0.15));
    if (ref && Math.abs(footRollError) > rollGate) permitReason.push('ankle-roll');
    if (ref && Math.abs(footPitchError) > rollGate) permitReason.push('ankle-pitch');
    if (anchorError > 0.02) permitReason.push('anchor-err');
    if (copMargin < 0.005) permitReason.push('cop-margin');
    return {
      side,
      contact: fc.contact,
      state: fc.state,
      sensor: fc,
      footX: fc.footX,
      footY: fc.footY,
      footZ: fc.footZ,
      copX: fc.copXFiltered,
      copZ: fc.copZFiltered,
      copValid: fc.copValid,
      halfX: fc.copHalfX,
      halfZ: fc.copHalfZ,
      fz: fc.fzFiltered,
      load: fc.fzFiltered,
      anchorActive: (a?.active ?? 0) === 1,
      active: fc.contact || (a?.active ?? 0) === 1 || (Number.isFinite(fc.footY) && fc.footY < 0.15),
      anchorError,
      copPermit: permitReason.length === 0,
      copPermitReason: permitReason.join(',') || 'ok',
      flat: fc.flat && pose.worldTilt <= Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_WORLD_TILT ?? 0.30)) && (!ref || (Math.abs(footRollError) <= rollGate && Math.abs(footPitchError) <= rollGate)),
      footTilt: Math.max(fc.footTilt, pose.worldTilt),
      contactArea: fc.contactArea,
      soleNormalWorld: pose.soleNormal,
      footWorldRoll: pose.worldRoll,
      footWorldPitch: pose.worldPitch,
      footRelRoll: pose.relRoll,
      footRelPitch: pose.relPitch,
      footRollError,
      footPitchError,
      footRefReady: !!ref,
    };
  };
  return {
    q, qd,
    comX: ctl.sensors.com[0]!, comY: ctl.sensors.com[1]!, comZ: ctl.sensors.com[2]!,
    comVX: ctl.sensors.comVel[0]!, comVY: ctl.sensors.comVel[1]!, comVZ: ctl.sensors.comVel[2]!,
    feet: [foot('l'), foot('r')],
  };
}
