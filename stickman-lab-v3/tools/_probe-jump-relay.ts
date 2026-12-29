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
  DEFAULT_STAGE2_PHASE_VECTOR, stage2PhaseFromVector, setStage2PhaseTable,
} from '../src/core/servo/stage2PhaseTable';
import { freezeUpperStep } from '../src/core/servo/rescue';

const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __PRED_OFF_RT?: boolean;
  __SQC_STAGE0?: { feet: Array<{ footX: number; footY: number; footZ: number; contact: boolean; fz: number }> };
  __SQC_JUMP_STATE?: { phase?: string; p?: number; jumpT?: number };
  __SQC_CMD_PD?: { cmd?: string };
  __SQC_PRE_SQUAT_ALIGN?: { active?: boolean; reason?: string; total?: number };
};
const [descArg = '1.0', landTArg = '0.6', seedArg = '3009', limitArg = '20'] = g.__PROBE_ARGS ?? [];
const descentT = Number(descArg) || 1.0;
const landT = Number(landTArg) || 0.6;
const seed = Number(seedArg) || 3009;
const limit = Number(limitArg) || 20;
g.__SQC_WEB_SEED = seed;
g.__PRED_OFF_RT = true;
process.env.V3_AR_MODE ??= 'assist';
let rng = (seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const report = console.log;
console.log = () => {};
setStage2Baseline(DEFAULT_STAGE2_BASELINE);
setStage2PhaseTable(stage2PhaseFromVector(DEFAULT_STAGE2_PHASE_VECTOR));
resetBaseTable();
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
supportCleanReset();
resetRescueState();
ctl.actions.idleEnabled = false;
const body = w.body;
const t0 = w.clock;
process.env.SQD_T = String(descentT);
process.env.SQC_AUTO_RISE_ENABLE = '1';
process.env.SQC_JUMP_MODE = '1';
let rt = new SquatRuntime(w, ctl, { skipPreAlign: true });
rt.start();
const events: string[] = [];
let liftT: number | null = null, tdT: number | null = null, relayT: number | null = null;
let prevAny = true, minY = 9, maxY = 0, maxX = 0;
let relayed = false, finished = false;
for (let i = 0; i < Math.round(limit / w.dt); i++) {
  freezeUpperStep(body as never, ctl.warner.manual as never);
  const r = rt.step();
  const t = w.clock - t0;
  const com = ctl.sensors.com;
  minY = Math.min(minY, com[1]!); maxY = Math.max(maxY, com[1]!); maxX = Math.max(maxX, Math.abs(com[0]!));
  const feet = g.__SQC_STAGE0?.feet ?? [];
  const anyC = feet.some((f) => f.contact);
  if (prevAny && !anyC) { liftT = t; events.push(`liftoff@${t.toFixed(2)}`); }
  if (!prevAny && anyC) { tdT = t; events.push(`touchdown@${t.toFixed(2)}`); }
  prevAny = anyC;
  const js = g.__SQC_JUMP_STATE;
  if (!relayed && js?.phase === 'land') {
    relayed = true; relayT = t; events.push(`relay@${t.toFixed(2)}`);
    process.env.SQC_JUMP_MODE = '0';
    process.env.SQC_AUTO_RISE_ENABLE = '1';
    process.env.SQD_T = String(landT);
    supportCleanReset();
    resetRescueState();
    rt = new SquatRuntime(w, ctl, { skipPreAlign: true });
    rt.start();
    events.push(`rt2start@${t.toFixed(2)}:${g.__SQC_PRE_SQUAT_ALIGN?.reason ?? g.__SQC_PRE_SQUAT_ALIGN?.active}`);
    continue;
  }
  if (rt.finished) { finished = true; events.push(`finished@${t.toFixed(2)}`); break; }
  if (r.court?.fall != null && r.court.fall >= 0) { events.push(`courtfall@${t.toFixed(2)}:${r.court.reason}`); break; }
  if (com[1]! < 0.3) { events.push(`low@${t.toFixed(2)}`); break; }
}
const finishCom = [+ctl.sensors.com[0]!.toFixed(3), +ctl.sensors.com[1]!.toFixed(3), +ctl.sensors.com[2]!.toFixed(3)];
const finishFeet = (g.__SQC_STAGE0?.feet ?? []).map((f) => [+f.footX.toFixed(3), +f.footZ.toFixed(3), Math.round(f.fz), f.contact ? 1 : 0]);
const standSamples: Array<Record<string, unknown>> = [];
if (finished) {
  for (let i = 0; i < Math.round(4 / w.dt); i++) {
    w.advance(1);
    if (i % 240 === 0) {
      const c = ctl.sensors.com;
      const f = g.__SQC_STAGE0?.feet ?? [];
      standSamples.push({ t: +(w.clock - t0).toFixed(2), com: [+c[0]!.toFixed(3), +c[1]!.toFixed(3), +c[2]!.toFixed(3)], feet: f.map((x) => [+x.footX.toFixed(3), +x.footZ.toFixed(3), Math.round(x.fz)]), cmd: g.__SQC_CMD_PD?.cmd ?? null });
    }
    if (ctl.sensors.com[1]! < 0.5) { standSamples.push({ low: +(w.clock - t0).toFixed(2), comY: +ctl.sensors.com[1]!.toFixed(3) }); break; }
  }
}
report(JSON.stringify({ descentT, landT, sim: +(w.clock - t0).toFixed(2), finished, minY: +minY.toFixed(3), maxY: +maxY.toFixed(3), maxX: +maxX.toFixed(3), liftT, tdT, relayT, events, finishCom, finishFeet, standSamples }, null, 1));
