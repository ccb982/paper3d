import fs from 'node:fs';
import path from 'node:path';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { squatCourtSetup, squatFrame, type CourtState } from '../src/core/servo/squat';
import { supportClean } from '../src/core/servo/supportClean';
import { STAGE2_POLICY_COLS, STAGE2_POLICY_ROWS, type Stage2PolicyWeights } from '../src/core/servo/stage2Policy';
import type { Stage2State } from '../src/core/servo/stage2Detect';

const N = STAGE2_POLICY_ROWS * STAGE2_POLICY_COLS;
const POP = Number(process.env.TRAIN_POP ?? 12);
const GEN = Number(process.env.TRAIN_GEN ?? 8);
const ELITE = Math.max(2, Math.round(POP * 0.25));
const T = Number(process.env.TRAIN_T ?? 1.2);
const SIGMA0 = Number(process.env.TRAIN_SIGMA ?? 0.25);
const W_ERR = Number(process.env.TRAIN_W_ERR ?? 8);
const W_ACC = Number(process.env.TRAIN_W_ACC ?? 0.002);
const W_SURV = Number(process.env.TRAIN_W_SURV ?? 1);

const set = (w: number[]): void => {
  const p: Stage2PolicyWeights = { rows: STAGE2_POLICY_ROWS, cols: STAGE2_POLICY_COLS, w };
  (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS = p;
};

function episode(wts: number[]): number {
  set(wts);
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  w.controller = ctl;
  w.reset();
  const court: CourtState | null = squatCourtSetup(w, ctl, 2.0);
  const ctx = { sensors: ctl.sensors, bal: ctl.warner, body: w.body };
  let score = 0;
  let n = 0;
  let alive = 0;
  const steps = Math.max(1, Math.round(T / w.dt));
  for (let s = 0; s < steps; s++) {
    supportClean(ctx, 'r');
    supportClean(ctx, 'l');
    w.advance(1);
    if (court) squatFrame(w, ctl, court);
    const st = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    if (st) {
      const err = st.l.hip.err * st.l.hip.err + st.r.hip.err * st.r.hip.err
        + st.l.knee.err * st.l.knee.err + st.r.knee.err * st.r.knee.err;
      const acc = st.l.hip.qddRaw ** 2 + st.r.hip.qddRaw ** 2
        + st.l.knee.qddRaw ** 2 + st.r.knee.qddRaw ** 2;
      score += W_SURV * w.dt - W_ERR * err * w.dt - W_ACC * acc * w.dt;
      alive += w.dt;
      n++;
      if (Math.max(Math.abs(st.l.hip.err), Math.abs(st.r.hip.err), Math.abs(st.l.knee.err), Math.abs(st.r.knee.err)) > 0.8) {
        score -= 10;
        break;
      }
    }
    if (court && court.fall >= 0) { score -= 20; break; }
    const fz = w.body.footNormalForce('l', w.dt) + w.body.footNormalForce('r', w.dt);
    if (fz < 50) { score -= 5; break; }
  }
  return score + (court && court.fall < 0 ? 2 : 0) + alive * 0.1;
}

const rndn = (): number => {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

let mu = new Array<number>(N).fill(0);
let sigma = new Array<number>(N).fill(SIGMA0);
const best: { score: number; w: number[] } = { score: -Infinity, w: mu.slice() };
for (let g = 0; g < GEN; g++) {
  const pop: Array<{ score: number; w: number[] }> = [];
  for (let p = 0; p < POP; p++) {
    const w = mu.map((m, i) => m + sigma[i]! * rndn());
    pop.push({ score: episode(w), w });
  }
  pop.sort((a, b) => b.score - a.score);
  if (pop[0]!.score > best.score) { best.score = pop[0]!.score; best.w = pop[0]!.w; }
  const elite = pop.slice(0, ELITE);
  mu = new Array<number>(N).fill(0);
  for (const e of elite) for (let i = 0; i < N; i++) mu[i]! += e.w[i]! / elite.length;
  sigma = new Array<number>(N).fill(0);
  for (const e of elite) for (let i = 0; i < N; i++) sigma[i]! += (e.w[i]! - mu[i]!) ** 2;
  for (let i = 0; i < N; i++) sigma[i] = Math.max(0.02, Math.sqrt(sigma[i]! / elite.length));
  console.log(`gen=${g} best=${best.score.toFixed(4)} cur=${pop[0]!.score.toFixed(4)}`);
}
set(best.w);
const record = { time: new Date().toISOString(), source: 'tools/_train-stage2.ts', score: best.score, rows: STAGE2_POLICY_ROWS, cols: STAGE2_POLICY_COLS, w: best.w };
const dir = path.resolve('data/stage2');
fs.mkdirSync(dir, { recursive: true });
const resultsPath = path.join(dir, 'results.json');
let hist: unknown[] = [];
try { hist = JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as unknown[]; } catch {}
hist.push(record);
fs.writeFileSync(resultsPath, JSON.stringify(hist, null, 2));
fs.writeFileSync(path.join(dir, 'best.json'), JSON.stringify(record, null, 2));
fs.mkdirSync(path.resolve('public'), { recursive: true });
fs.writeFileSync(path.resolve('public/stage2-policy.json'), JSON.stringify(record, null, 2));
console.log(`RESULT ${JSON.stringify(record)}`);
console.log('SAVED data/stage2/best.json');
console.log('SAVED public/stage2-policy.json');
