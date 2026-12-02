import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import { DEFAULT_STAGE2_PHASE_VECTOR, STAGE2_PHASE_TABLE_LEN, setStage2PhaseTable, stage2PhaseFromVector, stage2PhaseVector, type Stage2PhaseTable } from '../src/core/servo/stage2PhaseTable';

type Best = { phaseVector?: number[]; phaseParams?: Stage2PhaseTable };
let raw: Best = {}; try { raw = JSON.parse(fs.readFileSync('data/stage2/best.json', 'utf8')) as Best; } catch {}
const phase = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN ? raw.phaseVector : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();
const rollOf = (w: World): number => {
  const bi = w.body.indexByKey.get('spine4') ?? w.body.indexByKey.get('torso');
  if (bi === undefined) return 0;
  const q = w.body.bodies[bi]!.rotation();
  const ux = 2 * (q.x * q.y - q.w * q.z);
  const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
  const uz = 2 * (q.w * q.x + q.y * q.z);
  return Math.atan2(uz, Math.hypot(ux, uy)) * 57.2958;
};
const mulberry = (seed: number): (() => number) => { let a = seed >>> 0 || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

function trial(name: string, tl: number, tr: number, seed = 101): { before: number; after: number; support: number } {
  Math.random = mulberry(seed);
  setStage2Baseline(DEFAULT_STAGE2_BASELINE); setStage2PhaseTable(stage2PhaseFromVector(phase));
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 }); ctl.actions.idleEnabled = false; const rt = new SquatRuntime(w, ctl);
  const old = process.env.SQD_T; process.env.SQD_T = '5'; rt.start(); process.env.SQD_T = old;
  let handoff = -1; let before = 0; let after = 0; let sup = 0;
  const steps = Math.round(7.0 / w.dt);
  for (let i = 0; i < steps; i++) {
    const r = rt.step(); if (r.handoff) handoff = r.handoffT;
    if (handoff < 0) continue;
    const rel = w.clock - handoff;
    if (rel >= 0.20 && rel < 0.32) {
      ctl.manual.setTorque('hip_l', 0, tl);
      ctl.manual.setTorque('hip_r', 0, tr);
    } else {
      ctl.manual.setTorque('hip_l', 0, 0);
      ctl.manual.setTorque('hip_r', 0, 0);
    }
    if (Math.abs(rel - 0.20) < w.dt / 2) before = rollOf(w);
    if (Math.abs(rel - 0.32) < w.dt / 2) { after = rollOf(w); sup = (globalThis as { __SQC_SUPPORT_FRAME?: { frameRollError?: number } }).__SQC_SUPPORT_FRAME?.frameRollError ?? 0; }
    if (rel > 0.34) break;
  }
  console.log(`CAL ${name} tl=${tl} tr=${tr} before=${before.toFixed(3)} after=${after.toFixed(3)} dRoll=${(after - before).toFixed(3)} frame=${sup.toFixed(3)}`);
  return { before, after, support: sup };
}
const z = trial('zero', 0, 0);
const a = trial('same+', 20, 20);
const b = trial('same-', -20, -20);
const c = trial('opp+', 20, -20);
const d = trial('opp-', -20, 20);
const zs = trial('zero2', 0, 0, 202);
console.log(`SUMMARY same=${((a.after - a.before) - (b.after - b.before)).toFixed(3)} opp=${((c.after - c.before) - (d.after - d.before)).toFixed(3)} zero=${(z.after - z.before).toFixed(3)} zero2=${(zs.after - zs.before).toFixed(3)}`);
