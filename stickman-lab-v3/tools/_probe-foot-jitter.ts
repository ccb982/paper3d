import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import { DEFAULT_STAGE2_PHASE_VECTOR, STAGE2_PHASE_TABLE_LEN, setStage2PhaseTable, stage2PhaseFromVector, stage2PhaseVector, type Stage2PhaseTable } from '../src/core/servo/stage2PhaseTable';

const SEED = Number(process.env.TRACE_SEED ?? 101);
const DESCENT = Number(process.env.JITTER_DESCENT ?? 5.0);
const T = Number(process.env.JITTER_T ?? 1.2);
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

type Best = { phaseVector?: number[]; phaseParams?: Stage2PhaseTable };
let raw: Best = {};
try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Best; } catch {}
const phase = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN ? raw.phaseVector : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();

const f = (v: number, d = 2): string => (Number.isFinite(v) ? v.toFixed(d) : '-');

Math.random = mulberry(SEED);
setStage2Baseline(DEFAULT_STAGE2_BASELINE);
setStage2PhaseTable(stage2PhaseFromVector(phase));
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
const rt = new SquatRuntime(w, ctl);
const old = process.env.SQD_T;
process.env.SQD_T = String(DESCENT);
rt.start();
process.env.SQD_T = old;

const bi = (s: 'l' | 'r'): number | undefined => w.body.indexByKey.get(`foot_${s}`);
const angVel = (s: 'l' | 'r'): { x: number; y: number; z: number } => {
  const i = bi(s);
  return i === undefined ? { x: 0, y: 0, z: 0 } : (w.body.bodies[i]!.angvel() as { x: number; y: number; z: number });
};
const tau = (s: 'l' | 'r', ax: number): number => {
  const i = w.body.dofByName(`foot_${s}`, ax);
  return i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
};

const samples: Array<Record<string, number>> = [];
let handoff = -1;
const steps = Math.max(1, Math.round((2 + DESCENT + 1 + T) / w.dt));
for (let s = 0; s < steps; s++) {
  const r = rt.step();
  if (r.handoff) handoff = r.handoffT;
  if (handoff < 0) continue;
  const rel = w.clock - handoff;
  if (rel < 0 || rel > T) continue;
  const l = angVel('l'), rr = angVel('r');
  samples.push({
    t: rel,
    fzL: w.body.footNormalForce('l', w.dt),
    fzR: w.body.footNormalForce('r', w.dt),
    wLx: l.x, wLy: l.y, wLz: l.z,
    wRx: rr.x, wRy: rr.y, wRz: rr.z,
    tL0: tau('l', 0), tL2: tau('l', 2),
    tR0: tau('r', 0), tR2: tau('r', 2),
  });
  if (rt.court && rt.court.fall >= 0) break;
}

const rms = (a: number[]): number => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / Math.max(1, a.length));
const zc = (a: number[]): number => {
  let n = 0;
  for (let i = 1; i < a.length; i++) if (a[i - 1]! * a[i]! < 0) n++;
  return n;
};
const dif = (a: number[]): number => {
  let n = 0;
  for (let i = 1; i < a.length; i++) n += Math.abs(a[i]! - a[i - 1]!);
  return n / Math.max(1, a.length - 1);
};
const pick = (k: string): number[] => samples.map((s) => s[k] ?? 0);
const summary = (label: string): void => {
  const lz = pick('wLz'), rz = pick('wRz');
  console.log(`${label} n=${samples.length} fall=${rt.court && rt.court.fall >= 0 ? (rt.court.fall - rt.court.settle).toFixed(3) : 'none'}`);
  console.log(`  rmsL=(${f(rms(pick('wLx')))},${f(rms(pick('wLy')))},${f(rms(lz))}) rmsR=(${f(rms(pick('wRx')))},${f(rms(pick('wRy')))},${f(rms(rz))})`);
  console.log(`  zcLz=${zc(lz)} zcRz=${zc(rz)} difLz=${f(dif(lz), 3)} difRz=${f(dif(rz), 3)}`);
  console.log(`  tauL0=${f(rms(pick('tL0')), 1)} tauL2=${f(rms(pick('tL2')), 1)} tauR0=${f(rms(pick('tR0')), 1)} tauR2=${f(rms(pick('tR2')), 1)}`);
  const fzL = pick('fzL'), fzR = pick('fzR');
  console.log(`  fz min=${f(Math.min(...fzL), 0)}/${f(Math.min(...fzR), 0)} rms=${f(rms(fzL), 0)}/${f(rms(fzR), 0)}`);
};
summary(`JITTER seed=${SEED} T=${T}`);
