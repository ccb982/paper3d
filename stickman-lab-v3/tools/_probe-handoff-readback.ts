import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import type { Stage2State } from '../src/core/servo/stage2Detect';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import { DEFAULT_STAGE2_PHASE_VECTOR, STAGE2_PHASE_TABLE_LEN, setStage2PhaseTable, stage2PhaseFromVector, stage2PhaseVector, type Stage2PhaseTable } from '../src/core/servo/stage2PhaseTable';

const SEED = Number(process.env.TRACE_SEED ?? 101);
const FILE = process.env.TRACE_BEST ?? 'data/stage2/best.json';
const DESCENT = Number(process.env.TRACE_DESCENT ?? 5.0);
const T = Number(process.env.TRACE_T ?? 1.2);
const mulberry = (seed: number): (() => number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
type Best = { score?: number; phaseVector?: number[]; phaseParams?: Stage2PhaseTable };
let raw: Best = {}; try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Best; } catch {}
const phase = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN ? raw.phaseVector : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();
const f = (v: number, d = 1): string => Number.isFinite(v) ? v.toFixed(d) : '-';
const tau = (w: World, n: string, ax: number): number => { const i = w.body.dofByName(n, ax); return i >= 0 ? (w.body.executor.ledger[i]?.applied ?? 0) : 0; };
const stp = (w: World): Stage2State | undefined => (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;

function run(): void {
  Math.random = mulberry(SEED);
  setStage2Baseline(DEFAULT_STAGE2_BASELINE);
  setStage2PhaseTable(stage2PhaseFromVector(phase));
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  const rt = new SquatRuntime(w, ctl);
  const old = process.env.SQD_T; process.env.SQD_T = String(DESCENT); rt.start(); process.env.SQD_T = old;
  const steps = Math.max(1, Math.round((2 + DESCENT + 1 + T) / w.dt));
  let handoff = -1;
  const buf: Array<{ rel: number; s: string }> = [];
  for (let i = 0; i < steps; i++) {
    const r = rt.step();
    if (r.handoff) handoff = r.handoffT;
    if (handoff < 0) continue;
    const rel = w.clock - handoff;
    if (rel < -0.04) continue;
    const st = stp(w);
    const st0 = (globalThis as { __SQC_STAGE0?: { feet: Array<{ fz: number; contact: boolean; state: string; anchorError: number }> } }).__SQC_STAGE0;
    const st1 = (globalThis as { __SQC_STAGE1?: { fzL: number; fzR: number; feasible: boolean } }).__SQC_STAGE1;
    const ext = (globalThis as { __SQC_STAGE1_EXT?: { l?: { id: { hip: number; knee: number; ankle: number }; ankle: number }; r?: { id: { hip: number; knee: number; ankle: number }; ankle: number } } }).__SQC_STAGE1_EXT;
    const s2 = (globalThis as { __SQC_STAGE2_POSTURE?: { state?: string; l?: { hipBias: number; kneeBias: number; hipKpScale: number } } }).__SQC_STAGE2_POSTURE;
    const q = (n: string, ax: number): number => { const i = w.body.dofByName(n, ax); return i >= 0 ? w.body.dofs[i]!.angle : NaN; };
    const s = [
      `rel=${f(rel,3)}`,
      `fz=${f(st0?.feet[0]?.fz ?? NaN,0)}/${f(st0?.feet[1]?.fz ?? NaN,0)}`,
      `contact=${st0?.feet[0]?.contact ? 1 : 0}${st0?.feet[1]?.contact ? 1 : 0}`,
      `state=${st0?.feet[0]?.state ?? '-'}/${st0?.feet[1]?.state ?? '-'}`,
      `tgt=${f(st1?.fzL ?? NaN,0)}/${f(st1?.fzR ?? NaN,0)}`,
      `ext=${f(ext?.l?.id.hip ?? NaN)}/${f(ext?.r?.id.hip ?? NaN)} ${f(ext?.l?.id.knee ?? NaN)}/${f(ext?.r?.id.knee ?? NaN)} ${f(ext?.l?.ankle ?? NaN)}/${f(ext?.r?.ankle ?? NaN)}`,
      `app=${f(tau(w,'hip_l',2))}/${f(tau(w,'hip_r',2))} ${f(tau(w,'knee_l',2))}/${f(tau(w,'knee_r',2))} ${f(tau(w,'foot_l',2))}/${f(tau(w,'foot_r',2))}`,
      `ang=${f(q('hip_l',2)*57.3)}/${f(q('hip_r',2)*57.3)} ${f(q('knee_l',2)*57.3)}/${f(q('knee_r',2)*57.3)} ${f(q('foot_l',2)*57.3)}/${f(q('foot_r',2)*57.3)}`,
      `s2=${s2?.state ?? '-'} bias=${f(s2?.l?.hipBias ?? NaN,3)} kp=${f(s2?.l?.hipKpScale ?? NaN,2)}`,
      `err=${f(st?.l.hip.err ?? NaN,3)}/${f(st?.r.hip.err ?? NaN,3)}`,
      `anchor=${f(st0?.feet[0]?.anchorError ?? NaN,3)}/${f(st0?.feet[1]?.anchorError ?? NaN,3)}`,
      `fall=${rt.court && rt.court.fall >= 0 ? rt.court.reason : '-'}`,
    ].join(' ');
    buf.push({ rel, s });
    if (rel > 0.25 || (rt.court && rt.court.fall >= 0)) break;
  }
  for (const b of buf) console.log(b.s);
  console.log(`HANDOFF_END handoff=${handoff.toFixed(3)} fall=${rt.court && rt.court.fall >= 0 ? (rt.court.fall - rt.court.settle).toFixed(3) + ' ' + rt.court.reason : 'none'}`);
}
run();
