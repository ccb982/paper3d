export interface WalkStepMark {
  readonly index: number;
  readonly completed: number;
  readonly total: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly terminal: boolean;
  readonly armed: boolean;
}

/**
 * Explicit first/last-step boundary markers for the app walker. Bounded runs
 * mark the final step before it starts and stop exactly once after its landing
 * is confirmed. Unbounded runs keep the first marker only.
 */
export class WalkStepMarkers {
  private total = 0;
  private finalArmed = false;
  private terminal = false;
  private stopCommitted = false;

  begin(maxSteps = 0): void {
    const n = Math.floor(Number(maxSteps));
    this.total = Number.isFinite(n) && n > 0 ? n : 0;
    this.finalArmed = false;
    this.terminal = false;
    this.stopCommitted = false;
  }

  reset(): void {
    this.begin(0);
  }

  mark(completedSteps: number): WalkStepMark {
    const done = Math.max(0, Math.floor(Number(completedSteps) || 0));
    const bounded = this.total > 0;
    this.terminal = bounded && done >= this.total;
    const last = bounded && !this.terminal && done === this.total - 1;
    if (last) this.finalArmed = true;
    return {
      index: done + 1,
      completed: done,
      total: this.total,
      first: done === 0,
      last,
      terminal: this.terminal,
      armed: this.finalArmed,
    };
  }

  confirm(completedBefore: number): { finalStep: boolean; stopNow: boolean; mark: WalkStepMark } {
    const before = this.mark(completedBefore);
    const after = this.mark(completedBefore + 1);
    const stopNow = before.last && !this.stopCommitted;
    if (stopNow) this.stopCommitted = true;
    return { finalStep: before.last, stopNow, mark: after };
  }
}
