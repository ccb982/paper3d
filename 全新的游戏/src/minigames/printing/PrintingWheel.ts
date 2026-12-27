// Reusable one-axis physical wheel. The selected sector is read from the actual
// rest angle; no unrelated result roll is performed after the animation.
const TAU = Math.PI * 2;
const mod = (x: number,n: number) => ((x % n) + n) % n;
export class PrintingWheel {
  angle = 0;
  velocity = 0;
  wear = 0;
  broken = false;
  private readonly friction = 36;
  get moving(): boolean { return Math.abs(this.velocity) > 0.001; }
  start(random = Math.random, turns = 4, direction = 1): boolean {
    if (this.moving || this.broken) return false;
    // Uniform residual angle + complete revolutions, realized by kinetic energy.
    const travel = TAU * (turns + random());
    this.velocity = Math.sign(direction || 1) * Math.sqrt(2 * this.friction * travel);
    return true;
  }
  impulse(strength = 12): void {
    if (this.broken) return;
    // Repeated impulses overload the axle; slow single turns are harmless.
    this.velocity = Math.max(-120, Math.min(120, this.velocity + strength));
    this.wear = Math.min(100, this.wear + Math.max(0, Math.abs(this.velocity) - 20) * 0.30);
    if (this.wear >= 100) { this.broken = true; this.velocity *= 0.42; }
  }
  step(dt: number): void {
    const v = this.velocity;
    if (!v) return;
    const a = this.friction * (this.broken ? 3 : 1);
    const t = Math.min(Math.max(0, dt), Math.abs(v)/a);
    this.angle = mod(this.angle + Math.sign(v)*(Math.abs(v)*t - a*t*t/2), TAU);
    this.velocity = Math.sign(v)*Math.max(0,Math.abs(v)-a*t);
  }
  sector(count: number): number {
    const slice = TAU/count;
    return Math.floor(mod(-this.angle + slice/2, TAU)/slice);
  }
}
