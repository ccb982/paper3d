/**
 * 站立平衡下的髋/踝转向基元探针（固定双脚；命令层写 qRef、PD 出力）。
 * 用法：node tools/run.mjs probe-stand-turn [hipYawDeg=30] [duration=2] [seed=3009] [limit=8]
 */
import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { World } from '../src/core/world';
import { worldAngles } from '../src/core/singleLegServo/singleLegFootPath';

const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __PRED_OFF_RT?: boolean;
  __SQC_STAGE0?: { feet?: Array<Record<string, number | boolean | string>> };
};
const [degArg = '40', durArg = '2', seedArg = '3009', limitArg = '8'] = g.__PROBE_ARGS ?? [];
const hipDeg = Number(degArg) || 40;
const duration = Math.max(0.2, Number(durArg) || 2);
const seed = Number(seedArg) || 3009;
const limit = Math.max(1, Number(limitArg) || 8);
const entry = 0.8;
const ankleYawShare = Number(process.env.SQC_STAND_TURN_ANKLE_YAW_SHARE ?? 0.15) || 0;
const ankleRollComp = Number(process.env.SQC_STAND_TURN_ANKLE_ROLL_COMP ?? 0.5) || 0;
const hipRollDeg = Number(process.env.SQC_STAND_SHIFT_HIP_ROLL_DEG ?? 0) || 0;
const comShiftZ = Number(process.env.SQC_STAND_SHIFT_COM_Z ?? 0) || 0;

g.__SQC_WEB_SEED = seed;
g.__PRED_OFF_RT = true;
process.env.V3_AR_MODE ??= 'assist';
let rng = (seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const report = console.log;
console.log = () => {};
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
w.controller = ctl;
w.reset();
const body = w.body;
const torso = body.bodies[body.indexByKey.get('torso')!]!;
const feetBody = {
  l: body.bodies[body.indexByKey.get('foot_l')!]!,
  r: body.bodies[body.indexByKey.get('foot_r')!]!,
};
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const yawOf = (rb: { rotation(): { x: number; y: number; z: number; w: number } }): number => worldAngles(rb.rotation())[1];
const dofAngle = (name: string, ax: number): number => {
  const i = body.dofByName(name, ax);
  return i >= 0 ? body.dofs[i]!.angle : 0;
};
const comOf = (): [number, number] => {
  const c = new Float64Array(3);
  body.com(c);
  return [c[0]!, c[2]!];
};
const footPos = (sd: 'l' | 'r'): [number, number] => {
  const t = feetBody[sd].translation();
  return [t.x, t.z];
};

while (w.clock < entry) w.advance(1);
const yaw0 = yawOf(torso);
const com0 = comOf();
const foot0 = { l: footPos('l'), r: footPos('r') };
const footYaw0 = { l: yawOf(feetBody.l), r: yawOf(feetBody.r) };
const hip0 = { l: dofAngle('hip_l', 1), r: dofAngle('hip_r', 1) };
const ank0 = { l: dofAngle('foot_l', 1), r: dofAngle('foot_r', 1) };
const roll0 = { l: dofAngle('foot_l', 0), r: dofAngle('foot_r', 0) };
const started = ctl.startStandTurn({ hipYaw: hipDeg * Math.PI / 180, duration, ankleYawShare, ankleRollComp, hipRoll: hipRollDeg * Math.PI / 180, comShiftZ });
let fell = false;
let maxComDrift = 0, maxFootDrift = 0, maxFootYawDrift = 0, maxFootTilt = 0, maxSlip = 0, maxTorsoYaw = 0, maxHipDelta = 0;
let minFzFrac = Infinity, minFootContact = 2;
const trail: Array<Record<string, number>> = [];
const t0 = w.clock;
while (w.clock - t0 < limit) {
  w.advance(1);
  const com = comOf();
  const torsoYaw = wrap(yawOf(torso) - yaw0);
  const hipL = dofAngle('hip_l', 1) - hip0.l, hipR = dofAngle('hip_r', 1) - hip0.r;
  const st0 = g.__SQC_STAGE0;
  const fzW = w.sk.massTotal * 9.81;
  let fzSum = 0, contacts = 0;
  for (const [k, sd] of (['l', 'r'] as const).entries()) {
    const p = footPos(sd);
    maxFootDrift = Math.max(maxFootDrift, Math.hypot(p[0] - foot0[sd][0], p[1] - foot0[sd][1]));
    maxFootYawDrift = Math.max(maxFootYawDrift, Math.abs(wrap(yawOf(feetBody[sd]) - footYaw0[sd])));
    const f = st0?.feet?.[k];
    if (f) {
      maxFootTilt = Math.max(maxFootTilt, Number(f.footTilt ?? 0) || 0);
      maxSlip = Math.max(maxSlip, Number(f.slipSpeed ?? 0) || 0);
      if (f.contact) contacts++;
      fzSum += Number(f.fz ?? 0) || 0;
    }
  }
  minFootContact = Math.min(minFootContact, contacts);
  if (fzSum > 1) minFzFrac = Math.min(minFzFrac, fzSum / fzW);
  maxComDrift = Math.max(maxComDrift, Math.hypot(com[0] - com0[0], com[1] - com0[1]));
  maxTorsoYaw = Math.max(maxTorsoYaw, Math.abs(torsoYaw));
  maxHipDelta = Math.max(maxHipDelta, Math.abs(hipL), Math.abs(hipR));
  if (trail.length === 0 || w.clock - t0 - trail[trail.length - 1]!.t >= 0.25) {
    trail.push({
      t: +(w.clock - t0).toFixed(2),
      torsoYawDeg: +(torsoYaw * 57.2958).toFixed(1),
      hipDeg: +((hipL + hipR) * 0.5 * 57.2958).toFixed(1),
      com: [+com[0].toFixed(3), +com[1].toFixed(3)] as unknown as number,
      comDrift: +Math.hypot(com[0] - com0[0], com[1] - com0[1]).toFixed(3),
      footDrift: +maxFootDrift.toFixed(3),
      footYawDriftDeg: +(maxFootYawDrift * 57.2958).toFixed(1),
      footTiltDeg: +(maxFootTilt * 57.2958).toFixed(1),
      slip: +maxSlip.toFixed(2),
      ankleYawDeg: +((dofAngle('foot_l', 1) - ank0.l + dofAngle('foot_r', 1) - ank0.r) * 0.5 * 57.2958).toFixed(1),
      ankleRollDeg: +((dofAngle('foot_l', 0) - roll0.l + dofAngle('foot_r', 0) - roll0.r) * 0.5 * 57.2958).toFixed(1),
    });
  }
  const c = new Float64Array(3);
  body.com(c);
  if (c[1]! < 0.55) { fell = true; break; }
}
const comEnd = comOf();
const result = {
  started, hipDeg, duration, ankleYawShare, ankleRollComp, hipRollDeg, comShiftZ,
  fell, simSeconds: +(w.clock - t0).toFixed(2),
  torsoYawDeg: +(wrap(yawOf(torso) - yaw0) * 57.2958).toFixed(1),
  hipDeltaDeg: +(((dofAngle('hip_l', 1) - hip0.l) + (dofAngle('hip_r', 1) - hip0.r)) * 0.5 * 57.2958).toFixed(1),
  ankleYawDeg: +(((dofAngle('foot_l', 1) - ank0.l) + (dofAngle('foot_r', 1) - ank0.r)) * 0.5 * 57.2958).toFixed(1),
  ankleRollDeg: +(((dofAngle('foot_l', 0) - roll0.l) + (dofAngle('foot_r', 0) - roll0.r)) * 0.5 * 57.2958).toFixed(1),
  comDrift: +Math.hypot(comEnd[0] - com0[0], comEnd[1] - com0[1]).toFixed(4),
  maxComDrift: +maxComDrift.toFixed(4),
  comShift: [+(comEnd[0] - com0[0]).toFixed(4), +(comEnd[1] - com0[1]).toFixed(4)] as unknown as number,
  maxFootDrift: +maxFootDrift.toFixed(4),
  maxFootYawDriftDeg: +(maxFootYawDrift * 57.2958).toFixed(1),
  maxFootTiltDeg: +(maxFootTilt * 57.2958).toFixed(1),
  maxSlip: +maxSlip.toFixed(3),
  minFootContact,
  minFzFrac: +minFzFrac.toFixed(2),
  maxTorsoYawDeg: +(maxTorsoYaw * 57.2958).toFixed(1),
  maxHipDeltaDeg: +(maxHipDelta * 57.2958).toFixed(1),
  trail,
};
const targetRad = Math.abs(hipDeg * Math.PI / 180);
const shiftMode = Math.abs(comShiftZ) > 1e-9;
const zErr = shiftMode ? Math.abs((comEnd[1] - com0[1]) - comShiftZ) : 0;
const pass = started && !fell
  && result.maxFootDrift <= 0.015
  && result.maxFootYawDriftDeg <= 2.5
  && result.maxFootTiltDeg <= 10
  && result.minFootContact >= 2
  && result.minFzFrac >= 0.8
  && (shiftMode
    ? zErr <= 0.015 && result.maxComDrift <= 0.08 && Math.abs(result.ankleRollDeg) <= 14.5
    : Math.abs(result.torsoYawDeg) >= 30
      && Math.abs(result.hipDeltaDeg) >= 30
      && Math.abs(result.ankleYawDeg) <= 10.5
      && Math.abs(result.ankleRollDeg) <= 14.5
      && result.maxComDrift <= 0.03
      && Math.abs(result.hipDeltaDeg) * Math.PI / 180 >= Math.min(0.52, targetRad * 0.9));
report(JSON.stringify({ ...result, pass }));
if (!pass) process.exitCode = 1;
