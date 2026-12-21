import type { World } from '../world';

export type DisturbanceDirection = 'forward' | 'back' | 'left' | 'right';

export interface DisturbanceEvent {
  id: number;
  t: number;
  step: number;
  phase: string;
  swingSide: 'l' | 'r' | null;
  direction: DisturbanceDirection;
  pct: number;
  forceN: number;
  durationS: number;
  impulseNS: number;
  appliedNS: number;
  startedAt: number;
  endedAt: number | null;
}

/**
 * Application/test disturbance source. Lives outside the controller and injects
 * horizontal impulses into the pelvis; the controller only sees their physical result.
 */
export class WalkDisturbanceDirector {
  active = false;
  pct = 1.0;
  durationS = 0.15;
  private eventId = 0;
  private triggeredStep = -1;
  private dirIndex = 0;
  private current: DisturbanceEvent | null = null;
  private remainingS = 0;
  private forceX = 0;
  private forceZ = 0;
  private events: DisturbanceEvent[] = [];

  configure(pct = 1.0, durationS = 0.15): void {
    this.pct = Math.max(0, pct);
    this.durationS = Math.max(0.01, durationS);
  }

  start(pct = this.pct): void {
    this.configure(pct, this.durationS);
    this.active = true;
    this.remainingS = 0;
    this.current = null;
    this.triggeredStep = -1;
    this.dirIndex = 0;
    this.events = [];
    (globalThis as { __SQC_WALK_DISTURBANCE?: unknown }).__SQC_WALK_DISTURBANCE = {
      active: true, pct: this.pct, durationS: this.durationS, running: false, event: null, events: this.events,
    };
  }

  stop(): void {
    this.active = false;
    this.remainingS = 0;
    this.current = null;
    this.forceX = 0;
    this.forceZ = 0;
    (globalThis as { __SQC_WALK_DISTURBANCE?: unknown }).__SQC_WALK_DISTURBANCE = {
      active: false, pct: this.pct, durationS: this.durationS, running: false, event: null,
      events: this.events.slice(-8),
    };
  }

  private canTrigger(st: Record<string, unknown>): boolean {
    const phase = String(st.phase ?? '');
    if (phase !== 'lift' && phase !== 'single') return false;
    const step = Number(st.completedSteps ?? 0);
    if (step === this.triggeredStep) return false;
    const swing = st.swingSide === 'l' ? 'l' : 'r';
    const swingContact = st.swingContact === true;
    const swingLoad = Number(st.swingLoad ?? (swingContact ? 1 : 0));
    return !swingContact || swingLoad < 0.05;
  }

  private nextDirection(): { name: DisturbanceDirection; x: number; z: number } {
    const names: DisturbanceDirection[] = ['forward', 'left', 'back', 'right'];
    const name = names[this.dirIndex++ % names.length]!;
    if (name === 'forward') return { name, x: 1, z: 0 };
    if (name === 'back') return { name, x: -1, z: 0 };
    if (name === 'left') return { name, x: 0, z: 1 };
    return { name, x: 0, z: -1 };
  }

  step(w: World, dt: number): void {
    if (!this.active) return;
    const g = globalThis as {
      __SQC_SLS_STATE?: Record<string, unknown>;
      __SQC_WALK_STATE?: { active?: boolean };
    };
    const walk = g.__SQC_WALK_STATE;
    const st = g.__SQC_SLS_STATE;
    if (!walk?.active || !st) { this.remainingS = 0; return; }
    if (this.remainingS <= 0 && this.canTrigger(st)) {
      this.remainingS = this.durationS;
      this.triggeredStep = Number(st.completedSteps ?? 0);
      const dir = this.nextDirection();
      const mass = w.sk.massTotal;
      const force = (this.pct / 100) * mass * 9.81;
      this.forceX = dir.x * force;
      this.forceZ = dir.z * force;
      const ev: DisturbanceEvent = {
        id: ++this.eventId, t: +w.clock.toFixed(4), step: Number(st.completedSteps ?? 0),
        phase: String(st.phase ?? ''), swingSide: st.swingSide === 'l' ? 'l' : 'r',
        direction: dir.name, pct: this.pct, forceN: +force.toFixed(3), durationS: this.durationS,
        impulseNS: +(force * this.durationS).toFixed(4), appliedNS: 0,
        startedAt: w.clock, endedAt: null,
      };
      this.current = ev;
      this.events.push(ev);
      if (this.events.length > 64) this.events.shift();
    }
    if (this.remainingS > 0) {
      const h = Math.min(dt, this.remainingS);
      const bi = w.body.indexByKey.get('torso');
      if (bi !== undefined) {
        const rb = w.body.bodies[bi]!;
        const ix = this.forceX * h;
        const iz = this.forceZ * h;
        rb.applyImpulse({ x: ix, y: 0, z: iz }, true);
        if (this.current) this.current.appliedNS = +(this.current.appliedNS + Math.hypot(ix, iz)).toFixed(4);
      }
      this.remainingS -= h;
      if (this.remainingS <= 1e-9) {
        this.remainingS = 0;
        if (this.current) this.current.endedAt = +w.clock.toFixed(4);
      }
    }
    (globalThis as { __SQC_WALK_DISTURBANCE?: unknown }).__SQC_WALK_DISTURBANCE = {
      active: true, pct: this.pct, durationS: this.durationS, running: this.remainingS > 0,
      event: this.current, events: this.events.slice(-8),
    };
  }
}
