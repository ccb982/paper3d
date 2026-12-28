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
import { arcPhaseAt, planArcPathFootstep } from './walkTurnPlanner';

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
  const psiFoot = inp.geom.opt.mode === 'arc'
    ? (inp.S && inp.T ? arcPhaseAt(inp.geom, 'swing', inp.completedSteps, inp.S, inp.S, inp.T).psi : turnYawAtStep(inp.geom, k))
    : 0;
  const plan = inp.geom.opt.mode === 'arc'
    ? planArcPathFootstep(inp.geom, inp.side, k, psiFoot, width)
    : inp.cycleTarget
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
  if (isArc) {
    const cap = Math.max(0, envNum('SQC_FAST_TURN_CAPTURE_CORR', 0.035));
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
