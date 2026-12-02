import type { World } from '../core/world';
import type { ControlModule } from '../core/control';
import type { CourtState } from '../core/court';
import { SquatRuntime } from '../core/squatRuntime';
import type { Stage2State } from '../core/servo/stage2Detect';
import type { Stage2PhaseTable } from '../core/servo/stage2PhaseTable';
import {
  DEFAULT_STAGE2_BASELINE_VECTOR,
  STAGE2_BASELINE_BOUNDS,
  STAGE2_BASELINE_KEYS,
  setStage2Baseline,
  stage2BaselineFromVector,
  type Stage2BaselineParams,
} from '../core/servo/stage2Baseline';

export interface RealTrainerInfo {
  phase: 'baseline' | 'candidate' | 'done' | 'stopped';
  generation: number;
  candidate: number;
  population: number;
  baselineScore: number;
  bestScore: number;
  score: number;
  alive: number;
  handoffT: number;
  reason: string;
  params: Stage2BaselineParams | null;
}

export interface RealTrainerRecord {
  generation: number;
  score: number;
  alive: number;
  handoffT: number;
  params: Stage2BaselineParams;
  vector: number[];
  phaseParams?: Stage2PhaseTable;
  phaseVector?: number[];
}

export interface RealTrainerOptions {
  world: World;
  control: ControlModule;
  population: number;
  elite: number;
  stage2Duration: number;
  descentDuration?: number;
  createCharacter?: () => { world: World; control: ControlModule };
  onStatus?: (info: RealTrainerInfo) => void;
  onCandidate?: (info: RealTrainerInfo) => void;
  onGeneration?: (info: RealTrainerInfo) => void;
  onBest?: (record: RealTrainerRecord, baseline: number) => void;
}

const clampVector = (v: number[]): number[] => STAGE2_BASELINE_KEYS.map((k, i) => {
  const [lo, hi] = STAGE2_BASELINE_BOUNDS[k];
  return Math.max(lo, Math.min(hi, Number.isFinite(v[i]) ? v[i]! : DEFAULT_STAGE2_BASELINE_VECTOR[i]!));
});

const BASE_SIGMA = [0.020, 0.008, 0.008, 0.004, 0.10, 0.10, 0.10, 0.10, 0.05, 0.10];

const rndn = (): number => {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

export class RealTrainer {
  private world: World;
  private control: ControlModule;
  private readonly population: number;
  private readonly elite: number;
  private readonly stage2Duration: number;
  private readonly descentDuration: number;
  private readonly opts: RealTrainerOptions;
  private active = false;
  private phase: RealTrainerInfo['phase'] = 'stopped';
  private generation = 1;
  private candidate = 0;
  private baselineScore = -Infinity;
  private bestScore = -Infinity;
  private bestParams: number[] | null = null;
  private mu = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
  private sigma = BASE_SIGMA.slice();
  private pop: Array<{ score: number; vector: number[]; alive: number }> = [];
  private rt: SquatRuntime | null = null;
  private currentVector: number[] = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
  private startClock = 0;
  private score = 0;
  private alive = 0;
  private handoffT = -1;
  private reason = '';
  private lastStatusT = 0;
  court: CourtState | null = null;

  constructor(opts: RealTrainerOptions) {
    this.opts = opts;
    this.world = opts.world;
    this.control = opts.control;
    this.population = Math.max(1, Math.floor(opts.population));
    this.elite = Math.max(1, Math.min(this.population, Math.floor(opts.elite)));
    this.stage2Duration = Math.max(0.1, opts.stage2Duration);
    this.descentDuration = Math.max(0.1, opts.descentDuration ?? 5.0);
  }

  get info(): RealTrainerInfo {
    return {
      phase: this.phase,
      generation: this.generation,
      candidate: this.candidate,
      population: this.population,
      baselineScore: this.baselineScore,
      bestScore: this.bestScore,
      score: this.score,
      alive: this.alive,
      handoffT: this.handoffT,
      reason: this.reason,
      params: this.bestParams ? stage2BaselineFromVector(this.bestParams) : null,
    };
  }

  start(): void {
    this.active = true;
    this.phase = 'baseline';
    this.generation = 1;
    this.candidate = 0;
    this.baselineScore = -Infinity;
    this.bestScore = -Infinity;
    this.bestParams = null;
    this.mu = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
    this.sigma = BASE_SIGMA.slice();
    this.pop = [];
    this.beginEpisode(DEFAULT_STAGE2_BASELINE_VECTOR, 'baseline');
    this.emitStatus();
  }

  stop(): void {
    this.active = false;
    this.phase = 'stopped';
    this.rt = null;
    this.court = null;
    this.emitStatus();
  }

  step(): void {
    if (!this.active) return;
    if (!this.rt) {
      if (this.phase === 'done') return;
      this.beginNextEpisode();
      return;
    }
    const rt = this.rt;
    rt.step();
    this.court = rt.court;
    if (this.court?.fall !== undefined && this.court.fall >= 0) {
      this.finishEpisode();
      return;
    }
    if (!this.court) {
      this.alive += 0;
    } else {
      const st = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
      if (st) {
        const err = st.l.hip.err * st.l.hip.err + st.r.hip.err * st.r.hip.err
          + st.l.knee.err * st.l.knee.err + st.r.knee.err * st.r.knee.err;
        const acc = st.l.hip.qddRaw ** 2 + st.r.hip.qddRaw ** 2
          + st.l.knee.qddRaw ** 2 + st.r.knee.qddRaw ** 2;
        this.score += this.world.dt - 8 * err * this.world.dt - 0.002 * acc * this.world.dt;
        if (this.court.fall < 0) this.alive += this.world.dt;
      }
      if (this.handoffT < 0) this.handoffT = this.court.t > 0 ? this.world.clock : -1;
    }
    const maxT = 2.0 + this.descentDuration + 1.0 + this.stage2Duration;
    if (this.world.clock - this.startClock > maxT) this.finishEpisode();
    if (this.world.clock - this.lastStatusT > 0.5) {
      this.lastStatusT = this.world.clock;
      this.emitStatus();
    }
  }

  private beginEpisode(vector: number[], phase: 'baseline' | 'candidate'): void {
    this.phase = phase;
    this.score = 0;
    this.alive = 0;
    this.handoffT = -1;
    this.reason = '';
    this.court = null;
    if (this.opts.createCharacter) {
      const c = this.opts.createCharacter();
      this.world = c.world;
      this.control = c.control;
    }
    setStage2Baseline(stage2BaselineFromVector(vector), this.world);
    delete (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
    this.currentVector = vector.slice();
    this.rt = new SquatRuntime(this.world, this.control);
    this.rt.start();
    this.startClock = this.world.clock;
  }

  private beginNextEpisode(): void {
    if (this.phase === 'baseline') return;
    if (this.candidate >= this.population) {
      this.endGeneration();
      return;
    }
    const vector = clampVector(this.mu.map((m, i) => m + this.sigma[i]! * rndn()));
    this.candidate++;
    this.beginEpisode(vector, 'candidate');
    this.emitStatus();
    this.opts.onCandidate?.(this.info);
  }

  private finishEpisode(): void {
    const rt = this.rt;
    const court = rt?.court ?? this.court;
    this.rt = null;
    this.court = court;
    this.reason = court?.reason || '';
    const finalScore = this.score + (court && court.fall < 0 ? 2 : 0) + this.alive * 0.1;
    if (this.phase === 'baseline') {
      this.baselineScore = finalScore;
      this.pop = [];
      this.score = finalScore;
      this.opts.onCandidate?.(this.info);
      this.phase = 'candidate';
      this.candidate = 0;
      this.emitStatus();
      this.beginNextEpisode();
      return;
    }
    this.pop.push({ score: finalScore, vector: this.currentVector.slice(), alive: this.alive });
    const info = this.info;
    info.score = finalScore;
    info.alive = this.alive;
    this.opts.onCandidate?.(info);
    if (this.pop.length < this.population) {
      this.beginNextEpisode();
      return;
    }
    this.endGeneration();
  }

  private endGeneration(): void {
    if (!this.pop.length) return;
    this.pop.sort((a, b) => b.score - a.score);
    const top = this.pop[0]!;
    if (top.score > Math.max(this.baselineScore, this.bestScore)) {
      this.bestScore = top.score;
      this.bestParams = top.vector.slice();
      const record: RealTrainerRecord = {
        generation: this.generation,
        score: top.score,
        alive: top.alive,
        handoffT: this.handoffT,
        params: stage2BaselineFromVector(top.vector),
        vector: top.vector.slice(),
      };
      setStage2Baseline(record.params, this.world);
      this.opts.onBest?.(record, this.baselineScore);
    }
    const elite = this.pop.slice(0, this.elite);
    this.mu = new Array<number>(STAGE2_BASELINE_KEYS.length).fill(0);
    for (const e of elite) for (let i = 0; i < this.mu.length; i++) this.mu[i]! += e.vector[i]! / elite.length;
    this.sigma = new Array<number>(STAGE2_BASELINE_KEYS.length).fill(0);
    for (let i = 0; i < this.sigma.length; i++) {
      for (const e of elite) this.sigma[i]! += (e.vector[i]! - this.mu[i]!) ** 2;
      this.sigma[i] = Math.max(0.002, Math.sqrt(this.sigma[i]! / elite.length));
    }
    this.generation++;
    this.candidate = 0;
    this.pop = [];
    this.emitStatus();
    this.opts.onGeneration?.(this.info);
    this.phase = 'baseline';
    this.beginEpisode(DEFAULT_STAGE2_BASELINE_VECTOR, 'baseline');
  }

  private emitStatus(): void {
    this.opts.onStatus?.(this.info);
  }
}
