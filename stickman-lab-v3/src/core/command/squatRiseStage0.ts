import type { World } from '../world';
import { sampleFootContact, type FootSensorReading } from '../servo/footContact';
import { estimateFootPose } from '../servo/footPose';
import { FootWorldTarget } from '../servo/footWorldTarget';
import { AnkleComp } from '../servo/ankleComp';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export type RiseGripLevel = 'ok' | 'degraded' | 'lost';

export interface RiseFootGrip {
  side: 'l' | 'r';
  contact: boolean;
  flat: boolean;
  gripOk: boolean;
  gripLevel: RiseGripLevel;
  slip: boolean;
  frictionUse: number;
  footSpeed: number;
  footTilt: number;
  copMargin: number;
  copInside: boolean;
  cwcMargin: number;
  ankleReserve: number;
  anchorError: number;
  footPoseBudget: number;
  copPermit: boolean;
  poseError: number;
  gripState: 'ok' | 'degraded' | 'lost';
  /** [roll, yaw, pitch] CoP 微调增量（仅调试/叠加）。 */
  footTarget: [number, number, number];
  /** 由 FootAnkleModule 计算出的脚关节绝对目标（世界足姿保持）。 */
  footQRef: [number, number, number];
  footKp: [number, number, number];
  footKd: [number, number, number];
  targetWeight: number;
}

/** 起立专属 Stage0：接触/抓地/足姿命令输出，不改 squat stage0/court。 */
export interface RiseStage0Out {
  t: number;
  l: FootSensorReading;
  r: FootSensorReading;
  contactL: boolean;
  contactR: boolean;
  any: boolean;
  both: boolean;
  gripL: RiseFootGrip;
  gripR: RiseFootGrip;
  gripOkL: boolean;
  gripOkR: boolean;
  gripBoth: boolean;
  comX: number;
  comZ: number;
  mass: number;
  fzAct: number;
  loadRatio: number;
  supportScale: number;
}

const finite = (v: number, d = 0): number => Number.isFinite(v) ? v : d;

function gripOf(w: World, side: 'l' | 'r', fc: FootSensorReading, ank: { qRef: Float64Array; kp: Float64Array; kd: Float64Array }): RiseFootGrip {
  const pose = estimateFootPose(w, side);
  const fp = w.perception.feet[side === 'l' ? 0 : 1];
  const frictionUse = finite(fp?.frictionUse ?? 0);
  const footSpeed = finite(fc.footSpeed);
  const copMargin = finite(fc.copMarginNorm);
  const roll = finite(pose.worldRoll), pitch = finite(pose.worldPitch), tilt = finite(pose.worldTilt);
  const slip = !!fp?.slip || fc.state === 'slipping';
  const speedOk = footSpeed <= Math.abs(num('SQR_STAGE0_GRIP_SPEED', 0.25));
  const marginOk = copMargin >= Math.abs(num('SQR_STAGE0_COP_MIN', 0.005));
  const gripOk = fc.contact && fc.flat && frictionUse <= 1 && marginOk;
  const level: RiseGripLevel = !fc.contact || fc.state === 'airborne' ? 'lost' : gripOk ? 'ok' : 'degraded';
  const cap = Math.abs(num('SQR_STAGE0_FOOT_CAP', 0.35));
  const target: [number, number, number] = [0, 0, 0];
  // Stage1 决定支撑 CoP；Stage0 负责把实际 CoP 驱动到同一个目标，避免两层各管一个 CoP。
  const st1 = (globalThis as { __SQC_RISE_SUPPORT?: { copL?: number; copR?: number; copZL?: number; copZR?: number } }).__SQC_RISE_SUPPORT;
  const desX = side === 'l' ? st1?.copL : st1?.copR;
  const desZ = side === 'l' ? st1?.copZL : st1?.copZR;
  const copCx = Number.isFinite(desX) ? Number(desX)
    : (finite(fc.supportMinX) + finite(fc.supportMaxX, finite(fc.supportMinX) + 0.1)) / 2;
  const copCz = Number.isFinite(desZ) ? Number(desZ)
    : (finite(fc.supportMinZ) + finite(fc.supportMaxZ, finite(fc.supportMinZ) + 0.2)) / 2;
  const copErrX = finite(fc.copXFiltered) - copCx;
  const copErrZ = finite(fc.copZFiltered) - copCz;
  const copGainX = Math.abs(num('SQR_STAGE0_COP_ROLL_GAIN', 2.0));
  const copGainZ = Math.abs(num('SQR_STAGE0_COP_PITCH_GAIN', 2.0));
  const footSlip = slip || frictionUse > 0.8;
  if (fc.contact) {
    // Stage0 负责抓地：世界足姿由 FootAnkleModule 保持；这里只叠 CoP 微调。
    const copDead = Math.abs(num('SQR_STAGE0_COP_DEAD', 0.003));
    const copSign = num('SQR_STAGE0_COP_SIGN', 1) >= 0 ? 1 : -1;
    if (Math.abs(copErrX) > copDead) target[2] = clamp(copSign * copGainZ * copErrX, -cap, cap);
    if (Math.abs(copErrZ) > copDead) target[0] = clamp(copSign * copGainX * copErrZ, -cap, cap);
  }
  const targetWeight = fc.contact ? 1 : 0;
  const footQRef: [number, number, number] = [0, 0, 0];
  const footKp: [number, number, number] = [0, 0, 0];
  const footKd: [number, number, number] = [0, 0, 0];
  for (const ax of [0, 1, 2] as const) {
    const i = w.body.dofByName(`foot_${side}`, ax);
    const add = ax === 0 ? target[0] : ax === 2 ? target[2] : 0;
    footQRef[ax] = i >= 0 ? finite(ank.qRef[i]!) + add : 0;
    footKp[ax] = i >= 0 ? finite(ank.kp[i]!) : 0;
    footKd[ax] = i >= 0 ? finite(ank.kd[i]!) : 0;
  }
  const anchors = (globalThis as { __SQC_FOOT_ANCHOR?: Record<'l' | 'r', { err?: number }> }).__SQC_FOOT_ANCHOR;
  const anchorError = finite(anchors?.[side]?.err ?? 0);
  const cwcMargin = clamp(copMargin / Math.max(0.005, Math.abs(num('SQR_STAGE0_CWC_NORM', 0.03))), 0, 1);
  const copPermit = fc.contact && fc.flat && fc.copInside && copMargin >= Math.abs(num('SQR_STAGE0_COP_PERMIT', 0.005)) && frictionUse <= 1;
  return {
    side, contact: fc.contact, flat: fc.flat, gripOk, gripLevel: level,
    slip, frictionUse, footSpeed, footTilt: finite(fc.footTilt),
    copMargin, copInside: fc.copInside, cwcMargin, ankleReserve: clamp(copMargin, 0, 1),
    anchorError, footPoseBudget: fc.flat ? 1 : 0, copPermit, poseError: finite(fc.footTilt),
    gripState: level, footTarget: target, footQRef, footKp, footKd, targetWeight,
  };
}

interface RiseFootModule { runId: number; fw: FootWorldTarget; ac: AnkleComp; lastT: number; loadScale: number }
const _footModules = new WeakMap<World, RiseFootModule>();
export function riseStage0(w: World): RiseStage0Out {
  const runId = Number((globalThis as { __SQC_RISE_RUN?: number }).__SQC_RISE_RUN ?? 0);
  let fm = _footModules.get(w);
  if (!fm || fm.runId !== runId) {
    fm = { runId, fw: new FootWorldTarget(), ac: new AnkleComp(w.body.dofs.length), lastT: w.clock, loadScale: 1 };
    _footModules.set(w, fm);
  }
  const ank = fm.ac.step(w, fm.fw);
  const l = sampleFootContact(w, 'l');
  const r = sampleFootContact(w, 'r');
  // 接触力闭环放在 Stage0：用实测总 fz 直接产生 supportScale；Stage1 只执行支撑力。
  const mg0 = Math.max(1, w.sk.massTotal * 9.81);
  const dt0 = Math.max(1e-4, w.clock - fm.lastT);
  fm.lastT = w.clock;
  const fzAct0 = l.fzFiltered + r.fzFiltered;
  const loadRatio0 = fzAct0 / mg0;
  const loadKi0 = Math.abs(num('SQR_STAGE0_LOAD_I', 2.0));
  const loadRate0 = Math.abs(num('SQR_STAGE0_LOAD_SCALE_RATE', 6.0));
  // 无接触时必须冻结/回收，否则离地后 fzAct=0 会把 scale 一路积分到 2.0，
  // 恢复接触时按 2 倍支撑前馈蹬飞。
  if (l.contact || r.contact) {
    const dScale0 = clamp((loadKi0 * (mg0 - fzAct0) / mg0) * dt0, -loadRate0 * dt0, loadRate0 * dt0);
    fm.loadScale = clamp(fm.loadScale + dScale0, 0.5, 2.0);
  } else {
    fm.loadScale = clamp(fm.loadScale + clamp(1 - fm.loadScale, -loadRate0 * dt0, loadRate0 * dt0), 0.5, 2.0);
  }
  const gripL = gripOf(w, 'l', l, ank);
  const gripR = gripOf(w, 'r', r, ank);
  let m = 0, cx = 0, cz = 0;
  for (const rb of w.body.bodies) {
    const c = rb.worldCom();
    const mm = rb.mass();
    m += mm; cx += mm * c.x; cz += mm * c.z;
  }
  const out: RiseStage0Out = {
    t: +w.clock.toFixed(3),
    l, r,
    contactL: l.contact, contactR: r.contact,
    any: l.contact || r.contact, both: l.contact && r.contact,
    gripL, gripR,
    gripOkL: gripL.gripOk, gripOkR: gripR.gripOk, gripBoth: gripL.gripOk && gripR.gripOk,
    comX: m > 1e-9 ? finite(cx / m) : 0,
    comZ: m > 1e-9 ? finite(cz / m) : 0,
    mass: Math.max(1, m),
    fzAct: fzAct0,
    loadRatio: loadRatio0,
    supportScale: fm.loadScale,
  };
  (globalThis as { __SQC_RISE_STAGE0?: unknown }).__SQC_RISE_STAGE0 = {
    t: out.t, contactL: out.contactL ? 1 : 0, contactR: out.contactR ? 1 : 0,
    fzL: +l.fzFiltered.toFixed(0), fzR: +r.fzFiltered.toFixed(0),
    gripL: gripL.gripOk ? 1 : 0, gripR: gripR.gripOk ? 1 : 0,
    levelL: gripL.gripLevel, levelR: gripR.gripLevel,
    flatL: gripL.flat ? 1 : 0, flatR: gripR.flat ? 1 : 0,
    slipL: gripL.slip ? 1 : 0, slipR: gripR.slip ? 1 : 0,
    muL: +gripL.frictionUse.toFixed(2), muR: +gripR.frictionUse.toFixed(2),
    tgtL: gripL.footTarget.map((v) => +v.toFixed(3)), tgtR: gripR.footTarget.map((v) => +v.toFixed(3)),
    qL: gripL.footQRef.map((v) => +v.toFixed(3)), qR: gripR.footQRef.map((v) => +v.toFixed(3)),
    wL: +gripL.targetWeight.toFixed(2), wR: +gripR.targetWeight.toFixed(2),
    copL: +l.copMarginNorm.toFixed(3), copR: +r.copMarginNorm.toFixed(3),
    comX: +out.comX.toFixed(4), comZ: +out.comZ.toFixed(4),
    fzAct: +out.fzAct.toFixed(0), loadRatio: +out.loadRatio.toFixed(3), supportScale: +out.supportScale.toFixed(3),
  };
  const g = globalThis as unknown as { __SQC_RISE_STAGE0_TRAIL?: Array<Record<string, unknown>> };
  const tr = g.__SQC_RISE_STAGE0_TRAIL ?? (g.__SQC_RISE_STAGE0_TRAIL = []);
  tr.push({
    t: out.t, cL: out.contactL ? 1 : 0, cR: out.contactR ? 1 : 0,
    gL: gripL.gripOk ? 1 : 0, gR: gripR.gripOk ? 1 : 0,
    flatL: gripL.flat ? 1 : 0, flatR: gripR.flat ? 1 : 0,
    slipL: gripL.slip ? 1 : 0, slipR: gripR.slip ? 1 : 0,
    t0L: +gripL.footTarget[0].toFixed(3), t2L: +gripL.footTarget[2].toFixed(3),
    t0R: +gripR.footTarget[0].toFixed(3), t2R: +gripR.footTarget[2].toFixed(3),
    wL: +gripL.targetWeight.toFixed(2), wR: +gripR.targetWeight.toFixed(2),
    vL: +gripL.footSpeed.toFixed(3), vR: +gripR.footSpeed.toFixed(3),
    stL: l.state, stR: r.state, tiltL: +gripL.footTilt.toFixed(3), tiltR: +gripR.footTilt.toFixed(3),
    muL: +gripL.frictionUse.toFixed(2), muR: +gripR.frictionUse.toFixed(2),
    copL: +l.copMarginNorm.toFixed(3), copR: +r.copMarginNorm.toFixed(3),
    fzL: +l.fzFiltered.toFixed(0), fzR: +r.fzFiltered.toFixed(0),
    comX: +out.comX.toFixed(4), comZ: +out.comZ.toFixed(4),
    footZL: +l.footZ.toFixed(4), footZR: +r.footZ.toFixed(4),
    footYL: +l.footY.toFixed(4), footYR: +r.footY.toFixed(4),
    h0L: +(w.body.dofs[w.body.dofByName('hip_l', 0)]?.angle ?? 0).toFixed(4),
    h0R: +(w.body.dofs[w.body.dofByName('hip_r', 0)]?.angle ?? 0).toFixed(4),
    copXfL: +finite(l.copXFiltered).toFixed(4), copZfL: +finite(l.copZFiltered).toFixed(4),
    copXfR: +finite(r.copXFiltered).toFixed(4), copZfR: +finite(r.copZFiltered).toFixed(4),
  });
  if (tr.length > 60000) tr.shift();
  return out;
}
