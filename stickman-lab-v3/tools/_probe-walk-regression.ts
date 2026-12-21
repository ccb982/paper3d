/**
 * 每个 case 单独启动一个进程，避免动作状态、随机序列与全局感受器跨 case 复用。
 * node tools/run.mjs _probe-walk-regression r single 3009
 * node tools/run.mjs _probe-walk-regression l cycle 3009
 * 支撑腿、模式、种子、总仿真秒数上限。输出单行 JSON，未通过时返回非零。
 */
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
import type { WalkState } from '../src/core/walkServo/walkCommand';

type Side = 'l' | 'r';
type Point = { x: number; y: number; z: number };
type Result = { status: 'completed' | 'failed'; reason: string; steps: number };
const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WALK_STATE?: WalkState;
  __SQC_WALK_RESULT?: Result;
  __SQC_WALK_DBG?: { decision?: string };
  __SQC_WEB_SEED?: number;
  __ENV?: typeof process.env;
  __PRED_OFF_RT?: boolean;
};
const [side = 'r', mode = 'single', seedArg = process.env.PROBE_SEED ?? '3009', seconds = '30'] = g.__PROBE_ARGS ?? [];
const seed = Number(seedArg);
const limit = Number(seconds);
if ((side !== 'r' && side !== 'l') || (mode !== 'single' && mode !== 'cycle')
  || !Number.isSafeInteger(seed) || !Number.isFinite(limit) || limit <= 0.8) {
  throw new Error('Expected [l|r] [single|cycle] [integer seed] [simulation limit > 0.8s]');
}

for (const [key, value] of Object.entries(WEB_DEFAULTS)) process.env[key] ??= value;
process.env.V3_AR_MODE ??= 'assist';
g.__ENV = process.env;
g.__PRED_OFF_RT = true;
g.__SQC_WEB_SEED = seed;
let rng = (seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// 仅控制台由探针接管。时间包含控制和物理步，不包括打包、WASM 加载或渲染。
const report = console.log;
console.log = () => {};
const world = new World();
const ctl = new ControlModule(world, { postureTone: 8 });
ctl.actions.idleEnabled = true;
world.controller = ctl;
world.reset();
const foot = (s: Side) => world.body.bodies[world.body.indexByKey.get('foot_' + s)!]!.translation();
const feet = () => ({ l: foot('l'), r: foot('r') });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const spacing = ({ l, r }: ReturnType<typeof feet>) => ({ dx: l.x - r.x, width: Math.abs(l.z - r.z) });
const { dt, perception } = world;
const started = performance.now();
while (world.clock < 0.8) world.advance(1);
const initial = feet();
const expectedSteps = mode === 'cycle' ? 2 : 1;
const transitions: { t: number; phase: string }[] = [];
const landings: { t: number; side: Side; forward: number; width: number; advance: number }[] = [];
let phase = '';
let phaseStart = world.clock;
let minComY = Infinity;
let swing: Side = side === 'l' ? 'r' : 'l';
let lifted = false;
let stopped: { step: number; feet: ReturnType<typeof feet>; com: Point } | undefined;
let supportGap = 0;
let longestGap = 0;
let maxFootDrift = 0;
let maxComDrift = 0;
const holdSteps = Math.ceil(10 / dt);
let error = ctl.startWalk(side, mode === 'cycle') ? '' : 'start-rejected';
while (!error && world.clock < limit) {
  world.advance(1);
  const [x, y, z] = perception.com;
  if (!Number.isFinite(x + y + z)) { error = 'nonfinite-com'; break; }
  minComY = Math.min(minComY, y);
  if (y < 0.55) { error = 'low-com'; break; }
  const current = g.__SQC_WALK_STATE?.phase;
  if (!stopped && current && phase !== current) {
    phase = current;
    phaseStart = world.clock;
    transitions.push({ t: phaseStart, phase });
  }
  // 以真实接触和脚位核实步数，不接受仅由相位、超时或状态标志触发的落地。
  if (!stopped && landings.length < expectedSteps) {
    const support = swing === 'l' ? 'r' : 'l';
    const moving = foot(swing);
    const fixed = foot(support);
    const sensor = perception.feet[swing === 'l' ? 0 : 1]!;
    if (!sensor.contact && moving.y > initial[swing].y + 0.01) lifted = true;
    if (lifted && sensor.contact && sensor.fz > 0.05 * world.sk.massTotal * 9.81) {
      landings.push({ t: world.clock, side: swing, forward: moving.x - fixed.x,
        width: Math.abs(moving.z - fixed.z), advance: moving.x - initial[swing].x });
      swing = support;
      lifted = false;
    }
  }
  // 持续行走没有内置步数上限。由测试在第二次真实接重后显式要求停步。
  if (mode === 'cycle' && ctl.walkActive && g.__SQC_WALK_STATE?.stepCount === expectedSteps) ctl.stopWalk();
  const result = g.__SQC_WALK_RESULT;
  if (result?.status === 'failed') { error = result.reason || 'walk-failed'; break; }
  if (!stopped && !ctl.walkActive) {
    if (result?.status !== 'completed') { error = 'no-confirmed-stop'; break; }
    if (result.steps !== expectedSteps || landings.length !== expectedSteps) { error = 'missing-step'; break; }
    if (landings.some(l => l.advance <= 0)) { error = 'no-forward-progress'; break; }
    stopped = { step: world.steps, feet: feet(), com: { x, y, z } };
  }
  if (stopped) {
    // 接触冲量单帧抖动不算失稳。双支撑中断超过 100ms 或明显漂移即失败。
    supportGap = perception.support === 'both' ? 0 : supportGap + dt;
    longestGap = Math.max(longestGap, supportGap);
    maxFootDrift = Math.max(maxFootDrift, distance(foot('l'), stopped.feet.l), distance(foot('r'), stopped.feet.r));
    maxComDrift = Math.max(maxComDrift, distance({ x, y, z }, stopped.com));
    if (ctl.walkActive || longestGap > 0.1 || y < 0.8 || maxFootDrift > 0.1 || maxComDrift > 0.15) {
      error = 'unstable-after-stop';
    }
    if (world.steps - stopped.step >= holdSteps) break;
  }
}
const wallSeconds = (performance.now() - started) / 1000;
const held = stopped ? world.steps - stopped.step : 0;
if (!error && held < holdSteps) error = stopped ? 'short-observation' : 'walk-timeout';
const final = feet();
const result = g.__SQC_WALK_RESULT;
report(JSON.stringify({
  side, mode, seed, pass: !error, error, simulatedSeconds: world.clock, wallSeconds,
  transitions, lastPhaseSeconds: (stopped ? stopped.step * dt : world.clock) - phaseStart,
  decision: g.__SQC_WALK_DBG?.decision, status: result?.status, reason: result?.reason,
  landings, initial: spacing(initial), final: spacing(final), footTravel: {
    l: distance(initial.l, final.l), r: distance(initial.r, final.r),
  },
  minComY, finalComY: perception.com[1], stopAt: stopped ? stopped.step * dt : null,
  observedAfterStop: held * dt, longestGap, maxFootDrift, maxComDrift,
}, (_, value) => typeof value === 'number' ? +value.toFixed(4) : value));
if (error) process.exitCode = 1;
