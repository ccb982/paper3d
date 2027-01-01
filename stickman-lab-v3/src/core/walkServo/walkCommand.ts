import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { SingleLegReducedCommand, SingleLegState } from '../singleLegServo/singleLegReducedCommand';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { worldAngles } from '../singleLegServo/singleLegFootPath';
import type { Stage0FootState } from '../servo/pipelineTypes';
import { WalkStandHandoff } from './walkStandHandoff';
import type { StepPlan } from './walkStepPlan';
import { planStopAlignment, planTurnStep, type FootPlace, type StopAlignInput } from './stepPlanner';
import { turnPlanSteps, type WalkTurnOptions } from './turnPlanner';

export interface WalkState extends SingleLegState {
  stepCount: number;
  cycle: boolean;
  stopping: boolean;
  targetSpeed?: number;
  stage2?: boolean;
  app?: boolean;
  turn?: { mode: 'in-place' | 'arc'; headingDelta: number; radius: number | null } | null;
}

type WalkResult = { status: 'completed' | 'failed'; reason: string; steps: number };
type StepEngine = Pick<SingleLegReducedCommand, 'start' | 'state' | 'requestStep' | 'cancelPending' | 'pendingSide' | 'step' | 'requestStepPlan' | 'requestStopAlign'> & {
  setWalkOptions?: (opts: { targetSpeed?: number; stage2?: boolean; app?: boolean; maxSteps?: number; align?: boolean; plan?: StepPlan | null; turn?: WalkTurnOptions | null }) => void;
};
const debug = globalThis as typeof globalThis & {
  __SQC_WALK_STATE?: WalkState;
  __SQC_WALK_RESULT?: WalkResult;
  __SQC_WALK_DBG?: { decision: string };
  __SQC_WALK_FEET?: unknown;
};

/**
 * 自动行走只调度请求。左右按钮与这里共用同一个迈步状态机、上身参考和落脚记录。
 * 每帧只调用一次命令流水线，接重确认前不切支撑侧，停止时只取消尚未执行的一步。
 */
export class WalkServoCommand implements LowerBodyCommand {
  readonly id = 'walk' as const;
  private cycle = false;
  private stopping = false;
  private initialCount = 0;
  private confirmedCount = 0;
  private closedCycle: SingleLegState['lastCycle'];
  private observedPhase: SingleLegState['phase'] | null = null;
  private outcome: Readonly<WalkResult> | null = null;
  private finished = false;
  private targetSpeed = 0;
  private stage2 = false;
  private app = false;
  private alignMode = false;
  private turn: WalkTurnOptions | null = null;
  private carryWhole = false;
  private pendingStop: { align: boolean; fromSteps: number; waitNextStep: boolean } | null = null;
  private readonly handoff = new WalkStandHandoff();

  constructor(private readonly steps: StepEngine) {}

  get complete(): boolean { return this.finished; }
  get usesCycleTable(): boolean { return !!this.turn?.cycles; }
  /** 本轮已完成的步数（相对 start 时）。 */
  get stepsDone(): number { return this.confirmedCount; }
  get lastCycle() { return this.closedCycle; }
  get phase(): SingleLegState['phase'] | null { return this.observedPhase; }
  get result() { return this.outcome; }

  reset(): void {
    this.cycle = this.stopping = this.finished = false;
    this.alignMode = false;
    this.turn = null;
    this.carryWhole = false;
    this.pendingStop = null;
    this.handoff.reset();
    this.initialCount = 0;
    this.confirmedCount = 0;
    this.closedCycle = undefined;
    this.observedPhase = null;
    this.outcome = null;
    delete debug.__SQC_WALK_STATE;
    delete debug.__SQC_WALK_RESULT;
    delete debug.__SQC_WALK_FEET;
    delete debug.__SQC_WALK_DBG;
  }

  start(side: SingleLegSide, cycle: boolean, resume: boolean, opts?: { targetSpeed?: number; stage2?: boolean; app?: boolean; maxSteps?: number; align?: boolean; plan?: StepPlan | null; turn?: WalkTurnOptions | null }): boolean {
    const previous = resume ? this.steps.state() : null;
    if (resume) {
      if (!previous?.active || previous.phase === 'return' || previous.emergencyLand
        || (previous.result && previous.result !== 'held-step')) return false;
      if (previous.phase === 'hold') {
        if (!previous.frontFootSide || previous.result !== 'held-step') return false;
        // 继续错步时只允许已实测在前的脚接重。已有预约沿用，不重复入队。
        if (!this.steps.pendingSide && this.steps.requestStep(previous.frontFootSide) !== 'started') return false;
      } else if (!cycle) return false;
    } else {
      this.steps.start(side);
    }
    this.reset();
    this.initialCount = previous?.completedSteps ?? 0;
    this.cycle = cycle;
    this.turn = opts?.turn ?? null;
    this.targetSpeed = Math.max(0, Number(opts?.targetSpeed ?? (this.turn?.mode === 'arc' ? this.turn.forwardSpeed ?? 0.16 : 0)) || 0);
    this.stage2 = !!opts?.stage2;
    this.app = !!opts?.app || this.turn !== null;
    this.alignMode = !!opts?.align;
    const maxSteps = this.turn ? turnPlanSteps(this.turn) : Number(opts?.maxSteps ?? 0);
    this.handoff.beginWalk({ maxSteps });
    this.steps.setWalkOptions?.({ targetSpeed: this.targetSpeed, stage2: this.stage2, app: this.app, maxSteps, align: !!opts?.align, plan: opts?.plan ?? null, turn: this.turn });
    return true;
  }

  requestStepPlan(plan: StepPlan | null): void { this.steps.requestStepPlan(plan); }
  static planStopAlignment(inp: StopAlignInput): StepPlan | null { return planStopAlignment(inp); }
  static planTurnStep(inp: Parameters<typeof planTurnStep>[0]): StepPlan { return planTurnStep(inp); }

  private issueStop(align: boolean): void {
    this.pendingStop = null;
    this.stopping = true;
    this.handoff.requestStop(Math.max(0, (this.steps.state()?.completedSteps ?? 0) - this.initialCount));
    if (align) this.steps.requestStopAlign(true);
    else this.steps.cancelPending();
  }

  requestStop(opts: { align?: boolean } = {}): void {
    const align = opts.align !== false;
    // 持物直行停在双支撑 settle：此时重心常已越过双脚可捕获范围，立即原地锁死会前倒。
    // 保留用户停止意图，先让当前行走照常换到下一摆脚，进入摆动相位再派发停止（落点按停步捕获规划）。
    const st0 = this.steps.state();
    const ph0 = st0?.phase;
    if (!this.turn && ph0 && ph0 !== 'prepare' && ph0 !== 'hold') {
      this.pendingStop = {
        align,
        fromSteps: st0?.completedSteps ?? 0,
        waitNextStep: ph0 !== 'settle',
      };
      return;
    }
    this.issueStop(align);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    if (this.pendingStop) {
      const sNow = this.steps.state();
      const ph = sNow?.phase;
      const stepsNow = sNow?.completedSteps ?? 0;
      const p = this.pendingStop;
      const ready = !!ph && (ph === 'hold'
        || (ph === 'lift' && (!p.waitNextStep || stepsNow > p.fromSteps)));
      if (ready) {
        this.pendingStop = null;
        this.issueStop(p.align);
      }
    }
    const out = this.steps.step(ctx, true);
    const carry = !!ctx.stage0?.whole;
    this.carryWhole = carry;
    const s = this.steps.state();
    if (!s) return out;
    const count = (s.completedSteps ?? 0) - this.initialCount;
    this.confirmedCount = s.closedCycles ?? Math.max(0, count);
    this.closedCycle = s.lastCycle;
    this.observedPhase = s.phase;
    const held = s.phase === 'hold';
    if (s.slipStop && !this.stopping) {
      // 有效脚滑：立即停止行走，取消未执行步，当前摆动脚安全落地后进入双支撑/站立交接。
      this.stopping = true;
      this.handoff.requestStop(count);
      this.steps.cancelPending();
      (globalThis as { __SQC_WALK_SLIP_STOP_CMD?: unknown }).__SQC_WALK_SLIP_STOP_CMD = {
        t: +(ctx.world.clock).toFixed(3), reason: s.slipStopReason ?? 'slip', completed: count,
      };
    }
    const finalDelegate = !!out.delegate
      && out.kp !== undefined && out.kd !== undefined
      && (this.usesCycleTable || this.handoff.state.maxSteps > 0 || !!s.slipStop);
    const failed = (out.delegate && !finalDelegate) || (held && s.result !== 'held-step')
      || (finalDelegate && (s.result === 'no-weight-transfer' || s.result === 'unavailable-gait'));
    const handoff = this.handoff.observe(count, s.phase ?? '', failed);
    if (handoff.stopWalk && !this.stopping) {
      this.stopping = true;
      this.steps.requestStopAlign(true);
    }
    (globalThis as { __SQC_WALK_HANDOFF?: unknown }).__SQC_WALK_HANDOFF = this.handoff.state;
    let decision: string = s.phase;
    const turnMode = this.turn !== null;
    // 挪脚对齐一步 / 转向：必须等 FastWalkEngine 真正完成站立交接（out.delegate），
    // 不能在刚进入 hold 时就按普通单步命令提前结束——否则控制会切回单腿保持而丢支撑
    // （转向结束是旋转后的站姿，单腿保持 hold 处理不了，必须交接给 StandCommand）。
    const earlyHoldFinish = held && !s.slipStop && !this.alignMode && !turnMode && !carry
      && (this.stopping || (!this.cycle && count > 0));
    if (finalDelegate || failed || earlyHoldFinish) {
      this.finished = true;
      this.steps.cancelPending();
      decision = s.slipStop ? 'slip-stop' : failed ? s.result ?? 'lost-support' : finalDelegate ? 'standing' : 'double-support';
      if (failed) this.handoff.fail(); else this.handoff.finishHold();
      (globalThis as { __SQC_WALK_HANDOFF?: unknown }).__SQC_WALK_HANDOFF = this.handoff.state;
      this.outcome = Object.freeze({ status: failed ? 'failed' : 'completed', reason: decision, steps: this.confirmedCount });
      debug.__SQC_WALK_RESULT = this.outcome;
    } else if (held && this.cycle && !turnMode && !(carry && this.stopping) && s.frontFootSide && !this.steps.pendingSide) {
      this.steps.requestStep(s.frontFootSide);
      decision = 'next-' + s.frontFootSide;
    }
    debug.__SQC_WALK_STATE = {
      ...s, active: !this.finished, stepCount: this.confirmedCount, cycle: this.cycle,
      pendingSupport: this.steps.pendingSide, stopping: this.stopping,
      targetSpeed: this.targetSpeed, stage2: this.stage2, app: this.app,
      turn: this.turn ? { mode: this.turn.mode, headingDelta: this.turn.headingDelta, radius: this.turn.radius ?? null } : null,
    };
    debug.__SQC_WALK_DBG = { decision };
    const feet = ctx.stage0?.feet;
    if (feet && s.swingSide) {
      const foot = (f: Stage0FootState) => ({
        x: f.footX, y: f.footY, z: f.footZ, contact: f.contact, flat: f.flat, grip: f.gripLevel,
      });
      const l = foot(feet[0]!), r = foot(feet[1]!);
      const actual = s.swingSide === 'l' ? l : r;
      const target = s.landingTarget ?? s.swingTarget;
      const yaw = this.usesCycleTable ? worldAngles(ctx.world.body.torso().rotation())[1] : 0;
      const dx = l.x - r.x, dz = l.z - r.z;
      debug.__SQC_WALK_FEET = {
        l, r, stance: s.stanceSide, phase: s.phase, landStatus: s.result ?? s.support, actual, target,
        err: target && { x: actual.x - target.x, y: actual.y - target.y, z: actual.z - target.z },
        spacing: { step: Math.abs(dx * Math.cos(yaw) - dz * Math.sin(yaw)), width: dx * Math.sin(yaw) + dz * Math.cos(yaw) },
      };
    }
    return out;
  }
}
