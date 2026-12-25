import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
import type { ControlModule } from '../control';
import type { CourtState } from '../court';
import { squatFrame, isAsymStanceHold } from '../servo/squat';
import { proposeFootPosture } from './footPosture';
import { poseFrame } from '../servo/poseFrame';
import { detectStage2 } from '../servo/stage2Detect';
import { updateStage2Gains } from '../servo/stage2Gains';
import { authorityStage2 } from '../servo/stage2Authority';
import { planStep } from '../servo/stepPlanner';
import { updateSquatStep } from '../servo/squatStepController';
import { updateStage3Gate } from '../servo/stage3Gate';
import { getSquatCourt } from '../squatCourtContext';

type KernelGlobals = {
  __V3_SQUAT_COURT?: CourtState | null;
  __V3_SQUAT_CTL?: ControlModule | null;
};

/**
 * 蹲姿命令层：把蹲姿法庭的 squatFrame 力链封装成命令实例。
 * 不重写 IK/Fz/逆动力学；PD 执行器不变。
 */
export class SquatCommand implements LowerBodyCommand {
  readonly id = 'squat' as const;
  private readonly qRef: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;

  constructor(n: number) {
    this.qRef = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
  }

  reset(): void {
    this.qRef.fill(0);
    this.tauGravity.fill(0);
    this.ff.fill(0);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const court = getSquatCourt(ctx.world)?.court ?? null;
    const ctl = getSquatCourt(ctx.world)?.control ?? null;
    if (court && ctl) {
      const prevPlan = (globalThis as { __SQC_STEP_PLAN?: any }).__SQC_STEP_PLAN;
      updateSquatStep(ctx.world, ctl, prevPlan);
      squatFrame(ctx.world, ctl, court);
      const asymHold = isAsymStanceHold(ctx.world);
      const footTargets = ctl.footAnkle.getTargets();
      if (!asymHold && footTargets) proposeFootPosture(ctx.world, footTargets, 'squat.footPosture');
      if (!asymHold && String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_POSEREF ?? '1') === '1') poseFrame(ctx.world);
      const st2 = detectStage2(ctx.world, ctl);
      (globalThis as { __SQC_STAGE2_STATE?: unknown }).__SQC_STAGE2_STATE = st2;
      const plan = planStep((globalThis as { __SQC_STAGE0?: any }).__SQC_STAGE0, st2);
      const stepReq = (globalThis as { __SQC_STEP_REQUEST?: { request?: boolean; side?: 'l' | 'r'; reason?: string } }).__SQC_STEP_REQUEST;
      if (stepReq?.request) {
        plan.request = true;
        plan.side = stepReq.side === 'l' || stepReq.side === 'r' ? stepReq.side : plan.side;
        plan.reason = stepReq.reason ?? 'pre-loss-budget';
        if (Number.isFinite(plan.cpX)) plan.targetX = plan.cpX;
        if (Number.isFinite(plan.cpZ)) plan.targetZ = plan.cpZ;
      }
      (globalThis as { __SQC_STEP_PLAN?: unknown }).__SQC_STEP_PLAN = plan;
      updateStage3Gate(ctx.world, st2);
      updateStage2Gains(st2, ctx.dt, ctx.world);
      (globalThis as { __SQC_STAGE2_AUTHORITY?: unknown }).__SQC_STAGE2_AUTHORITY = authorityStage2(ctx.world, ctx.stage0!);
      for (let i = 0; i < this.qRef.length; i++) this.qRef[i] = ctx.world.body.dofs[i]!.angle;
      return {
        qRef: this.qRef,
        tauGravity: this.tauGravity,
        ff: this.ff,
        support: ctx.world.perception.support,
        mode: this.id,
        delegate: true,
      };
    }
    for (let i = 0; i < this.qRef.length; i++) this.qRef[i] = ctx.world.body.dofs[i]!.angle;
    return {
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support: ctx.world.perception.support,
      mode: this.id,
      delegate: true,
    };
  }
}
