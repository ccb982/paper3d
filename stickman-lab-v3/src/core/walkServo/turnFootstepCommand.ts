/**
 * 行走命令层 · 转向步摆动落点命令（原地槽位 / 弧线槽位 + 触地捕获反馈）
 *
 * 引擎不再在 swing 内拼转向落点/capture 修正；这里作为唯一命令层入口，
 * 输出与直行相同的 StepPlan + 调试信息，后续弧线 capture 重构只改此模块。
 */
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { StepPlan } from './walkStepPlan';
import { planTurnFootstep, turnYawAtStep, type TurnGeometry } from './turnPlanner';
import { predictCruiseTouchdown } from './footholdPlanner';

const envNum = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export interface TurnSwingFootholdInput {
  geom: TurnGeometry;
  side: SingleLegSide;
  completedSteps: number;
  stanceFoot: { x: number; z: number; yaw: number };
  com: { x: number; z: number; vx: number; vz: number };
  comY: number;
  remaining: number;
  vRefStart: number;
  aRef: number;
  velocityGain: number;
  copMinX: number;
  copMaxX: number;
}

export interface TurnSwingFootholdResult {
  plan: StepPlan;
  targetX: number;
  targetZ: number;
  debug: {
    source: 'turn';
    plan: StepPlan;
    turn: {
      predicted: { x: number; z: number; vx: number; vz: number };
      captureX: number;
      captureZ: number;
      correctionX: number;
      correctionZ: number;
    };
  };
}

/** 行走圆弧相对落脚：沿当前 heading 切线前进 + 左右脚宽度（与直行同源，不再用绝对圆槽位）。 */
export function planArcSwingFoothold(
  geom: TurnGeometry,
  side: SingleLegSide,
  completedSteps: number,
  stanceFoot: { x: number; z: number; yaw: number },
): StepPlan {
  const k = completedSteps + 1;
  const psi = turnYawAtStep(geom, k);
  const heading = geom.pelvisYaw0 + psi;
  const fx = Math.cos(heading), fz = -Math.sin(heading);
  const lx = -fz, lz = fx; // 前进方向左侧
  const width = Math.max(0.14, Math.min(0.36, envNum('SQC_FAST_TURN_ARC_WIDTH', 0.25)));
  const dPsi = Math.abs(turnYawAtStep(geom, k) - turnYawAtStep(geom, Math.max(0, k - 1)));
  const inner = (side === 'l') === (geom.opt.headingDelta < 0);
  const footRadius = Math.max(0.15, geom.opt.radius + (inner ? -0.5 : 0.5) * width);
  const lead = Math.max(0.02, envNum('SQC_FAST_TURN_ARC_LEAD_GAIN', 1) * dPsi * footRadius);
  const lat = side === 'l' ? width : -width;
  const targetX = stanceFoot.x + fx * lead + lx * lat;
  const targetZ = stanceFoot.z + fz * lead + lz * lat;
  const targetYaw = geom.footYawRef[side] + psi;
  const dx = targetX - stanceFoot.x, dz = targetZ - stanceFoot.z;
  const fx0 = Math.cos(stanceFoot.yaw), fz0 = -Math.sin(stanceFoot.yaw);
  const lx0 = -fz0, lz0 = fx0;
  return {
    side,
    kind: 'turn',
    forward: dx * fx0 + dz * fz0,
    lateral: dx * lx0 + dz * lz0,
    yaw: Math.atan2(Math.sin(targetYaw - stanceFoot.yaw), Math.cos(targetYaw - stanceFoot.yaw)),
    targetX,
    targetZ,
    targetYaw,
    maxFeedback: 0,
  };
}

export function resolveTurnSwingFoothold(inp: TurnSwingFootholdInput): TurnSwingFootholdResult {
  const plan = inp.geom.opt.mode === 'arc'
    ? planArcSwingFoothold(inp.geom, inp.side, inp.completedSteps, inp.stanceFoot)
    : planTurnFootstep(inp.geom, inp.side, inp.completedSteps + 1, inp.stanceFoot);
  const yaw0 = inp.stanceFoot.yaw;
  const fx = Math.cos(yaw0), fz = -Math.sin(yaw0), lx = -fz, lz = fx;
  let targetX = Number.isFinite(plan.targetX)
    ? plan.targetX!
    : inp.stanceFoot.x + fx * plan.forward + lx * plan.lateral;
  let targetZ = Number.isFinite(plan.targetZ)
    ? plan.targetZ!
    : inp.stanceFoot.z + fz * plan.forward + lz * plan.lateral;

  const omegaP = Math.sqrt(9.81 / Math.max(0.3, inp.comY));
  const isArc = inp.geom.opt.mode === 'arc';
  const vRefEnd = isArc ? inp.geom.opt.forwardSpeed : 0;
  const predicted = predictCruiseTouchdown({
    com: inp.com,
    comY: inp.comY,
    remaining: inp.remaining,
    vRefStart: inp.vRefStart,
    vRefEnd,
    aRef: inp.aRef,
    velocityGain: inp.velocityGain,
    copMinX: inp.copMinX,
    copMaxX: inp.copMaxX,
    nominalZ: targetZ,
    nominalVZ: 0,
    maxAccel: envNum('SQC_FAST_ACCEL_MAX', 1.4),
  });
  const captureX = predicted.x + predicted.vx / omegaP;
  const captureZ = predicted.z + predicted.vz / omegaP;
  if (isArc) {
    // 弧线落脚锚定到当前 COM 的触地捕获点（heading 局部系），避免固定步长落脚跑在 COM 前面。
    const heading = inp.geom.pelvisYaw0 + turnYawAtStep(inp.geom, inp.completedSteps + 1);
    const fx = Math.cos(heading), fz = -Math.sin(heading);
    const lx = -fz, lz = fx;
    const width = Math.max(0.14, Math.min(0.36, envNum('SQC_FAST_TURN_ARC_WIDTH', 0.25)));
    const capF = (captureX - inp.stanceFoot.x) * fx + (captureZ - inp.stanceFoot.z) * fz;
    const vFwd = predicted.vx * fx + predicted.vz * fz;
    const vDes = inp.geom.opt.forwardSpeed;
    const margin = envNum('SQC_FAST_TURN_ARC_CAPTURE_MARGIN', 0.018);
    const gain = envNum('SQC_FAST_TURN_ARC_CAPTURE_GAIN', 0.18);
    const lead = clamp(capF + margin + gain * (vFwd - vDes), 0.02, 0.34);
    const lat = inp.side === 'l' ? width : -width;
    targetX = inp.stanceFoot.x + fx * lead + lx * lat;
    targetZ = inp.stanceFoot.z + fz * lead + lz * lat;
    plan.targetX = targetX;
    plan.targetZ = targetZ;
  }
  let corrX = 0, corrZ = 0;
  const capInPlace = Math.max(0, envNum('SQC_FAST_TURN_INPLACE_CAPTURE_CORR', 0));
  if (isArc || capInPlace > 0) {
    const cap = isArc ? Math.max(0, envNum('SQC_FAST_TURN_CAPTURE_CORR', 0.035)) : capInPlace;
    corrX = clamp(captureX - targetX, -cap, cap);
    corrZ = clamp(captureZ - targetZ, -cap, cap);
    targetX += corrX;
    targetZ += corrZ;
    plan.targetX = targetX;
    plan.targetZ = targetZ;
  }
  return {
    plan,
    targetX,
    targetZ,
    debug: {
      source: 'turn',
      plan,
      turn: {
        predicted: { x: predicted.x, z: predicted.z, vx: predicted.vx, vz: predicted.vz },
        captureX, captureZ, correctionX: corrX, correctionZ: corrZ,
      },
    },
  };
}
