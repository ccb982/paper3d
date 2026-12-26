import type { StepPlan } from './walkStepPlan';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';

export interface FootPlace { x: number; z: number; yaw: number }

export interface StopAlignInput {
  l: FootPlace;
  r: FootPlace;
  fwdX: number;
  fwdZ: number;
  targetWidth?: number;
  forwardTol?: number;
  yawTol?: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const unit = (x: number, z: number): [number, number] => {
  const n = Math.hypot(x, z);
  return n > 1e-6 ? [x / n, z / n] : [1, 0];
};

/** 停止后腿对齐：只给一条 align 步，让后脚追到前脚并排线/目标宽度/朝向；已对齐返回 null。 */
export function planStopAlignment(inp: StopAlignInput): StepPlan | null {
  const [fx, fz] = unit(inp.fwdX, inp.fwdZ);
  const lx = -fz, lz = fx;
  const fL = inp.l.x * fx + inp.l.z * fz, fR = inp.r.x * fx + inp.r.z * fz;
  const frontSide: SingleLegSide = fL >= fR ? 'l' : 'r';
  const rearSide: SingleLegSide = frontSide === 'l' ? 'r' : 'l';
  const front = frontSide === 'l' ? inp.l : inp.r;
  const rear = rearSide === 'l' ? inp.l : inp.r;
  const widthT = Math.max(0.12, inp.targetWidth ?? 0.22);
  // 后脚目标：与前脚同一条前后对齐线（不是继续落后/前进），横向放在前脚另一侧固定步宽。
  const sideSign = frontSide === 'l' ? 1 : -1;
  const goalWorldX = front.x + lx * (-sideSign) * widthT;
  const goalWorldZ = front.z + lz * (-sideSign) * widthT;
  const dfx = goalWorldX - rear.x, dfz = goalWorldZ - rear.z;
  const forward = dfx * fx + dfz * fz;
  const lateral = dfx * lx + dfz * lz;
  const yawErr = wrap(front.yaw - rear.yaw);
  const fTol = inp.forwardTol ?? 0.02;
  const yTol = inp.yawTol ?? 0.10;
  if (Math.abs(forward) < fTol && Math.abs(lateral) < 0.03 && Math.abs(yawErr) < yTol) return null;
  // 停止步必须有实际前向幅度；不足 12cm 的微小修正不另起一步，直接停。
  if (forward < 0.12) return null;
  return {
    side: rearSide,
    kind: 'align',
    forward: clamp(forward, -0.28, 0.28),
    lateral: clamp(lateral, -0.20, 0.20),
    yaw: clamp(yawErr, -0.45, 0.45),
    targetX: goalWorldX,
    targetZ: goalWorldZ,
    maxFeedback: 0.02,
  };
}

/** 转向单步：在当前朝向局部系里生成一步，内侧/外侧分别可调 forward/lateral/yaw。 */
export function planTurnStep(input: {
  side: SingleLegSide; forward: number; lateral: number; yawDelta: number; kind?: StepPlan['kind'];
}): StepPlan {
  return {
    side: input.side,
    kind: input.kind ?? 'turn',
    forward: clamp(input.forward, 0, 0.5),
    lateral: clamp(input.lateral, -0.25, 0.25),
    yaw: clamp(input.yawDelta, -0.55, 0.55),
    maxFeedback: 0.04,
  };
}

export interface CruiseStepInput {
  side: SingleLegSide;
  comY: number;
  stance: FootPlace;
  comX: number;
  comVX: number;
  vLand: number;
  remaining: number;
  minLead: number;
  maxLead: number;
  width: number;
  relativeZ: number;
  corridorZ: number;
  relWidthGain: number;
  placeKv: number;
  stepHorizon: number;
  landY: number;
  clearance?: number;
  maxFeedback?: number;
}

/** 正常巡航单步的名义落点规划：由速度/COM 预测/步宽生成 StepPlan（世界落点再转成支撑脚局部系）。 */
export function planCruiseStep(inp: CruiseStepInput): StepPlan {
  const vPlace = clamp(Math.min(inp.vLand, Math.max(0, inp.comVX + 0.06)), 0, inp.vLand);
  // 每一步动态算 CoM/XCoM：按实际 COM 高度得到 omega，再用捕获点/速度修正名义 lead；
  // 标定的 MIN/MAX_LEAD 只作比较与安全夹，不再直接决定唯一固定步长。
  const h = Math.max(0.3, inp.comY);
  const omega = Math.sqrt(9.81 / h);
  const predictedX = inp.comX + inp.comVX * inp.remaining;
  const xcomX = inp.comX + inp.comVX / omega;
  // 默认仍走标定旧路径；动态 CoM 只在对照/显式启用模式下影响输出，不直接替换源路径。
  const envC = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const overrideMode = (globalThis as { __SQC_WALK_STEP_COM_MODE?: string }).__SQC_WALK_STEP_COM_MODE;
  const comModeRaw = String(overrideMode ?? envC.SQC_WALK_STEP_COM_MODE ?? 'dynamic');
  const comMode: 'calibrated' | 'dynamic' | 'compare' = comModeRaw === 'calibrated' ? 'calibrated' : comModeRaw === 'compare' ? 'compare' : 'dynamic';
  const leadOldCalibrated = Math.max(0.08, vPlace * inp.stepHorizon * 0.5);
  const leadDynamic = Math.max(0.08, vPlace * inp.stepHorizon * 0.5 + 0.20 * (xcomX - predictedX));
  const aLead = comMode === 'dynamic' ? clamp(leadDynamic, inp.minLead, inp.maxLead) : clamp(leadOldCalibrated, inp.minLead, inp.maxLead);
  const rawX = predictedX + aLead + inp.placeKv * (inp.comVX - inp.vLand);
  // 下限不再用 stance+minLead 强迫前伸：支撑脚已越过 COM 时允许向后追脚接回 COM；
  // 只保留腿部向后可达极限。上限仍为最大步幅。
  const liveMin = Math.max(inp.stance.x - 0.22, Math.min(inp.stance.x + inp.minLead, rawX));
  const liveX = clamp(rawX, Math.min(liveMin, inp.stance.x + inp.maxLead), inp.stance.x + inp.maxLead);
  const liveZ = inp.corridorZ + (inp.relativeZ - inp.corridorZ) * inp.relWidthGain;
  const yaw = inp.stance.yaw;
  const fx = Math.cos(yaw), fz = -Math.sin(yaw);
  const lx = -fz, lz = fx;
  const dx = liveX - inp.stance.x, dz = liveZ - inp.stance.z;
  return {
    side: inp.side, kind: 'cruise',
    forward: dx * fx + dz * fz,
    lateral: dx * lx + dz * lz,
    targetX: liveX,
    targetZ: liveZ,
    yaw: 0,
    targetY: inp.landY,
    clearance: inp.clearance,
    maxFeedback: inp.maxFeedback ?? 0,
    comPlan: {
      mode: comMode, comX: inp.comX, xcomX, omega,
      leadOldCalibrated, leadDynamic,
      leadCalibratedMin: inp.minLead, leadCalibratedMax: inp.maxLead, leadUsed: aLead,
      deltaDynamicVsCalibrated: leadDynamic - leadOldCalibrated,
    },
  };
}
