import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { resetBaseTable } from '../src/core/servo/baseTable';
import { resetRescueState } from '../src/core/servo/rescue';
import { supportCleanReset } from '../src/core/servo/supportClean';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import {
  DEFAULT_STAGE2_PHASE_VECTOR,
  STAGE2_PHASE_TABLE_LEN,
  setStage2PhaseTable,
  stage2PhaseFromVector,
  stage2PhaseVector,
  type Stage2PhaseTable,
} from '../src/core/servo/stage2PhaseTable';

// 纯蹲下伺服验收：站立 → squatDown 动作 → handoff → squat 伺服保持（不自动起立）。
// 指标 hold = handoff 之后到法庭判死的时间；total = handoff + hold。
const SEEDS = (process.env.SEEDS ?? '101,102,103,104,105')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((s) => Number.isFinite(s));
const DESCENT = Number(process.env.SQD_T ?? 5.0);
const MAX_TOTAL = Number(process.env.MAX_TOTAL ?? 30);
const FILE = process.env.TRACE_BEST ?? 'data/stage2/best.json';

type Best = { phaseVector?: number[]; phaseParams?: Stage2PhaseTable };
let raw: Best = {};
try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Best; } catch {}
const phase = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN
  ? raw.phaseVector
  : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const f = (v: number, d = 3): string => (Number.isFinite(v) ? v.toFixed(d) : '-');
const cm = (v: number): string => (Number.isFinite(v) ? (v * 100).toFixed(1) : '-');

interface Result {
  seed: number;
  handoff: number;
  hold: number;
  total: number;
  reason: string;
  fzHandoff: string;
  comYHandoff: number;
  fzFall: string;
  comYFall: number;
}

const results: Result[] = [];

function runSeed(seed: number): void {
  // 网页 main.ts 的 ?seed=N 用 mulberry(N*100+1)；必须与网页同源，否则同 seed 不是同一随机序列。
  Math.random = mulberry(seed * 100 + 1);
  if (process.env.V3_AR_MODE === undefined) process.env.V3_AR_MODE = 'assist';
  setStage2Baseline(DEFAULT_STAGE2_BASELINE);
  setStage2PhaseTable(stage2PhaseFromVector(phase));

  resetBaseTable();
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  supportCleanReset();
  resetRescueState();
  ctl.actions.idleEnabled = true;

  const oldSqd = process.env.SQD_T;
  const oldRise = process.env.SQC_AUTO_RISE_ENABLE;
  process.env.SQD_T = String(DESCENT);
  process.env.SQC_AUTO_RISE_ENABLE = '0';
  const rt = new SquatRuntime(w, ctl);
  rt.start();

  const maxSteps = Math.max(1, Math.round(MAX_TOTAL / w.dt));
  let handoff = -1;
  let fzHandoff = '0/0';
  let comYHandoff = NaN;
  let fell = false;

  for (let i = 0; i < maxSteps; i++) {
    const r = rt.step();
    if (r.handoff) {
      handoff = r.handoffT;
      const fzL = w.body.footNormalForce('l', w.dt);
      const fzR = w.body.footNormalForce('r', w.dt);
      fzHandoff = `${fzL.toFixed(0)}/${fzR.toFixed(0)}`;
      comYHandoff = ctl.sensors.com[1]!;
      console.log(`seed=${seed} HANDOFF t=${handoff.toFixed(3)} fz=${fzHandoff} comY=${cm(comYHandoff)}cm phase=${ctl.actions.status.phase ?? '-'}`);
    }
    if (handoff >= 0 && rt.court && rt.court.fall >= 0) {
      const fzL = w.body.footNormalForce('l', w.dt);
      const fzR = w.body.footNormalForce('r', w.dt);
      const hold = rt.court.fall - rt.court.settle;
      const result: Result = {
        seed,
        handoff,
        hold,
        total: handoff + hold,
        reason: rt.court.reason,
        fzHandoff,
        comYHandoff,
        fzFall: `${fzL.toFixed(0)}/${fzR.toFixed(0)}`,
        comYFall: ctl.sensors.com[1]!,
      };
      results.push(result);
      console.log(
        `seed=${seed} SQUAT_T=${handoff.toFixed(3)}s HOLD_T=${hold.toFixed(3)}s ` +
        `TOTAL_T=${result.total.toFixed(3)}s ${result.reason} ` +
        `comY=${cm(comYHandoff)}→${cm(result.comYFall)}cm fz=${fzHandoff}→${result.fzFall}`,
      );
      fell = true;
      break;
    }
  }

  if (!fell) {
    const hold = Math.max(0, w.clock - handoff);
    results.push({ seed, handoff, hold, total: handoff + hold, reason: 'timeout', fzHandoff, comYHandoff, fzFall: '-', comYFall: ctl.sensors.com[1]! });
    console.log(`seed=${seed} SQUAT_T=${f(handoff)}s HOLD_T>${f(hold)}s TIMEOUT ${MAX_TOTAL}s fz=${fzHandoff}`);
  }

  process.env.SQD_T = oldSqd;
  if (oldRise === undefined) delete process.env.SQC_AUTO_RISE_ENABLE;
  else process.env.SQC_AUTO_RISE_ENABLE = oldRise;
}

for (const seed of SEEDS) runSeed(seed);

const valid = results.filter((r) => Number.isFinite(r.hold) && r.hold >= 0 && r.reason !== 'timeout');
const holdAvg = valid.length ? valid.reduce((s, r) => s + r.hold, 0) / valid.length : 0;
const holdMin = valid.length ? Math.min(...valid.map((r) => r.hold)) : 0;
const holdMax = valid.length ? Math.max(...valid.map((r) => r.hold)) : 0;
console.log(
  `SUMMARY n=${valid.length}/${results.length} hold_avg=${holdAvg.toFixed(3)}s ` +
  `hold_min=${holdMin.toFixed(3)}s hold_max=${holdMax.toFixed(3)}s target=3.000s`,
);
