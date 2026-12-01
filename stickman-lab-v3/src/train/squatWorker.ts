import { initRapierWasm } from '../core/rapierWasm';
import { World } from '../core/world';
import { ControlModule } from '../core/control';
import { SquatRuntime } from '../core/squatRuntime';
import type { Stage2State } from '../core/servo/stage2Detect';
import {
  DEFAULT_STAGE2_BASELINE_VECTOR,
  STAGE2_BASELINE_BOUNDS,
  STAGE2_BASELINE_KEYS,
  setStage2Baseline,
  stage2BaselineFromVector,
} from '../core/servo/stage2Baseline';

type InitMsg = {
  type: 'init';
  params: number[];
  seed: number;
  duration: number;
  descentDuration: number;
};
type RunMsg = { type: 'run'; steps: number };
type StopMsg = { type: 'stop' };
type Msg = InitMsg | RunMsg | StopMsg;

let world: World | null = null;
let control: ControlModule | null = null;
let rt: SquatRuntime | null = null;
let score = 0;
let alive = 0;
let handoffT = -1;
let fallT = -1;
let reason = '';
let maxClock = 0;
let done = false;

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const clamp = (v: number[]): number[] => STAGE2_BASELINE_KEYS.map((k, i) => {
  const [lo, hi] = STAGE2_BASELINE_BOUNDS[k];
  return Math.max(lo, Math.min(hi, Number.isFinite(v[i]) ? v[i]! : DEFAULT_STAGE2_BASELINE_VECTOR[i]!));
});

async function init(msg: InitMsg): Promise<void> {
  console.log('[AB worker] init start');
  await initRapierWasm();
  console.log('[AB worker] wasm ready');
  Math.random = mulberry(msg.seed);
  world = new World();
  control = new ControlModule(world, { postureTone: 8 });
  control.actions.idleEnabled = false;
  world.controller = control;
  const params = clamp(msg.params);
  setStage2Baseline(stage2BaselineFromVector(params), world);
  delete (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
  rt = new SquatRuntime(world, control);
  const env = ((globalThis as { process?: { env?: Record<string, string> } }).process ??= { env: {} }).env!;
  const old = env.SQD_T;
  env.SQD_T = String(msg.descentDuration);
  rt.start();
  if (old === undefined) delete env.SQD_T;
  else env.SQD_T = old;
  maxClock = 2 + msg.descentDuration + 1 + msg.duration;
  score = 0;
  alive = 0;
  handoffT = -1;
  fallT = -1;
  reason = '';
  done = false;
  console.log('[AB worker] ready');
  self.postMessage({ type: 'ready' });
}

function state(): void {
  self.postMessage({
    type: 'state',
    clock: world?.clock ?? 0,
    score,
    alive,
    handoffT,
    fallT,
    reason,
    done,
  });
}

function run(steps: number): void {
  try {
    if (!world || !control || !rt || done) { state(); return; }
  for (let i = 0; i < steps && !done; i++) {
    rt.step();
    const court = rt.court;
    const st = (globalThis as { __SQC_STAGE2_STATE?: Stage2State }).__SQC_STAGE2_STATE;
    if (court && court.fall < 0) {
      if (st) {
        const err = st.l.hip.err * st.l.hip.err + st.r.hip.err * st.r.hip.err
          + st.l.knee.err * st.l.knee.err + st.r.knee.err * st.r.knee.err;
        const acc = st.l.hip.qddRaw ** 2 + st.r.hip.qddRaw ** 2
          + st.l.knee.qddRaw ** 2 + st.r.knee.qddRaw ** 2;
        score += world.dt - 8 * err * world.dt - 0.002 * acc * world.dt;
      }
      alive += world.dt;
    }
    if (court && handoffT < 0) handoffT = world.clock;
    if (court && court.fall >= 0) {
      fallT = court.fall;
      reason = court.reason;
      done = true;
    }
    if (world.clock > maxClock) done = true;
  }
    state();
  } catch (e) {
    self.postMessage({ type: 'error', error: `run: ${String(e)}` });
  }
}

self.onmessage = (ev: MessageEvent<Msg>) => {
  const msg = ev.data;
  if (msg.type === 'init') void init(msg).catch((e) => self.postMessage({ type: 'error', error: String(e) }));
  else if (msg.type === 'run') run(msg.steps);
  else if (msg.type === 'stop') self.close();
};
