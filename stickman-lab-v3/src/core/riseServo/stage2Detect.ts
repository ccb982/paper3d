import type { World } from '../world';
import type { Stage0State, Stage1Out } from './pipelineTypes';
import { getLastPoseRefs, getLastIkRefs } from './poseLayer';
import { getStage0 } from './stage0Frame';
import { detectHipBalance, type HipBalanceState } from './hipBalance';

export interface Stage2DetectCtl {
  sensors: { com: Float64Array; comVel: Float64Array; torsoTilt: Float64Array };
}

export interface JointDetect {
  qRef: number;
  q: number;
  qd: number;
  qdd: number;
  qddRaw: number;
  aIk: number;
  err: number;
  aErr: number;
}

export interface LegDetect {
  hip: JointDetect;
  knee: JointDetect;
  ankle: JointDetect;
}

export interface Stage2State {
  l: LegDetect;
  r: LegDetect;
  hip: JointDetect;
  knee: JointDetect;
  ankle: JointDetect;
  comX: number;
  comY: number;
  comZ: number;
  comVX: number;
  comVZ: number;
  xcomX: number;
  xcomZ: number;
  copX: number;
  copZ: number;
  copMarginX: number;
  copMarginZ: number;
  copMargin: number;
  ankleSat: number;
  disturbance: number;
  disturbanceNorm: number;
  poseErrMax: number;
  trunkPitch: number;
  trunkRoll: number;
  trigger: 'none' | 'ankle' | 'hip';
  frameRollError: number;
  framePitchError: number;
  hipBalance: HipBalanceState;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

const _prev = new WeakMap<World, { t: number; qd: Map<number, number>; qdd: Map<number, number> }>();
const _trunkRef = new WeakMap<World, { pitch: number; roll: number }>();
function prevState(w: World): { t: number; qd: Map<number, number>; qdd: Map<number, number> } {
  let s = _prev.get(w);
  if (!s) { s = { t: -1, qd: new Map(), qdd: new Map() }; _prev.set(w, s); }
  return s;
}

function joint(w: World, name: string, dt: number): JointDetect {
  const j = w.body.dofByName(name, 2);
  const q = j >= 0 ? w.body.dofs[j]!.angle : 0;
  const qd = j >= 0 ? w.body.dofs[j]!.vel : 0;
  const ps = prevState(w);
  const prevQd = ps.qd.get(j);
  const raw = prevQd === undefined || dt <= 0 ? 0 : (qd - prevQd) / dt;
  const prevQdd = ps.qdd.get(j) ?? raw;
  const alpha = Math.max(0.01, Math.min(1, num('SQC_STAGE2_QDD_LP', 0.2)));
  let qdd = prevQdd + (raw - prevQdd) * alpha;
  if (Math.abs(qdd) < Math.abs(num('SQC_STAGE2_QDD_DEAD', 1))) qdd = 0;
  ps.qd.set(j, qd);
  ps.qdd.set(j, qdd);
  const ik = j >= 0 ? getLastIkRefs(w).get(j) : undefined;
  const ref = j >= 0 ? getLastPoseRefs(w).get(j) : undefined;
  const qRef = Number.isFinite(ik) ? ik! : (Number.isFinite(ref?.rad) ? ref!.rad : q);
  const kp = Math.abs(num('SQC_STAGE2_IK_KP', 120));
  const kd = Math.abs(num('SQC_STAGE2_IK_KD', 12));
  const aIk = kp * (qRef - q) - kd * qd;
  const aErrRaw = qdd - aIk;
  const aDead = Math.abs(num('SQC_STAGE2_AERR_DEAD', 2));
  return { qRef, q, qd, qdd, qddRaw: raw, aIk, err: qRef - q, aErr: Math.abs(aErrRaw) < aDead ? 0 : aErrRaw };
}

export function detectStage2(w: World, ctl: Stage2DetectCtl): Stage2State {
  const ps = prevState(w);
  const dt = Math.max(1e-4, Math.min(0.05, w.clock - ps.t || w.dt));
  ps.t = w.clock;
  const comY = Math.max(0.3, ctl.sensors.com[1]!);
  const omega = Math.sqrt(9.81 / comY);
  const comX = ctl.sensors.com[0]!;
  const comZ = ctl.sensors.com[2]!;
  const comVX = ctl.sensors.comVel[0]!;
  const comVZ = ctl.sensors.comVel[2]!;
  const rawTrunkPitch = ctl.sensors.torsoTilt[0] ?? 0;
  const rawTrunkRoll = ctl.sensors.torsoTilt[1] ?? 0;
  let trunkRef = _trunkRef.get(w);
  if (!trunkRef) { trunkRef = { pitch: rawTrunkPitch, roll: rawTrunkRoll }; _trunkRef.set(w, trunkRef); }
  const trunkPitch = rawTrunkPitch - trunkRef.pitch;
  const trunkRoll = rawTrunkRoll - trunkRef.roll;
  (globalThis as { __SQC_STAGE2_TRUNK?: unknown }).__SQC_STAGE2_TRUNK = { rawPitch: rawTrunkPitch, rawRoll: rawTrunkRoll, pitch: trunkPitch, roll: trunkRoll };
  const xcomX = comX + comVX / omega;
  const xcomZ = comZ + comVZ / omega;
  const l = { hip: joint(w, 'hip_l', dt), knee: joint(w, 'knee_l', dt), ankle: joint(w, 'foot_l', dt) };
  const r = { hip: joint(w, 'hip_r', dt), knee: joint(w, 'knee_r', dt), ankle: joint(w, 'foot_r', dt) };
  const st0Shared = getStage0(w, ctl);
  const fl = st0Shared.feet[0].sensor;
  const fr = st0Shared.feet[1].sensor;
  const wl = fl.contact ? Math.max(0, fl.fzFiltered) : 0;
  const wr = fr.contact ? Math.max(0, fr.fzFiltered) : 0;
  const sum = wl + wr;
  const copX = sum > 1e-6 ? (fl.copXFiltered * wl + fr.copXFiltered * wr) / sum : 0;
  const copZ = sum > 1e-6 ? (fl.copZFiltered * wl + fr.copZFiltered * wr) / sum : 0;
  const ccOn = num('SQC_CONTACT_CENTER', 0) !== 0;
  const mX = fl.contact ? (ccOn ? Math.min(fl.copXFiltered - fl.supportMinX, fl.supportMaxX - fl.copXFiltered) : fl.copHalfX - Math.abs(fl.copXFiltered - fl.footX)) : Number.POSITIVE_INFINITY;
  const mXr = fr.contact ? (ccOn ? Math.min(fr.copXFiltered - fr.supportMinX, fr.supportMaxX - fr.copXFiltered) : fr.copHalfX - Math.abs(fr.copXFiltered - fr.footX)) : Number.POSITIVE_INFINITY;
  const mZ = fl.contact ? (ccOn ? Math.min(fl.copZFiltered - fl.supportMinZ, fl.supportMaxZ - fl.copZFiltered) : fl.copHalfZ - Math.abs(fl.copZFiltered - fl.footZ)) : Number.POSITIVE_INFINITY;
  const mZr = fr.contact ? (ccOn ? Math.min(fr.copZFiltered - fr.supportMinZ, fr.supportMaxZ - fr.copZFiltered) : fr.copHalfZ - Math.abs(fr.copZFiltered - fr.footZ)) : Number.POSITIVE_INFINITY;
  const copMarginX = Math.min(mX, mXr);
  const copMarginZ = Math.min(mZ, mZr);
  const copMargin = Math.min(copMarginX, copMarginZ);
  const aiL = w.body.dofByName('foot_l', 2);
  const aiR = w.body.dofByName('foot_r', 2);
  const satL = aiL >= 0 ? Math.abs(w.executor.ledger[aiL]?.applied ?? 0) / Math.max(1, w.body.dofs[aiL]!.tauMax) : 0;
  const satR = aiR >= 0 ? Math.abs(w.executor.ledger[aiR]?.applied ?? 0) / Math.max(1, w.body.dofs[aiR]!.tauMax) : 0;
  const ankleSat = Math.max(satL, satR);
  const poseErrMax = Math.max(...([l, r] as const).flatMap((g) => [Math.abs(g.hip.err), Math.abs(g.knee.err), Math.abs(g.ankle.err)]));
  const disturbance = Math.hypot(xcomX - copX, xcomZ - copZ);
  const disturbanceNorm = disturbance / Math.max(0.01, (Number.isFinite(copMargin) ? copMargin : 0) + 0.05);
  const ankleTh = Math.abs(num('SQC_STAGE2_ANKLE_DIST', 0.04));
  const hipTh = Math.abs(num('SQC_STAGE2_HIP_DIST', 0.12));
  const satTh = Math.abs(num('SQC_STAGE2_ANKLE_SAT', 0.6));
  const poseTh = Math.abs(num('SQC_STAGE2_POSE_ERR', 0.12));
  const frame = (globalThis as { __SQC_SUPPORT_FRAME?: { frameRollError?: number; framePitchError?: number } }).__SQC_SUPPORT_FRAME;
  const trigger = ankleSat > satTh || disturbanceNorm > hipTh || poseErrMax > poseTh ? 'hip' : disturbanceNorm > ankleTh ? 'ankle' : 'none';
  const st0 = (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0 ?? null;
  const st1 = (globalThis as { __SQC_STAGE1_OUT?: Stage1Out }).__SQC_STAGE1_OUT ?? null;
  const hipBalance = detectHipBalance({
    world: w, dt, st0, st1, fl, fr, xcomZ, copZ,
    copMarginZ: Number.isFinite(copMarginZ) ? copMarginZ : 0,
    comZ, comVZ, trunkRoll,
    frameRollError: frame?.frameRollError ?? 0,
  });
  (globalThis as { __SQC_HIP_BALANCE?: unknown }).__SQC_HIP_BALANCE = hipBalance;
  const out: Stage2State = {
    l, r, hip: l.hip, knee: l.knee, ankle: l.ankle,
    comX, comY, comZ, comVX, comVZ, xcomX, xcomZ,
    copX, copZ, copMarginX: Number.isFinite(copMarginX) ? copMarginX : 0, copMarginZ: Number.isFinite(copMarginZ) ? copMarginZ : 0, copMargin: Number.isFinite(copMargin) ? copMargin : 0,
    ankleSat, disturbance, disturbanceNorm, poseErrMax, trunkPitch, trunkRoll, trigger,
    frameRollError: frame?.frameRollError ?? 0, framePitchError: frame?.framePitchError ?? 0,
    hipBalance,
  };
  (globalThis as { __SQC_STAGE2_STATE?: unknown }).__SQC_STAGE2_STATE = out;
  (globalThis as { __SQC_DISTURBANCE?: unknown }).__SQC_DISTURBANCE = {
    comX, comZ, xcomX, xcomZ, copX, copZ, copMargin, disturbance, disturbanceNorm, ankleSat, trigger,
  };
  return out;
}
