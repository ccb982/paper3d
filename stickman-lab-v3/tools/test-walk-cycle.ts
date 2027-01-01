// node tools/run.mjs test-walk-cycle
import assert from 'node:assert/strict';
import type { Stage0FootState } from '../src/core/servo/pipelineTypes';
import { cycleWalk, lookupArcSegment, lookupWalkCycle, WALK_CYCLE_TABLE } from '../src/core/walkServo/arcSegmentTable';
import { loadResponse, supportProgress, swingProfile } from '../src/core/walkServo/walkProfile';
import { cycleArmPhase } from '../src/core/walkServo/walkMomentum';
import { leadingFoot, WalkCycle } from '../src/core/walkServo/walkCycle';
import { makeTurnCycleBoundary } from '../src/core/walkServo/turnCycleBoundary';
import { TurnCycleCoordinator } from '../src/core/walkServo/turnCycleCommand';
import { initTurnGeometry, rotYaw, turnPlanSteps, turnYawAtStep, turnYawHold } from '../src/core/walkServo/turnPlanner';
import { randomWalkCheck, randomWalkStream, singleArcCheck, walkCheck, walkPace } from '../src/walkCheck';
import { seededRandom } from '../src/seededRandom';
import { loadReference } from '../src/core/walkServo/turnCycleTimeline';
import { allocateTwoFootCop, azrMargin } from '../src/core/walkServo/supportCommand';
import { soleMoment, transferDrive, walkSupportForce } from '../src/core/walkServo/walkStage1';
import { evaluateTurnCycleHandoff } from '../src/core/walkServo/turnCycleHandoff';
import { evaluateTouchdownGate } from '../src/core/walkServo/stepGate';
import { observePosture, swingMotion, turnRadius } from './_walk-posture';

// 参考圆平移和反向都不影响实测半径。共线停步样本不应给出虚构的极大半径。
const circle = Array.from({ length: 21 }, (_, i) => ({
  x: 150 + .46 * Math.cos(i / 4), z: -90 + .46 * Math.sin(i / 4),
}));
assert.ok(Math.abs(turnRadius(circle)! - .46) < 1e-8);
assert.ok(Math.abs(turnRadius(circle.reverse())! - .46) < 1e-8);
assert.equal(turnRadius(circle.slice(0, 2)), undefined);
assert.equal(turnRadius(circle.map(p => ({ x: p.x, z: 2 * p.x }))), undefined);

// 用已知几何检查步距定义和采样边界。转身后同一组步态数据应当不变。
for (const yaw of [0, Math.PI / 2, -2.7]) {
  const dofs: { anchorWorld: Float64Array }[] = [];
  const keys = (['l', 'r'] as const).flatMap(side =>
    ['hip', 'knee', 'foot', 'shoulder', 'wrist'].map(joint => joint + '_' + side));
  for (const _ of keys) dofs.push({ anchorWorld: new Float64Array(3) });
  const body = { dofs, dofByName: (name: string) => keys.indexOf(name), com: (p: Float64Array) => p.fill(0) };
  const obs = observePosture({ body, dt: 1 / 30 } as unknown as Parameters<typeof observePosture>[0], 8, false);
  const cycles = Array.from({ length: 8 }, (_, index) => ({
    index, stance: index % 2 ? 'l' as const : 'r' as const, stepYaw: 0, swingTime: .35, loadTime: .25,
    landingError: 0, yawError: 0, xcomMargin: .01, endSpeed: .2, stopped: false, forwardTravel: .3,
  }));
  for (const { index, stance } of cycles) {
    const landed = stance === 'l' ? 'r' : 'l';
    for (const side of ['l', 'r']) {
      const set = (joint: string, forward: number, height: number) => {
        const p = rotYaw(yaw, { x: forward, z: side === 'l' ? .06 : -.06 });
        dofs[keys.indexOf(joint + '_' + side)].anchorWorld.set([p.x, height, p.z]);
      };
      set('shoulder', 0, 1.4);
      set('wrist', (side === landed ? -1 : 1) * .06, .9);
      set('hip', 0, .9);
      set('knee', 0, .5);
      set('foot', .32 * (index - Number(side !== landed)), .1);
    }
    const f = { footX: 0, footY: 0, footZ: 0, contact: true, fz: 350 };
    const v = rotYaw(yaw, { x: .02, z: .035 });
    obs.sample(index, yaw, { feet: [f, { ...f, contact: false }], comVX: 0, comVZ: 0 }, false, 0, stance);
    obs.sample(index, yaw, { feet: [f, f], comVX: v.x, comVZ: v.z }, true, 0, landed);
  }
  const posture = obs.finish(cycles)!;
  assert.equal(posture.steps, 4);
  assert.equal(posture.cadence, 100);
  assert.equal(posture.doublePct, 50);
  assert.equal(posture.ankleStepCm, 32);
  assert.equal(posture.netCm, 30);
  assert.equal(posture.strideCm, 64);
  assert.equal(posture.widthCm, 12);
  assert.equal(posture.armRangeCm, 12);
  assert.equal(posture.armLeadCm, 6);
  assert.equal(posture.kneeLoaded, posture.kneeOnLoad);
  assert.equal(posture.comPushAccel, .6);
  assert.equal(posture.comBrakeAccel, .6);
  assert.equal(posture.motionSteps, 0);
  assert.equal(posture.turnRadiusM, undefined);
}

const row = lookupArcSegment(0.25)!;
const lookup = (side: 'l' | 'r', yaw: number) => lookupWalkCycle(side, yaw, row.forwardSpeed, row.radius);
const near = (a: number, b: number, tolerance = 1e-8) => assert.ok(Math.abs(a - b) <= tolerance, a + ' ≠ ' + b);
// 旋转后的同一摆脚，触地前仍有 0.3 m/s，触地确认已经静止。
for (const yaw of [0, Math.PI / 2, -2.7]) {
  const feet = [0, 1, 4, 9, 12, 13, 12, 11, 11].map((x, i) => {
    const p = rotYaw(yaw, { x: .01 * x + 5, z: 2 });
    return { footX: p.x, footZ: p.z, footY: i === 3 ? .035 : 0, contact: i === 0 || i >= 7 };
  });
  const a = swingMotion(feet, yaw, 1 / 30)!;
  near(a.swingPeak, 1.5);
  near(a.pushAccel, 18);
  near(a.brakeAccel, 18);
  near(a.pullbackCm, 2);
  near(a.approachSpeed, .3);
  near(a.preContactDropPct, 80);
  near(a.peakToContactMs, 150);
  // 一直匀速，到接触时才被地面挡住。碰撞后的制动不能算作触地前减速。
  const suddenStop = feet.map((f, i) => ({ ...f, footX: Math.min(i, 6), footZ: 0 }));
  near(swingMotion(suddenStop, yaw, 1 / 30)!.preContactDropPct, 0);
  near(a.reverseSpeed, .3);
  assert.equal(swingMotion(feet.map(f => ({ ...f, contact: false })), yaw, 1 / 30), null);
}
// 换脚时 swing 侧也交换，手臂在世界中的目标保持连续。停下时双臂回中。
const armPhase = (mode: Parameters<typeof cycleArmPhase>[0], u: number, stop = false) => cycleArmPhase(mode, u, stop, row.arms);
near(armPhase('swing', 1), -armPhase('double', 0));
near(armPhase('double', 1), armPhase('swing', 0));
near(armPhase('swing', 2), armPhase('swing', 1));
assert.ok(armPhase('swing', .6) > armPhase('swing', 1));
near(armPhase('double', 0, true), 0);
near(armPhase('hold', 1), 0);

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const input = walkCheck([{ steps: 4, stepYaw: -0.25 }, { steps: 4, stepYaw: 0.25 }]);
assert.equal(input.headingDelta, 0);
assert.equal(turnPlanSteps(cycleWalk(input.input, row)), 8);
assert.equal(input.segmentAt(3)?.index, 0);
assert.equal(input.segmentAt(4)?.index, 1);
assert.ok(input.preview({ x: 0, z: 0 }, 0, row.stepLength).at(-1)!.x > 0);
assert.equal(randomWalkCheck(row, () => 0).input.count, 21);
assert.equal(randomWalkCheck(row, () => 0.999).input.count, 45);
const expected = randomWalkCheck(row, seededRandom(1)).segments;
const checkRandom = seededRandom(1);
for (let i = 0; i < 500; ++i) Math.random();
assert.deepEqual(randomWalkCheck(row, checkRandom).segments, expected);
assert.throws(() => walkCheck([]), RangeError);
assert.throws(() => walkCheck([{ steps: 1.5, stepYaw: 0 }]), RangeError);
assert.throws(() => singleArcCheck(NaN, row), RangeError);
assert.throws(() => cycleWalk({ count: 0, readYaw: () => 0 }, row), RangeError);
assert.equal(singleArcCheck(0, row).input.readYaw(0), 0);
assert.ok(Object.isFrozen(WALK_CYCLE_TABLE));
assert.equal(lookupArcSegment(NaN), null);
assert.equal(lookup('l', 0.16), null);
assert.equal(lookup('r', Infinity), null);
assert.equal(lookupWalkCycle('l', 0, 0, row.radius), null);
assert.equal(lookupWalkCycle('l', 0.25, row.forwardSpeed, 2), null);
let misses = 0;
const missing = new WalkCycle({ count: 1, readYaw: () => { misses++; return 0.3; } }, row.forwardSpeed, row.radius);
assert.equal(missing.open(0, 'l'), false);
assert.equal(missing.open(0, 'l'), false);
assert.equal(misses, 1);

type Side = 'l' | 'r';
function foot(side: Side, x: number, z: number) {
  const supportPolygon = [{ x: x - 0.08, z: z - 0.05 }, { x: x + 0.08, z: z - 0.05 },
    { x: x + 0.08, z: z + 0.05 }, { x: x - 0.08, z: z + 0.05 }];
  return { side, footX: x, footZ: z, footY: 0, slipSpeed: 0, contact: true, state: 'loaded', fz: 600, footTilt: 0, gripState: 'stable', supportPolygon,
    supportMinX: x - .08, supportMaxX: x + .08, supportMinZ: z - .05, supportMaxZ: z + .05 } as Stage0FootState;
}
const boundary = (stance: Side, yaw: number, x: number, z: number, width = .25) => makeTurnCycleBoundary({
  stance, swing: stance === 'l' ? 'r' : 'l', bodyYaw: yaw, com: { x, z }, comY: .94,
  feet: [{ ...foot('l', x, z + (stance === 'l' ? 0 : width)), fz: stance === 'l' ? 600 : 100 },
    { ...foot('r', x, z - (stance === 'r' ? 0 : width)), fz: stance === 'r' ? 600 : 100 }],
});
const touchFrames = Math.ceil(row.touch.hold / .01);
const settleFrames = Math.ceil(row.handoffTime / .01);
function land(c: WalkCycle, f: Stage0FootState, yaw: number, time: number) {
  for (let i = touchFrames - 1; i >= 0; --i) {
    assert.equal(c.touchdown(f, yaw, 0, time - i * .01, .01), i === 0);
  }
}
const pose = { roll: 0, pitch: 0, weight: 700 };
const tick = (c: WalkCycle, end: ReturnType<typeof boundary>, time: number, yaw = 0) =>
  c.handoff(end, yaw, time, .01, pose);
function settle(c: WalkCycle, end: ReturnType<typeof boundary>, time: number, yaw = 0) {
  for (let i = settleFrames - 1; i >= 0; --i) {
    assert.equal(tick(c, end, time - i * .01, yaw)?.handoff.ready, i === 0);
  }
  return c.last!;
}

// 错步准备和首次接重都沿用重启目标，只有第一步闭合后才恢复连续步。
{
  const reads: number[] = [];
  const c = new WalkCycle({ count: 2, readYaw(i) { reads.push(i); return i ? .25 : -.25; } }, row.forwardSpeed, row.radius);
  assert.ok(c.open(0, 'l', true));
  const start = boundary('l', 0, 0, 0);
  const prep = c.load(start, false)!;
  assert.ok(Math.abs(start.center.z * row.restartInset) > row.startStop.restartMax);
  near(prep.sample(prep.loadTime).xcomRef.z, -row.startStop.restartMax);
  const loadedPrep = c.load(start, false, true)!;
  assert.equal(prep.trackingGain, undefined);
  assert.equal(loadedPrep.trackingGain, row.startStop.carryRestartGain);
  assert.equal(c.load(start, true, true)!.trackingGain, undefined);
  near(loadedPrep.sample(loadedPrep.loadTime).xcomRef.z, -row.startStop.carryRestartMax);
  assert.ok(row.startStop.carryRestartMax > row.startStop.restartMax);
  const first = c.swing(start, 0, 0)!;
  assert.equal(c.row, lookup('l', -.25));
  near(first.plan.duration!, row.swingTime);
  near(first.plan.forward, Math.min(row.maxLead, c.row!.foot.forward));
  assert.deepEqual(reads, [0]);
  const end = boundary('r', first.endYaw, first.target.x, first.target.z);
  land(c, end.feet[1], first.target.yaw, 1);
  const load = c.load(end, false)!;
  assert.equal(c.load(end, false, true)!.trackingGain, undefined);
  const goal = load.sample(load.loadTime).xcomRef;
  near(goal.x, first.target.x + row.restartInset * (end.center.x - first.target.x));
  near(goal.z, first.target.z + row.restartInset * (end.center.z - first.target.z));
  const loaded = c.load(end, false, true)!;
  assert.deepEqual(loaded.sample(loaded.loadTime).xcomRef, goal, '负载内收不应延续至第一次接重');
  assert.deepEqual(reads, [0]);
  settle(c, end, 2);
  assert.ok(c.open(1, 'r', true));
  assert.equal(c.row, lookup('r', .25));
  assert.deepEqual(reads, [0, 1]);
}

// 缺表发生在交接后，此时没有待接重的脚。保留闭合结果，后续尝试不再读取或换重。
{
  const reads: number[] = [];
  const c = new WalkCycle({ count: 3, readYaw(i) { reads.push(i); return i === 0 ? -.25 : .123; } }, row.forwardSpeed, row.radius);
  assert.ok(c.open(0, 'l'));
  const cmd = c.swing(boundary('l', 0, 0, 0), 0, 0)!;
  const end = boundary('r', cmd.endYaw, cmd.target.x, cmd.target.z);
  land(c, end.feet[1], cmd.target.yaw, 1);
  const last = settle(c, end, 2);
  assert.equal(c.open(1, 'r'), false);
  assert.equal(c.load(end, true), null);
  assert.equal(c.open(1, 'r'), false);
  assert.equal(c.closedCount, 1);
  assert.equal(c.last, last);
  assert.deepEqual(reads, [0, 1]);
}

// 查表步的落脚容差不会被通用触地门或其它模式的配置覆盖。
{
  const sample = {
    kind: 'turn' as const, isTurnPlan: true, alignMode: false, alignLandingStep: false, swingU: 1,
    footX: 0, footZ: 0, targetX: 0, targetZ: 0, footY: 0, groundY: 0,
    footTilt: 0, slipSpeed: 0, contact: true, actualFootYaw: Math.PI, targetFootYaw: -Math.PI,
  };
  assert.ok(Object.isFrozen(row.touch) && Object.isFrozen(row.sole));
  assert.ok(evaluateTouchdownGate(sample, row.touch).touchBase);
  for (const bad of [
    { contact: false }, { swingU: row.touch.minU }, { slipSpeed: row.touch.slipMax + .001 },
    { footX: row.touch.xErrMax * .8, footZ: row.touch.zErrMax * .8 },
    { footX: row.touch.xErrMax + .001 }, { footZ: row.touch.zErrMax + .001 },
    { footY: row.touch.heightMax! + .001 }, { footTilt: row.touch.tiltDeg * Math.PI / 180 + .001 },
    { actualFootYaw: Math.PI + row.touch.yawMax + .001 },
  ]) assert.equal(evaluateTouchdownGate({ ...sample, ...bad }, row.touch).touchBase, false);
}

// 脚踝仅在实际承重且脚掌倾斜时介入。绕竖轴旋转时反馈也应随脚旋转。
{
  const f = foot('l', 0, 0);
  const sole = row.sole;
  f.footAngularVelocity = [0, 0, 0];
  f.footTilt = .10;
  f.soleNormalWorld = [Math.sin(.1), Math.cos(.1), 0];
  assert.equal(soleMoment({ ...f, contact: false }, 700, sole), null);
  assert.equal(soleMoment({ ...f, footTilt: sole.tilt }, 700, sole), null);
  assert.equal(soleMoment({ ...f, fz: 700 * sole.load }, 700, sole), null);
  assert.equal(soleMoment({ ...f, fz: Infinity }, 700, sole), null);
  assert.equal(soleMoment({ ...f, footAngularVelocity: [NaN, 0, 0] }, 700, sole), null);
  const full = soleMoment(f, 700, sole)!;
  const half = soleMoment({ ...f, fz: 700 * (sole.load + .5 * sole.loadRamp) }, 700, sole)!;
  assert.ok(full.z > 0);
  near(full.z, half.z * 2);
  f.soleNormalWorld = [0, Math.cos(.1), Math.sin(.1)];
  near(soleMoment(f, 700, sole)!.x, -full.z);
  f.footTilt = 1;
  f.soleNormalWorld = [Math.sin(1), Math.cos(1), 0];
  near(soleMoment(f, 700, sole)!.z, sole.limit);
}

for (const yaw of [0, Math.PI / 2, -Math.PI / 2, Math.PI, -2.7]) {
  for (const [lead, expected] of [[.12, 'l'], [-.12, 'r'], [.01, null], [0, null]] as const) {
    const p = rotYaw(yaw, { x: lead, z: .25 });
    assert.equal(leadingFoot([foot('l', p.x, p.z), foot('r', 0, 0)], yaw), expected);
  }
}
for (const r of WALK_CYCLE_TABLE) {
  const other = r.stance === 'l' ? 'r' : 'l';
  const mirror = lookup(other, -r.stepYaw)!;
  near(r.foot.left, -mirror.foot.left);
  near(r.foot.forward, mirror.foot.forward);
  near(r.foot.yaw, -mirror.foot.yaw);
  assert.ok(r.foot.forward > 0);
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.foot));
  assert.ok(Object.isFrozen(r.loadInset) && Object.isFrozen(r.swingGains));
  assert.ok(Object.isFrozen(r.swingProfile) && Object.isFrozen(r.loadResponse) && Object.isFrozen(r.arms));
  assert.ok(r.landingShare > 0 && r.landingShare < r.handoffShare);
  const { driveRamp, liftLead, reachLag, pressTime } = r.swingProfile;
  assert.ok(driveRamp > 0 && driveRamp <= .5 && pressTime > 0);
  assert.ok(liftLead > 0 && liftLead < 1 && reachLag > 0 && reachLag < 1);
  // 先屈膝再前送、过时不反向。速度积分和曲线位置一致，包括两处匀速接点。
  const h = 1e-6;
  let previousReach = 0;
  for (let i = 0; i <= 100; ++i) {
    const u = i / 100, p = swingProfile(u, r);
    assert.ok(p.reach >= previousReach && p.reach <= 1 && p.lift >= 0 && p.lift <= 1);
    previousReach = p.reach;
  }
  assert.ok(swingProfile(.4, r).lift > swingProfile(.5, r).lift);
  assert.ok(swingProfile(.5, r).reach < .5);
  near(swingProfile(1, r).press, 0);
  near(swingProfile(1 + .5 * pressTime / r.swingTime, r).press, .5);
  near(swingProfile(2, r).reach, 1);
  near(swingProfile(2, r).lift, 0);
  near(swingProfile(2, r).press, 1);
  for (const u of [0, driveRamp / 2, driveRamp, .5, 1 - driveRamp, 1 - driveRamp / 2, 1]) {
    const t = u * r.swingTime;
    const derivative = (supportProgress(t + h, r).position - supportProgress(t - h, r).position) / (2 * h);
    const ref = supportProgress(t, r);
    near(derivative, ref.speed, 1e-6);
    near(ref.position + supportProgress(r.swingTime - t, r).position, 1);
  }
  const response = loadResponse(r.loadResponse.time / 2, r);
  near(response.reserve, r.loadResponse.reserve);
  assert.ok(response.reserve > 0 && response.minShare > r.landingShare && response.minShare < r.handoffShare);
  for (const t of [0, r.loadResponse.time, 3]) {
    near(loadResponse(t, r).reserve, 0);
    near(loadResponse(t, r).minShare, r.landingShare);
  }
  assert.ok(r.loadTime > 0 && r.loadTime <= r.maxLoadTime);
  const read: number[] = [];
  const source = { count: 2, readYaw(index: number) { read.push(index); return index ? -r.stepYaw : r.stepYaw; } };
  const make = () => new WalkCycle(source, row.forwardSpeed, row.radius);
  const c = make();
  assert.equal(c.load(boundary(r.stance, 0, 0, 0), false), null);
  assert.equal(c.swing(boundary(r.stance, 0, 0, 0), 0, 1), null);
  assert.equal(c.open(1, other), false);
  assert.deepEqual(read, []);
  assert.ok(c.open(0, r.stance));
  assert.ok(c.open(0, r.stance));
  near(c.load(boundary(r.stance, 0, 0, 0), false)!.loadTime, row.prepTime);
  assert.equal(c.load(boundary(other, 0, 0, 0), false), null);
  assert.equal(c.swing(boundary(other, 0, 0, 0), 0, 1), null);
  const cmd = c.swing(boundary(r.stance, 0, 0, 0), 0, 1);
  assert.ok(cmd);
  assert.equal(c.swing(boundary(r.stance, 0, 0, 0), 0, 2), null);
  // 超过名义摆动时长，参考应保持在当前脚附近，速度归零，不能自动换重。
  const mid = cmd.sample(r.swingTime / 2);
  near(mid.xcomRef.x, cmd.target.x * r.swingShift / 2);
  near(mid.xcomVelRef.z, cmd.target.z * r.swingShift / (r.swingTime * (1 - driveRamp)));
  for (const t of [0, r.swingTime]) {
    const v = cmd.sample(t).xcomVelRef;
    near(Math.hypot(v.x, v.z), 0);
  }
  const late = cmd.sample(r.swingTime + 1);
  near(late.xcomRef.x, cmd.target.x * r.swingShift);
  near(late.xcomRef.z, cmd.target.z * r.swingShift);
  near(Math.hypot(late.xcomVelRef.x, late.xcomVelRef.z), 0);
  assert.ok(!c.open(1, other));
  const end = boundary(other, r.stepYaw - .01, cmd.target.x + .003, cmd.target.z + .004, r.width);
  assert.equal(c.load(end, false), null);
  assert.equal(tick(c, end, 1.5), null);
  assert.ok(Object.isFrozen(cmd.target));
  const arriving = foot(other, cmd.target.x + .003, cmd.target.z + .004);
  const observeFoot = (time: number, f = arriving, yaw = cmd.target.yaw) => c.touchdown(f, yaw, 0, time, .01);
  assert.equal(observeFoot(1.5, { ...arriving, side: r.stance }), false);
  for (let i = touchFrames - 2; i >= 0; --i) assert.equal(observeFoot(1.57 - i * .01), false);
  assert.equal(observeFoot(1.57), false);
  assert.equal(observeFoot(1.58, { ...arriving, contact: false }), false);
  for (let i = touchFrames - 2; i >= 0; --i) assert.equal(observeFoot(1.65 - i * .01), false);
  assert.equal(observeFoot(1.66, arriving, cmd.target.yaw + row.touch.yawMax + .01), false);
  assert.equal(observeFoot(1.67), false);
  assert.equal(tick(c, end, 1.7), null);
  // 中间缺帧，必须重新积满表中要求的触地时间。确认后不能重复计数或改写落点。
  land(c, arriving, cmd.target.yaw, 1.8);
  assert.equal(observeFoot(1.9, foot(other, 99, 99)), false);
  assert.ok(!c.open(1, other));
  assert.deepEqual(read, [0]);
  assert.equal(c.closedCount, 0);
  // 连续步从新脚心向两脚中点内收。前向与横向分别按身体坐标计算。
  const transfer = c.load(end, false)!;
  assert.ok(transfer.loadTime >= r.loadTime && transfer.loadTime <= r.maxLoadTime);
  const support = end.feet[other === 'l' ? 0 : 1];
  const goal = transfer.sample(transfer.loadTime + 1).xcomRef;
  const local = (p: { x: number; z: number }) =>
    rotYaw(-end.bodyYaw, { x: p.x - support.footX, z: p.z - support.footZ });
  near(local(goal).x, local(end.center).x * r.loadInset.forward);
  near(local(goal).z, local(end.center).z * r.loadInset.lateral);
  const loaded = c.load(end, false, true)!;
  const carryGoal = local(loaded.sample(loaded.loadTime).xcomRef);
  near(carryGoal.z, local(end.center).z * r.loadInset.wideFirst);
  near(carryGoal.x, local(goal).x);
  const wide = boundary(other, end.bodyYaw, support.footX, support.footZ, .26);
  assert.ok(2 * Math.abs(local(wide.center).z) > r.loadInset.wideWidth);
  const afterThrow = c.load(wide, false)!;
  near(local(afterThrow.sample(afterThrow.loadTime).xcomRef).z, local(wide.center).z * r.loadInset.wideFirst);
  assert.ok(Math.abs(carryGoal.z) < Math.abs(local(goal).z));
  assert.deepEqual(read, [0]);
  const load = c.load(end, true);
  assert.ok(load);
  assert.ok(load.loadTime >= row.startStop.minStopTime && load.loadTime <= row.startStop.maxLoadTime);
  near(load.sample(0).xcomRef.x, end.xcom.x);
  near(load.sample(0).xcomRef.z, end.xcom.z);
  near(load.sample(5).xcomRef.z, end.center.z);
  // 触地、超时、单帧合格都不能独自闭合。支撑丢失清零，恢复后重新累计。
  const newFoot = end.feet[other === 'l' ? 0 : 1];
  const oldFoot = end.feet[other === 'r' ? 0 : 1];
  for (let i = 1; i <= 3; i++) assert.equal(tick(c, end, 1.8 + i / 100)?.handoff.ready, false);
  newFoot.gripState = 'slipping';
  assert.ok(tick(c, end, 2)?.handoff.reasons.includes('grip-lost'));
  newFoot.gripState = 'stable';
  newFoot.fz = 100;
  assert.ok(tick(c, end, 2.01)?.handoff.reasons.includes('load-share'));
  newFoot.fz = NaN;
  assert.ok(tick(c, end, 2.02)?.handoff.reasons.includes('load-share'));
  newFoot.fz = 600;
  end.com.vx = row.handoffSpeed + .01;
  assert.ok(tick(c, end, 2.03)?.handoff.reasons.includes('com-speed'));
  end.com.vx = 0;
  assert.ok(c.handoff(end, 0, 2.04, .01, { ...pose, roll: .4 })?.handoff.reasons.includes('body-tilt'));
  newFoot.footTilt = .5;
  assert.ok(tick(c, end, 2.05)?.handoff.reasons.includes('feet-tilt'));
  newFoot.footTilt = 0;

  assert.equal(tick(c, end, 2.07)?.handoff.ready, false);
  assert.equal(tick(c, end, 2.07), null);
  // 同一帧内高频重复观测不能凭采样次数放行。
  for (let i = 1; i <= 4; i++) assert.equal(tick(c, end, 2.07 + i * .0001)?.handoff.ready, false);
  const recovered = tick(c, end, 2.4)!.handoff;
  assert.equal(recovered.ready, false);
  near(recovered.xcomStanceMargin!, .05);
  const polygon = newFoot.supportPolygon;
  newFoot.supportPolygon = [];
  const unmeasured = tick(c, end, 2.405)!.handoff;
  assert.equal(unmeasured.xcomStanceMargin, null);
  assert.ok(!unmeasured.ready && unmeasured.reasons.includes('no-support-polygon'));
  newFoot.supportPolygon = polygon;
  newFoot.contact = false;
  assert.ok(tick(c, end, 2.41)?.handoff.reasons.includes('contact'));
  assert.equal(c.stop(end, 0, 2.5), null);
  newFoot.contact = true;
  oldFoot.contact = false;
  oldFoot.fz = 0;
  assert.equal(c.closedCount, 0);
  assert.equal(c.open(1, other), false);
  assert.deepEqual(read, [0]);
  const result = settle(c, end, 3);
  assert.ok(Object.isFrozen(result));
  assert.equal(c.closedCount, 1);
  near(result.swingTime, .8);
  near(result.loadTime, 1.2);
  near(result.landingError, .005);
  near(result.forwardTravel, end.com.x * Math.cos(end.bodyYaw) - end.com.z * Math.sin(end.bodyYaw));
  const pace = walkPace([result, { ...result, swingTime: 1.8, forwardTravel: .5 }]);
  assert.equal(pace.steps, 2);
  near(pace.speed, (result.forwardTravel + .5) / 5);
  near(pace.cadence, 24);
  near(pace.stepLength, (result.forwardTravel + .5) / 2);
  near(walkPace([]).cadence, 0);
  near(walkPace([]).stepLength, 0);
  near(result.yawError, .01);
  near(result.xcomMargin, recovered.xcomStanceMargin!);
  assert.equal(tick(c, end, 4), null);
  assert.equal(c.open(1, r.stance), false);
  assert.ok(c.open(1, other));
  const back = c.swing(end, 0, 3);
  assert.ok(back);
  near(back.endYaw, 0);
  assert.deepEqual(read, [0, 1]);
  // 同一条表项在任意世界位姿都产生相同的局部落点与角差。
  for (const yaw of [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI]) {
    const m = make();
    m.open(0, r.stance);
    const ref = m.swing(boundary(r.stance, yaw, 3.25, -2.54), yaw, 0);
    assert.ok(ref);
    const p = rotYaw(yaw, cmd.target);
    near(ref.target.x, p.x + 3.25);
    near(ref.target.z, p.z - 2.54);
    near(wrap(ref.target.yaw - cmd.target.yaw - yaw), 0);
    const geom = initTurnGeometry({ pelvisYaw0: yaw, turn: cycleWalk(source, row),
      footL: { x: 0, z: .12 }, footR: { x: 0, z: -.12 }, footYawRef: { l: yaw, r: yaw } });
    geom.cycle = ref;
    near(turnYawAtStep(geom, .5), r.stepYaw / 2);
    near(turnYawAtStep(geom, 1), r.stepYaw);
    near(turnYawAtStep(geom, 2), r.stepYaw);
    const e = boundary(other, wrap(yaw + r.stepYaw), ref.target.x, ref.target.z);
    land(m, foot(other, ref.target.x, ref.target.z), ref.target.yaw, 1);
    settle(m, e, 2, yaw);
    m.open(1, other);
    near(wrap(m.swing(e, yaw, 2)!.endYaw), 0);
  }
  const stop = make();
  assert.ok(stop.open(0, r.stance));
  assert.ok(stop.swing(boundary(r.stance, 0, 0, 0), 0, 1));
  land(stop, foot(other, cmd.target.x, cmd.target.z), cmd.target.yaw, 1.7);
  oldFoot.contact = true;
  oldFoot.fz = 350;
  newFoot.fz = 350;
  const centered = { ...end, com: { ...end.com, ...end.center }, xcom: end.center };
  assert.equal(stop.stop(centered, 0, 1.71), null);
  assert.equal(stop.stop({ ...centered, xcom: { x: 3, z: 3 } }, 0, 1.8), null);
  assert.equal(stop.stop(centered, 0, 1.8), null);
  assert.equal(stop.stop(centered, 0, 1.79), null);
  const oldPolygon = oldFoot.supportPolygon;
  oldFoot.supportPolygon = [];
  assert.equal(stop.stop(centered, 0, 1.89), null);
  oldFoot.supportPolygon = oldPolygon;
  oldFoot.gripState = 'slipping';
  assert.equal(stop.stop(centered, 0, 1.9), null);
  oldFoot.gripState = 'stable';
  oldFoot.fz = Infinity;
  assert.equal(stop.stop(centered, 0, 1.91), null);
  oldFoot.fz = 350;
  assert.ok(stop.stop(centered, 0, 2)!.xcomMargin > 0);
  assert.equal(stop.open(1, other), false);
}

// 错步双支撑先用载荷比例移动总压力中心。纯纵向换重不应让两脚都压到边缘。
for (const yaw of [0, .5, -1.2, Math.PI]) {
  const point = (x: number, z: number) => rotYaw(yaw, { x, z });
  const poly = (x: number) => [point(x - .08, -.05), point(x + .08, -.05), point(x + .08, .05), point(x - .08, .05)];
  const base = { poly1: poly(0), poly2: poly(.4), centers: [point(0, 0), point(.4, 0)],
    share2Min: .15, share2Max: .85, iterate: true } as const;
  for (const z of [0, .02]) {
    const alloc = allocateTwoFootCop({ ...base, target: point(.3, z) });
    near(alloc.share2, .75);
    near(alloc.cop1.x, point(0, z).x);
    near(alloc.cop1.z, point(0, z).z);
    near(alloc.cop2.x, point(.4, z).x);
    near(alloc.cop2.z, point(.4, z).z);
  }
  const edge = allocateTwoFootCop({ ...base, target: point(.7, .3) });
  near(edge.share2, base.share2Max);
  assert.ok(azrMargin(edge.cop1, base.poly1) >= -1e-8 && azrMargin(edge.cop2, base.poly2) >= -1e-8);
}

// 同一重心位置，若已有足够入脚速度就停止加力。越过脚心则反向制动。
for (const yaw of [0, Math.PI / 2, -2.1, Math.PI]) {
  const r = lookup('r', 0)!;
  const target = foot('r', 0, 0);
  target.supportPolygon = target.supportPolygon.map(p => rotYaw(yaw, p));
  const p = rotYaw(yaw, { x: 0, z: -.07 });
  const v = rotYaw(yaw, { x: 0, z: .22 });
  const com = { comX: p.x, comZ: p.z, comVX: 0, comVZ: 0, comY: .96 };
  const t = r.transfer.ramp;
  const force = transferDrive(com, target, 100, t, r)!;
  const expected = rotYaw(yaw, { x: 0, z: -r.transfer.maxCop });
  near(force.x, expected.x);
  near(force.z, expected.z);
  near(transferDrive(com, target, 100, t / 2, r)!.z, force.z * .5);
  const arriving = transferDrive({ ...com, comVX: v.x, comVZ: v.z }, { ...target, fz: 100 }, 600, t, r)!;
  near(Math.hypot(arriving.x, arriving.z), 0);
  assert.ok(arriving.minShare > r.handoffShare);
  const brake = transferDrive({ ...com, comVX: 2 * v.x, comVZ: 2 * v.z }, target, 100, t, r)!;
  assert.ok(brake.x * v.x + brake.z * v.z > 0);
  assert.equal(transferDrive(com, target, 100, 0, r), null);
  assert.equal(transferDrive(com, { ...target, contact: false }, 100, t, r), null);
  assert.equal(transferDrive({ ...com, comVX: NaN }, target, 100, t, r), null);
  assert.equal(transferDrive(com, { ...target, footX: NaN }, 100, t, r), null);
  assert.equal(transferDrive(com, { ...target, fz: -1 }, 100, t, r), null);
  assert.equal(transferDrive(com, target, 100, Infinity, r), null);
}

// Stage1 在摆动和换重时按法向载荷分配水平力，转身后两轴同步旋转，离地时不推。
{
  const cop = { x: 2, z: -3 };
  const drive = { gain: row.supportGain, cop };
  const com = { comX: 2.1, comY: .9, comZ: -3.2 };
  const force = (load: number, mu = .7) => walkSupportForce(com, drive, load, true, mu);
  const full = force(700), left = force(500), right = force(200);
  near(full.fx, 700 * drive.gain * .1 / .9);
  near(full.fzLat, -2 * full.fx);
  near(full.fx, left.fx + right.fx);
  near(full.fzLat, left.fzLat + right.fzLat);
  for (const yaw of [Math.PI / 2, -2.1, Math.PI]) {
    const p = rotYaw(yaw, { x: com.comX, z: com.comZ });
    const f = walkSupportForce({ comX: p.x, comZ: p.z, comY: com.comY },
      { ...drive, cop: rotYaw(yaw, cop) }, 700, true, .7);
    const expected = rotYaw(yaw, { x: full.fx, z: full.fzLat });
    near(f.fx, expected.x);
    near(f.fzLat, expected.z);
  }
  const limited = force(700, .05);
  near(Math.hypot(limited.fx, limited.fzLat), .05 * 700);
  near(limited.fzLat, -2 * limited.fx);
  const zero = { fx: 0, fzLat: 0 };
  assert.deepEqual(walkSupportForce(com, drive, 700, false, .7), zero);
  assert.deepEqual(force(700, 0), zero);
  assert.deepEqual(force(0), zero);
  assert.deepEqual(walkSupportForce({ ...com, comX: NaN }, drive, 700, true, .7), zero);
}

// 同样的位置，向新脚移动且外推重心已在脚底时才允许带速交接。旧模式仍要求重心也进入。
{
  const end = boundary('r', 0, 0, 0);
  const params = { feet: end.feet, com: { x: -.10, z: 0, vx: .32 }, comY: end.comY,
    stance: 'l' as const, swing: 'r' as const, loadShareMin: row.handoffShare };
  assert.ok(evaluateTurnCycleHandoff(params).reasons.includes('com-outside-next-stance'));
  assert.ok(evaluateTurnCycleHandoff({ ...params, dynamic: true }).ready);
  assert.ok(evaluateTurnCycleHandoff({ ...params, dynamic: true, com: { ...params.com, vx: -.32 } })
    .reasons.includes('xcom-outside-next-stance'));
  const c = new WalkCycle(input.input, row.forwardSpeed, row.radius);
  assert.ok(c.open(0, 'l'));
  const cmd = c.swing(boundary('l', 0, 0, 0), 0, 0)!;
  const next = boundary('r', cmd.endYaw, cmd.target.x, cmd.target.z);
  const [old, support] = next.feet;
  land(c, support, cmd.target.yaw, 1);
  old.contact = false;
  old.fz = 0;
  support.gripState = 'slipping';
  for (let i = 1; i <= 100; ++i) assert.ok(tick(c, next, 1 + i / 100)!.handoff.reasons.includes('grip-lost'));
  assert.equal(c.closedCount, 0);
  support.gripState = 'stable';
  next.com.x -= .1;
  next.com.vx = .32;
  settle(c, next, 2 + settleFrames * .01);
  assert.equal(c.closedCount, 1);
}

// 随机检验只在执行器取新一批首步时换预览。只读朝向、停步或长时间等待都不能推进输入。
for (const stop of [false, true]) {
  const stream = randomWalkStream(row, seededRandom(1));
  const first = stream.current;
  const turn = cycleWalk(stream.input, row);
  assert.equal(stream.input.count, null);
  assert.equal(turnPlanSteps(turn), 0);
  const geom = initTurnGeometry({ pelvisYaw0: 0, turn,
    footL: { x: 0, z: .12 }, footR: { x: 0, z: -.12 }, footYawRef: { l: 0, r: 0 } });
  const c = new WalkCycle(stream.input, row.forwardSpeed, row.radius);
  let start = boundary('l', 0, 0, 0);
  for (let i = 0; i < first.input.count; ++i) {
    assert.ok(c.open(i, start.stance));
    assert.equal(c.row!.stepYaw, first.input.readYaw(i));
    const ref = c.swing(start, 0, i * 2)!;
    geom.cycle = ref;
    near(turnYawHold(geom, i + 1).psi, ref.endYaw);
    land(c, foot(start.swing, ref.target.x, ref.target.z), ref.target.yaw, i * 2 + 1);
    assert.equal(c.open(i + 1, start.swing), false);
    start = boundary(start.swing, wrap(ref.endYaw), ref.target.x, ref.target.z);
    if (stop && i === first.input.count - 1) assert.ok(c.stop(start, 0, i * 2 + 2));
    else assert.ok(settle(c, start, i * 2 + 2));
    assert.equal(stream.current, first);
    assert.equal(stream.batch, 0);
  }
  assert.equal(c.open(first.input.count, start.stance), !stop);
  assert.equal(stream.batch, stop ? 0 : 1);
  assert.equal(stream.start, stop ? 0 : first.input.count);
  if (!stop) assert.equal(c.row!.stepYaw, stream.current.input.readYaw(0));
}
// 换重表和逐点检查对照。不同初速和步距下的最短时长应一致。
const region = [{ x: -.06, z: -.04 }, { x: .30, z: -.04 }, { x: .30, z: .04 }, { x: -.06, z: .04 }];
for (const vx of [-.12, 0, .08, .20]) for (const x of [.1, .2, .26]) {
  const ref = loadReference({ x: 0, z: 0 }, { x, z: 0 }, { x: 0, z: 0, vx }, 3.2, region, .018);
  let first = 3;
  for (let t = .1; t <= 3.001; t += .05) {
    let ok = true;
    for (let i = 0; i <= 72; i++) {
      const { xcomRef, xcomVelRef } = ref.sample(i / 72, t);
      const cop = xcomRef.x - xcomVelRef.x / 3.2;
      if (cop < -.042001 || cop > .282001) ok = false;
    }
    assert.equal(ref.feasible(t), ok);
    if (ok) first = Math.min(t, first);
  }
  near(ref.minLoadTime, first);
}
const ctl = new TurnCycleCoordinator();
const update = { stance: 'l' as const, swing: 'r' as const, closedSteps: 1, stopRequested: false };
for (let i = 0; i < 50; i++) {
  const out = ctl.update({ ...update, engineMode: 'double' });
  assert.equal(out.handoff.ready, false);
  assert.equal(out.state.cyclesCompleted, 1);
  assert.equal(out.changed, i === 0);
}
const ready = { ...ctl.handoff, ready: true };
assert.equal(ctl.update({ ...update, engineMode: 'double', measuredHandoff: ready }).handoff.ready, true);
assert.equal(ctl.update({ ...update, engineMode: 'double' }).handoff.ready, false);
assert.equal(ctl.update({ ...update, engineMode: 'double', measuredHandoff: ready, stopRequested: true }).handoff.ready, false);
const blocked = { ...ctl.handoff, ready: false, reasons: ['com-speed'] };
assert.equal(ctl.update({ ...update, engineMode: 'double', measuredHandoff: blocked }).handoff, blocked);
for (const engineMode of ['prep', 'swing', 'hold'] as const) {
  const { handoff } = ctl.update({ ...update, engineMode, measuredHandoff: blocked });
  assert.equal(handoff.ready, false);
  assert.deepEqual(handoff.reasons, []);
}
console.log('PASS walk-cycle', WALK_CYCLE_TABLE.length, 'rows, mirrored geometry, contact, handoff and yaw wrap');
