import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import { StandServoCommand } from '../standServo/standCommand';

export type WalkPhase = 'idle' | 'double' | 'shiftL' | 'swingL' | 'landL' | 'shiftR' | 'swingR' | 'landR';

export interface WalkOptions {
  stepLength: number;
  stepHeight: number;
  stepTime: number;
  shiftTime: number;
  stanceWidth: number;
}

export const DEFAULT_WALK_OPTIONS: WalkOptions = {
  stepLength: 0.0,
  stepHeight: 0.06,
  stepTime: 0.6,
  shiftTime: 0.35,
  stanceWidth: 0.30,
};

export interface WalkState {
  phase: WalkPhase;
  t: number;
  phaseT: number;
  supportSide: 'l' | 'r';
  stepCount: number;
  walking: boolean;
}

export class WalkServoCommand implements LowerBodyCommand {
  readonly id = 'walk' as const;
  readonly opt: WalkOptions;
  private readonly stand: StandServoCommand;
  private phase: WalkPhase = 'idle';
  private t = 0;
  private phaseT = 0;
  private supportSide: 'l' | 'r' = 'r';
  private stepCount = 0;
  private walking = false;
  private entryQ: Float64Array | null = null;

  constructor(private readonly n: number, opt: Partial<WalkOptions> = {}) {
    this.opt = { ...DEFAULT_WALK_OPTIONS, ...opt };
    this.stand = new StandServoCommand(n);
  }

  setWalking(on: boolean): void {
    if (on === this.walking) return;
    this.walking = on;
    if (on) {
      this.phase = 'double';
      this.t = 0;
      this.phaseT = 0;
      this.stepCount = 0;
      this.entryQ = null;
    } else {
      this.phase = 'idle';
      this.t = 0;
      this.phaseT = 0;
    }
  }

  state(): WalkState {
    return {
      phase: this.phase,
      t: this.t,
      phaseT: this.phaseT,
      supportSide: this.supportSide,
      stepCount: this.stepCount,
      walking: this.walking,
    };
  }

  reset(): void {
    this.stand.reset();
    this.phase = 'idle';
    this.t = 0;
    this.phaseT = 0;
    this.stepCount = 0;
    this.walking = false;
    this.entryQ = null;
  }

  /**
   * Walk command stage: M1 phase machine scaffold. Until the phase tasks and
   * MuscleSynergyWriter are wired, it returns the safe Stand command output and
   * only publishes the walk state.
   */
  step(ctx: LowerBodyContext): LowerBodyOutput {
    const dt = Math.max(1e-5, ctx.dt);
    this.t += dt;
    this.phaseT += dt;
    if (this.walking && !this.entryQ) {
      this.entryQ = new Float64Array(this.n);
      for (let i = 0; i < this.n; i++) this.entryQ[i] = ctx.world.body.dofs[i]?.angle ?? 0;
    }
    (globalThis as { __SQC_WALK_STATE?: unknown }).__SQC_WALK_STATE = {
      ...this.state(),
      t: +ctx.world.clock.toFixed(3),
      phaseT: +this.phaseT.toFixed(3),
    };
    return this.stand.step(ctx);
  }
}
