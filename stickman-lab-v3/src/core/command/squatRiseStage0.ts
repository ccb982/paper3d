import type { World } from '../world';
import { sampleFootContact, type FootSensorReading } from '../servo/footContact';
import { estimateFootPose } from '../servo/footPose';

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
  /** [roll, yaw, pitch] 增量，由命令层叠加到 foot0/foot1/foot2。 */
  footTarget: [number, number, number];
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
}

const finite = (v: number, d = 0): number => Number.isFinite(v) ? v : d;

function gripOf(w: World, side: 'l' | 'r', fc: FootSensorReading): RiseFootGrip {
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
  const active = fc.contact && (!fc.flat
    || copMargin < Math.abs(num('SQR_STAGE0_TARGET_MARGIN', 0.02))
    || tilt > Math.abs(num('SQR_STAGE0_TARGET_TILT', 0.05))
    || frictionUse > 0.8);
  const cap = Math.abs(num('SQR_STAGE0_FOOT_CAP', 0.15));
  const gain = Math.abs(num('SQR_STAGE0_FOOT_GAIN', 0.30));
  const target: [number, number, number] = [0, 0, 0];
  const copCx = (finite(fc.supportMinX) + finite(fc.supportMaxX, finite(fc.supportMinX) + 0.1)) / 2;
  const copCz = (finite(fc.supportMinZ) + finite(fc.supportMaxZ, finite(fc.supportMinZ) + 0.2)) / 2;
  const copErrX = finite(fc.copXFiltered) - copCx;
  const copErrZ = finite(fc.copZFiltered) - copCz;
  const copGainX = Math.abs(num('SQR_STAGE0_COP_ROLL_GAIN', 0.10));
  const copGainZ = Math.abs(num('SQR_STAGE0_COP_PITCH_GAIN', 0.10));
  const footSlip = slip || frictionUse > 0.8;
  if (active) {
    target[0] = clamp(-gain * roll, -cap, cap);
    target[2] = clamp(-gain * pitch, -cap, cap);
  } else if (fc.contact) {
    // 预载：脚已经 flat 也先给一点抓地目标，不等 slip 才从 0 跳变。
    target[2] = clamp(num('SQR_STAGE0_PRELOAD_PITCH', 0.04), -cap, cap);
  }
  if (fc.contact && footSlip) {
    // CoP 反馈：CoP 偏前/偏侧时用踝 roll/pitch 把压力中心拉回支撑中心。
    target[0] = clamp(target[0] - copGainX * copErrX, -cap, cap);
    target[2] = clamp(target[2] - copGainZ * copErrZ, -cap, cap);
  }
  const marginDef = 1 - clamp(copMargin / 0.03, 0, 1);
  const activeWeight = active ? clamp(Math.max(marginDef, fc.flat ? 0 : 1), 0, 1) : 0;
  const preload = fc.contact ? clamp(num('SQR_STAGE0_GRIP_PRELOAD', 0.70), 0, 1) : 0;
  const targetWeight = fc.contact ? clamp(Math.max(preload, activeWeight, footSlip ? 1 : 0), 0, 1) : 0;
  const anchors = (globalThis as { __SQC_FOOT_ANCHOR?: Record<'l' | 'r', { err?: number }> }).__SQC_FOOT_ANCHOR;
  const anchorError = finite(anchors?.[side]?.err ?? 0);
  const cwcMargin = clamp(copMargin / Math.max(0.005, Math.abs(num('SQR_STAGE0_CWC_NORM', 0.03))), 0, 1);
  const copPermit = fc.contact && fc.flat && fc.copInside && copMargin >= Math.abs(num('SQR_STAGE0_COP_PERMIT', 0.005)) && frictionUse <= 1;
  return {
    side, contact: fc.contact, flat: fc.flat, gripOk, gripLevel: level,
    slip, frictionUse, footSpeed, footTilt: finite(fc.footTilt),
    copMargin, copInside: fc.copInside, cwcMargin, ankleReserve: clamp(copMargin, 0, 1),
    anchorError, footPoseBudget: fc.flat ? 1 : 0, copPermit, poseError: finite(fc.footTilt),
    gripState: level, footTarget: target, targetWeight,
  };
}

export function riseStage0(w: World): RiseStage0Out {
  const l = sampleFootContact(w, 'l');
  const r = sampleFootContact(w, 'r');
  const gripL = gripOf(w, 'l', l);
  const gripR = gripOf(w, 'r', r);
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
    wL: +gripL.targetWeight.toFixed(2), wR: +gripR.targetWeight.toFixed(2),
    copL: +l.copMarginNorm.toFixed(3), copR: +r.copMarginNorm.toFixed(3),
    comX: +out.comX.toFixed(4), comZ: +out.comZ.toFixed(4),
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
  });
  if (tr.length > 60000) tr.shift();
  return out;
}
