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
import { arcPhaseAt, planArcFootstepFromStance, planArcPathFootstep } from './walkTurnPlanner';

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
  S?: number;
  T?: number;
  velocityGain: number;
  copMinX: number;
  copMaxX: number;
  /** 原地周期规划的显式落点（世界系）；提供时替代旧固定槽位 planTurnFootstep。 */
  cycleTarget?: { x: number; z: number; yaw: number };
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

export function resolveTurnSwingFoothold(inp: TurnSwingFootholdInput): TurnSwingFootholdResult {
  const width = Math.max(0.14, Math.min(0.36, envNum('SQC_FAST_TURN_ARC_WIDTH', 0.25)));
  const k = inp.completedSteps + 1;
  // 弧线以实测支撑脚为锚逐周期重建落点（避免固定圆心槽位累计漂移/步宽扩散）；
  // 原地仍走原槽位（或周期显式落点）。
  const psiFoot = inp.geom.opt.mode === 'arc'
    ? (inp.S && inp.T ? arcPhaseAt(inp.geom, 'swing', inp.completedSteps, inp.S, inp.S, inp.T).psi : turnYawAtStep(inp.geom, k))
    : 0;
  const plan = inp.cycleTarget
    ? {
        side: inp.side,
        kind: 'turn' as const,
        forward: 0,
        lateral: 0,
        yaw: Math.atan2(
          Math.sin(inp.cycleTarget.yaw - inp.stanceFoot.yaw),
          Math.cos(inp.cycleTarget.yaw - inp.stanceFoot.yaw),
        ),
        targetX: inp.cycleTarget.x,
        targetZ: inp.cycleTarget.z,
        targetYaw: inp.cycleTarget.yaw,
        maxFeedback: 0,
      }
    : inp.geom.opt.mode === 'arc'
      ? planArcFootstepFromStance({
          geom: inp.geom, side: inp.side, completedSteps: inp.completedSteps,
          stanceFoot: inp.stanceFoot, width,
        })
      : planTurnFootstep(inp.geom, inp.side, k, inp.stanceFoot);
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
  let corrX = 0, corrZ = 0;
  if (isArc && !inp.cycleTarget) {
    // 弧线触地预测仍在世界 x 轴（vRefEnd=forwardSpeed），朝向旋转后方向失真；
    // 默认不以它挪动已由实测支撑脚几何给出的落点（可用 env 显式打开做实验）。
    const cap = Math.max(0, envNum('SQC_FAST_TURN_ARC_CAPTURE_CORR', 0));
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
