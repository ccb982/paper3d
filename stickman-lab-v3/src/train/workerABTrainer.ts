import {
  DEFAULT_STAGE2_BASELINE_VECTOR,
  STAGE2_BASELINE_BOUNDS,
  STAGE2_BASELINE_KEYS,
  stage2BaselineFromVector,
  type Stage2BaselineParams,
} from '../core/servo/stage2Baseline';
import type { RealTrainerInfo, RealTrainerRecord } from './realTrainer';

interface WorkerState {
  score: number;
  alive: number;
  handoffT: number;
  fallT: number;
  reason: string;
  done: boolean;
  clock: number;
}

export interface WorkerABOptions {
  population: number;
  elite: number;
  stage2Duration: number;
  descentDuration?: number;
  seed?: number;
  onStatus?: (info: RealTrainerInfo) => void;
  onCandidate?: (info: RealTrainerInfo) => void;
  onGeneration?: (info: RealTrainerInfo) => void;
  onBest?: (record: RealTrainerRecord, baseline: number) => void;
}

const BASE_SIGMA = [0.020, 0.008, 0.008, 0.004, 0.10, 0.10, 0.10, 0.10, 0.05, 0.10];

const clampVector = (v: number[]): number[] => STAGE2_BASELINE_KEYS.map((k, i) => {
  const [lo, hi] = STAGE2_BASELINE_BOUNDS[k];
  return Math.max(lo, Math.min(hi, Number.isFinite(v[i]) ? v[i]! : DEFAULT_STAGE2_BASELINE_VECTOR[i]!));
});

const rndn = (): number => {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

class WorkerClient {
  private readonly worker: Worker;
  private readonly pending = new Map<number, (m: WorkerState | { type: 'ready' }) => void>();
  private readonly errors: Array<(e: string) => void> = [];
  private seq = 0;
  private readyResolve: (() => void) | null = null;
  private stateResolve: ((s: WorkerState) => void) | null = null;

  constructor() {
    console.log('[AB] creating worker');
    this.worker = new Worker(new URL('./squatWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onerror = (e) => {
      const msg = e.message || 'worker failed to load';
      console.error('[AB] worker error', msg, e);
      this.errors.forEach((fn) => fn(msg));
    };
    this.worker.onmessage = (ev: MessageEvent) => {
      const m = ev.data as { type: string; error?: string } & Partial<WorkerState>;
      if (m.type === 'ready') { console.log('[AB] worker ready'); this.readyResolve?.(); this.readyResolve = null; return; }
      if (m.type === 'error') { console.error('[AB] worker init error', m.error); this.errors.forEach((fn) => fn(m.error ?? 'worker error')); return; }
      if (m.type === 'state') {
        this.stateResolve?.(m as WorkerState);
        this.stateResolve = null;
      }
    };
  }

  init(params: number[], seed: number, duration: number, descent: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.errors.push(reject);
      console.log('[AB] send init');
      this.worker.postMessage({ type: 'init', params, seed, duration, descentDuration: descent });
    });
  }

  run(steps: number): Promise<WorkerState> {
    return new Promise((resolve, reject) => {
      this.stateResolve = resolve;
      this.errors.push(reject);
      this.worker.postMessage({ type: 'run', steps });
    });
  }

  stop(): void { this.worker.postMessage({ type: 'stop' }); this.worker.terminate(); }
}

export class WorkerABTrainer {
  private readonly opts: WorkerABOptions;
  private active = false;
  private generation = 1;
  private candidate = 0;
  private baselineScore = -Infinity;
  private bestScore = -Infinity;
  private bestParams: number[] | null = null;
  private mu = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
  private sigma = BASE_SIGMA.slice();
  private pop: Array<{ score: number; vector: number[]; alive: number }> = [];
  private currentVector = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
  private readonly seed: number;
  private pair: { a: WorkerClient; b: WorkerClient; scoreA: number; scoreB: number; clockA: number; clockB: number } | null = null;

  constructor(opts: WorkerABOptions) {
    this.opts = opts;
    this.seed = opts.seed ?? 1337;
  }

  get info(): RealTrainerInfo {
    return {
      phase: this.active ? 'candidate' : 'stopped',
      generation: this.generation,
      candidate: this.candidate,
      population: this.opts.population,
      baselineScore: this.baselineScore,
      bestScore: this.bestScore,
      score: 0,
      alive: 0,
      handoffT: -1,
      reason: '',
      params: this.bestParams ? stage2BaselineFromVector(this.bestParams) : null,
    };
  }

  start(): void {
    this.active = true;
    this.generation = 1;
    this.candidate = 0;
    this.baselineScore = -Infinity;
    this.bestScore = -Infinity;
    this.bestParams = null;
    this.mu = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
    this.sigma = BASE_SIGMA.slice();
    this.pop = [];
    void this.runPair();
  }

  stop(): void {
    this.active = false;
    this.pair?.a.stop();
    this.pair?.b.stop();
    this.pair = null;
  }

  private async runPair(): Promise<void> {
    if (!this.active) return;
    const vector = this.candidate === 0 ? this.mu.slice() : clampVector(this.mu.map((m, i) => m + this.sigma[i]! * rndn()));
    this.currentVector = vector;
    const seed = this.seed + this.generation * 1000 + this.candidate * 17;
    const a = new WorkerClient();
    const b = new WorkerClient();
    const pair = { a, b, scoreA: 0, scoreB: 0, clockA: 0, clockB: 0 };
    this.pair = pair;
    try {
      await Promise.all([
        a.init(DEFAULT_STAGE2_BASELINE_VECTOR, seed, this.opts.stage2Duration, this.opts.descentDuration ?? 5),
        b.init(vector, seed, this.opts.stage2Duration, this.opts.descentDuration ?? 5),
      ]);
      const maxBatches = Math.max(40, Math.ceil((2 + (this.opts.descentDuration ?? 5) + 1 + this.opts.stage2Duration) / (64 * 0.002)) + 20);
      let batches = 0;
      for (;;) {
        if (!this.active) return;
        if (++batches > maxBatches) {
          console.warn('[AB] pair timeout, force finish', batches);
          break;
        }
        console.log('[AB] run batch', batches);
        const [sa, sb] = await Promise.all([a.run(64), b.run(64)]);
        console.log('[AB] state', sa.clock, sb.clock, sa.done, sb.done);
        pair.scoreA = sa.score;
        pair.scoreB = sb.score;
        pair.clockA = sa.clock;
        pair.clockB = sb.clock;
        this.opts.onStatus?.({
          ...this.info,
          score: sb.score,
          alive: sb.alive,
          handoffT: sb.handoffT,
          reason: sb.reason,
        });
        if (sa.done && sb.done) break;
      }
      const sa = await this.finalState(a);
      const sb = await this.finalState(b);
      this.finishPair(sa, sb);
    } catch (e) {
      console.error('[AB] pair failed', e);
      this.opts.onStatus?.({ ...this.info, reason: String(e) });
    } finally {
      a.stop();
      b.stop();
      if (this.pair === pair) this.pair = null;
    }
  }

  private async finalState(client: WorkerClient): Promise<WorkerState> {
    return client.run(0);
  }

  private finishPair(sa: WorkerState, sb: WorkerState): void {
    this.candidate++;
    this.baselineScore = sa.score;
    this.opts.onCandidate?.({
      ...this.info,
      score: sb.score,
      alive: sb.alive,
      handoffT: sb.handoffT,
      reason: sb.reason,
    });
    this.pop.push({ score: sb.score, vector: this.currentVector.slice(), alive: sb.alive });
    if (this.pop.length < this.opts.population) {
      void this.runPair();
      return;
    }
    this.endGeneration();
  }

  private endGeneration(): void {
    this.pop.sort((a, b) => b.score - a.score);
    const top = this.pop[0]!;
    if (top.score > this.baselineScore) {
      this.bestScore = top.score;
      this.bestParams = top.vector.slice();
      const record: RealTrainerRecord = {
        generation: this.generation,
        score: top.score,
        alive: this.pop[0]!.alive,
        handoffT: -1,
        params: stage2BaselineFromVector(top.vector),
        vector: top.vector.slice(),
      };
      this.opts.onBest?.(record, this.baselineScore);
    }
    const elite = this.pop.slice(0, this.opts.elite);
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
    this.opts.onGeneration?.(this.info);
    void this.runPair();
  }
}
