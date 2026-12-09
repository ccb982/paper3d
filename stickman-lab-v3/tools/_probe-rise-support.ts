import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';

const DESCENT = Number(process.env.RISE_DESCENT ?? 5.0);
const AUTO = Number(process.env.SQC_AUTO_RISE_T ?? 0.2);
const WINDOW = Number(process.env.RISE_WINDOW ?? 1.4);
const PRINT_DT = Number(process.env.RISE_PRINT_DT ?? 0.06);

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
const rt = new SquatRuntime(w, ctl);
const oldD = process.env.SQD_T;
process.env.SQD_T = String(DESCENT);
process.env.SQC_AUTO_RISE_T = String(AUTO);
rt.start();
process.env.SQD_T = oldD;

const applied = (name: string, ax: number): number => {
  const i = w.body.dofByName(name, ax);
  return i >= 0 ? (w.body.executor.ledger[i]?.applied ?? 0) : 0;
};

let handoff = -1;
let next = -1e9;
let maxP = 0;
let minLoad = 99;
let maxLoad = -1;
let readyFrames = 0;
let supportFrames = 0;
let frames = 0;
const steps = Math.max(1, Math.round((2 + DESCENT + AUTO + WINDOW + 1.0) / w.dt));
for (let i = 0; i < steps; i++) {
  rt.step();
  const hg = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF;
  if (handoff < 0 && hg && Number.isFinite(hg.t)) handoff = hg.t!;
  if (handoff < 0) continue;
  const rel = w.clock - handoff;
  if (rel < 0) continue;
  const s0 = (globalThis as { __SQC_RISE_STAGE0?: Record<string, number> }).__SQC_RISE_STAGE0;
  const s1 = (globalThis as { __SQC_RISE_SUPPORT?: Record<string, number> }).__SQC_RISE_SUPPORT;
  const cp = (globalThis as { __SQC_RISE_CMD?: Record<string, number> }).__SQC_RISE_CMD;
  if (s1) {
    frames++;
    const load = Number(s1.loadRatio ?? 0);
    if (frames > 2) { minLoad = Math.min(minLoad, load); maxLoad = Math.max(maxLoad, load); }
    if (Number(s1.loadReady) > 0) readyFrames++;
    if (Number(s1.supportOk) > 0) supportFrames++;
    maxP = Math.max(maxP, Number(cp?.p ?? 0));
  }
  if (rel >= next) {
    next = rel + PRINT_DT;
    console.log('R ' + JSON.stringify({
      rel: +rel.toFixed(3),
      t: +w.clock.toFixed(3),
      p: +(cp?.p ?? 0).toFixed(3),
      feet: cp?.feetOk ?? 0,
      exit: cp?.exit ?? '',
      cL: s0?.contactL ?? 0, cR: s0?.contactR ?? 0,
      fz0L: s0?.fzL ?? 0, fz0R: s0?.fzR ?? 0,
      scale0: s0?.supportScale ?? 0,
      scale1: s1?.loadScale ?? 0,
      fzL: s1?.fzL ?? 0, fzR: s1?.fzR ?? 0,
      fzAct: s1?.fzAct ?? 0, load: s1?.loadRatio ?? 0,
      ready: s1?.loadReady ?? 0, sOk: s1?.supportOk ?? 0,
      riseU: s1?.riseU ?? 0, hipY: s1?.hipY ?? 0,
      hipCmd: applied('hip_l', 2), kneeCmd: applied('knee_l', 2),
    }));
  }
  if (rel >= WINDOW) break;
}

console.log('SUMMARY ' + JSON.stringify({
  handoff: +handoff.toFixed(3),
  end: +w.clock.toFixed(3),
  maxP: +maxP.toFixed(3),
  minLoad: +minLoad.toFixed(3),
  maxLoad: +maxLoad.toFixed(3),
  readyFrames,
  supportFrames,
  frames,
  exit: (globalThis as { __SQC_RISE_CMD?: { exit?: string } }).__SQC_RISE_CMD?.exit ?? '',
}));
