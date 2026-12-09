import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';

const DESCENT = Number(process.env.RISE_DESCENT ?? 5.0);
const WINDOW = Number(process.env.RISE_WINDOW ?? 0.12);
const AUTO = Number(process.env.SQC_AUTO_RISE_T ?? 1.5);

const f = (v: number, d = 2): string => (Number.isFinite(v) ? v.toFixed(d) : '-');
const applied = (w: World, name: string, ax: number): number => {
  const i = w.body.dofByName(name, ax);
  return i >= 0 ? (w.body.executor.ledger[i]?.applied ?? 0) : NaN;
};
const led = (w: World, name: string, ax: number): Record<string, number | boolean> | null => {
  const i = w.body.dofByName(name, ax);
  const l = i >= 0 ? w.body.executor.ledger[i] : undefined;
  if (!l) return null;
  return { cmd: +l.cmd.toFixed(1), applied: +l.applied.toFixed(1), limit: +l.limit.toFixed(1), passive: +l.passive.toFixed(1), external: +l.external.toFixed(1), pair: +l.pair.toFixed(1), writes: l.writes, sat: l.saturated };
};

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
const rt = new SquatRuntime(w, ctl);
const oldD = process.env.SQD_T;
process.env.SQD_T = String(DESCENT);
process.env.SQC_AUTO_RISE_T = String(AUTO);
rt.start();
process.env.SQD_T = oldD;

let handoff = -1;
const firstFrames: Array<Record<string, unknown>> = [];
const steps = Math.max(1, Math.round((2 + DESCENT + AUTO + 2.0) / w.dt));
for (let i = 0; i < steps; i++) {
  rt.step();
  const hg = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF;
  if (handoff < 0 && hg && Number.isFinite(hg.t)) handoff = hg.t!;
  if (handoff >= 0) {
    const win = w.clock - handoff;
    if (win >= 0 && firstFrames.length < 8) {
      const sp = (globalThis as { __PD_SPLIT?: Record<string, Record<string, unknown>> }).__PD_SPLIT ?? {};
      firstFrames.push({
        t: +w.clock.toFixed(3), rel: +win.toFixed(3),
        apHip: +applied(w, 'hip_l', 2).toFixed(1), apKnee: +applied(w, 'knee_l', 2).toFixed(1), apFoot: +applied(w, 'foot_l', 2).toFixed(1),
        ledHip: led(w, 'hip_l', 2), ledKnee: led(w, 'knee_l', 2), ledFoot: led(w, 'foot_l', 2),
        ledHipR: led(w, 'hip_r', 2), ledKneeR: led(w, 'knee_r', 2), ledFootR: led(w, 'foot_r', 2),
        props: ((globalThis as { __SQC_RISE_PROP_TRAIL?: Array<Record<string, unknown>> }).__SQC_RISE_PROP_TRAIL ?? []).filter((x) => Math.abs(Number(x.t) - w.clock) <= 0.003),
        sup: (globalThis as { __SQC_RISE_SUPPORT?: unknown }).__SQC_RISE_SUPPORT ?? null,
        writers: (globalThis as { __SQC_ALL_WRITERS?: unknown }).__SQC_ALL_WRITERS ?? null,
      });
    }
    if (win >= WINDOW) break;
  }
}

const g = globalThis as {
  __SQC_RISE_PD_CALL_TRAIL?: Array<Record<string, unknown>>;
  __SQC_RISE_PROP_TRAIL?: Array<Record<string, unknown>>;
  __SQC_RISE_PD_IN_TRAIL?: Array<Record<string, unknown>>;
  __SQC_FINAL_WRITER?: Record<string, string>;
  __SQC_ALL_WRITERS?: Record<string, string[]>;
};
const calls = (g.__SQC_RISE_PD_CALL_TRAIL ?? []).filter((x) => handoff >= 0 && Number(x.t) >= handoff - 0.02);
const props = (g.__SQC_RISE_PROP_TRAIL ?? []).filter((x) => handoff >= 0 && Number(x.t) >= handoff - 0.02);
const ins = (g.__SQC_RISE_PD_IN_TRAIL ?? []).filter((x) => handoff >= 0 && Number(x.t) >= handoff - 0.02);

console.log(`RISE_PD_BEGIN handoff=${f(handoff, 3)} t=${f(w.clock, 3)} calls=${calls.length} props=${props.length} ins=${ins.length}`);
for (const fr of firstFrames) console.log(`FIRST ${JSON.stringify(fr)}`);
console.log(`RISE_PD_FINAL ${JSON.stringify(g.__SQC_FINAL_WRITER ?? null)}`);
console.log(`RISE_PD_ALL ${JSON.stringify(g.__SQC_ALL_WRITERS ?? null)}`);
for (const x of calls.slice(0, 12)) console.log(`CALL ${JSON.stringify(x)}`);
for (const x of props.slice(0, 12)) console.log(`PROP ${JSON.stringify(x)}`);
for (const x of ins.slice(0, 3)) console.log(`IN ${JSON.stringify(x)}`);
const raw = (globalThis as { __SQC_FORCE_RAW_TRAIL?: Array<Record<string, unknown>> }).__SQC_FORCE_RAW_TRAIL ?? [];
for (const x of raw.slice(0, 5)) console.log(`RAW ${JSON.stringify(x)}`);
console.log(`APPLIED hip=${f(applied(w, 'hip_l', 2), 1)}/${f(applied(w, 'hip_r', 2), 1)} knee=${f(applied(w, 'knee_l', 2), 1)}/${f(applied(w, 'knee_r', 2), 1)} foot=${f(applied(w, 'foot_l', 2), 1)}/${f(applied(w, 'foot_r', 2), 1)}`);
const split = (globalThis as { __PD_SPLIT?: Record<string, Record<string, unknown>> }).__PD_SPLIT ?? {};
for (const n of ['hip_l/2', 'knee_l/2', 'foot_l/2', 'hip_r/2', 'knee_r/2', 'foot_r/2']) console.log(`SPLIT ${n} ${JSON.stringify(split[n] ?? null)}`);
console.log(`RISE_PD_END fall=${rt.court && rt.court.fall >= 0 ? `${f(rt.court.fall, 3)} ${rt.court.reason}` : 'none'}`);
