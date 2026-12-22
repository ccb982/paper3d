/**
 * Walk ↔ Stand handoff coordinator.
 * Owns only the handoff lifecycle: start acceptance, step budget, stop intent,
 * hold verification and final mode. It never writes joint commands or torques.
 */
export type HandoffMode = 'stand' | 'walk' | 'stopPlan' | 'holdVerify' | 'standHold' | 'failed';

export interface HandoffObserveResult {
  readonly stopWalk: boolean;
  readonly mode: HandoffMode;
  readonly stopRequested: boolean;
  readonly maxSteps: number;
}

export class WalkStandHandoff {
  private mode: HandoffMode = 'stand';
  private stopRequested = false;
  private maxSteps = 0;
  private stopStep: number | null = null;
  private recoveryUsed = 0;

  get state(): { mode: HandoffMode; stopRequested: boolean; maxSteps: number; stopStep: number | null; recoveryUsed: number } {
    return {
      mode: this.mode, stopRequested: this.stopRequested, maxSteps: this.maxSteps,
      stopStep: this.stopStep, recoveryUsed: this.recoveryUsed,
    };
  }

  reset(): void {
    this.mode = 'stand';
    this.stopRequested = false;
    this.maxSteps = 0;
    this.stopStep = null;
    this.recoveryUsed = 0;
  }

  beginWalk(opts?: { maxSteps?: number }): void {
    this.mode = 'walk';
    this.stopRequested = false;
    this.maxSteps = Math.max(0, Math.floor(Number(opts?.maxSteps ?? 0) || 0));
    this.stopStep = null;
    this.recoveryUsed = 0;
  }

  /** Called by WalkServoCommand.step after a physical step count update. */
  observe(count: number, phase: string, failed: boolean): HandoffObserveResult {
    if (failed) {
      this.mode = 'failed';
    } else {
      if (this.mode === 'walk' && this.maxSteps > 0 && count >= this.maxSteps) {
        this.stopRequested = true;
        this.stopStep = count;
        this.mode = 'stopPlan';
      }
      if (this.stopRequested && phase === 'hold') {
        this.mode = 'holdVerify';
      }
    }
    const stopWalk = this.stopRequested && this.mode === 'stopPlan';
    return { stopWalk, mode: this.mode, stopRequested: this.stopRequested, maxSteps: this.maxSteps };
  }

  requestStop(count: number): void {
    if (this.mode === 'failed' || this.mode === 'standHold') return;
    if (!this.stopRequested) {
      this.stopRequested = true;
      this.stopStep = count;
    }
    if (this.mode === 'walk') this.mode = 'stopPlan';
  }

  finishHold(): void {
    if (this.mode === 'failed') return;
    this.mode = 'standHold';
    this.stopRequested = true;
  }

  fail(): void { this.mode = 'failed'; }
}
