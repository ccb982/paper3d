/**
 * 行走命令层 · 通用步门控（行走/转向同类）
 *
 * 转向不是另一套状态机：它只是 StepPlan.kind === 'turn' 的行走步。
 * 本模块把 touchdown / 双支撑收口判据收口为纯函数：
 *   输入 = Stage0 脚状态 + 计划几何 + 计划参数(kind 派生的门控规格)
 *   输出 = 各分量 + 是否允许换步；引擎只按结果推进同一套 prep→swing→double→hold 流程。
 */
import type { StepKind } from './walkStepPlan';

export type FootGateState = {
  contact: boolean;
  fz: number;
  footTilt: number;
  footX: number;
  footZ: number;
  supportMinX?: number;
  supportMaxX?: number;
  supportMinZ?: number;
  supportMaxZ?: number;
  gripState?: string;
  gripOk?: boolean;
  gripLevel?: string;
  slipSpeed?: number;
  copMarginX?: number;
  copMarginZ?: number;
};

export interface GateSpec {
  stanceMinFrac: number;
  rearMaxFrac: number;
  minDoubleT: number;
  stableT: number;
  rollMax: number;
  pitchMax: number;
  footTiltMax: number;
  xcomMargin: number;
  requireRearUnloaded: boolean;
  requireYawGate: boolean;
  yawTol: number;
  requireSpeedGate: boolean;
  comSpeedMax: number;
  requireComOver: boolean;
  comFwdTol: number;
  comLatTol: number;
  requireGripState: boolean;
}

export interface DoubleGateInput {
  kind: StepKind;
  /** 当前步计划/状态是转向计划（kind==='turn' 且开启 turnMode）。 */
  isTurnPlan: boolean;
  stance: FootGateState;
  swing: FootGateState;
  weight: number;
  pelvisRoll: number;
  pelvisPitch: number;
  /** 重心/速度（世界系）。 */
  comX: number;
  comY: number;
  comZ: number;
  comVX: number;
  comVZ: number;
  /** 支撑脚锚点 yaw 与脚掌局部半长/半宽（StepPlan 几何）。 */
  stanceAnchorYaw: number;
  footLocalL: number;
  footLocalW: number;
  /** 当前累计 yaw（世界，相对初始）与双支撑 yaw 目标误差（rad）。 */
  yawDelta: number;
  yawGateErr: number;
  /** lane / 计划运行上下文，用于保留各模式既有门控参数。 */
  completedSteps: number;
  maxSteps: number;
  spec?: Partial<GateSpec>;
}

export interface DoubleGateOutput {
  stanceOk: boolean;
  rearUnloaded: boolean;
  rearGateOk: boolean;
  lostOk: boolean;
  tiltOk: boolean;
  feetOk: boolean;
  xcomOk: boolean;
  comOverOk: boolean;
  yawGateOk: boolean;
  speedOk: boolean;
  stable: boolean;
  xcX: number;
  xcZ: number;
  comSpeed: number;
  lf: number;
  ll: number;
}

const envNum = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const envOn = (k: string, d = 0): boolean => envNum(k, d) !== 0;

/** 计划种类 → 门控规格（唯一参数来源；转向与直行只差 StepPlan.kind/几何/可选 yaw）。 */
export function resolveGateSpec(kind: StepKind, isTurnPlan: boolean, psi: number): GateSpec {
  const turn = kind === 'turn' || isTurnPlan;
  const base: GateSpec = {
    stanceMinFrac: envNum('SQC_FAST_DOUBLE_STANCE_MIN', 0.52),
    rearMaxFrac: envNum('SQC_FAST_DOUBLE_REAR_MAX', 0.24),
    minDoubleT: envNum('SQC_FAST_DOUBLE_MIN_T', 0.06),
    stableT: envNum('SQC_FAST_DOUBLE_STABLE_T', 0.025),
    rollMax: envNum('SQC_FAST_DOUBLE_ROLL_MAX', 0.35),
    pitchMax: envNum('SQC_FAST_DOUBLE_PITCH_MAX', 0.35),
    footTiltMax: envNum('SQC_FAST_DOUBLE_FOOT_TILT_MAX', 0.35),
    xcomMargin: envNum('SQC_FAST_DOUBLE_XCOM_MARGIN', 0.004),
    requireRearUnloaded: true,
    requireYawGate: false,
    yawTol: 0,
    requireSpeedGate: false,
    comSpeedMax: 0,
    requireComOver: false,
    comFwdTol: 0,
    comLatTol: 0,
    requireGripState: envOn('SQC_FAST_GRIP_GATE', 0),
  };
  if (!turn) return base;
  let latTol = envNum('SQC_FAST_TURN_DOUBLE_COM_LAT_TOL', 0.06);
  const latHi = envNum('SQC_FAST_TURN_DOUBLE_COM_LAT_TOL_HI', 0.04);
  if (latHi >= 0 && Math.abs(psi) >= envNum('SQC_FAST_TURN_DOUBLE_COM_LAT_TOL_HI_YAW', 1.4)) latTol = latHi;
  return {
    ...base,
    footTiltMax: envNum('SQC_FAST_TURN_DOUBLE_FOOT_TILT_MAX', 0.55),
    requireRearUnloaded: false,
    requireYawGate: true,
    yawTol: envNum('SQC_FAST_TURN_DOUBLE_YAW_TOL', 0.10),
    requireSpeedGate: true,
    comSpeedMax: envNum('SQC_FAST_TURN_DOUBLE_COM_SPEED', 0.08),
    requireComOver: true,
    comFwdTol: envNum('SQC_FAST_TURN_DOUBLE_COM_FWD_TOL', 0.06),
    comLatTol: latTol,
    stableT: kind === 'turn' ? envNum('SQC_FAST_TURN_DOUBLE_STABLE_T', 0.025) : base.stableT,
  };
}

export function evaluateDoubleSupportGate(inp: DoubleGateInput): DoubleGateOutput {
  const spec = { ...resolveGateSpec(inp.kind, inp.isTurnPlan, inp.yawDelta), ...(inp.spec ?? {}) };
  const sf = inp.stance;
  const wf = inp.swing;
  const ws = Math.max(1, inp.weight);
  const stanceOk = sf.contact && sf.fz >= spec.stanceMinFrac * ws;
  const rearUnloaded = wf.fz <= spec.rearMaxFrac * ws;
  const lostOk = wf.contact || (sf.contact && sf.fz >= spec.stanceMinFrac * ws);
  const tiltOk = Math.abs(inp.pelvisRoll) < spec.rollMax && Math.abs(inp.pelvisPitch) < spec.pitchMax;
  let feetOk = sf.footTilt < spec.footTiltMax && (!wf.contact || wf.footTilt < spec.footTiltMax);
  if (spec.requireGripState) {
    const healthy = (f: FootGateState) => f.gripState !== 'slipping' && f.gripState !== 'rocking' && f.gripState !== 'lost';
    feetOk = feetOk && healthy(sf) && (!wf.contact || healthy(wf));
  }
  const omegaD = Math.sqrt(9.81 / Math.max(0.3, inp.comY));
  const xcX = inp.comX + inp.comVX / omegaD;
  const xcZ = inp.comZ + inp.comVZ / omegaD;
  let xcomOk = !!sf.contact && sf.supportMinX !== undefined && sf.supportMaxX !== undefined
    && sf.supportMinZ !== undefined && sf.supportMaxZ !== undefined
    && xcX >= sf.supportMinX + spec.xcomMargin && xcX <= sf.supportMaxX - spec.xcomMargin
    && xcZ >= sf.supportMinZ + spec.xcomMargin && xcZ <= sf.supportMaxZ - spec.xcomMargin;
  if (inp.isTurnPlan) {
    // 脚已随朝向旋转：Stage0 support AABB 是旋转后的外包，对角方向会虚大；
    // 同一步类里统一用脚局部矩形判定 XCoM。
    if (sf.contact) {
      const cX = Math.cos(inp.stanceAnchorYaw), sX = Math.sin(inp.stanceAnchorYaw);
      const dxX = xcX - sf.footX, dzX = xcZ - sf.footZ;
      const luX = cX * dxX - sX * dzX;
      const lvX = sX * dxX + cX * dzX;
      const latSlack = Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_LAT_SLACK', 0.012));
      xcomOk = Math.abs(luX) <= Math.max(0.01, inp.footLocalL - spec.xcomMargin)
        && Math.abs(lvX) <= Math.max(0.005, inp.footLocalW - spec.xcomMargin + latSlack);
    } else xcomOk = false;
  }
  let comOverOk = true;
  let lf = 0, ll = 0;
  if (spec.requireComOver) {
    const cN = Math.cos(inp.stanceAnchorYaw), sN = Math.sin(inp.stanceAnchorYaw);
    const dxN = inp.comX - sf.footX, dzN = inp.comZ - sf.footZ;
    lf = cN * dxN - sN * dzN;
    ll = sN * dxN + cN * dzN;
    comOverOk = Math.abs(lf) <= spec.comFwdTol && Math.abs(ll) <= spec.comLatTol;
  }
  const yawGateOk = !spec.requireYawGate || inp.yawGateErr <= spec.yawTol;
  const comSpeed = Math.hypot(inp.comVX, inp.comVZ);
  const speedOk = !spec.requireSpeedGate || comSpeed <= spec.comSpeedMax;
  const rearGateOk = spec.requireRearUnloaded ? rearUnloaded : true;
  const stable = stanceOk && rearGateOk && lostOk && tiltOk && feetOk && xcomOk && comOverOk && yawGateOk && speedOk;
  return {
    stanceOk, rearUnloaded, rearGateOk, lostOk, tiltOk, feetOk,
    xcomOk, comOverOk, yawGateOk, speedOk, stable,
    xcX, xcZ, comSpeed, lf, ll,
  };
}


// ───────────────────────── 触地门控（行走/转向同类） ─────────────────────────

export interface TouchGateInput {
  kind: StepKind;
  isTurnPlan: boolean;
  alignMode: boolean;
  alignLandingStep: boolean;
  swingU: number;
  footX: number;
  footZ: number;
  targetX: number;
  targetZ: number;
  footY: number;
  groundY: number;
  footTilt: number;
  slipSpeed: number;
  contact: boolean;
  gripState?: string;
  actualFootYaw: number;
  targetFootYaw: number;
  emergencyAbort?: boolean;
}

export interface TouchGateOutput {
  touchBase: boolean;
  xErr: number;
  zErr: number;
  passed: boolean;
  heightOk: boolean;
  tiltOk: boolean;
  slipOk: boolean;
  yawOk: boolean;
  touchYawErr: number;
  touchGripOk: boolean;
}

const DEG = Math.PI / 180;

export interface TouchGateSpec {
  xErrMax: number;
  zErrMax: number;
  radialErrMax?: number;
  minU: number;
  tiltDeg: number;
  slipMax: number;
  yawMax: number;
  requireYaw: boolean;
  requireGripState: boolean;
  allowNoContact: boolean;
  emergencyMinU: number;
}

export function resolveTouchSpec(kind: StepKind, isTurnPlan: boolean, alignMode: boolean, alignLandingStep: boolean): TouchGateSpec {
  const turnKind = isTurnPlan && kind === 'turn';
  if (turnKind) {
    return {
      xErrMax: envNum('SQC_FAST_TURN_TOUCH_X_ERR', 0.06),
      zErrMax: envNum('SQC_FAST_TURN_TOUCH_Z_ERR', 0.08),
      minU: envNum('SQC_FAST_TURN_TOUCH_MIN_U', 0.80),
      tiltDeg: envNum('SQC_FAST_TURN_TOUCH_TILT', 18),
      slipMax: envNum('SQC_FAST_TOUCH_SLIP_MAX', 0.08),
      yawMax: envNum('SQC_FAST_TURN_TOUCH_YAW', 0.22),
      requireYaw: true,
      requireGripState: envOn('SQC_FAST_GRIP_GATE', 0),
      allowNoContact: true,
      emergencyMinU: envNum('SQC_FAST_TURN_STANCE_LOSS_TOUCH_U', 0.2),
    };
  }
  if (alignLandingStep) {
    return {
      xErrMax: envNum('SQC_FAST_ALIGN_TOUCH_X_ERR', 0.035),
      zErrMax: envNum('SQC_FAST_ALIGN_TOUCH_Z_ERR', 0.07),
      radialErrMax: alignMode ? envNum('SQC_FAST_ALIGN_TOUCH_ERR', 0.04) : undefined,
      minU: envNum('SQC_FAST_TOUCH_MIN_U', 0.80),
      tiltDeg: envNum('SQC_FAST_TOUCH_TILT', 22),
      slipMax: envNum('SQC_FAST_TOUCH_SLIP_MAX', 0.08),
      yawMax: 0,
      requireYaw: false,
      requireGripState: false,
      allowNoContact: isTurnPlan,
      emergencyMinU: envNum('SQC_FAST_TURN_STANCE_LOSS_TOUCH_U', 0.2),
    };
  }
  return {
    xErrMax: envNum('SQC_FAST_TOUCH_X_ERR', 0.035),
    zErrMax: envNum('SQC_FAST_TOUCH_Z_ERR', 0.09),
    minU: envNum('SQC_FAST_TOUCH_MIN_U', 0.80),
    tiltDeg: envNum('SQC_FAST_TOUCH_TILT', 22),
    slipMax: envNum('SQC_FAST_TOUCH_SLIP_MAX', 0.08),
    yawMax: 0,
    requireYaw: false,
    requireGripState: false,
    allowNoContact: isTurnPlan,
    emergencyMinU: envNum('SQC_FAST_TURN_STANCE_LOSS_TOUCH_U', 0.2),
  };
}

export function evaluateTouchdownGate(inp: TouchGateInput): TouchGateOutput {
  const spec = resolveTouchSpec(inp.kind, inp.isTurnPlan, inp.alignMode, inp.alignLandingStep);
  const xErr = Math.abs(inp.footX - inp.targetX);
  const zErr = Math.abs(inp.footZ - inp.targetZ);
  let passed: boolean;
  if (spec.radialErrMax !== undefined) passed = Math.hypot(xErr, zErr) <= spec.radialErrMax;
  else passed = xErr <= spec.xErrMax && zErr <= spec.zErrMax;
  const heightOk = inp.footY <= inp.groundY + envNum('SQC_FAST_TOUCH_Y', 0.012);
  const tiltOk = inp.footTilt <= spec.tiltDeg * DEG;
  const slipOk = inp.slipSpeed <= spec.slipMax;
  const touchYawErr = Math.abs(Math.atan2(Math.sin(inp.actualFootYaw - inp.targetFootYaw), Math.cos(inp.actualFootYaw - inp.targetFootYaw)));
  const yawOk = !spec.requireYaw || touchYawErr <= spec.yawMax;
  const touchGripOk = !spec.requireGripState
    || (inp.contact && inp.gripState !== 'slipping' && inp.gripState !== 'rocking' && inp.gripState !== 'lost');
  const contactOk = inp.contact || spec.allowNoContact;
  const touchBase = inp.emergencyAbort
    ? (inp.swingU > spec.emergencyMinU && contactOk && heightOk)
    : (inp.swingU > spec.minU && contactOk && touchGripOk && passed && heightOk && tiltOk && slipOk && yawOk);
  return { touchBase, xErr, zErr, passed, heightOk, tiltOk, slipOk, yawOk, touchYawErr, touchGripOk };
}
