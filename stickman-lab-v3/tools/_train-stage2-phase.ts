import fs from 'node:fs';
import path from 'node:path';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import type { CourtState } from '../src/core/court';
import { SquatRuntime } from '../src/core/squatRuntime';
import type { Stage2State } from '../src/core/servo/stage2Detect';
import {
  DEFAULT_STAGE2_BASELINE,
  setStage2Baseline,
  type Stage2BaselineParams,
} from '../src/core/servo/stage2Baseline';
import {
  DEFAULT_STAGE2_PHASE_VECTOR,
  STAGE2_PHASE_BASE_SIGMA,
  STAGE2_PHASE_TABLE_LEN,
  clampStage2PhaseVector,
  setStage2PhaseTable,
  stage2PhaseFromVector,
  stage2PhaseVector,
  type Stage2PhaseTable,
} from '../src/core/servo/stage2PhaseTable';

const N = STAGE2_PHASE_TABLE_LEN;
const POP = Number(process.env.TRAIN_POP ?? 12);
const GEN = Math.max(0, Math.trunc(Number(process.env.TRAIN_GEN ?? 8)));
const INFINITE = GEN === 0;
const RESUME = String(process.env.TRAIN_RESUME ?? '1') !== '0';
const ELITE = Math.max(2, Math.round(POP * 0.25));
const T = Number(process.env.TRAIN_T ?? 1.2);
const DESCENT_T = Number(process.env.TRAIN_DESCENT_T ?? Number(process.env.SQD_T ?? 5.0));
const SIGMA_SCALE = Math.max(0.01, Number(process.env.TRAIN_SIGMA ?? 1));
const W_ERR = Number(process.env.TRAIN_W_ERR ?? 8);
const W_ACC = Number(process.env.TRAIN_W_ACC ?? 0.002);
const W_SURV = Number(process.env.TRAIN_W_SURV ?? 1000);
const W_DONE = Number(process.env.TRAIN_W_DONE ?? 100);
const QUALITY_CAP = Number(process.env.TRAIN_QUALITY_CAP ?? 200);
const SEEDS = (process.env.TRAIN_SEEDS ?? '101,202').split(',').map(Number).filter(Number.isFinite);
const BASE_SIGMA = STAGE2_PHASE_BASE_SIGMA;
let startedAt = Date.now();

type TrajFrame = { t: number; p: number[]; fzL: number; fzR: number; fall: number; reason: string };
type EpisodeResult = { score: number; alive: number; handoffT: number; fallT: number; reason: string; frames?: TrajFrame[] };
type TrajPoint = { name: string; kind: 'center' | 'anchor'; key: string };
const TRAJ_POINTS: TrajPoint[] = [
  { name: 'torso', kind: 'center', key: 'torso' },
  { name: 'neck', kind: 'anchor', key: 'neck' },
  { name: 'head', kind: 'center', key: 'head' },
  { name: 'shoulder_l', kind: 'anchor', key: 'shoulder_l' },
  { name: 'elbow_l', kind: 'anchor', key: 'elbow_l' },
  { name: 'hand_l', kind: 'center', key: 'hand_l' },
  { name: 'shoulder_r', kind: 'anchor', key: 'shoulder_r' },
  { name: 'elbow_r', kind: 'anchor', key: 'elbow_r' },
  { name: 'hand_r', kind: 'center', key: 'hand_r' },
  { name: 'hip_l', kind: 'anchor', key: 'hip_l' },
  { name: 'knee_l', kind: 'anchor', key: 'knee_l' },
  { name: 'ankle_l', kind: 'anchor', key: 'foot_l' },
  { name: 'toe_l', kind: 'center', key: 'mfoot_l' },
  { name: 'hip_r', kind: 'anchor', key: 'hip_r' },
  { name: 'knee_r', kind: 'anchor', key: 'knee_r' },
  { name: 'ankle_r', kind: 'anchor', key: 'foot_r' },
  { name: 'toe_r', kind: 'center', key: 'mfoot_r' },
];

function trajFrame(w: World, court: CourtState | null): TrajFrame {
  const p: number[] = [];
  for (const pt of TRAJ_POINTS) {
    if (pt.kind === 'anchor') {
      const di = w.body.dofByName(pt.key, 2);
      const d = di >= 0 ? w.body.dofs[di] : undefined;
      if (d) { p.push(d.anchorWorld[0]!, d.anchorWorld[1]!, d.anchorWorld[2]!); continue; }
    }
    const bi = w.body.indexByKey.get(pt.key);
    const body = bi === undefined ? null : w.body.bodies[bi];
    const t = body?.translation();
    p.push(t?.x ?? 0, t?.y ?? 0, t?.z ?? 0);
  }
  return {
    t: w.clock,
    p,
    fzL: w.body.footNormalForce('l', w.dt),
    fzR: w.body.footNormalForce('r', w.dt),
    fall: court?.fall ?? -1,
    reason: court?.reason ?? '',
  };
}

function writeTrajectory(gen: number, total: number, score: number | null, frames: TrajFrame[], alive = -1, handoffT = -1, fallT = -1, reason = '', candidate = 0, pop = 0): void {
  fs.mkdirSync(path.resolve('public'), { recursive: true });
  fs.writeFileSync(path.resolve('public/stage2-training.json'), JSON.stringify({
    time: new Date().toISOString(),
    gen,
    total,
    score,
    alive,
    handoffT,
    fallT,
    reason,
    candidate,
    pop,
    keys: TRAJ_POINTS.map((p) => p.name),
    frames,
  }));
}

const applyPhase = (v: number[]): Stage2PhaseTable => {
  delete (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
  setStage2Baseline(DEFAULT_STAGE2_BASELINE);
  const p = stage2PhaseFromVector(v);
  setStage2PhaseTable(p);
  return p;
};

const clampVector = (v: number[]): number[] => clampStage2PhaseVector(v);

function episode(params: number[], opts: { onFrame?: (f: TrajFrame) => void; duration?: number; onHandoff?: (t: number) => void; seed?: number } = {}): EpisodeResult {
  const duration = opts.duration ?? T;
  if (opts.seed !== undefined) Math.random = mulberry(opts.seed);
  applyPhase(params);
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  const rt = new SquatRuntime(w, ctl);
  const oldSqd = process.env.SQD_T;
  process.env.SQD_T = String(DESCENT_T);
  rt.start();
  process.env.SQD_T = oldSqd;
  let errInt = 0;
  let accInt = 0;
  let alive = 0;
  let lastRecord = -1;
  const capture = (): void => {
    if (!opts.onFrame) return;
    if (w.clock - lastRecord < 0.02) return;
    lastRecord = w.clock;
    opts.onFrame(trajFrame(w, rt.court));
  };
  capture();
  const prepT = 2.0 + DESCENT_T + 1.0;
  const steps = Math.max(1, Math.round((prepT + duration) / w.dt));
  let handoffT = -1;
  for (let s = 0; s < steps; s++) {
    const step = rt.step();
    if (step.handoff) {
      handoffT = step.handoffT;
      opts.onHandoff?.(handoffT);
    }
    capture();
    const court = rt.court;
    const st = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    if (court && st) {
      const err = st.l.hip.err * st.l.hip.err + st.r.hip.err * st.r.hip.err
        + st.l.knee.err * st.l.knee.err + st.r.knee.err * st.r.knee.err;
      const acc = st.l.hip.qddRaw ** 2 + st.r.hip.qddRaw ** 2
        + st.l.knee.qddRaw ** 2 + st.r.knee.qddRaw ** 2;
      errInt += err * w.dt;
      accInt += acc * w.dt;
      if (court.fall < 0) alive += w.dt;
    }
    if (court && court.fall >= 0) break;
  }
  const court = rt.court;
  const den = Math.max(0.1, alive);
  const quality = Math.min(QUALITY_CAP, W_ERR * (errInt / den) + W_ACC * (accInt / den));
  const score = alive * W_SURV - quality + (court && court.fall < 0 ? W_DONE : 0);
  return { score, alive, handoffT, fallT: court?.fall ?? -1, reason: court?.reason ?? '' };
}

function evaluate(params: number[], opts: { onFrame?: (f: TrajFrame) => void } = {}): EpisodeResult {
  const results: EpisodeResult[] = [];
  for (const seed of SEEDS) {
    const frames: TrajFrame[] = [];
    const r = episode(params, { ...opts, seed, onFrame: opts.onFrame ? (f) => frames.push(f) : undefined });
    r.frames = frames;
    results.push(r);
  }
  const n = Math.max(1, results.length);
  const score = results.reduce((a, r) => a + r.score, 0) / n;
  const alive = results.reduce((a, r) => a + r.alive, 0) / n;
  return {
    score,
    alive,
    handoffT: results[0]?.handoffT ?? -1,
    fallT: results[0]?.fallT ?? -1,
    reason: results.map((r) => r.reason).filter(Boolean).join(' | '),
    frames: results[0]?.frames ?? [],
  };
}

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const trainRng = mulberry(Number(process.env.TRAIN_SEED ?? 9001));
const rndn = (): number => {
  let u = 0, v = 0;
  while (u === 0) u = trainRng();
  while (v === 0) v = trainRng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

type TrainState = {
  version: 3;
  nextGen: number;
  mu: number[];
  sigma: number[];
  best: { score: number; params: number[] } | null;
  startedAt: number;
  config?: { pop: number; gen: number; t: number; elite: number; descentT: number };
};
const stateDir = path.resolve('data/stage2');
const statePath = path.join(stateDir, 'train-state.json');
const resultsPath = path.join(stateDir, 'results.json');
const baselinePath = path.join(stateDir, 'best.json');
const publicBaselinePath = path.resolve('public/stage2-baseline.json');

const readState = (): TrainState | null => {
  if (!RESUME) return null;
  try {
    const st = JSON.parse(fs.readFileSync(statePath, 'utf8')) as TrainState;
    if (st.version !== 3 || !Array.isArray(st.mu) || !Array.isArray(st.sigma)) return null;
    if (st.mu.length !== N || st.sigma.length !== N) return null;
    if (st.best && (!Array.isArray(st.best.params) || st.best.params.length !== N)) return null;
    return st;
  } catch { return null; }
};

const readBaselineFile = (file: string): { score: number; params: number[] } | null => {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { score?: unknown; phaseVector?: number[]; phaseParams?: Stage2PhaseTable; vector?: number[] };
    const v = Array.isArray(raw.phaseVector) && raw.phaseVector.length === N
      ? raw.phaseVector
      : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : null;
    if (v && v.length === N) {
      return { score: Number.isFinite(raw.score) ? Number(raw.score) : -Infinity, params: clampVector(v) };
    }
  } catch {}
  return null;
};

const saved = readState();
const loadedBaseline = saved ? null : ([
  process.env.TRAIN_INIT_BASELINE,
  publicBaselinePath,
  baselinePath,
].filter(Boolean) as string[]).map((f) => readBaselineFile(f)).find((x) => !!x) ?? null;
let startGen = saved?.nextGen ?? 0;
let mu = saved?.mu ?? loadedBaseline?.params ?? DEFAULT_STAGE2_PHASE_VECTOR.slice();
let sigma = saved?.sigma ?? BASE_SIGMA.map((s) => Math.max(0.002, s * SIGMA_SCALE));
let best: { score: number; params: number[] } | null = saved?.best ?? null;
if (saved?.startedAt) startedAt = saved.startedAt;
const endGen = INFINITE ? Infinity : startGen + GEN;
fs.mkdirSync(stateDir, { recursive: true });
let nextGen = startGen;
const saveState = (): void => {
  const st: TrainState = {
    version: 3,
    nextGen,
    mu,
    sigma,
    best,
    startedAt,
    config: { pop: POP, gen: GEN, t: T, elite: ELITE, descentT: DESCENT_T },
  };
  fs.writeFileSync(statePath, JSON.stringify(st));
};
const saveRecord = (record: { time: string; source: string; gen: number; score: number; params: Stage2BaselineParams; phaseParams: Stage2PhaseTable; phaseVector: number[]; vector: number[] }, append: boolean): void => {
  fs.mkdirSync(stateDir, { recursive: true });
  if (append) {
    let hist: unknown[] = [];
    try { hist = JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as unknown[]; } catch {}
    hist.push(record);
    fs.writeFileSync(resultsPath, JSON.stringify(hist, null, 2));
  }
  fs.writeFileSync(baselinePath, JSON.stringify(record, null, 2));
  fs.mkdirSync(path.resolve('public'), { recursive: true });
  fs.writeFileSync(publicBaselinePath, JSON.stringify(record, null, 2));
};
const stop = (): void => {
  saveState();
  console.log('TRAIN_STOPPED checkpoint saved');
  process.exit(0);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

writeTrajectory(0, INFINITE ? 0 : endGen, null, []);
const baseline = evaluate(DEFAULT_STAGE2_PHASE_VECTOR);
const baselineScore = baseline.score;
if (loadedBaseline && loadedBaseline.score > baselineScore) best = { score: loadedBaseline.score, params: loadedBaseline.params };
console.log(`TRAIN_BASELINE ${JSON.stringify({ score: baselineScore, alive: baseline.alive, warmStart: loadedBaseline?.score ?? null, best: best?.score ?? null })}`);
console.log(`TRAIN_START ${JSON.stringify({ pop: POP, gen: GEN, infinite: INFINITE, startGen, endGen: INFINITE ? 0 : endGen, resume: !!saved, elite: ELITE, t: T, descentT: DESCENT_T, baseline: baselineScore, params: N, seeds: SEEDS })}`);
nextGen = startGen;
saveState();

for (let g = startGen; g < endGen; g++) {
  const pop: Array<{ score: number; params: number[]; alive: number }> = [];
  for (let p = 0; p < POP; p++) {
    console.log(`TRAIN_CANDIDATE_START ${JSON.stringify({ gen: g + 1, total: INFINITE ? 0 : endGen, candidate: p + 1, pop: POP })}`);
    const params = clampVector(mu.map((m, i) => m + sigma[i]! * rndn()));
    const frames: TrajFrame[] = [];
    const r = evaluate(params, { onFrame: (f) => frames.push(f) });
    pop.push({ score: r.score, params, alive: r.alive });
    writeTrajectory(g + 1, INFINITE ? 0 : endGen, r.score, frames, r.alive, r.handoffT, r.fallT, r.reason, p + 1, POP);
    console.log(`TRAIN_CANDIDATE ${JSON.stringify({ gen: g + 1, total: INFINITE ? 0 : endGen, candidate: p + 1, pop: POP, score: r.score, alive: r.alive })}`);
  }
  pop.sort((a, b) => b.score - a.score);
  const bestRef = Math.max(baselineScore, best?.score ?? -Infinity);
  if (pop[0]!.score > bestRef) {
    best = { score: pop[0]!.score, params: pop[0]!.params };
    saveRecord({ time: new Date().toISOString(), source: 'tools/_train-stage2-phase.ts', gen: g + 1, score: best.score, params: DEFAULT_STAGE2_BASELINE, phaseParams: stage2PhaseFromVector(best.params), phaseVector: best.params.slice(), vector: best.params.slice() }, true);
  }
  if (pop[0]!.score > bestRef) {
    const elite = pop.slice(0, ELITE);
    mu = new Array<number>(N).fill(0);
    for (const e of elite) for (let i = 0; i < N; i++) mu[i]! += e.params[i]! / elite.length;
    sigma = new Array<number>(N).fill(0);
    for (const e of elite) for (let i = 0; i < N; i++) sigma[i]! += (e.params[i]! - mu[i]!) ** 2;
    for (let i = 0; i < N; i++) sigma[i] = Math.max(0.002, Math.sqrt(sigma[i]! / elite.length));
  }
  const scores = pop.map((p) => p.score);
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const aliveValues = pop.map((p) => p.alive);
  const aliveMean = aliveValues.reduce((a, b) => a + b, 0) / aliveValues.length;
  console.log(`gen=${g} best=${(best?.score ?? baselineScore).toFixed(4)} cur=${pop[0]!.score.toFixed(4)}`);
  console.log(`TRAIN_PROGRESS ${JSON.stringify({ gen: g + 1, total: INFINITE ? 0 : endGen, best: best?.score ?? baselineScore, cur: pop[0]!.score, mean, min: Math.min(...scores), max: Math.max(...scores), aliveBest: pop[0]!.alive, aliveMean, aliveMin: Math.min(...aliveValues), aliveMax: Math.max(...aliveValues), elapsed: (Date.now() - startedAt) / 1000 })}`);
  nextGen = g + 1;
  saveState();
}

saveState();
if (best && best.score > baselineScore) {
  applyPhase(best.params);
  const finalRecord = { time: new Date().toISOString(), source: 'tools/_train-stage2-phase.ts', gen: nextGen, score: best.score, params: DEFAULT_STAGE2_BASELINE, phaseParams: stage2PhaseFromVector(best.params), phaseVector: best.params.slice(), vector: best.params.slice() };
  saveRecord(finalRecord, false);
  console.log(`RESULT ${JSON.stringify(finalRecord)}`);
  console.log('SAVED data/stage2/best.json');
  console.log('SAVED public/stage2-baseline.json');
} else {
  fs.rmSync(publicBaselinePath, { force: true });
  console.log(`RESULT ${JSON.stringify({ baseline: baselineScore, params: null })}`);
  console.log('BASELINE_WINS no baseline params saved');
}
