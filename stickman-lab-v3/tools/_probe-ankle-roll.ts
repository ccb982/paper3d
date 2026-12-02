import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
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
const f = (v: number, d = 2): string => Number.isFinite(v) ? v.toFixed(d) : '-';
const rad = (v: number): number => v * 57.2958;
const run = (): void => {
  Math.random = mulberry(SEED); setStage2Baseline(DEFAULT_STAGE2_BASELINE); setStage2PhaseTable(stage2PhaseFromVector(phase));
  const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 }); ctl.actions.idleEnabled = false; const rt = new SquatRuntime(w, ctl);
  const old = process.env.SQD_T; process.env.SQD_T = String(DESCENT); rt.start(); process.env.SQD_T = old;
  const steps = Math.max(1, Math.round((2 + DESCENT + 1 + T) / w.dt)); let handoff = -1; let last = -1;
  for (let s = 0; s < steps; s++) {
    const r = rt.step(); if (r.handoff) handoff = r.handoffT; if (handoff < 0) continue;
    const rel = w.clock - handoff; if (rel - last < 0.05) continue; last = rel;
    const st0 = (globalThis as { __SQC_STAGE0?: { feet: Array<{ fz: number; copX: number; copZ: number; copValid: boolean; contact: boolean; state: string; flat: boolean; footTilt: number; footRollError: number; footPitchError: number; footWorldRoll: number; copPermit: boolean; copPermitReason: string }> } }).__SQC_STAGE0;
    const st1 = (globalThis as { __SQC_STAGE1?: { copL: number; copR: number; copZL: number; copZR: number; fzL: number; fzR: number } }).__SQC_STAGE1;
    const ext = (globalThis as { __SQC_STAGE1_EXT?: { l?: { id: { ankle: number }; ankle: number }; r?: { id: { ankle: number }; ankle: number } } }).__SQC_STAGE1_EXT;
    const pad = (globalThis as { __SQC_SQUAT_FOOTPAD?: Record<string, { dx?: number; dz?: number; arch?: number; mfoot?: number; fz?: number; loaded?: number }> }).__SQC_SQUAT_FOOTPAD;
    const q = (n: string, ax: number): number => { const i = w.body.dofByName(n, ax); return i >= 0 ? w.body.dofs[i]!.angle : NaN; };
    const ta = (n: string, ax: number): number => { const i = w.body.dofByName(n, ax); return i >= 0 ? (w.body.executor.ledger[i]?.applied ?? 0) : 0; };
    const fb = (side: 'l'|'r') => w.body.bodies[w.body.indexByKey.get(`foot_${side}`)!];
    const sb = (side: 'l'|'r') => w.body.bodies[w.body.indexByKey.get(`shin_${side}`)!];
    const quatPitch = (b: { rotation(): {x:number;y:number;z:number;w:number} }): number => { const q0=b.rotation(); const fx=2*(q0.x*q0.z+q0.w*q0.y), fz=1-2*(q0.x*q0.x+q0.y*q0.y); return Math.atan2(fx,fz); };
    const roll = (b: { rotation(): {x:number;y:number;z:number;w:number} }): number => { const q0=b.rotation(); const ux=2*(q0.x*q0.y-q0.w*q0.z), uy=1-2*(q0.x*q0.x+q0.z*q0.z), uz=2*(q0.w*q0.x+q0.y*q0.z); return Math.atan2(uz,Math.hypot(ux,uy)); };
    console.log([
      `rel=${f(rel,2)}`,
      `contact=${st0?.feet[0]?.contact?1:0}${st0?.feet[1]?.contact?1:0}`,
      `state=${st0?.feet[0]?.state ?? '-'}/${st0?.feet[1]?.state ?? '-'}`,
      `flat=${st0?.feet[0]?.flat?1:0}${st0?.feet[1]?.flat?1:0}`,
      `tilt=${f(st0?.feet[0]?.footTilt ?? NaN,3)}/${f(st0?.feet[1]?.footTilt ?? NaN,3)}`,
      `permit=${st0?.feet[0]?.copPermit?1:0}${st0?.feet[1]?.copPermit?1:0}`,
      `rollErr=${f(st0?.feet[0]?.footRollError ?? NaN,3)}/${f(st0?.feet[1]?.footRollError ?? NaN,3)} pitchErr=${f(st0?.feet[0]?.footPitchError ?? NaN,3)}/${f(st0?.feet[1]?.footPitchError ?? NaN,3)}`,
      `reason=${st0?.feet[0]?.copPermitReason ?? '-'}/${st0?.feet[1]?.copPermitReason ?? '-'}`,
      `cop=${f(st0?.feet[0]?.copX ?? NaN,3)}/${f(st0?.feet[1]?.copX ?? NaN,3)} z=${f(st0?.feet[0]?.copZ ?? NaN,3)}/${f(st0?.feet[1]?.copZ ?? NaN,3)}`,
      `copT=${f(st1?.copL ?? NaN,3)}/${f(st1?.copR ?? NaN,3)} z=${f(st1?.copZL ?? NaN,3)}/${f(st1?.copZR ?? NaN,3)}`,
      `ankle=${f(rad(q('foot_l',2)))}/${f(rad(q('foot_r',2)))} roll=${f(rad(roll(fb('l'))))}/${f(rad(roll(fb('r'))))}`,
      `shinRoll=${f(rad(roll(sb('l'))))}/${f(rad(roll(sb('r'))))}`,
      `tauA=${f(ta('foot_l',2))}/${f(ta('foot_r',2))} padArch=${f(pad?.l?.arch ?? NaN,3)}/${f(pad?.r?.arch ?? NaN,3)}`,
      `foot012=${f(rad(q('foot_l',0)))}/${f(rad(q('foot_r',0)))} ${f(rad(q('foot_l',1)))}/${f(rad(q('foot_r',1)))} ${f(rad(q('foot_l',2)))}/${f(rad(q('foot_r',2)))}`,
      `fall=${rt.court && rt.court.fall >= 0 ? rt.court.reason : '-'}`,
    ].join(' '));
    if (rel > 1.3 || (rt.court && rt.court.fall >= 0)) break;
  }
  console.log(`END handoff=${handoff.toFixed(3)} fall=${rt.court && rt.court.fall >= 0 ? (rt.court.fall - rt.court.settle).toFixed(3) + ' ' + rt.court.reason : 'none'}`);
};
run();
