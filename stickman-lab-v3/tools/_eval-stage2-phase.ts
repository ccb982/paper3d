import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import type { Stage2State } from '../src/core/servo/stage2Detect';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import {
  DEFAULT_STAGE2_PHASE_VECTOR,
  STAGE2_PHASE_TABLE_LEN,
  setStage2PhaseTable,
  stage2PhaseFromVector,
  stage2PhaseVector,
  type Stage2PhaseTable,
} from '../src/core/servo/stage2PhaseTable';

const T = Number(process.env.EVAL_T ?? 1.2);
const DESCENT_T = Number(process.env.EVAL_DESCENT_T ?? 5.0);
const SEEDS = (process.env.EVAL_SEEDS ?? '101,202,303').split(',').map(Number).filter(Number.isFinite);

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

type Result = { seed: number; score: number; alive: number; fallT: number; reason: string; handoffT: number };
type BestFile = { score?: number; phaseVector?: number[]; phaseParams?: Stage2PhaseTable };

const bestRaw = JSON.parse(fs.readFileSync('data/stage2/best.json', 'utf8')) as BestFile;
const best = bestRaw.phaseVector && bestRaw.phaseVector.length === STAGE2_PHASE_TABLE_LEN
  ? bestRaw.phaseVector
  : bestRaw.phaseParams ? stage2PhaseVector(bestRaw.phaseParams) : null;

function apply(v: number[]): void {
  setStage2Baseline(DEFAULT_STAGE2_BASELINE);
  setStage2PhaseTable(stage2PhaseFromVector(v));
}

function episode(v: number[], seed: number): Result {
  Math.random = mulberry(seed);
  apply(v);
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  const rt = new SquatRuntime(w, ctl);
  const old = process.env.SQD_T;
  process.env.SQD_T = String(DESCENT_T);
  rt.start();
  process.env.SQD_T = old;
  let alive = 0;
  let errInt = 0;
  let accInt = 0;
  let handoffT = -1;
  const steps = Math.max(1, Math.round((2 + DESCENT_T + 1 + T) / w.dt));
  for (let s = 0; s < steps; s++) {
    const stp = rt.step();
    if (stp.handoff) handoffT = stp.handoffT;
    const court = rt.court;
    const st = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    if (court && st) {
      const err = st.l.hip.err ** 2 + st.r.hip.err ** 2 + st.l.knee.err ** 2 + st.r.knee.err ** 2;
      const acc = st.l.hip.qddRaw ** 2 + st.r.hip.qddRaw ** 2 + st.l.knee.qddRaw ** 2 + st.r.knee.qddRaw ** 2;
      errInt += err * w.dt;
      accInt += acc * w.dt;
      if (court.fall < 0) alive += w.dt;
    }
    if (court && court.fall >= 0) break;
  }
  const court = rt.court;
  const den = Math.max(0.1, alive);
  const quality = Math.min(200, 8 * (errInt / den) + 0.002 * (accInt / den));
  const score = alive * 1000 - quality + (court && court.fall < 0 ? 100 : 0);
  return { seed, score, alive, fallT: court?.fall ?? -1, reason: court?.reason ?? '', handoffT };
}

const rows: Result[] = [];
for (const seed of SEEDS) {
  rows.push({ ...episode(DEFAULT_STAGE2_PHASE_VECTOR, seed), seed });
  if (best) rows.push({ ...episode(best, seed), seed });
}
console.log(`EVAL_BEST ${JSON.stringify({ source: 'data/stage2/best.json', savedScore: bestRaw.score ?? null, phase: !!best })}`);
for (const r of rows) console.log(`EVAL ${JSON.stringify(r)}`);
