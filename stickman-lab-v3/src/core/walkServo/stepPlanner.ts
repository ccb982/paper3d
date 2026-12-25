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
  // 后脚目标：前脚旁边，沿前进方向从前脚后退 `widthT`（并排步宽）；横向放到前脚外侧 o 同宽度
  const sideSign = frontSide === 'l' ? 1 : -1;
  const goalWorldX = front.x - fx * widthT * 0.25 + lx * (-sideSign) * widthT;
  const goalWorldZ = front.z - fz * widthT * 0.25 + lz * (-sideSign) * widthT;
  const dfx = goalWorldX - rear.x, dfz = goalWorldZ - rear.z;
  const forward = dfx * fx + dfz * fz;
  const lateral = dfx * lx + dfz * lz;
  const yawErr = wrap(front.yaw - rear.yaw);
  const fTol = inp.forwardTol ?? 0.035;
  const yTol = inp.yawTol ?? 0.12;
  if (Math.abs(forward) < fTol && Math.abs(lateral) < 0.04 && Math.abs(yawErr) < yTol) return null;
  return {
    side: rearSide,
    kind: 'align',
    forward: clamp(forward, -0.28, 0.28),
    lateral: clamp(lateral, -0.20, 0.20),
    yaw: clamp(yawErr, -0.45, 0.45),
    maxFeedback: 0.03,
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
  const aLead = Math.max(0.08, vPlace * inp.stepHorizon * 0.5);
  const predictedX = inp.comX + inp.comVX * inp.remaining;
  const rawX = predictedX + aLead + inp.placeKv * (inp.comVX - inp.vLand);
  const liveX = clamp(rawX, inp.stance.x + inp.minLead, inp.stance.x + inp.maxLead);
  const liveZ = inp.corridorZ + (inp.relativeZ - inp.corridorZ) * inp.relWidthGain;
  const yaw = inp.stance.yaw;
  const fx = Math.cos(yaw), fz = -Math.sin(yaw);
  const lx = -fz, lz = fx;
  const dx = liveX - inp.stance.x, dz = liveZ - inp.stance.z;
  return {
    side: inp.side, kind: 'cruise',
    forward: dx * fx + dz * fz,
    lateral: dx * lx + dz * lz,
    yaw: 0,
    targetY: inp.landY,
    clearance: inp.clearance,
    maxFeedback: inp.maxFeedback ?? 0,
  };
}
