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
const LIMIT = Number(process.env.TRACE_LIMIT ?? 300);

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
let raw: Best = {};
try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Best; } catch {}
const best = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN
  ? raw.phaseVector
  : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();

const rad2deg = (v: number): string => (Number.isFinite(v) ? (v * 57.2958).toFixed(2) : '-');
const n = (v: number, d = 2): string => (Number.isFinite(v) ? v.toFixed(d) : '-');
const Q = (w: World): { yaw: number; roll: number; pitch: number } => {
  const bi = w.body.indexByKey.get('spine4') ?? w.body.indexByKey.get('torso');
  const q = bi === undefined ? { x: 0, y: 0, z: 0, w: 1 } : w.body.bodies[bi]!.rotation();
  const fx = 2 * (q.x * q.z + q.w * q.y);
  const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const ux = 2 * (q.x * q.y - q.w * q.z);
  const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
  const uz = 2 * (q.w * q.x + q.y * q.z);
  const pitch = Math.atan2(-2 * (q.y * q.z + q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y));
  return { yaw: Math.atan2(fx, fz), roll: Math.atan2(uz, Math.hypot(ux, uy)), pitch };
};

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
  let frame = 0;
  console.log(`HIP_BEGIN ${label} seed=${SEED} score=${n(raw.score ?? 0)}`);
  const steps = Math.max(1, Math.round((2 + DESCENT_T + 1 + T) / w.dt));
  for (let s = 0; s < steps; s++) {
    const r = rt.step();
    if (r.handoff) handoff = r.handoffT;
    if (handoff < 0) continue;
    const rel = w.clock - handoff;
    if (rel < 0 || rel > T) continue;
    frame++;
    if (frame > LIMIT) break;
    const st = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    const st0 = (globalThis as { __SQC_STAGE0?: { feet: Array<{ fz: number; contact: boolean; copX: number }> } }).__SQC_STAGE0;
    const st1 = (globalThis as { __SQC_STAGE1?: { fzL: number; fzR: number; feasible: boolean } }).__SQC_STAGE1;
    const ext = (globalThis as { __SQC_STAGE1_EXT?: { l?: { id: { hip: number; knee: number; ankle: number } }; r?: { id: { hip: number; knee: number; ankle: number } } } }).__SQC_STAGE1_EXT;
    const q = Q(w);
    const hip = (side: 'l'|'r', ax: number): number => w.body.dofs[w.body.dofByName(`hip_${side}`, ax)]?.angle ?? NaN;
    const knee = (side: 'l'|'r'): number => w.body.dofs[w.body.dofByName(`knee_${side}`, 2)]?.angle ?? NaN;
    const ankle = (side: 'l'|'r'): number => w.body.dofs[w.body.dofByName(`foot_${side}`, 2)]?.angle ?? NaN;
    const fl = w.body.bodies[w.body.indexByKey.get('foot_l')!]?.translation();
    const fr = w.body.bodies[w.body.indexByKey.get('foot_r')!]?.translation();
    const arr = [
      `rel=${rel.toFixed(3)}`,
      `qH0=${rad2deg(hip('l',0))}/${rad2deg(hip('r',0))}`,
      `qH1=${rad2deg(hip('l',1))}/${rad2deg(hip('r',1))}`,
      `qH2=${rad2deg(hip('l',2))}/${rad2deg(hip('r',2))}`,
      `qK=${rad2deg(knee('l'))}/${rad2deg(knee('r'))}`,
      `qA=${rad2deg(ankle('l'))}/${rad2deg(ankle('r'))}`,
      `yaw=${rad2deg(q.yaw)} roll=${rad2deg(q.roll)} pitch=${rad2deg(q.pitch)}`,
      `foot=${n(fl?.y ?? NaN,3)}/${n(fr?.y ?? NaN,3)}`,
      `fz=${n(st0?.feet[0]?.fz ?? NaN)}/${n(st0?.feet[1]?.fz ?? NaN)}`,
      `tgt=${n(st1?.fzL ?? NaN)}/${n(st1?.fzR ?? NaN)}`,
      `ext=${n(ext?.l?.id.hip ?? NaN)}/${n(ext?.r?.id.hip ?? NaN)}`,
      `err=${n(st?.l.hip.err ?? NaN,3)}/${n(st?.r.hip.err ?? NaN,3)}`,
      `hipY=${n(w.body.dofs[w.body.dofByName('hip_l', 0)]?.anchorWorld[1] ?? NaN, 3)}/${n(w.body.dofs[w.body.dofByName('hip_r', 0)]?.anchorWorld[1] ?? NaN, 3)}`,
      `pelvisY=${n(w.body.bodies[w.body.indexByKey.get('torso')!]?.translation().y ?? NaN, 3)}`,
      `fall=${rt.court && rt.court.fall >= 0 ? rt.court.reason : '-'}`,
    ];
    console.log(arr.join(' '));
    if (rt.court && rt.court.fall >= 0) break;
  }
  console.log(`HIP_END ${label} fall=${rt.court && rt.court.fall >= 0 ? (rt.court.fall - rt.court.settle).toFixed(3) + 's ' + rt.court.reason : 'none'} frames=${frame}`);
}

run('BEST', best);
