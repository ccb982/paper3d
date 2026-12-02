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

const SEED = Number(process.env.TRACE_SEED ?? 101);
const T = Number(process.env.TRACE_T ?? 1.2);
const DESCENT_T = Number(process.env.TRACE_DESCENT ?? 5.0);
const FILE = process.env.TRACE_BEST ?? 'data/stage2/best.json';

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

type Best = { score?: number; phaseVector?: number[]; phaseParams?: Stage2PhaseTable };
const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Best;
const best = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN
  ? raw.phaseVector
  : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();

const num = (v: unknown): string => Number.isFinite(Number(v)) ? Number(v).toFixed(2) : '-';
const rad2deg = (v: number): string => (v * 57.2958).toFixed(1);

function run(label: string, phase: number[]): void {
  Math.random = mulberry(SEED);
  setStage2Baseline(DEFAULT_STAGE2_BASELINE);
  setStage2PhaseTable(stage2PhaseFromVector(phase));
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  const rt = new SquatRuntime(w, ctl);
  const old = process.env.SQD_T;
  process.env.SQD_T = String(DESCENT_T);
  rt.start();
  process.env.SQD_T = old;
  let handoff = -1;
  let nextPrint = 0;
  let step = 0;
  const steps = Math.max(1, Math.round((2 + DESCENT_T + 1 + T) / w.dt));
  console.log(`TRACE_BEGIN ${label} seed=${SEED} score=${num(raw.score)}`);
  for (let s = 0; s < steps; s++) {
    const r = rt.step();
    if (r.handoff) handoff = r.handoffT;
    if (handoff < 0) continue;
    const rel = w.clock - handoff;
    const first = step < 20;
    const periodic = rel >= nextPrint;
    if (!first && !periodic) { step++; continue; }
    step++;
    if (periodic) nextPrint += 0.1;
    const st = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    const st0 = (globalThis as { __SQC_STAGE0?: { feet: Array<{ fz: number; copX: number; copZ: number; contact: boolean }> } }).__SQC_STAGE0;
    const st1 = (globalThis as { __SQC_STAGE1?: { fzL: number; fzR: number; copL: number; copR: number; feasible: boolean } }).__SQC_STAGE1;
    const ext = (globalThis as { __SQC_STAGE1_EXT?: { l?: { fz: number; cop: number; id: { hip: number; knee: number; ankle: number } }; r?: { fz: number; cop: number; id: { hip: number; knee: number; ankle: number } }; feasible?: number } }).__SQC_STAGE1_EXT;
    const c = ctl.sensors.com;
    const v = ctl.sensors.comVel;
    const l = st?.l, rr = st?.r;
    console.log([
      `t=${label}`,
      `rel=${rel.toFixed(2)}`,
      `fall=${rt.court?.fall !== undefined && rt.court.fall >= 0 ? (rt.court.fall - rt.court.settle).toFixed(2) : '-'}`,
      `fz=${num(st0?.feet[0]?.fz)}/${num(st0?.feet[1]?.fz)}`,
      `contact=${st0?.feet[0]?.contact ? 1 : 0}${st0?.feet[1]?.contact ? 1 : 0}`,
      `cop=${num(st0?.feet[0]?.copX)}/${num(st0?.feet[1]?.copX)}`,
      `st1=${st1?.feasible ? 1 : 0}:${num(st1?.fzL)}/${num(st1?.fzR)}`,
      `ext=${num(ext?.l?.id.hip)}/${num(ext?.r?.id.hip)} ${num(ext?.l?.id.knee)}/${num(ext?.r?.id.knee)} ${num(ext?.l?.id.ankle)}/${num(ext?.r?.id.ankle)}`,
      `com=${num(c[0])}/${num(c[2])} vz=${num(v[2])}`,
      `q=${st?.trigger ?? '-'} ${st ? `${st.l.hip.err.toFixed(3)}/${st.l.knee.err.toFixed(3)} ${st.trunkPitch.toFixed(3)}` : '-'}`,
      `ang=${rad2deg(w.body.dofs[w.body.dofByName('hip_l', 2)]?.angle ?? 0)}/${rad2deg(w.body.dofs[w.body.dofByName('knee_l', 2)]?.angle ?? 0)}/${rad2deg(w.body.dofs[w.body.dofByName('foot_l', 2)]?.angle ?? 0)}`,
    ].join(' '));
    if (rt.court?.fall !== undefined && rt.court.fall >= 0) break;
  }
  console.log(`TRACE_END ${label} fall=${rt.court && rt.court.fall >= 0 ? (rt.court.fall - rt.court.settle).toFixed(3) + 's ' + rt.court.reason : 'none'} handoff=${handoff.toFixed(3)}`);
}

run('BEST', best);
run('DEFAULT', DEFAULT_STAGE2_PHASE_VECTOR);
