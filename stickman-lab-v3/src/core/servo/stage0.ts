import type { World } from '../world';
import { sampleFootContact } from './footContact';
import type { Stage0FootState, Stage0GripLevel, Stage0State } from './pipelineTypes';
import { estimateFootPose } from './footPose';

const _footRef = new WeakMap<World, Partial<Record<'l' | 'r', { roll: number; pitch: number }>>>();

export function resetFootPoseRefs(w: World): void { _footRef.delete(w); }

export interface Stage0Ctl {
  sensors: { com: Float64Array; comVel: Float64Array };
}

const bodyTilt = (w: World): { roll: number; pitch: number; normal: [number, number, number] } => {
  const bi = w.body.indexByKey.get('torso') ?? w.body.indexByKey.get('spine4');
  const q = bi === undefined ? { x: 0, y: 0, z: 0, w: 1 } : w.body.bodies[bi]!.rotation();
  const up: [number, number, number] = [2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z), 2 * (q.w * q.x + q.y * q.z)];
  const nn = Math.hypot(up[0], up[1], up[2]) || 1;
  const n: [number, number, number] = [up[0] / nn, up[1] / nn, up[2] / nn];
  if (n[1] < 0) { n[0] = -n[0]; n[1] = -n[1]; n[2] = -n[2]; }
  return { roll: Math.atan2(n[0], n[1]), pitch: Math.atan2(n[2], n[1]), normal: n };
};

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
    const gripSpeedOk = fc.footSpeed <= 0.15;
    const gripOk = permitReason.length === 0 && gripSpeedOk;
    const gripLevel: Stage0GripLevel = !fc.contact || fc.state === 'airborne'
      ? 'lost'
      : gripOk ? 'ok' : 'degraded';
    const gripReason = gripOk ? 'ok' : ([...permitReason, ...(gripSpeedOk ? [] : ['foot-speed'])].join(',') || `state:${fc.state}`);
    const footTarget: [number, number, number] = [0, 0, 0];
    if (fc.contact && ref) {
      const rollGain = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_ROLL_GAIN ?? 0.10));
      const pitchGain = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_PITCH_GAIN ?? 0.0));
      const cap = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_TARGET_CAP ?? 0.15));
      footTarget[0] = Math.max(-cap, Math.min(cap, -rollGain * footRollError));
      footTarget[2] = Math.max(-cap, Math.min(cap, -pitchGain * footPitchError));
    }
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
      gripLevel,
      gripOk,
      gripReason,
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
      footTarget,
    };
  };
  const poseL = estimateFootPose(w, 'l');
  const poseR = estimateFootPose(w, 'r');
  const supportNormal: [number, number, number] = [
    poseL.soleNormal[0] + poseR.soleNormal[0],
    poseL.soleNormal[1] + poseR.soleNormal[1],
    poseL.soleNormal[2] + poseR.soleNormal[2],
  ];
  const sn = Math.hypot(supportNormal[0], supportNormal[1], supportNormal[2]) || 1;
  supportNormal[0] /= sn; supportNormal[1] /= sn; supportNormal[2] /= sn;
  if (supportNormal[1] < 0) { supportNormal[0] = -supportNormal[0]; supportNormal[1] = -supportNormal[1]; supportNormal[2] = -supportNormal[2]; }
  const supportRoll = Math.atan2(supportNormal[0], supportNormal[1]);
  const supportPitch = Math.atan2(supportNormal[2], supportNormal[1]);
  const pelvis = bodyTilt(w);
  const frameRollError = pelvis.roll - supportRoll;
  const framePitchError = pelvis.pitch - supportPitch;
  (globalThis as { __SQC_SUPPORT_FRAME?: unknown }).__SQC_SUPPORT_FRAME = { supportNormal, supportRoll, supportPitch, pelvisRoll: pelvis.roll, pelvisPitch: pelvis.pitch, frameRollError, framePitchError };
  return {
    q, qd,
    comX: ctl.sensors.com[0]!, comY: ctl.sensors.com[1]!, comZ: ctl.sensors.com[2]!,
    comVX: ctl.sensors.comVel[0]!, comVY: ctl.sensors.comVel[1]!, comVZ: ctl.sensors.comVel[2]!,
    feet: [foot('l'), foot('r')],
    supportNormal,
    supportRoll,
    supportPitch,
    pelvisRoll: pelvis.roll,
    pelvisPitch: pelvis.pitch,
    frameRollError,
    framePitchError,
  };
}
