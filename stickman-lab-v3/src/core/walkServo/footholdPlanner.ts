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
  /** 同一触地时刻的名义状态（由步态时钟/速度参考给出） */
  nominalTouchdown: { x: number; z: number; vx: number; vz: number };
  /** 名义落点（未叠加 COM 动量修正前） */
  nominalFoot: { x: number; z: number };
  minLead: number;
  maxLead: number;
  laneZ: number;
  correctionGain?: number;
  maxCorrection?: number;
  footHalfX?: number;
  footHalfZ?: number;
  nextStepLead?: number;
  capability?: SupportCapabilitySnapshot;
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
  const touchdown = advanceLipm(inp.com, inp.copSwing, omega, inp.remaining);
  const dTD = brakingDistance(touchdown.vx, h);
  const dNom = brakingDistance(inp.nominalTouchdown.vx, h);
  const reachMin = inp.stance.x + inp.minLead;
  const g = footCapGate(inp.stanceSide, inp.capability);
  // 支撑能力不足时缩步幅会让 COM 越落点越远（正反馈）；能力门控只缩放残差修正，
  // 可达包络仍用名义最大步幅，由 CoP/速度门控负责减速与制动。
  const reachMax = inp.stance.x + inp.maxLead;
  const halfX = Math.max(0.05, inp.footHalfX ?? 0.10);
  const halfZ = Math.max(0.03, inp.footHalfZ ?? 0.055);
  const maxCorr = Math.max(0, inp.maxCorrection ?? 0.12);
  const gain = inp.correctionGain ?? 1;
  const rawDelta = (touchdown.x - inp.nominalTouchdown.x) + (dTD - dNom);
  const correction = clampN(rawDelta * gain * g.gate, -maxCorr, maxCorr);
  const rawX = inp.nominalFoot.x + correction;
  const reasons: string[] = [];
  let x = clampN(rawX, reachMin, reachMax);
  if (rawX < reachMin - 1e-4) reasons.push('reach-min');
  if (rawX > reachMax + 1e-4) reasons.push('reach-max');
  const xiX = touchdown.x + touchdown.vx / omega;
  const xiZ = touchdown.z + touchdown.vz / omega;
  const nextLead = Math.max(inp.minLead, inp.nextStepLead ?? (inp.nominalFoot.x - inp.stance.x));
  const transferCop = {
    x: inp.copTransfer.x + (x - inp.nominalFoot.x) * 0.5,
    z: inp.copTransfer.z,
  };
  const terminal = advanceLipm(touchdown, transferCop, omega, inp.transferTime);
  const nextTD = advanceLipm(terminal, { x, z: inp.laneZ }, omega, inp.swingTime);
  const xiNextX = nextTD.x + nextTD.vx / omega;
  const nextCatchMarginX = (x + nextLead + halfX) - xiNextX;
  if (nextCatchMarginX < -0.005) reasons.push('next-catch');
  const hardReasons = reasons.some((r) => r === 'reach-min' || r === 'reach-max');
  const captureOffsetX = xiX - x;
  const captureOffsetZ = xiZ - inp.laneZ;
  const lateralMarginZ = halfZ - Math.abs(captureOffsetZ);

  const yaw = inp.stance.yaw;
  const fx = Math.cos(yaw), fz = -Math.sin(yaw), lx = -fz, lz = fx;
  const dx = x - inp.stance.x, dz = inp.laneZ - inp.stance.z;
  const plan: StepPlan = {
    side: inp.side,
    kind: 'cruise',
    forward: dx * fx + dz * fz,
    lateral: dx * lx + dz * lz,
    targetX: x,
    targetZ: inp.laneZ,
    yaw: 0,
    maxFeedback: 0.025,
    comPlan: {
      mode: 'dynamic',
      comX: inp.com.x,
      xcomX: xiX,
      omega,
      leadOldCalibrated: inp.nominalFoot.x - inp.stance.x,
      leadDynamic: x - inp.stance.x,
      leadCalibratedMin: inp.minLead,
      leadCalibratedMax: inp.maxLead,
      leadUsed: x - inp.stance.x,
      deltaDynamicVsCalibrated: x - inp.nominalFoot.x,
      source: 'foothold',
      predictedTouchdownX: touchdown.x,
      predictedVelocityX: touchdown.vx,
      nominalTouchdownX: inp.nominalTouchdown.x,
      nominalVelocityX: inp.nominalTouchdown.vx,
      brakingDistance: dTD,
      nominalBrakingDistance: dNom,
      deltaX: rawDelta,
      correctionX: x - inp.nominalFoot.x,
      capturePointX: xiX,
      capturePointZ: xiZ,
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
      deltaX: rawDelta,
      correctionX: x - inp.nominalFoot.x,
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
  const alignX = inp.stance.x + lxH * sg * inp.targetWidth;
  const alignZ = inp.stance.z + lzH * sg * inp.targetWidth;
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
    const reachMin = inp.stance.x + inp.minLead;
    const reachMax = inp.stance.x + inp.maxLead;
    const xNeed = xiX + margin - halfX;
    if (xNeed > reachMax + 1e-4) reasons.push('brake-reach');
    x = clampN(Math.max(xNeed, reachMin), reachMin, reachMax);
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
