/** 实时预算只保留不到一个物理拍的尾数。重负载阶段的欠帧不能留给下一招快进。 */
export class FrameClock {
  private fraction = 0;

  constructor(private readonly dt: number, readonly maxSteps: number) {}

  reset(): void { this.fraction = 0; }

  steps(seconds: number, scale: number): number {
    if (scale <= 0 || !Number.isFinite(seconds)) { this.reset(); return 0; }
    const total = this.fraction + Math.max(0, Math.min(seconds, this.dt * this.maxSteps)) * scale;
    const count = Math.floor(total / this.dt + 1e-9);
    this.fraction = Math.max(0, total - count * this.dt);
    return Math.min(this.maxSteps, count);
  }
}
