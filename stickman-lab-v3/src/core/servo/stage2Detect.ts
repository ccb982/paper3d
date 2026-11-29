import type { World } from '../world';
import { getLastPoseRefs } from './poseLayer';
import { sampleFootContact } from './footContact';

export interface Stage2DetectCtl {
  sensors: { com: Float64Array; comVel: Float64Array };
}

export interface JointAccError {
  qRef: number;
  q: number;
  qd: number;
  qdRef: number;
  qdd: number;
  aIk: number;
  err: number;
  aErr: number;
  aErrRaw: number;
}

export interface LegDetect {
  hip: JointAccError;
  knee: JointAccError;
  ankle: JointAccError;
}

export interface FootAuthority {
  contact: boolean;
  copMarginX: number;
  copMarginZ: number;
  copMargin: number;
  ankleSat: number;
}

export interface Stage2State {
  l: LegDetect;
  r: LegDetect;
  hip: JointAccError;
  knee: JointAccError;
  ankle: JointAccError;
  comX: number;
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
  trigger: 'none' | 'ankle' | 'hip';
  poseErrMax: number;
  authority: { l: FootAuthority; r: FootAuthority };
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

interface AccState { qd: Map<number, number>; qdd: Map<number, number>; t: number }
const _acc = new WeakMap<World, AccState>();

function accState(w: World): AccState {
  let a = _acc.get(w);
  if (!a) { a = { qd: new Map(), qdd: new Map(), t: -1 }; _acc.set(w, a); }
  return a;
}

function jointAcc(w: World, j: number, dt: number): number {
  const a = accState(w);
  const qd = j >= 0 ? w.body.dofs[j]!.vel : 0;
  const prev = a.qd.get(j);
  const raw = prev === undefined || dt <= 0 ? 0 : (qd - prev) / dt;
  const prevA = a.qdd.get(j) ?? raw;
  const alpha = Math.max(0.01, Math.min(1, num('SQC_STAGE2_QDD_LP', 0.25)));
  let filtered = prevA + (raw - prevA) * alpha;
  const dead = Math.abs(num('SQC_STAGE2_QDD_DEAD', 1.0));
  if (Math.abs(filtered) < dead) filtered = 0;
  a.qd.set(j, qd);
  a.qdd.set(j, filtered);
  return filtered;
}

function one(w: World, side: 'l' | 'r', name: 'hip' | 'knee' | 'ankle', dt: number): JointAccError {
  const jointName = name === 'ankle' ? `foot_${side}` : `${name}_${side}`;
  const j = w.body.dofByName(jointName, 2);
  const q = j >= 0 ? w.body.dofs[j]!.angle : 0;
  const qd = j >= 0 ? w.body.dofs[j]!.vel : 0;
  const qdd = jointAcc(w, j, dt);
  const pr = j >= 0 ? getLastPoseRefs(w).get(j) : undefined;
  const qRef = Number.isFinite(pr?.rad) ? pr!.rad : q;
  const qdRef = Number.isFinite(pr?.qdRef) ? pr!.qdRef! : 0;
  const kp = Math.abs(num('SQC_STAGE2_IK_KP', 120));
  const kd = Math.abs(num('SQC_STAGE2_IK_KD', 12));
  const qddPlan = Number.isFinite(pr?.qddPlan) ? pr!.qddPlan! : 0;
  const aIk = qddPlan + kp * (qRef - q) + kd * (qdRef - qd);
  const aErrRaw = qdd - aIk;
  const aErrDead = Math.abs(num('SQC_STAGE2_AERR_DEAD', 2.0));
  const aErr = Math.abs(aErrRaw) < aErrDead ? 0 : aErrRaw;
  return { qRef, q, qd, qdRef, qdd, aIk, err: qRef - q, aErr, aErrRaw };
}

function footAuthority(w: World, side: 'l' | 'r'): FootAuthority {
  const f = sampleFootContact(w, side);
  const ai = w.body.dofByName(`foot_${side}`, 2);
  const ankleSat = ai >= 0 ? Math.abs(w.executor.ledger[ai]?.applied ?? 0) / Math.max(1, w.body.dofs[ai]!.tauMax) : 0;
  if (!f.contact) return { contact: false, copMarginX: 0, copMarginZ: 0, copMargin: 0, ankleSat };
  const copMarginX = Math.abs(f.copHalfX) - Math.abs(f.copXFiltered - f.footX);
  const copMarginZ = Math.abs(f.copHalfZ) - Math.abs(f.copZFiltered - f.footZ);
  return { contact: true, copMarginX, copMarginZ, copMargin: Math.min(copMarginX, copMarginZ), ankleSat };
}

export function detectStage2(w: World, ctl: Stage2DetectCtl): Stage2State {
  const a = accState(w);
  const dt = Math.max(1e-4, Math.min(0.05, w.clock - a.t || w.dt));
  a.t = w.clock;
  const comY = Math.max(0.3, ctl.sensors.com[1]!);
  const omega = Math.sqrt(9.81 / comY);
  const comX = ctl.sensors.com[0]!;
  const comZ = ctl.sensors.com[2]!;
  const comVX = ctl.sensors.comVel[0]!;
  const comVZ = ctl.sensors.comVel[2]!;
  const xcomX = comX + comVX / omega;
  const xcomZ = comZ + comVZ / omega;
  const fl = sampleFootContact(w, 'l');
  const fr = sampleFootContact(w, 'r');
  const wL = fl.contact ? Math.max(0, fl.fzFiltered) : 0;
  const wR = fr.contact ? Math.max(0, fr.fzFiltered) : 0;
  const wSum = wL + wR;
  const copX = wSum > 1e-6 ? (fl.copXFiltered * wL + fr.copXFiltered * wR) / wSum : 0;
  const copZ = wSum > 1e-6 ? (fl.copZFiltered * wL + fr.copZFiltered * wR) / wSum : 0;
  const authority = { l: footAuthority(w, 'l'), r: footAuthority(w, 'r') };
  const copMarginX = Math.min(
    authority.l.contact ? authority.l.copMarginX : Number.POSITIVE_INFINITY,
    authority.r.contact ? authority.r.copMarginX : Number.POSITIVE_INFINITY,
  );
  const copMarginZ = Math.min(
    authority.l.contact ? authority.l.copMarginZ : Number.POSITIVE_INFINITY,
    authority.r.contact ? authority.r.copMarginZ : Number.POSITIVE_INFINITY,
  );
  const copMargin = Math.min(copMarginX, copMarginZ);
  const ankleSat = Math.max(authority.l.ankleSat, authority.r.ankleSat);
  const l = { hip: one(w, 'l', 'hip', dt), knee: one(w, 'l', 'knee', dt), ankle: one(w, 'l', 'ankle', dt) };
  const r = { hip: one(w, 'r', 'hip', dt), knee: one(w, 'r', 'knee', dt), ankle: one(w, 'r', 'ankle', dt) };
  const disturbance = Math.hypot(xcomX - copX, xcomZ - copZ);
  const disturbanceNorm = disturbance / Math.max(0.01, (Number.isFinite(copMargin) ? copMargin : 0) + 0.05);
  const poseErrMax = Math.max(Math.abs(l.hip.err), Math.abs(l.knee.err), Math.abs(l.ankle.err), Math.abs(r.hip.err), Math.abs(r.knee.err), Math.abs(r.ankle.err));
  const poseTh = Math.abs(num('SQC_STAGE2_POSE_ERR', 0.12));
  const ankleTh = Math.abs(num('SQC_STAGE2_ANKLE_DIST', 0.04));
  const hipTh = Math.abs(num('SQC_STAGE2_HIP_DIST', 0.12));
  const satTh = Math.abs(num('SQC_STAGE2_ANKLE_SAT', 0.7));
  const trigger = ankleSat > satTh || disturbanceNorm > hipTh || poseErrMax > poseTh ? 'hip' : disturbanceNorm > ankleTh ? 'ankle' : 'none';
  return {
    l, r,
    hip: l.hip, knee: l.knee, ankle: l.ankle,
    comX, comZ, comVX, comVZ, xcomX, xcomZ, copX, copZ,
    copMarginX: Number.isFinite(copMarginX) ? copMarginX : 0,
    copMarginZ: Number.isFinite(copMarginZ) ? copMarginZ : 0,
    copMargin: Number.isFinite(copMargin) ? copMargin : 0,
    ankleSat, disturbance, disturbanceNorm, trigger, poseErrMax, authority,
  };
}
