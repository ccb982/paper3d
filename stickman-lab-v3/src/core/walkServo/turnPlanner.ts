import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { StepPlan } from './walkStepPlan';
import type { WalkCycleInput } from './arcSegmentTable';
import {
  PLANTED_YAW_CAPABILITY, TURN_YAW_AUTHORITY_DEFAULT, resolveYawAuthority, splitRelativeYaw,
  type TurnYawAuthority,
} from './turnYaw';

export { TURN_YAW_AUTHORITY_DEFAULT, type TurnYawAuthority };

/**
 * 行走命令层 · 原地转身 / 行走圆弧转向规划（纯函数）
 *
 * 世界约定：前进 +x、左 +z；worldAngles 的 yaw 正方向把 +x 转向 -z（即向右/顺时针），
 * 所以 CCW（逆时针/左转）对应负 yaw 增量，CW 对应正 yaw 增量。
 */

export function resolveTurnYawAuthority(part?: Partial<TurnYawAuthority>): TurnYawAuthority {
  return resolveYawAuthority(part);
}

export interface WalkTurnOptions {
  mode: 'in-place' | 'arc';
  /** 逐周期外部输入。执行层只在周期边界读取一次。 */
  cycles?: WalkCycleInput;
  /** 世界 yaw 总增量（rad）：CCW/左转 < 0，CW/右转 > 0。 */
  headingDelta: number;
  /** arc 半径（m，正数）。 */
  radius?: number;
  /** arc 名义前进速度（m/s），用于由弧长换算每步 yaw。 */
  forwardSpeed?: number;
  /** 每步最大 |yaw| 增量（rad）。 */
  maxStepYaw?: number;
  /** 完成 yaw 容差（rad）。 */
  tolerance?: number;
  /** 原地转身中间步宽（m）；0/缺省 = 保持初始步宽。结束后回到初始槽位。 */
  turnWidth?: number;
  /** 原地转身收窄所需步数（从初始宽度到 turnWidth）。 */
  narrowSteps?: number;
  /** 原地转身结束前回到初始宽度的步数。 */
  widenSteps?: number;
  /** 转向时髋/踝 yaw 分工；缺省用 TURN_YAW_AUTHORITY_DEFAULT。 */
  yawAuthority?: Partial<TurnYawAuthority>;
}

export type ResolvedTurnOptions = Required<Omit<WalkTurnOptions, 'cycles' | 'yawAuthority'>> & {
  yawAuthority: TurnYawAuthority;
};

export interface PlanarPoint2 {
  x: number;
  z: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export const TURN_STEP_PERIOD = 0.90;

export function resolveTurnOptions(turn: WalkTurnOptions): ResolvedTurnOptions {
  const radius = Math.max(0.20, Number(turn.radius ?? 0.55) || 0.55);
  const forwardSpeed = Math.max(0.02, Number(turn.forwardSpeed ?? 0.16) || 0.16);
  const derivedArcYaw = clamp((forwardSpeed * TURN_STEP_PERIOD) / radius, 0.10, 0.45);
  const yawAuthority = resolveTurnYawAuthority(turn.yawAuthority);
  const rawMaxStepYaw = clamp(
    Number(turn.maxStepYaw ?? (turn.mode === 'arc' ? derivedArcYaw : 0.40)) || 0.40,
    0.08,
    0.80,
  );
  // 髋/踝旋转能力上限：原地双支撑提前量让旧支撑脚承受 (1+lead)·Δψ，不能超过脚固定可扭转量。
  const cap = PLANTED_YAW_CAPABILITY;
  const plantCap = Math.min(
    yawAuthority.maxPlantTwist,
    cap.torsoPerJoint * (yawAuthority.hipMax + yawAuthority.ankleMax),
  );
  const plantScale = turn.mode === 'in-place' ? 1 + yawAuthority.doubleLeadFrac : 1;
  const feasibleMaxStepYaw = Math.max(0.08, plantCap / plantScale);
  const maxStepYaw = Math.min(rawMaxStepYaw, feasibleMaxStepYaw);
  return {
    mode: turn.mode,
    headingDelta: Number.isFinite(turn.headingDelta) ? turn.headingDelta : 0,
    radius,
    forwardSpeed,
    maxStepYaw,
    tolerance: Math.max(0.005, Number(turn.tolerance ?? 0.05) || 0.05),
    turnWidth: Math.max(0, Number(turn.turnWidth ?? 0) || 0),
    narrowSteps: Math.max(1, Math.floor(Number(turn.narrowSteps ?? 1) || 1)),
    widenSteps: Math.max(0, Math.floor(Number(turn.widenSteps ?? 2) || 0)),
    yawAuthority,
  };
}

/** 转身总步数 = ceil(|headingDelta| / maxStepYaw)。 */
export function turnStepCount(turn: WalkTurnOptions): number {
  if (turn.mode === 'arc' && turn.cycles) return turn.cycles.count ?? 0; // WalkStepMarkers 约定 0 为无上限
  const o = resolveTurnOptions(turn);
  if (Math.abs(o.headingDelta) < 1e-6) return 1;
  return Math.max(1, Math.ceil(Math.abs(o.headingDelta) / o.maxStepYaw - 1e-9));
}

const envNumTurn = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** 原地转身收尾落位步数（yaw 已到位后，把双脚落回默认外八站姿；0=关闭）。 */
export function turnSettleSteps(turn: WalkTurnOptions): number {
  if (turn.mode !== 'in-place') return 0;
  const toe = envNumTurn('SQC_FAST_TURN_END_TOE_OUT', 25 * Math.PI / 180);
  if (Math.abs(toe) < 1e-6) return 0;
  return Math.max(0, Math.min(6, Math.floor(envNumTurn('SQC_FAST_TURN_END_TOE_STEPS', 2))));
}

/** 协议总步数 = 转身 yaw 步数 + 收尾落位步数。 */
export function turnPlanSteps(turn: WalkTurnOptions): number {
  return turnStepCount(turn) + turnSettleSteps(turn);
}

export interface TurnGeometry {
  /** 当前周期已经锁定的起止角，几何层不持有后续输入。 */
  cycle?: { index: number; startYaw: number; endYaw: number };
  opt: ResolvedTurnOptions;
  stepCount: number;
  /** 真正分配 yaw 增量的步数（<= stepCount；余下收尾步 yaw 保持不变，用于落回默认外八站姿）。 */
  yawStepCount: number;
  /** 初始双脚中心（转身/圆弧的参考中心基准）。 */
  center0: PlanarPoint2;
  /** path 圆心：in-place 与 center0 重合；arc 为 center0 向圆心平移 R。 */
  circle: PlanarPoint2;
  /** 初始时左右脚相对 center0 的槽位向量（世界系）。 */
  slots: { l: PlanarPoint2; r: PlanarPoint2 };
  /** 标准脚世界 yaw（已含外八）；转身时叠加世界 yaw 增量。 */
  footYawRef: { l: number; r: number };
  /** 身体/骨盆初始世界 yaw，仅用于目标姿态 yaw = pelvisYaw0 + delta。 */
  pelvisYaw0: number;
  /** 原地收窄转身槽位参数；turnHalfWidth<=0 表示保持原始槽位。 */
  turnHalfWidth: number;
  slotUnit: PlanarPoint2;
  slotHalfWidth0: number;
  narrowSteps: number;
  widenSteps: number;
  /** 髋/踝 yaw 分工（命令层唯一来源）。 */
  authority: TurnYawAuthority;
}

/** 初始化转身几何：槽位/中心取自当前双脚位置（不假设左右完全对称）。 */
export function initTurnGeometry(input: {
  turn: WalkTurnOptions;
  footL: PlanarPoint2;
  footR: PlanarPoint2;
  footYawRef: { l: number; r: number };
  pelvisYaw0: number;
}): TurnGeometry {
  const opt = resolveTurnOptions(input.turn);
  const stepCount = turnStepCount(input.turn);
  const center0 = {
    x: 0.5 * (input.footL.x + input.footR.x),
    z: 0.5 * (input.footL.z + input.footR.z),
  };
  const sign = Math.sign(opt.headingDelta) || 1;
  // yaw 正方向把 +x 转向 -z（右侧）；圆心在转向内侧：右转（+）→ -z，左转（-）→ +z。
  const circle = opt.mode === 'arc'
    ? { x: center0.x - sign * opt.radius * Math.sin(input.pelvisYaw0),
        z: center0.z - sign * opt.radius * Math.cos(input.pelvisYaw0) }
    : { ...center0 };
  const slots = {
    l: { x: input.footL.x - center0.x, z: input.footL.z - center0.z },
    r: { x: input.footR.x - center0.x, z: input.footR.z - center0.z },
  };
  const sep = { x: slots.l.x - slots.r.x, z: slots.l.z - slots.r.z };
  const sepLen = Math.hypot(sep.x, sep.z);
  const half0 = 0.5 * sepLen;
  const unit: PlanarPoint2 = sepLen > 1e-6 ? { x: sep.x / sepLen, z: sep.z / sepLen } : { x: 0, z: 1 };
  const widthCfg = opt.mode === 'in-place' ? Number(opt.turnWidth ?? 0) : 0;
  const turnHalfWidth = widthCfg > 0 && half0 > 1e-4 ? clamp(0.5 * widthCfg, 0.07, half0) : 0;
  return {
    opt,
    stepCount,
    yawStepCount: stepCount,
    center0,
    circle,
    slots,
    footYawRef: { l: input.footYawRef.l, r: input.footYawRef.r },
    pelvisYaw0: input.pelvisYaw0,
    turnHalfWidth,
    slotUnit: unit,
    slotHalfWidth0: half0,
    narrowSteps: Math.max(1, Math.floor(opt.narrowSteps ?? 1)),
    widenSteps: Math.max(0, Math.floor(opt.widenSteps ?? 2)),
    authority: resolveTurnYawAuthority(opt.yawAuthority),
  };
}

/** 第 k 步该脚的槽位（原地收窄时随步数收窄再回宽）。 */
export function slotAtStep(geom: TurnGeometry, side: SingleLegSide, k: number): PlanarPoint2 {
  if (geom.turnHalfWidth <= 0 || geom.slotHalfWidth0 <= 0) return geom.slots[side];
  const N = Math.max(1, geom.stepCount);
  const kk = clamp(k, 1, N);
  const w0 = geom.slotHalfWidth0, wMin = geom.turnHalfWidth;
  let r: number;
  if (kk <= geom.narrowSteps) {
    const u = kk / geom.narrowSteps;
    r = w0 + (wMin - w0) * (u * u * (3 - 2 * u));
  } else if (geom.widenSteps > 0 && kk > N - geom.widenSteps) {
    const u = (kk - (N - geom.widenSteps)) / geom.widenSteps;
    r = wMin + (w0 - wMin) * (u * u * (3 - 2 * u));
  } else {
    r = wMin;
  }
  const sgn = side === 'l' ? 1 : -1;
  return { x: geom.slotUnit.x * r * sgn, z: geom.slotUnit.z * r * sgn };
}

/** 平面绕 y 的 yaw 旋转：R_y(psi) * (x,z)（与世界 worldAngles yaw 约定一致）。 */
export function rotYaw(psi: number, p: PlanarPoint2): PlanarPoint2 {
  const c = Math.cos(psi), s = Math.sin(psi);
  return { x: c * p.x + s * p.z, z: -s * p.x + c * p.z };
}

export interface TurnLegHeading {
  /** 传给 SingleLegFootPath.solve 的 heading（世界 yaw，相对站姿零位）。 */
  heading: number;
  /** 骨盆-脚相对 yaw 变化量（相对站姿零位）。 */
  rel: number;
  /** 踝 yaw 承担部分（已按 ±ankleMax 限幅）。 */
  anklePart: number;
  /** 髋 yaw 承担部分（受公用 hipMax 限制）。 */
  hipPart: number;
  /** 超出髋/踝公用能力上限的残余（rad，交落点/下一步）。 */
  residual: number;
}

/**
 * 转向腿的髋/踝 yaw 分工（纯函数）。
 *
 * SingleLegFootPath.solve 的 heading 决定膝屈曲平面朝向，也是髋 yaw / 踝 yaw 的
 * 1 自由度冗余解：
 *   rel    = Δpelvis − Δfoot（均相对站姿零位）
 *   Δankle = clamp(ankleShare·rel, ±ankleMax)
 *   heading = Δfoot + Δankle
 * ⇒ 髋承担 (1−ankleShare) 的 rel，踝承担 ankleShare 且不超过踝扭转限幅；
 *   solve 仍精确满足骨盆/脚位姿，只改变两关节间的 yaw 分配。
 */
export function turnLegHeading(input: {
  footYaw: number;
  footYawRef: number;
  pelvisYaw: number;
  pelvisYaw0: number;
  authority: TurnYawAuthority;
}): TurnLegHeading {
  const dFoot = wrapPi(input.footYaw - input.footYawRef);
  const dPelvis = wrapPi(input.pelvisYaw - input.pelvisYaw0);
  const rel = wrapPi(dPelvis - dFoot);
  const split = splitRelativeYaw(rel, input.authority);
  return { heading: dFoot + split.anklePart, rel, anklePart: split.anklePart, hipPart: split.hipPart, residual: split.residual };
}

/** 第 k 步落地时的累计 yaw 增量（k=1..stepCount，最后一步精确到 headingDelta）。 */
export function turnYawAtStep(geom: TurnGeometry, k: number): number {
  if (geom.cycle) {
    const { index, startYaw, endYaw } = geom.cycle;
    return startYaw + (endYaw - startYaw) * clamp(k - index, 0, 1);
  }
  const n = Math.max(1, Number.isFinite(geom.yawStepCount) && geom.yawStepCount > 0 ? geom.yawStepCount : geom.stepCount);
  return geom.opt.headingDelta * clamp(k / n, 0, 1);
}

/** 路径参考点（脚中心/COM 基准）在累计 yaw=psi 时的世界位置。 */
export function turnPathPoint(geom: TurnGeometry, psi: number): PlanarPoint2 {
  if (geom.opt.mode !== 'arc') return { ...geom.center0 };
  const rel = { x: geom.center0.x - geom.circle.x, z: geom.center0.z - geom.circle.z };
  const r = rotYaw(psi, rel);
  return { x: geom.circle.x + r.x, z: geom.circle.z + r.z };
}

/**
 * 生成第 k 步（1-based）的显式转向落点。
 * 每步先把摆动脚放到绕 center0/圆弧旋转后的槽位，并把脚 yaw 叠加累计 yaw 增量。
 */
export function planTurnFootstep(
  geom: TurnGeometry,
  side: SingleLegSide,
  k: number,
  stanceFoot?: { x: number; z: number; yaw: number },
): StepPlan {
  const psi = turnYawAtStep(geom, k);
  const path = turnPathPoint(geom, psi);
  const slot = rotYaw(psi, slotAtStep(geom, side, k));
  const targetX = path.x + slot.x;
  const targetZ = path.z + slot.z;
  const targetYaw = geom.footYawRef[side] + psi;
  const yawAnc = stanceFoot?.yaw ?? 0;
  const dx = targetX - (stanceFoot?.x ?? geom.center0.x);
  const dz = targetZ - (stanceFoot?.z ?? geom.center0.z);
  const fx = Math.cos(yawAnc), fz = -Math.sin(yawAnc);
  const lx = -fz, lz = fx;
  return {
    side,
    kind: 'turn',
    forward: dx * fx + dz * fz,
    lateral: dx * lx + dz * lz,
    yaw: wrapPi(targetYaw - (stanceFoot?.yaw ?? targetYaw)),
    targetX,
    targetZ,
    targetYaw,
    maxFeedback: 0.0,
  };
}

export interface TurnYawSample {
  psi: number;
  psiD: number;
  psiDD: number;
}

/**
 * 第 k 步摆动期内的转身 yaw 轨迹（quintic smoothstep）：
 * 端点和端点一/二阶导数均为 0，供动量控制前馈与接触 yaw 跟踪共用。
 */
export function turnYawSwingRange(psi0: number, psi1: number, u: number, dur: number): TurnYawSample {
  const d = Math.max(0.05, dur);
  const x = clamp(u, 0, 1);
  const s = x * x * x * (10 + x * (-15 + 6 * x));
  const ds = 30 * x * x * (1 - x) * (1 - x) / d;
  const d2 = 60 * x * (1 - x) * (1 - 2 * x) / (d * d);
  const delta = psi1 - psi0;
  return { psi: psi0 + delta * s, psiD: delta * ds, psiDD: delta * d2 };
}

export function turnYawSwing(geom: TurnGeometry, k: number, u: number, dur: number): TurnYawSample {
  const psi0 = turnYawAtStep(geom, Math.max(0, k - 1));
  const psi1 = turnYawAtStep(geom, k);
  return turnYawSwingRange(psi0, psi1, u, dur);
}

/**
 * 双支撑期提前量：完成 k 步后，在双支撑换重期间先把躯干朝下一步目标转 leadFrac 的 Δψ，
 * 让摆动脚落地时身体 yaw 不再滞后。
 */
export function turnYawDoubleLead(geom: TurnGeometry, k: number, u: number, dur: number, leadFrac: number): TurnYawSample {
  const nn = Math.max(1, geom.stepCount);
  const kk = clamp(k, 0, nn);
  const psi0 = turnYawAtStep(geom, kk);
  if (kk >= nn) return { psi: psi0, psiD: 0, psiDD: 0 };
  const psi1 = turnYawAtStep(geom, kk + 1);
  const target = psi0 + (psi1 - psi0) * clamp(leadFrac, 0, 0.8);
  return turnYawSwingRange(psi0, target, u, dur);
}

/** 完成 k 步后的静态 yaw 目标。 */
export function turnYawHold(geom: TurnGeometry, k: number): TurnYawSample {
  const kk = geom.cycle ? k : clamp(k, 0, geom.stepCount);
  return { psi: turnYawAtStep(geom, kk), psiD: 0, psiDD: 0 };
}

/** 供 FastWalkEngine 用：把步态中累计的 yaw 目标映射到步数（阶段内平滑）。 */
export function turnYawProgress(geom: TurnGeometry, completedSteps: number, u: number): number {
  return turnYawSwing(geom, completedSteps + 1, u, 1).psi;
}


const envNumWalk = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/**
 * 行走引擎转向几何初始化（命令层唯一入口）：
 * 把 env 默认值（yaw authority / 收窄步数 / turnWidth）与 WalkTurnOptions 合并后交给 initTurnGeometry。
 * 引擎不再自己拼 authority 默认值，stand/walk/turn 共用 turnYaw 默认能力。
 */
export function initTurnGeometryForWalk(input: {
  turn: WalkTurnOptions;
  footL: PlanarPoint2;
  footR: PlanarPoint2;
  footYawRef: { l: number; r: number };
  pelvisYaw0: number;
}): TurnGeometry {
  const ti = input.turn;
  const yawAuthority = {
    ...resolveTurnYawAuthority({
      ankleShare: envNumWalk('SQC_FAST_TURN_ANKLE_SHARE', TURN_YAW_AUTHORITY_DEFAULT.ankleShare),
      ankleMax: envNumWalk('SQC_FAST_TURN_ANKLE_MAX', TURN_YAW_AUTHORITY_DEFAULT.ankleMax),
      ankleRollComp: envNumWalk('SQC_FAST_TURN_ANKLE_ROLL_COMP', TURN_YAW_AUTHORITY_DEFAULT.ankleRollComp),
      maxPlantTwist: envNumWalk('SQC_FAST_TURN_MAX_PLANT_TWIST', TURN_YAW_AUTHORITY_DEFAULT.maxPlantTwist),
      doubleLeadFrac: envNumWalk('SQC_FAST_TURN_DOUBLE_YAW_LEAD_FRAC', TURN_YAW_AUTHORITY_DEFAULT.doubleLeadFrac),
    }),
    ...(ti.yawAuthority ?? {}),
  };
  const turnCfg: WalkTurnOptions = ti.mode === 'in-place'
    ? {
        ...ti,
        yawAuthority,
        turnWidth: ti.turnWidth ?? Math.max(0, envNumWalk('SQC_FAST_TURN_WIDTH', 0.24)),
        narrowSteps: ti.narrowSteps ?? Math.max(1, Math.floor(envNumWalk('SQC_FAST_TURN_NARROW_STEPS', 1))),
        widenSteps: ti.widenSteps ?? Math.max(0, Math.floor(envNumWalk('SQC_FAST_TURN_WIDEN_STEPS', 2))),
      }
    : { ...ti, yawAuthority };
  const geom = initTurnGeometry({
    turn: turnCfg,
    footL: input.footL,
    footR: input.footR,
    footYawRef: input.footYawRef,
    pelvisYaw0: input.pelvisYaw0,
  });
  if (turnCfg.mode === 'in-place') {
    geom.yawStepCount = geom.stepCount;
    geom.stepCount = turnPlanSteps(turnCfg);
  }
  return geom;
}
