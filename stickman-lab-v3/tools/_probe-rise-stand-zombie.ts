/**
 * C handover posture check: after a rise entry-hold, force the stand request and
 * verify the StandCommand actually straightens the spine. This reproduces the
 * "zombie" posture caused by stale USE_STAGE1/RISE_CMD globals skipping the
 * stand direct PD.
 *
 *   node tools/run.mjs _probe-rise-stand-zombie
 */
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { getRiseSession } from '../src/core/riseServo/riseSession';
import { baseState } from '../src/core/servo/baseTable';

process.env.SQR_ENTRY_HOLD = '1';
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
const rt = new SquatRuntime(w, ctl);
const oldT = process.env.SQD_T;
process.env.SQD_T = '5';
rt.start();
if (oldT === undefined) delete process.env.SQD_T; else process.env.SQD_T = oldT;

const spine = (): string => ['spine1', 'spine2', 'spine3', 'neck'].map((n) => {
  const i = w.body.dofByName(n, 2);
  return i >= 0 ? `${n}=${(w.body.dofs[i]!.angle * 57.3).toFixed(1)}` : `${n}=?`;
}).join(' ');
const led = (): string => ['spine1', 'spine2', 'spine3'].map((n) => {
  const i = w.body.dofByName(n, 2);
  return i >= 0 ? `${n}τ=${(w.executor.ledger[i]!.applied).toFixed(1)}` : '';
}).join(' ');

let handoff = -1;
for (let k = 0; k < Math.round((2 + 5 + 0.2 + 0.4) / w.dt); k++) {
  rt.step();
  const hg = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF;
  if (hg && Number.isFinite(hg.t)) { handoff = w.clock; break; }
}
if (handoff < 0) { console.log('ZOMBIE no-handoff'); process.exit(1); }
for (let k = 0; k < Math.round(0.35 / w.dt); k++) rt.step();
const s = getRiseSession(w);
if (!s) { console.log('ZOMBIE no-session'); process.exit(1); }
console.log(`BEFORE base=${baseState()} ${spine()} ${led()}`);
// Force the same C request RiseCommand would issue, then let Control consume it.
s.phase = 'done';
(globalThis as { __SQR_RISE_STAND_REQUEST?: unknown }).__SQR_RISE_STAND_REQUEST = {
  stepId: w.steps - 1, sessionId: s.id, t: w.clock,
};
for (let k = 0; k < Math.round(2.0 / w.dt); k++) {
  rt.step();
  if (k % 240 === 0) console.log(`AFTER t=${(w.clock - handoff).toFixed(2)} base=${baseState()} ${spine()} ${led()}`);
}
const base = baseState();
console.log(`FINAL base=${base} session=${getRiseSession(w) ? 'alive' : 'ended'} ${spine()} ${led()}`);
