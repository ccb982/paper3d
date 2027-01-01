/** 只承认当前动作的新阶段或新的闭步。反复切回旧阶段、排队和身体抖动都不算进展。 */
export class ActionWatchdog {
  private owner: object | string | null = null;
  private stages = new Set<string>();
  private stalled = 0;
  private label = '';

  reset(): void {
    this.owner = null;
    this.stages.clear();
    this.stalled = 0;
    this.label = '';
  }

  get state() { return { action: this.label, seconds: this.stalled, limit: 5 }; }

  update(dt: number, owner: object | string | null, label = '', stage = ''): boolean {
    if (owner === null) { this.reset(); return false; }
    if (owner !== this.owner) {
      this.reset();
      this.owner = owner;
    }
    this.label = label;
    if (!this.stages.has(stage)) {
      this.stages.add(stage);
      this.stalled = 0;
    }
    if (Number.isFinite(dt) && dt > 0) this.stalled += dt;
    return this.stalled + 1e-8 >= 5;
  }
}
