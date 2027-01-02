// SimClock: the authoritative session gameplay clock, in seconds.
// main advances it using RenderManager.scaledDt, before updating the active mode.
// Scene-local stopwatches and fixed physics substeps consume that same delta.
// Wall time is reserved for diagnostic budgets, UI/input sampling and I/O.

let t = 0;

/** Called exactly once by the main mode-update loop, with the scaled game delta. */
export function advanceSimClock(dt: number): number {
  if (Number.isFinite(dt) && dt > 0) t += dt;
  return t;
}

/** Millisecond view of the same simulation clock for existing millisecond timers. */
export function simNowMs(): number { return t * 1000; }

/** Shared remaining-time rule; dt is the scaled game delta (or its accumulated proxy tick). */
export function advanceCooldown(remaining: number, dt: number): number {
  return Math.max(0, remaining - Math.max(0, dt));
}

/** A local periodic stopwatch driven by the shared game delta. Failed grants stay due. */
export function advancePeriodicTimer(elapsed: number, interval: number, dt: number, tryGrant: () => boolean): number {
  if (!(dt > 0) || !(interval > 0)) return elapsed;
  const next = elapsed + dt;
  if (next + 1e-8 < interval) return next;
  return tryGrant() ? Math.max(0, next - interval) : interval;
}

/** 每子步写入（main.simStep；单位秒） */
export function setSimNow(v: number): void {
  t = v;
}

/** 当前模拟时间（秒） */
export function simNow(): number {
  return t;
}
