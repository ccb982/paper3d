export type HumanGaitPhase = 'IC' | 'LR' | 'MSt' | 'TSt' | 'PSw' | 'ISw' | 'MSw' | 'TSw';

export interface HumanPhaseBand {
  phase: HumanGaitPhase;
  start: number;
  end: number;
}

export const HUMAN_GAIT_BANDS: readonly HumanPhaseBand[] = [
  { phase: 'IC', start: 0.00, end: 0.02 },
  { phase: 'LR', start: 0.02, end: 0.12 },
  { phase: 'MSt', start: 0.12, end: 0.31 },
  { phase: 'TSt', start: 0.31, end: 0.50 },
  { phase: 'PSw', start: 0.50, end: 0.62 },
  { phase: 'ISw', start: 0.62, end: 0.75 },
  { phase: 'MSw', start: 0.75, end: 0.87 },
  { phase: 'TSw', start: 0.87, end: 1.00 },
];

export function humanPhaseFromPhi(phi: number): HumanGaitPhase {
  const x = ((phi % 1) + 1) % 1;
  for (const b of HUMAN_GAIT_BANDS) {
    if (x >= b.start && x < b.end) return b.phase;
  }
  return 'TSw';
}

export function limbPhasesFromPhi(phi: number): { l: HumanGaitPhase; r: HumanGaitPhase } {
  return { l: humanPhaseFromPhi(phi), r: humanPhaseFromPhi(phi + 0.5) };
}

export class GaitPhaseClock {
  phi = 0;
  cycleTime = 1.2;

  reset(phi = 0): void {
    this.phi = phi;
  }

  advance(dt: number, cycleTime?: number): number {
    if (cycleTime !== undefined && Number.isFinite(cycleTime) && cycleTime > 0.05) this.cycleTime = cycleTime;
    this.phi = (this.phi + dt / this.cycleTime) % 1;
    if (this.phi < 0) this.phi += 1;
    return this.phi;
  }

  phases(): { l: HumanGaitPhase; r: HumanGaitPhase } {
    return limbPhasesFromPhi(this.phi);
  }
}
