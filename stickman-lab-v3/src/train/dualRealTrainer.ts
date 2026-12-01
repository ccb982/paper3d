import type { World } from '../core/world';
import type { ControlModule } from '../core/control';
import type { CourtState } from '../core/court';
import { SquatRuntime } from '../core/squatRuntime';
import type { Stage2State } from '../core/servo/stage2Detect';
import {
  DEFAULT_STAGE2_BASELINE_VECTOR,
  STAGE2_BASELINE_BOUNDS,
  STAGE2_BASELINE_KEYS,
  setStage2Baseline,
  stage2BaselineFromVector,
  type Stage2BaselineParams,
} from '../core/servo/stage2Baseline';
import type { RealTrainerInfo, RealTrainerRecord } from './realTrainer';

export interface DualCharacter {
  world: World;
  control: ControlModule;
}

export interface DualRealTrainerOptions {
  createA: () => DualCharacter;
  createB: () => DualCharacter;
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

interface PairRuntime {
  a: DualCharacter;
  b: DualCharacter;
  rtA: SquatRuntime;
  rtB: SquatRuntime;
  rngA: () => number;
  rngB: () => number;
  scoreA: number;
  scoreB: number;
  aliveA: number;
  aliveB: number;
  handoffA: number;
  handoffB: number;
  fallA: number;
  fallB: number;
  startClock: number;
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

const makeRng = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const withRandom = <T>(rng: () => number, fn: () => T): T => {
  const old = Math.random;
  Math.random = rng;
  try { return fn(); } finally { Math.random = old; }
};

export class DualRealTrainer {
  private readonly opts: DualRealTrainerOptions;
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
  private pair: PairRuntime | null = null;
  private currentVector = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
  private readonly seed: number;
  private lastStatusClock = 0;
  court: CourtState | null = null;

  constructor(opts: DualRealTrainerOptions) {
    this.opts = opts;
    this.seed = opts.seed ?? 1337;
  }

  get info(): RealTrainerInfo {
    const p = this.pair;
    return {
      phase: this.phase,
      generation: this.generation,
      candidate: this.candidate,
      population: this.opts.population,
      baselineScore: this.baselineScore,
      bestScore: this.bestScore,
      score: p?.scoreB ?? 0,
      alive: p?.aliveB ?? 0,
      handoffT: p?.handoffB ?? -1,
      reason: p?.a && p.rtA.court?.reason || p?.rtB.court?.reason || '',
      params: this.bestParams ? stage2BaselineFromVector(this.bestParams) : null,
    };
  }

  start(): void {
    this.active = true;
    this.phase = 'candidate';
    this.generation = 1;
    this.candidate = 0;
    this.baselineScore = -Infinity;
    this.bestScore = -Infinity;
    this.bestParams = null;
    this.mu = DEFAULT_STAGE2_BASELINE_VECTOR.slice();
    this.sigma = BASE_SIGMA.slice();
    this.pop = [];
    this.beginPair();
    this.emit();
  }

  stop(): void {
    this.active = false;
    this.phase = 'stopped';
    this.pair = null;
    this.court = null;
    this.emit();
  }

  step(): void {
    if (!this.active) return;
    if (!this.pair) {
      if (this.phase === 'done') return;
      this.beginPair();
      return;
    }
    const p = this.pair;
    withRandom(p.rngA, () => p.rtA.step());
    const sa = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    withRandom(p.rngB, () => p.rtB.step());
    const sb = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    this.court = p.rtA.court;
    const ca = p.rtA.court;
    const cb = p.rtB.court;
    if (ca && ca.fall < 0) p.scoreA += this.stageScore(sa, p.a.world.dt);
    if (cb && cb.fall < 0) p.scoreB += this.stageScore(sb, p.b.world.dt);
    if (ca && ca.fall < 0) p.aliveA += p.a.world.dt;
    if (cb && cb.fall < 0) p.aliveB += p.b.world.dt;
    if (ca && p.handoffA < 0) p.handoffA = p.a.world.clock;
    if (cb && p.handoffB < 0) p.handoffB = p.b.world.clock;
    const maxT = 2.0 + (this.opts.descentDuration ?? 5.0) + 1.0 + this.opts.stage2Duration;
    const doneA = (ca !== null && ca.fall >= 0) || p.a.world.clock - p.startClock > maxT;
    const doneB = (cb !== null && cb.fall >= 0) || p.b.world.clock - p.startClock > maxT;
    if (doneA && doneB) this.finishPair();
    else if (p.a.world.clock - this.lastStatusClock > 0.5) { this.lastStatusClock = p.a.world.clock; this.emit(); }
  }

  private stageScore(st: Stage2State | undefined, dt: number): number {
    if (!st) return 0;
    const err = st.l.hip.err * st.l.hip.err + st.r.hip.err * st.r.hip.err
      + st.l.knee.err * st.l.knee.err + st.r.knee.err * st.r.knee.err;
    const acc = st.l.hip.qddRaw ** 2 + st.r.hip.qddRaw ** 2
      + st.l.knee.qddRaw ** 2 + st.r.knee.qddRaw ** 2;
    return dt - 8 * err * dt - 0.002 * acc * dt;
  }

  private beginPair(): void {
    const seed = this.seed + this.generation * 1000 + this.candidate * 17;
    const rngA = makeRng(seed);
    const rngB = makeRng(seed);
    const a = withRandom(rngA, this.opts.createA);
    const b = withRandom(rngB, this.opts.createB);
    const vector = this.candidate === 0 ? this.mu.slice() : clampVector(this.mu.map((m, i) => m + this.sigma[i]! * rndn()));
    this.currentVector = vector;
    setStage2Baseline(stage2BaselineFromVector(DEFAULT_STAGE2_BASELINE_VECTOR), a.world);
    setStage2Baseline(stage2BaselineFromVector(vector), b.world);
    delete (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
    const rtA = new SquatRuntime(a.world, a.control);
    const rtB = new SquatRuntime(b.world, b.control);
    withRandom(rngA, () => rtA.start());
    withRandom(rngB, () => rtB.start());
    this.pair = {
      a, b, rtA, rtB, rngA, rngB,
      scoreA: 0, scoreB: 0,
      aliveA: 0, aliveB: 0,
      handoffA: -1, handoffB: -1,
      fallA: -1, fallB: -1,
      startClock: a.world.clock,
    };
    this.candidate++;
    this.emit();
  }

  private finishPair(): void {
    const p = this.pair;
    if (!p) return;
    const ca = p.rtA.court;
    const cb = p.rtB.court;
    p.fallA = ca?.fall ?? -1;
    p.fallB = cb?.fall ?? -1;
    const scoreA = p.scoreA + (ca && ca.fall < 0 ? 2 : 0) + p.aliveA * 0.1;
    const scoreB = p.scoreB + (cb && cb.fall < 0 ? 2 : 0) + p.aliveB * 0.1;
    this.baselineScore = scoreA;
    const info = this.info;
    info.score = scoreB;
    info.alive = p.aliveB;
    info.handoffT = p.handoffB;
    this.opts.onCandidate?.(info);
    this.pop.push({ score: scoreB, vector: this.currentVector.slice(), alive: p.aliveB });
    this.pair = null;
    this.court = ca;
    if (this.pop.length >= this.opts.population) this.endGeneration();
    else this.beginPair();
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
        alive: top.alive,
        handoffT: this.pair?.handoffB ?? -1,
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
    this.phase = 'candidate';
    this.emit();
    this.opts.onGeneration?.(this.info);
    this.beginPair();
  }

  private emit(): void {
    this.opts.onStatus?.(this.info);
  }
}
