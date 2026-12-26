import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { SupportCapabilitySnapshot } from '../servo/supportCapability';
import type { StepPlan } from './walkStepPlan';

/**
 * 行走命令层 · 落点规划（纯函数、只读输入）
 *
 * 顺序：先由当前 COM 状态 + 已分配 CoP 分段解析推进到触地，再用捕获点/制动距离
 * 把剩余动量转成落点修正，最后投影到腿长/支撑能力允许的可行域。
 */

export const GRAVITY = 9.81;
const clampN = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export interface ComState2 {
  x: number;
  z: number;
  vx: number;
  vz: number;
}

export interface PlanarPoint {
  x: number;
  z: number;
}

/** 恒定 CoP 的 LIPM 解析推进：ẍ = ω²(x - p)，ω = √(g/h)。 */
export function advanceLipm(state: ComState2, cop: PlanarPoint, omega: number, dt: number): ComState2 {
  if (!(dt > 0) || !Number.isFinite(omega) || omega <= 0) return { ...state };
  const c = Math.cosh(omega * dt);
  const s = Math.sinh(omega * dt);
  return {
    x: cop.x + (state.x - cop.x) * c + (state.vx / omega) * s,
    z: cop.z + (state.z - cop.z) * c + (state.vz / omega) * s,
    vx: omega * (state.x - cop.x) * s + state.vx * c,
    vz: omega * (state.z - cop.z) * s + state.vz * c,
  };
}

/** 倒立摆从速度 v 制动到 0 所需的有符号水平距离 d(v,h) = v·√(h/g + v²/(4g²))。 */
export function brakingDistance(v: number, h: number, g = GRAVITY): number {
  if (!Number.isFinite(v)) return 0;
  const t = Math.sqrt(Math.max(0, h / g) + (v * v) / (4 * g * g));
  return v * t;
}

export interface FootholdPrediction {
  omega: number;
  touchdown: ComState2;
  xcomTouchdown: PlanarPoint;
  nominalTouchdown: { x: number; z: number; vx: number; vz: number };
  terminal: ComState2;
  brakingAtTouchdown: number;
  nominalBrakingAtTouchdown: number;
  deltaX: number;
  correctionX: number;
  captureOffsetX: number;
  captureOffsetZ: number;
  nextCatchMarginX: number;
  lateralMarginZ: number;
  feasible: boolean;
  reasons: string[];
}

export interface FootholdPlanResult {
  plan: StepPlan;
  prediction: FootholdPrediction;
}

export interface CruiseTouchdownPredictInput {
  com: ComState2;
  comY: number;
  remaining: number;
  vRefStart: number;
  vRefEnd: number;
  aRef: number;
  velocityGain: number;
  copMinX: number;
  copMaxX: number;
  nominalZ?: number;
  nominalVZ?: number;
  maxAccel?: number;
}

/**
 * 前向触地预测：按引擎真实的前向速度跟踪律（aCmd = aRef + kv(vRef - v)）在支撑
 * 鞋底 CoP 可行域内积分 LIPM。恒定 CoP 开环推进在摆动期会指数发散（初始 5cm 偏差
 * 在 0.8s 摆动后放大成 0.5m 的落点），闭环绕过这一点且自动计入 CoP 饱和导致的制动。
 */
export function predictCruiseTouchdown(inp: CruiseTouchdownPredictInput): ComState2 {
  const h = Math.max(0.3, inp.comY);
  const omega = Math.sqrt(GRAVITY / h);
  const r = Math.max(0, inp.remaining);
  const z = inp.nominalZ ?? inp.com.z;
  const vz = inp.nominalVZ ?? inp.com.vz;
  if (r < 1e-4) return { x: inp.com.x, z, vx: inp.com.vx, vz };
  const n = Math.max(8, Math.min(80, Math.ceil(r / 0.02)));
  const dt = r / n;
  const pLo = Math.min(inp.copMinX, inp.copMaxX);
  const pHi = Math.max(inp.copMinX, inp.copMaxX);
  const aMax = Math.max(0.2, inp.maxAccel ?? 1.4);
  let x = inp.com.x, vx = inp.com.vx;
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n;
    const vRef = inp.vRefStart + (inp.vRefEnd - inp.vRefStart) * u;
    const aCmd = clampN(inp.aRef + inp.velocityGain * (vRef - vx), -aMax, aMax);
    const p = clampN(x - aCmd / (omega * omega), pLo, pHi);
    const a = omega * omega * (x - p);
    vx += a * dt;
    x += vx * dt;
  }
  return { x, z, vx, vz };
}

export interface CruiseFootholdInput {
  side: SingleLegSide;
  stanceSide: SingleLegSide;
  stance: { x: number; z: number; yaw: number };
  com: ComState2;
  comY: number;
  copSwing: PlanarPoint;
  copTransfer: PlanarPoint;
  remaining: number;
  transferTime: number;
  swingTime: number;
  /** 同一触地时刻的名义 COM 状态（由步态时钟/速度参考给出；用于速度参考与诊断） */
  nominalTouchdown: { x: number; z: number; vx: number; vz: number };
  minLead: number;
  maxLead: number;
  laneZ: number;
  footHalfX?: number;
  footHalfZ?: number;
  nextStepLead?: number;
  capability?: SupportCapabilitySnapshot;
  /** 相对触地 COM 的腿部可达包络（前后），防止支撑脚已越过 COM 时继续被推着前伸。 */
  frontReach?: number;
  backReach?: number;
  /** 触地捕获点相对脚中心的余量与速度误差增益。 */
  captureMargin?: number;
  speedGain?: number;
  desiredVX?: number;
  /** 由 predictCruiseTouchdown 给出的闭环触地预测；缺省时退回开环 LIPM 推进。 */
  predictedTouchdown?: ComState2;
  /** 当前横向 COM 参考（z/vz）与闭环衰减系数：用于横向捕获点落点修正。 */
  lateralNow?: { z: number; vz: number };
  lateralDecay?: number;
  lateralPlaceGain?: number;
  maxLateralShift?: number;
}

function footCapGate(
  side: SingleLegSide,
  capability?: SupportCapabilitySnapshot,
): { gate: number; strideScale: number; copEdge: number; friction: number; torque: number } {
  const f = capability?.feet[side === 'l' ? 0 : 1];
  if (!f) return { gate: 1, strideScale: 1, copEdge: 1, friction: 1, torque: 1 };
  const copEdge = clampN(f.copEdge / 0.02, 0, 1);
  const friction = clampN(f.frictionHeadroom, 0, 1);
  const torque = clampN(f.torqueHeadroom, 0, 1);
  const capture = clampN(0.5 + 0.5 * (f.captureHeadroom / 0.02), 0.5, 1);
  return {
    gate: 0.35 + 0.65 * Math.min(copEdge, friction, torque),
    strideScale: clampN(Math.min(friction, torque, capture), 0.4, 1),
    copEdge, friction, torque,
  };
}

/** 正常巡航单步落点：名义步量 + 触地 COM 位移/制动距离修正 + 可行域投影。 */
export function planCruiseFoothold(inp: CruiseFootholdInput): FootholdPlanResult {
  const h = Math.max(0.3, inp.comY);
  const omega = Math.sqrt(GRAVITY / h);
  const touchdown = inp.predictedTouchdown ?? advanceLipm(inp.com, inp.copSwing, omega, inp.remaining);
  const dTD = brakingDistance(touchdown.vx, h);
  const dNom = brakingDistance(inp.nominalTouchdown.vx, h);
  const halfX = Math.max(0.05, inp.footHalfX ?? 0.10);
  const halfZ = Math.max(0.03, inp.footHalfZ ?? 0.055);
  const g = footCapGate(inp.stanceSide, inp.capability);
  // 根因：落点必须以「触地时 COM 的捕获点」为锚，而不是以支撑脚 + 固定 minLead 为锚。
  // 一旦支撑脚已越过 COM，旧下限 stance+minLead 会强迫下一步继续前伸，形成越落越远/
  // 越走越向后倒的正反馈（支撑脚整个在 COM 前方，CoP 只能加速倒立摆后倒）。
  const xiX = touchdown.x + touchdown.vx / omega;
  const xiZTd = touchdown.z + touchdown.vz / omega;
  // 横向捕获点落点修正：正常 COM 横向误差若只靠窄支撑区内的 CoP 去拉，会越走越偏；
  // 让本步落脚线朝预测触地捕获点偏移（有界），下一步再自然回 lane。
  let xiZ = xiZTd;
  let lateralCorr = 0;
  let targetZ = inp.laneZ;
  if (inp.lateralNow && inp.predictedTouchdown) {
    const xiNow = inp.com.z + inp.com.vz / omega;
    const xiDesNow = inp.lateralNow.z + inp.lateralNow.vz / omega;
    const decay = clampN(inp.lateralDecay ?? Math.exp(-1.4 * inp.remaining), 0, 1);
    const xiPred = xiZTd + (xiNow - xiDesNow) * decay;
    const gain = inp.lateralPlaceGain ?? 1;
    const maxShift = Math.max(0, inp.maxLateralShift ?? 0.08);
    lateralCorr = clampN(gain * (xiPred - xiZTd), -maxShift, maxShift);
    targetZ = inp.laneZ + lateralCorr;
    xiZ = xiPred;
  }
  const vDes = inp.desiredVX ?? inp.nominalTouchdown.vx;
  const captureMargin = inp.captureMargin ?? 0.018;
  // 名义步幅用于诊断与 transfer CoP 参考，不再并行运行一套独立落点规划。
  const nominalStepLead = Math.max(0, vDes * (inp.swingTime + inp.transferTime) * 0.5);
  const nominalFootX = inp.stance.x + nominalStepLead;
  const speedGain = inp.speedGain ?? 0.18;
  const maxBias = halfX * 0.55;
  const biasX = clampN((captureMargin + speedGain * (touchdown.vx - vDes)) * g.gate, -maxBias, maxBias);
  const rawX = xiX + biasX;
  // 可达包络同时受摆动腿（相对触地 COM）与步长上限约束；允许向后追脚（负步长）把 COM 接回来。
  const frontReach = Math.max(0.05, inp.frontReach ?? 0.30);
  const backReach = Math.max(0.05, inp.backReach ?? 0.22);
  const reachMin = Math.max(inp.stance.x - backReach, touchdown.x - backReach);
  const reachMax = Math.min(inp.stance.x + inp.maxLead, touchdown.x + frontReach);
  const reasons: string[] = [];
  let x = clampN(rawX, Math.min(reachMin, reachMax), reachMax);
  if (rawX < reachMin - 1e-4) reasons.push('reach-min');
  if (rawX > reachMax + 1e-4) reasons.push('reach-max');
  if (reachMin > reachMax + 1e-4) reasons.push('reach-conflict');
  const nextLead = Math.max(inp.minLead, inp.nextStepLead ?? (x - inp.stance.x));
  const transferCop = { x: inp.copTransfer.x, z: inp.copTransfer.z };
  const terminal = advanceLipm(touchdown, transferCop, omega, inp.transferTime);
  const nextTD = advanceLipm(terminal, { x, z: inp.laneZ }, omega, inp.swingTime);
  const xiNextX = nextTD.x + nextTD.vx / omega;
  const nextCatchMarginX = (x + nextLead + halfX) - xiNextX;
  if (nextCatchMarginX < -0.005) reasons.push('next-catch');
  const hardReasons = reasons.some((r) => r === 'reach-min' || r === 'reach-max' || r === 'reach-conflict');
  const captureOffsetX = xiX - x;
  const captureOffsetZ = xiZ - targetZ;
  const lateralMarginZ = halfZ - Math.abs(captureOffsetZ);

  const yaw = inp.stance.yaw;
  const fx = Math.cos(yaw), fz = -Math.sin(yaw), lx = -fz, lz = fx;
  const dx = x - inp.stance.x, dz = targetZ - inp.stance.z;
  const plan: StepPlan = {
    side: inp.side,
    kind: 'cruise',
    forward: dx * fx + dz * fz,
    lateral: dx * lx + dz * lz,
    targetX: x,
    targetZ,
    yaw: 0,
    maxFeedback: 0.025,
    comPlan: {
      mode: 'dynamic',
      comX: inp.com.x,
      xcomX: xiX,
      omega,
      leadOldCalibrated: nominalStepLead,
      leadDynamic: x - inp.stance.x,
      leadCalibratedMin: inp.minLead,
      leadCalibratedMax: inp.maxLead,
      leadUsed: x - inp.stance.x,
      deltaDynamicVsCalibrated: x - inp.stance.x - nominalStepLead,
      source: 'foothold',
      predictedTouchdownX: touchdown.x,
      predictedVelocityX: touchdown.vx,
      nominalTouchdownX: inp.nominalTouchdown.x,
      nominalVelocityX: inp.nominalTouchdown.vx,
      brakingDistance: dTD,
      nominalBrakingDistance: dNom,
      deltaX: (touchdown.x - inp.nominalTouchdown.x) + (dTD - dNom),
      correctionX: x - nominalFootX,
      capturePointX: xiX,
      capturePointZ: xiZ,
      lateralCorrectionZ: lateralCorr,
      nextCatchMarginX,
      lateralMarginZ,
      capabilityGate: g.gate,
      strideScale: g.strideScale,
      feasible: !hardReasons,
      reasons,
    },
  };
  return {
    plan,
    prediction: {
      omega,
      touchdown,
      xcomTouchdown: { x: xiX, z: xiZ },
      nominalTouchdown: inp.nominalTouchdown,
      terminal,
      brakingAtTouchdown: dTD,
      nominalBrakingAtTouchdown: dNom,
      deltaX: (touchdown.x - inp.nominalTouchdown.x) + (dTD - dNom),
      correctionX: x - nominalFootX,
      captureOffsetX,
      captureOffsetZ,
      nextCatchMarginX,
      lateralMarginZ,
      feasible: !hardReasons,
      reasons,
    },
  };
}

export interface StopFootholdInput {
  side: SingleLegSide;
  stanceSide: SingleLegSide;
  stance: { x: number; z: number; yaw: number };
  swingYaw?: number;
  com: ComState2;
  comY: number;
  remaining: number;
  copSwing: PlanarPoint;
  minLead: number;
  maxLead: number;
  laneZ: number;
  targetWidth: number;
  widthAxisYaw?: number;
  footHalfX?: number;
  footHalfZ?: number;
  stanceFootHalfX?: number;
  stanceFootHalfZ?: number;
  stopMargin?: number;
  capability?: SupportCapabilitySnapshot;
  nominalFoot?: { x: number; z: number };
  maxLateralShift?: number;
  frontReach?: number;
  backReach?: number;
}

export interface StopFootholdResult {
  plan: StepPlan;
  prediction: FootholdPrediction;
  stopFeasible: boolean;
  alignCovered: boolean;
  hull: { minX: number; maxX: number; minZ: number; maxZ: number };
}

/** 停止步落点：并排对齐与制动支撑同时求解，保证触地捕获点在双支撑凸包内。 */
export function planStopFoothold(inp: StopFootholdInput): StopFootholdResult {
  const h = Math.max(0.3, inp.comY);
  const omega = Math.sqrt(GRAVITY / h);
  const touchdown = advanceLipm(inp.com, inp.copSwing, omega, inp.remaining);
  const xiX = touchdown.x + touchdown.vx / omega;
  const xiZ = touchdown.z + touchdown.vz / omega;
  const halfX = Math.max(0.05, inp.footHalfX ?? 0.10);
  const halfZ = Math.max(0.03, inp.footHalfZ ?? 0.055);
  const stanceHalfX = Math.max(0.05, inp.stanceFootHalfX ?? halfX);
  const stanceHalfZ = Math.max(0.03, inp.stanceFootHalfZ ?? halfZ);
  const margin = Math.max(0, inp.stopMargin ?? 0.010);
  const yawH = inp.widthAxisYaw ?? inp.stance.yaw;
  const fxH = Math.cos(yawH), fzH = -Math.sin(yawH), lxH = -fzH, lzH = fxH;
  const sg = inp.side === 'l' ? 1 : -1;
  // 制动结束时 COM/XCoM 通常已在支撑脚前方；并排对齐若把新脚放回支撑脚同 x，
  // 两脚中心会落在 COM 后方，hold 中心误差过大、脚趾 CoP 饱和后前倒。
  // 让新脚朝预测捕获点前移一部分（最多 10cm 的分腿制动站姿），把 COM 夹在两脚之间。
  const stanceFwd = inp.stance.x * fxH + inp.stance.z * fzH;
  const xiFwd = xiX * fxH + xiZ * fzH;
  const alignFwd = clampN((xiFwd - stanceFwd) * 0.5, -0.02, 0.10);
  const alignX = inp.stance.x + fxH * alignFwd + lxH * sg * inp.targetWidth;
  const alignZ = inp.stance.z + fzH * alignFwd + lzH * sg * inp.targetWidth;
  const hullOf = (x: number, z: number) => ({
    minX: Math.min(inp.stance.x - stanceHalfX, x - halfX),
    maxX: Math.max(inp.stance.x + stanceHalfX, x + halfX),
    minZ: Math.min(inp.stance.z - stanceHalfZ, z - halfZ),
    maxZ: Math.max(inp.stance.z + stanceHalfZ, z + halfZ),
  });
  const inside = (hull: { minX: number; maxX: number; minZ: number; maxZ: number }): boolean =>
    xiX >= hull.minX + margin && xiX <= hull.maxX - margin
    && xiZ >= hull.minZ + margin && xiZ <= hull.maxZ - margin;
  const alignHull = hullOf(alignX, alignZ);
  const alignCovered = inside(alignHull);
  const reasons: string[] = [];
  let x: number, z: number, kind: StepPlan['kind'];
  if (alignCovered) {
    kind = 'align';
    x = alignX;
    z = alignZ;
  } else {
    kind = 'brake';
    const frontReach = Math.max(0.05, inp.frontReach ?? 0.30);
    const backReach = Math.max(0.05, inp.backReach ?? 0.22);
    const reachMin = Math.max(inp.stance.x - backReach, touchdown.x - backReach);
    const reachMax = Math.min(inp.stance.x + inp.maxLead, touchdown.x + frontReach);
    const xNeed = xiX + margin - halfX;
    if (xNeed > reachMax + 1e-4) reasons.push('brake-reach');
    x = clampN(Math.max(xNeed, reachMin), Math.min(reachMin, reachMax), reachMax);
    const maxLat = Math.max(0.02, inp.maxLateralShift ?? 0.08);
    let zWant = inp.laneZ;
    for (let i = 0; i < 3; i++) {
      const h0 = hullOf(x, zWant);
      if (xiZ > h0.maxZ - margin) {
        zWant = clampN(zWant + (xiZ + margin - h0.maxZ), inp.laneZ - maxLat, inp.laneZ + maxLat);
      } else if (xiZ < h0.minZ + margin) {
        zWant = clampN(zWant - (h0.minZ + margin - xiZ), inp.laneZ - maxLat, inp.laneZ + maxLat);
      } else break;
    }
    z = zWant;
    if (xiX < Math.min(inp.stance.x - stanceHalfX, x - halfX) + margin) reasons.push('behind-support');
  }
  const hull = hullOf(x, z);
  const covered = inside(hull);
  if (kind === 'brake' && !covered) reasons.push('capture-not-covered');
  const captureOffsetX = xiX - x;
  const captureOffsetZ = xiZ - z;
  const lateralMarginZ = Math.min(xiZ - (hull.minZ + margin), (hull.maxZ - margin) - xiZ);
  const yaw = inp.stance.yaw;
  const fx = Math.cos(yaw), fz = -Math.sin(yaw), lx = -fz, lz = fx;
  const dx = x - inp.stance.x, dz = z - inp.stance.z;
  const swingYaw = inp.swingYaw ?? inp.stance.yaw;
  const yawDelta = kind === 'align' ? wrap(inp.stance.yaw - swingYaw) : 0;
  const nominal = inp.nominalFoot ?? { x: alignX, z: alignZ };
  const plan: StepPlan = {
    side: inp.side,
    kind,
    forward: dx * fx + dz * fz,
    lateral: dx * lx + dz * lz,
    targetX: x,
    targetZ: z,
    yaw: yawDelta,
    maxFeedback: 0.02,
    comPlan: {
      mode: 'dynamic',
      comX: inp.com.x,
      xcomX: xiX,
      omega,
      leadOldCalibrated: nominal.x - inp.stance.x,
      leadDynamic: x - inp.stance.x,
      leadCalibratedMin: inp.minLead,
      leadCalibratedMax: inp.maxLead,
      leadUsed: x - inp.stance.x,
      deltaDynamicVsCalibrated: x - nominal.x,
      source: 'stop',
      predictedTouchdownX: touchdown.x,
      predictedVelocityX: touchdown.vx,
      nominalTouchdownX: touchdown.x,
      nominalVelocityX: touchdown.vx,
      brakingDistance: brakingDistance(touchdown.vx, h),
      nominalBrakingDistance: brakingDistance(touchdown.vx, h),
      deltaX: 0,
      correctionX: x - nominal.x,
      capturePointX: xiX,
      capturePointZ: xiZ,
      nextCatchMarginX: 0,
      lateralMarginZ,
      feasible: reasons.length === 0,
      reasons,
    },
  };
  const prediction: FootholdPrediction = {
    omega,
    touchdown,
    xcomTouchdown: { x: xiX, z: xiZ },
    nominalTouchdown: { x: touchdown.x, z: touchdown.z, vx: touchdown.vx, vz: touchdown.vz },
    terminal: touchdown,
    brakingAtTouchdown: brakingDistance(touchdown.vx, h),
    nominalBrakingAtTouchdown: brakingDistance(touchdown.vx, h),
    deltaX: 0,
    correctionX: x - nominal.x,
    captureOffsetX,
    captureOffsetZ,
    nextCatchMarginX: 0,
    lateralMarginZ,
    feasible: reasons.length === 0,
    reasons,
  };
  return { plan, prediction, stopFeasible: reasons.length === 0 && covered, alignCovered, hull };
}
