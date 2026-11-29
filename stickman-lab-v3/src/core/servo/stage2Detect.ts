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
  qdd: number;
  aIk: number;
  err: number;
  aErr: number;
}

export interface Stage2State {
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
  copMargin: number;
  ankleSat: number;
  disturbance: number;
  trigger: 'none' | 'ankle' | 'hip';
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

function one(w: World, side: 'l' | 'r', name: 'hip' | 'knee' | 'ankle', comY: number): JointAccError {
  const jointName = name === 'ankle' ? `foot_${side}` : `${name}_${side}`;
  const j = w.body.dofByName(jointName, 2);
  const q = j >= 0 ? w.body.dofs[j]!.angle : 0;
  const qd = j >= 0 ? w.body.dofs[j]!.vel : 0;
  const acc = (globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {};
  const qdd = name === 'hip' ? (acc.qddHip ?? 0) : name === 'knee' ? (acc.qddKnee ?? 0) : (acc.qddAnkle ?? 0);
  const ref = j >= 0 ? getLastPoseRefs(w).get(j)?.rad : undefined;
  const qRef = Number.isFinite(ref as number) ? ref as number : q;
  const kp = Math.abs(num('SQC_STAGE2_IK_KP', 120));
  const kd = Math.abs(num('SQC_STAGE2_IK_KD', 12));
  const aIk = kp * (qRef - q) - kd * qd;
  return { qRef, q, qd, qdd, aIk, err: qRef - q, aErr: qdd - aIk };
}

export function detectStage2(w: World, ctl: Stage2DetectCtl): Stage2State {
  const comY = Math.max(0.3, ctl.sensors.com[1]!);
  const omega = Math.sqrt(9.81 / comY);
  const comX = ctl.sensors.com[0]!;
  const comZ = ctl.sensors.com[2]!;
  const comVX = ctl.sensors.comVel[0]!;
  const comVZ = ctl.sensors.comVel[2]!;
  const xcomX = comX + comVX / omega;
  const xcomZ = comZ + comVZ / omega;
  const l = sampleFootContact(w, 'l');
  const r = sampleFootContact(w, 'r');
  const copX = l.contact || r.contact ? (l.contact ? l.copXFiltered : 0) * (l.contact ? l.fzFiltered : 0) + (r.contact ? r.copXFiltered : 0) * (r.contact ? r.fzFiltered : 0) : 0;
  const copZ = l.contact || r.contact ? (l.contact ? l.copZFiltered : 0) * (l.contact ? l.fzFiltered : 0) + (r.contact ? r.copZFiltered : 0) * (r.contact ? r.fzFiltered : 0) : 0;
  const denom = Math.max(1e-6, (l.contact ? l.fzFiltered : 0) + (r.contact ? r.fzFiltered : 0));
  const cop = { x: copX / denom, z: copZ / denom };
  const margin = Math.min(
    l.contact ? l.copHalfX - Math.abs(l.copXFiltered - l.footX) : 0,
    r.contact ? r.copHalfX - Math.abs(r.copXFiltered - r.footX) : 0,
  );
  const aiL = w.body.dofByName('foot_l', 2);
  const aiR = w.body.dofByName('foot_r', 2);
  const satL = aiL >= 0 ? Math.abs(w.executor.ledger[aiL]?.applied ?? 0) / Math.max(1, w.body.dofs[aiL]!.tauMax) : 0;
  const satR = aiR >= 0 ? Math.abs(w.executor.ledger[aiR]?.applied ?? 0) / Math.max(1, w.body.dofs[aiR]!.tauMax) : 0;
  const ankleSat = Math.max(satL, satR);
  const hip = one(w, 'l', 'hip', comY);
  const knee = one(w, 'l', 'knee', comY);
  const ankle = one(w, 'l', 'ankle', comY);
  const disturbance = Math.hypot(xcomX - cop.x, xcomZ - cop.z);
  const trigger = ankleSat > Math.abs(num('SQC_STAGE2_ANKLE_SAT', 0.7)) || disturbance > Math.abs(num('SQC_STAGE2_HIP_DIST', 0.12))
    ? 'hip'
    : disturbance > Math.abs(num('SQC_STAGE2_ANKLE_DIST', 0.04)) ? 'ankle' : 'none';
  return { hip, knee, ankle, comX, comZ, comVX, comVZ, xcomX, xcomZ, copX: cop.x, copZ: cop.z, copMargin: margin, ankleSat, disturbance, trigger };
}
