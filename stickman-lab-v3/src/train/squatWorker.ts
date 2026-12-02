import { initRapierWasm } from '../core/rapierWasm';
import { World } from '../core/world';
import { ControlModule } from '../core/control';
import { WEB_DEFAULTS } from '../core/webDefaults';
import { baseState } from '../core/servo/baseTable';
import { SquatRuntime } from '../core/squatRuntime';
import type { Stage2State } from '../core/servo/stage2Detect';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../core/servo/stage2Baseline';
import {
  DEFAULT_STAGE2_PHASE_VECTOR,
  clampStage2PhaseVector,
  setStage2PhaseTable,
  stage2PhaseFromVector,
} from '../core/servo/stage2PhaseTable';

(globalThis as { process?: { env?: Record<string, string> } }).process = { env: { ...WEB_DEFAULTS } };

type InitMsg = {
  type: 'init';
  phaseParams?: number[];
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
let errInt = 0;
let accInt = 0;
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

async function init(msg: InitMsg): Promise<void> {
  console.log('[AB worker] init start');
  await initRapierWasm();
  console.log('[AB worker] wasm ready');
  Math.random = mulberry(msg.seed);
  (globalThis as { __PRED_OFF_RT?: boolean }).__PRED_OFF_RT = true;
  world = new World();
  control = new ControlModule(world, { postureTone: 8 });
  control.actions.idleEnabled = true;
  world.controller = control;
  world.reset();
  setStage2Baseline(DEFAULT_STAGE2_BASELINE, world);
  const phase = clampStage2PhaseVector(msg.phaseParams ?? DEFAULT_STAGE2_PHASE_VECTOR);
  setStage2PhaseTable(stage2PhaseFromVector(phase), world);
  delete (globalThis as { __SQC_STAGE2_POLICY_WEIGHTS?: unknown }).__SQC_STAGE2_POLICY_WEIGHTS;
  rt = new SquatRuntime(world, control);
  const env = ((globalThis as { process?: { env?: Record<string, string> } }).process ??= { env: {} }).env!;
  env.SQD_T = String(msg.descentDuration);
  rt.start();
  maxClock = 2 + msg.descentDuration + 1 + msg.duration;
  score = 0;
  alive = 0;
  errInt = 0;
  accInt = 0;
  handoffT = -1;
  fallT = -1;
  reason = '';
  done = false;
  console.log('[AB worker] ready');
  self.postMessage({ type: 'ready' });
}

const TRAJ_KEYS = ['torso','neck','head','shoulder_l','elbow_l','hand_l','shoulder_r','elbow_r','hand_r','hip_l','knee_l','ankle_l','toe_l','hip_r','knee_r','ankle_r','toe_r'];

function points(): number[] {
  if (!world) return [];
  const p: number[] = [];
  const anchor = (name: string): boolean => {
    const di = world!.body.dofByName(name, 2);
    const d = di >= 0 ? world!.body.dofs[di] : undefined;
    if (!d) return false;
    p.push(d.anchorWorld[0]!, d.anchorWorld[1]!, d.anchorWorld[2]!);
    return true;
  };
  const center = (key: string): void => {
    const bi = world!.body.indexByKey.get(key);
    const b = bi === undefined ? null : world!.body.bodies[bi];
    const t = b?.translation();
    p.push(t?.x ?? 0, t?.y ?? 0, t?.z ?? 0);
  };
  center('torso');
  if (!anchor('neck')) center('neck');
  center('head');
  if (!anchor('shoulder_l')) center('arm_l');
  if (!anchor('elbow_l')) center('hand_l');
  center('hand_l');
  if (!anchor('shoulder_r')) center('arm_r');
  if (!anchor('elbow_r')) center('hand_r');
  center('hand_r');
  if (!anchor('hip_l')) center('thigh_l');
  if (!anchor('knee_l')) center('shin_l');
  if (!anchor('foot_l')) center('foot_l');
  center('mfoot_l');
  if (!anchor('hip_r')) center('thigh_r');
  if (!anchor('knee_r')) center('shin_r');
  if (!anchor('foot_r')) center('foot_r');
  center('mfoot_r');
  return p;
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
    court: !!rt?.court,
    keys: TRAJ_KEYS,
    points: points(),
    base: baseState(),
    lower: control?.lowerCommand.id ?? 'none',
    phase: control?.actions.status.phase ?? '',
    active: control?.actions.status.active ? 1 : 0,
    hip: (() => { const i = world?.body.dofByName('hip_l', 2) ?? -1; return i >= 0 ? (world!.body.dofs[i]!.angle * 57.3) : 0; })(),
    knee: (() => { const i = world?.body.dofByName('knee_l', 2) ?? -1; return i >= 0 ? (world!.body.dofs[i]!.angle * 57.3) : 0; })(),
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
        errInt += err * world.dt;
        accInt += acc * world.dt;
      }
      alive += world.dt;
      const den = Math.max(0.1, alive);
      const quality = Math.min(200, 8 * (errInt / den) + 0.002 * (accInt / den));
      score = alive * 1000 - quality + (court.fall < 0 ? 100 : 0);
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
