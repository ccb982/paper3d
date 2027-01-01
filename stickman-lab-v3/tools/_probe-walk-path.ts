// node tools/run.mjs _probe-walk-path -4,-4 1
// 数字为带符号的弧线步数，s5 直行五步。逗号分隔命令，+ 分隔同一命令内的路段。
// node tools/run.mjs _probe-walk-path pace10 3009   # 持续行走，从第一次抬脚到第 10 步真正交接
// node tools/run.mjs _probe-walk-path random 3009
// node tools/run.mjs _probe-walk-path random+random 1 none web   # 合并两批再停步
// node tools/run.mjs _probe-walk-path random,random 1
// 第三个参数可选 immediate/prep/swing/double/unloaded/落脚次数，之后为起步和再次起步前等待的物理帧数。
// unloaded 在旧脚卸载、新脚尚未通过交接门时请求停止。
// node tools/run.mjs _probe-walk-path random 1 none web   # 复现页面初始化及首帧发令
// node tools/run.mjs _probe-walk-path 2+invalid 1         # 表中不存在该步，应该安全停住并报错
// WALK_POSTURE=1 另测关节姿势。pace22、s24、-24、24 各采样中间 20 步。
import './_boot';
import './_env-web';
import { loadResponse } from '../src/core/walkServo/walkProfile';
import { observePosture } from './_walk-posture';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { worldAngles } from '../src/core/singleLegServo/singleLegFootPath';
import { lookupArcSegment, cycleWalk } from '../src/core/walkServo/arcSegmentTable';
import { randomWalkCheck, randomWalkStream, walkCheck, walkPace } from '../src/walkCheck';
import { seededRandom } from '../src/seededRandom';
import type { WalkCycleResult } from '../src/core/walkServo/walkCycle';
import { azrMargin } from '../src/core/walkServo/supportCommand';
import { xcomPoint } from '../src/core/walkServo/predictCom';

const g = globalThis as any;
const [path = 'random', seedArg = '1', stopArg = '', initial = '32', gap = '32'] = (g.__PROBE_ARGS ?? process.argv.slice(2)) as string[];
const sampleSteps = /^pace\d+$/.test(path) ? Number(path.slice(4)) : 0;
if (path.startsWith('pace') && (!Number.isSafeInteger(sampleSteps) || sampleSteps <= 0 || stopArg && stopArg !== 'none')) {
  throw Error('速度测量需要正整数步数和连续行走输入');
}
const stop = stopArg === 'none' ? '' : stopArg;
const seed = Number(seedArg);
const row = lookupArcSegment(0.25)!;
process.env.V3_AR_MODE ??= 'assist';
g.__ENV = process.env;
g.__PRED_OFF_RT = true;
g.__SQC_WEB_SEED = seed;
Math.random = seededRandom(seed);
const w = new World();
const control = new ControlModule(w, { postureTone: 8 });
control.actions.idleEnabled = false;
w.controller = control;
w.reset();
if (sampleSteps || initial === 'web') w.reset(); // 页面创建仿真和进入主场景各执行一次。
const torso = w.body.bodies[w.body.indexByKey.get('torso')!]!;
const xyz = new Float64Array(3);
const r = (x: number) => +x.toFixed(4);
const pose = () => {
  w.body.com(xyz);
  return [...xyz, worldAngles(torso.rotation())[1]].map(r);
};
const busy = () => control.walkActive || control.singleLegActive || control.standTurnBusy;
const random = seededRandom(seed);
const stream = sampleSteps ? randomWalkStream(row, random) : null;
const commands = stream ? [path] : path.split(',').map(command => command.split('+').map(p => p === 'random'
  ? randomWalkCheck(row, random).segments.map(s => s.steps * Math.sign(s.stepYaw)).join('+') : p).join('+'));
const spec = commands.join(',');
const results = [];
let passed = true;
for (const [index, command] of commands.entries()) {
  for (let i = 0; i < Number(index ? gap : sampleSteps || initial === 'web' ? 1 : initial); ++i) w.advance(1);
  const tokens = stream ? [] : command.split('+');
  const parts = tokens.map(str => str === 'invalid' ? { steps: 1, stepYaw: .123 } : ({
    steps: Math.abs(Number(str.replace(/^s/, ''))),
    stepYaw: str.startsWith('s') ? 0 : Math.sign(Number(str)) * row.absDelta,
  }));
  const count = sampleSteps || parts.reduce((s, p) => s + p.steps, 0);
  const invalid = tokens.indexOf('invalid');
  const expectFailure = invalid >= 0 && !stop;
  const expected = expectFailure ? parts.slice(0, invalid).reduce((s, p) => s + p.steps, 0) : count;
  const start = pose();
  const t0 = w.clock;
  const check = stream?.current ?? walkCheck(parts);
  const initialSide = check.segments[0]!.stepYaw < 0 ? 'l' : 'r';
  const source = stream?.input ?? check.input;
  const pathEnd = check.preview({ x: start[0], z: start[2] }, start[3], row.stepLength).at(-1)!;
  const reads: number[] = [];
  const yaws: number[] = [];
  const turn = cycleWalk({ count: source.count, readYaw(i) {
    reads.push(i);
    const yaw = source.readYaw(i);
    yaws.push(yaw);
    return yaw;
  } }, row);
  const accepted = control.startWalk(initialSide, true, {
    app: true, stage2: true, targetSpeed: row.targetSpeed, turn, ...(stream ? {} : { maxSteps: count }),
  });
  if (!accepted) throw new Error('Rejected walk ' + command);
  const id = control.walkId;
  let minY = 2, completed = 0, lastMode = '', lastTime = t0, preps = 0, holds = 0;
  let stopLiftCount: number | null = null;
  let fault = '', travel = 0;
  let px = start[0], pz = start[2];
  const phases: unknown[] = [], lifts: unknown[] = [];
  const cycles: WalkCycleResult[] = [];
  const posture = process.env.WALK_POSTURE === '1' ? observePosture(w, count, !!stream) : null;
  let peakForce = 0;
  if (stop === 'immediate') { control.stopWalk(); stopLiftCount = 0; }
  while (busy() && w.clock - t0 < count * 3.8 + 9) {
    w.advance(1);
    w.body.com(xyz);
    minY = Math.min(minY, xyz[1]!);
    if (!(xyz[1]! >= 0.82)) { fault = 'fall'; break; }
    const s = g.__SQC_FAST_WALK;
    if (!s) continue;
    const last: WalkCycleResult | undefined = g.__SQC_TURN_CYCLE?.last;
    if (last && last.index === cycles.length) cycles.push(last);
    // 确认落地后首次公布触地数时，刚落地的脚已经切换为新支撑脚。
    if (posture && !fault) {
      posture.sample(cycles.length, worldAngles(torso.rotation())[1], g.__SQC_STAGE0,
        s.completed > completed, yaws[cycles.length]!, s.stance);
    }
    if (control.walkLastCycle?.index !== last?.index || control.walkId !== id || control.walkStepsDone !== cycles.length || g.__SQC_WALK_STATE?.stepCount !== cycles.length
        || g.__SQC_TURN_CYCLE?.cycles !== cycles.length || reads.length > cycles.length + 1) fault ||= 'cycle-order';
    if (s.completed < completed || s.completed > completed + 1
        || g.__SQC_TURN_CYCLE.contacts !== s.completed || s.completed < cycles.length
        || s.completed > cycles.length + 1) fault ||= 'count';
    completed = s.completed;
    if (lastMode !== s.mode) {
      if (lastMode) phases.push([lastMode, r(w.clock - lastTime)]);
      lastTime = w.clock;
      lastMode = s.mode;
      if (lastMode === 'prep') preps++;
      if (lastMode === 'hold') holds++;
      if (lastMode === 'swing') {
        const st = g.__SQC_STAGE0;
        const f = st.feet[s.stance === 'l' ? 0 : 1];
        const xc = xcomPoint({ x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, st.comY);
        const margin = azrMargin(xc, f.supportPolygon);
        if (!f.contact || !(margin > 0) || !f.fz || f.gripLevel === 'lost'
            || f.gripState === 'lost' || f.gripState === 'slipping') fault ||= 'unsafe-lift';
        if (completed > 0 && (last?.index !== completed - 1 || !s.gate?.handoffReady
            || Math.abs(last.xcomMargin - margin) > 1e-8)) fault ||= 'handoff-margin';
        const yaw = worldAngles(torso.rotation())[1];
        travel += (xyz[0]! - px) * Math.cos(yaw) - (xyz[2]! - pz) * Math.sin(yaw);
        px = xyz[0]!; pz = xyz[2]!;
        lifts.push([completed + 1, s.stance, r(margin), r(yaw), ...pose().slice(0, 3)]);
      }
    }
    if (stream) {
      const support = g.__SQC_WALK_STAGE1?.perFoot ?? [];
      let total = 0, landing = 0;
      for (const foot of support) {
        total += foot.fz;
        if (foot.side === s.stance) landing += foot.fz;
        const force = Math.hypot(foot.fx, foot.fzLat);
        const sensed = g.__SQC_STAGE0.feet[foot.side === 'l' ? 0 : 1];
        if (!(force <= foot.fz * sensed.cwc.mu + 1e-6) || (!sensed.contact && force > 0)) fault ||= 'support-force';
        peakForce = Math.max(peakForce, force);
      }
      if (s.mode === 'double' && g.__SQC_STAGE0.feet.every((f: { contact: boolean }) => f.contact)) {
        const t = s.gate?.modeT;
        if (!(Number.isFinite(t) && total > 0 && landing / total >= loadResponse(t, row).minShare - 1e-6)) {
          fault ||= 'landing-share';
        }
      }
      if (fault || cycles.length >= count) break;
      if (holds || w.clock - lastTime > (s.mode === 'prep' ? 5 : 3.5)) { fault = 'stuck'; break; }
    }
    const unloading = stop === 'unloaded' && s.mode === 'double' && !s.stop.requested
      && !g.__SQC_STAGE0.feet[s.swing === 'l' ? 0 : 1].contact && !s.gate?.handoffReady;
    if (stopLiftCount === null && stop && (stop === s.mode || unloading || (Number(stop) > 0 && completed >= Number(stop)))) {
      // 旧脚首次卸载可能在第二步才出现。以发令当拍已抬脚数为准，禁止停步后再多迈一步。
      stopLiftCount = lifts.length;
      control.stopWalk();
    }
  }
  phases.push([lastMode, r(w.clock - lastTime)]);
  if (stream) {
    if (cycles.length !== count || completed !== count || preps !== 1 || holds || lifts.length !== count + 1) fault ||= 'incomplete';
    if (reads.length !== cycles.length + 1 || reads.some((i, k) => k !== i) || cycles.some((c, i) =>
      c.stopped || c.stepYaw !== yaws[i] || (i > 0 && c.stance === cycles[i - 1]!.stance)
      || !(c.swingTime > 0 && c.loadTime > 0 && c.xcomMargin >= 0 && c.endSpeed <= row.handoffSpeed))) fault ||= 'cycle';
    if (cycles.some(c => !(Math.abs(c.yawError) <= .22 && c.landingError <= .10))) fault ||= 'residual';
    const pace = walkPace(cycles);
    if (!(peakForce > 0 && pace.travel > .04 * count)) fault ||= 'progress';
    const elapsed = w.clock - t0;
    passed = !fault;
    results.push({ count, completed, closed: cycles.length, fault, minY: r(minY), elapsed: r(elapsed), peakForce: r(peakForce),
      posture: posture?.finish(cycles),
      seconds: pace.seconds, travel: pace.travel, cadence: r(pace.cadence), stepLength: r(pace.stepLength),
      swingSeconds: cycles.reduce((t, c) => t + c.swingTime, 0),
      speed: r(pace.speed), withPrep: r(travel / elapsed),
      maxLandingError: r(Math.max(0, ...cycles.map(c => c.landingError))),
      maxYawError: r(Math.max(0, ...cycles.map(c => Math.abs(c.yawError)))),
      turns: yaws.slice(0, count).map(y => y < 0 ? 'L' : 'R').join(''),
      ...(fault || process.env.DETAIL ? { phases, lifts, cycles, gate: g.__SQC_FAST_WALK?.gate } : {}) });
    break;
  }
  const end = pose(), elapsed = r(w.clock - t0);
  travel += (end[0] - px) * Math.cos(end[3]) - (end[2] - pz) * Math.sin(end[3]);
  const goal = start[3] + (stop || expectFailure
    ? cycles.reduce((sum, cycle) => sum + cycle.stepYaw, 0)
    : check.headingDelta);
  const yawError = r(Math.atan2(Math.sin(end[3] - goal), Math.cos(end[3] - goal)));
  if (busy()) fault ||= 'timeout';
  const result = control.walkResult;
  if (!result || result.steps !== cycles.length || (expectFailure
    ? result.status !== 'failed' || result.reason !== 'unavailable-gait'
    : result.status !== 'completed')) fault ||= 'handoff';
  if ((!stop && reads.length !== expected + Number(expectFailure))
      || reads.some((k, i) => k !== i) || cycles.length !== completed) fault ||= 'cycle';
  if (cycles.some((c, i) => c.stepYaw !== source.readYaw(i) || (i > 0 && c.stance === cycles[i - 1]!.stance)
      || !(c.swingTime > 0 && c.loadTime > 0 && c.xcomMargin >= 0)
      || (!c.stopped && c.endSpeed > row.handoffSpeed)
      || !(c.landingError <= 0.10 && Math.abs(c.yawError) <= 0.22)
      || c.stopped !== (!expectFailure && i === completed - 1))) fault ||= 'residual';
  if (!stop && !expectFailure && travel < 0.04 * count) fault ||= 'progress';
  if (!stop && (completed !== expected || (expected > 0 && preps !== 1) || holds !== 1)) fault ||= 'incomplete';
  if (!stop && !expectFailure && Math.abs(yawError) > 0.16) fault ||= 'yaw';
  if (stop && (stopLiftCount !== lifts.length || completed !== lifts.length || reads.length !== (stop === 'immediate' ? 0 : Math.max(1, completed))
      || ((stop === 'immediate' || stop === 'prep') && lifts.length))) fault ||= 'stop';
  if (!fault && index === commands.length - 1) {
    for (let i = 0; i < Math.round(4 / w.dt); i++) {
      w.advance(1); w.body.com(xyz);
      minY = Math.min(minY, xyz[1]!);
      if (!(xyz[1]! > 0.85)) { fault = 'stand'; break; }
    }
  }
  results.push({ command, id, count, completed, preps, holds, ...(stop ? { stopLiftCount } : {}), start, end, minY: r(minY), elapsed, travel: r(travel),
    posture: posture?.finish(cycles),
    cadence: r(walkPace(cycles.filter(c => !c.stopped)).cadence),
    speed: r(travel / elapsed), previewError: stop || expectFailure ? null : r(Math.hypot(pathEnd.x - end[0], pathEnd.z - end[2])),
    afterStand: pose(), minMargin: cycles.length ? r(Math.min(...cycles.map(c => c.xcomMargin))) : null,
    yawError, fault, result, lift0: lifts[0], closed: cycles.length, maxLandingError: r(Math.max(0, ...cycles.map(c => c.landingError))),
    maxYawError: r(Math.max(0, ...cycles.map(c => Math.abs(c.yawError)))),
    ...(fault || process.env.DETAIL ? { phases, lifts, reads, cycles, prep: g.__SQC_FAST_PREP,
      gate: g.__SQC_FAST_WALK?.gate, hold: g.__SQC_FAST_TURN_HOLD } : {}) });
  if (fault) { passed = false; break; }
}
console.log(JSON.stringify({ spec, seed, stop, passed, results }));
if (!passed) process.exitCode = 1;
