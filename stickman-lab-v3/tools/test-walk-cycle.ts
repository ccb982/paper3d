// node tools/run.mjs test-walk-cycle
import assert from 'node:assert/strict';
import type { Stage0FootState } from '../src/core/servo/pipelineTypes';
import { cycleWalk, lookupArcSegment, lookupWalkCycle, WALK_CYCLE_TABLE } from '../src/core/walkServo/arcSegmentTable';
import { leadingFoot, soleMoment, WalkCycle } from '../src/core/walkServo/walkCycle';
import { makeTurnCycleBoundary } from '../src/core/walkServo/turnCycleBoundary';
import { TurnCycleCoordinator } from '../src/core/walkServo/turnCycleCommand';
import { initTurnGeometry, rotYaw, turnPlanSteps, turnYawAtStep, turnYawHold } from '../src/core/walkServo/turnPlanner';
import { randomWalkCheck, randomWalkStream, singleArcCheck, walkCheck } from '../src/walkCheck';
import { seededRandom } from '../src/seededRandom';
import { loadReference } from '../src/core/walkServo/turnCycleTimeline';
import { evaluateTouchdownGate } from '../src/core/walkServo/stepGate';

const row = lookupArcSegment(0.25)!;
const lookup = (side: 'l' | 'r', yaw: number) => lookupWalkCycle(side, yaw, row.forwardSpeed, row.radius);
const near = (a: number, b: number, tolerance = 1e-8) => assert.ok(Math.abs(a - b) <= tolerance, a + ' ≠ ' + b);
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
const boundary = (stance: Side, yaw: number, x: number, z: number) => makeTurnCycleBoundary({
  stance, swing: stance === 'l' ? 'r' : 'l', bodyYaw: yaw, com: { x, z }, comY: .94,
  feet: [{ ...foot('l', x, z + (stance === 'l' ? 0 : .25)), fz: stance === 'l' ? 600 : 100 },
    { ...foot('r', x, z - (stance === 'r' ? 0 : .25)), fz: stance === 'r' ? 600 : 100 }],
});
function land(c: WalkCycle, f: Stage0FootState, yaw: number, time: number) {
  for (let i = 7; i >= 0; --i) {
    assert.equal(c.touchdown(f, yaw, 0, time - i * .01, .01), i === 0);
  }
}
const pose = { roll: 0, pitch: 0, weight: 700 };
const tick = (c: WalkCycle, end: ReturnType<typeof boundary>, time: number, yaw = 0) =>
  c.handoff(end, yaw, time, .01, pose);
function settle(c: WalkCycle, end: ReturnType<typeof boundary>, time: number, yaw = 0) {
  assert.equal(tick(c, end, time - .02, yaw)?.handoff.ready, false);
  assert.equal(tick(c, end, time - .01, yaw)?.handoff.ready, false);
  assert.equal(tick(c, end, time, yaw)?.handoff.ready, true);
  return c.last!;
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
  near(soleMoment(f, 700, sole, .5)!.z, half.z);
  near(soleMoment(f, 700, sole, 0)!.z, 0);
  f.soleNormalWorld = [0, Math.cos(.1), Math.sin(.1)];
  near(soleMoment(f, 700, sole)!.x, -full.z);
  f.footTilt = 1;
  f.soleNormalWorld = [Math.sin(1), Math.cos(1), 0];
  near(soleMoment(f, 700, sole)!.z, sole.limit);
  near(soleMoment(f, 700, sole, sole.maxGain)!.z, sole.limit);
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
  const late = cmd.sample(r.swingTime + 1);
  near(late.xcomRef.x, cmd.target.x * r.swingShift);
  near(late.xcomRef.z, cmd.target.z * r.swingShift);
  near(Math.hypot(late.xcomVelRef.x, late.xcomVelRef.z), 0);
  assert.ok(!c.open(1, other));
  const end = boundary(other, r.stepYaw - .01, cmd.target.x + .003, cmd.target.z + .004);
  assert.equal(c.load(end, false), null);
  assert.equal(tick(c, end, 1.5), null);
  assert.ok(Object.isFrozen(cmd.target));
  const arriving = foot(other, cmd.target.x + .003, cmd.target.z + .004);
  const observeFoot = (time: number, f = arriving, yaw = cmd.target.yaw) => c.touchdown(f, yaw, 0, time, .01);
  assert.equal(observeFoot(1.5, { ...arriving, side: r.stance }), false);
  for (let i = 0; i < 7; ++i) assert.equal(observeFoot(1.51 + i * .01), false);
  assert.equal(observeFoot(1.57), false);
  assert.equal(observeFoot(1.58, { ...arriving, contact: false }), false);
  for (let i = 0; i < 7; ++i) assert.equal(observeFoot(1.59 + i * .01), false);
  assert.equal(observeFoot(1.66, arriving, cmd.target.yaw + row.touch.yawMax + .01), false);
  assert.equal(observeFoot(1.67), false);
  assert.equal(tick(c, end, 1.7), null);
  // 中间缺帧，必须重新连续贴地满 80 ms。确认后不能重复计数或改写落点。
  land(c, arriving, cmd.target.yaw, 1.8);
  assert.equal(observeFoot(1.9, foot(other, 99, 99)), false);
  assert.ok(!c.open(1, other));
  assert.deepEqual(read, [0]);
  assert.equal(c.closedCount, 0);
  const load = c.load(end, true);
  assert.ok(load);
  assert.ok(load.loadTime >= row.loadTime && load.loadTime <= row.maxLoadTime);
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
  end.com.vx = .19;
  assert.ok(tick(c, end, 2.03)?.handoff.reasons.includes('com-speed'));
  end.com.vx = 0;
  assert.ok(c.handoff(end, 0, 2.04, .01, { ...pose, roll: .4 })?.handoff.reasons.includes('body-tilt'));
  newFoot.footTilt = .5;
  assert.ok(tick(c, end, 2.05)?.handoff.reasons.includes('feet-tilt'));
  newFoot.footTilt = 0;
  assert.equal(tick(c, end, 2.06)?.handoff.ready, false);
  assert.equal(tick(c, end, 2.07)?.handoff.ready, false);
  assert.equal(tick(c, end, 2.07), null);
  for (let i = 1; i <= 4; i++) assert.equal(tick(c, end, 2.07 + i * .001)?.handoff.ready, false);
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

// 换重末段只有旧脚已卸载、速度达标、反复失去抓地且余量不足时才加强踝平贴修正。
// 滑移一直不消失时，无论等多久都不能闭合，恢复抓地后仍须重新满足稳定窗口。
{
  const c = new WalkCycle(input.input, row.forwardSpeed, row.radius);
  const start = boundary('l', 0, 0, 0);
  assert.ok(c.open(0, 'l'));
  const cmd = c.swing(start, 0, 0)!;
  const end = boundary('r', cmd.endYaw, cmd.target.x, cmd.target.z);
  const [old, support] = end.feet;
  land(c, support, cmd.target.yaw, 1);
  support.gripState = 'slipping';
  let time = 1;
  const sample = () => tick(c, end, time += .01)!;
  // 脚底宽度为 10 cm。从脚心向边缘移动重心，实测速度为零，XCoM 与 COM 重合。
  const setMargin = (m: number) => { end.com.z = support.footZ + .05 - m; end.xcom.z = end.com.z; };
  setMargin(row.captureMargin - row.sole.marginRamp);
  for (let i = 0; i < 15; ++i) near(sample().soleScale, 1);
  old.contact = false;
  old.fz = 0;
  end.com.vz = .3;
  for (let i = 0; i < 15; ++i) near(sample().soleScale, 1);
  end.com.vz = 0;
  for (let i = 0; i < 4; ++i) near(sample().soleScale, 1);
  setMargin(row.captureMargin);
  near(sample().soleScale, 1);
  setMargin(row.captureMargin - row.sole.marginRamp / 2);
  near(sample().soleScale, (row.sole.maxGain + 1) / 2);
  support.gripState = 'stable';
  near(sample().soleScale, (row.sole.maxGain + 1) / 2);
  support.gripState = 'slipping';
  // 持续打滑时，纠偏范围从 22 mm 渐增到 34 mm，实际余量与交接门不变。
  setMargin(row.captureMargin);
  for (let i = 0; i < 6; ++i) near(sample().soleScale, 1);
  for (let i = 1; i <= 4; ++i) {
    const s = sample();
    near(s.soleScale, 1 + (row.sole.maxGain - 1) * i / 4);
    near(s.handoff.xcomStanceMargin!, row.captureMargin);
    assert.equal(s.handoff.ready, false);
  }
  setMargin(row.captureMargin + row.sole.marginRamp / 2);
  near(sample().soleScale, (row.sole.maxGain + 1) / 2);
  setMargin(row.captureMargin + row.sole.marginRamp);
  near(sample().soleScale, 1);
  // 旧脚重新接触应清除累计值。缺帧也要重新观察。
  setMargin(row.captureMargin - row.sole.marginRamp);
  old.contact = true;
  near(sample().soleScale, 1);
  old.contact = false;
  for (let i = 0; i < 4; ++i) near(sample().soleScale, 1);
  near(sample().soleScale, row.sole.maxGain);
  time += .05;
  for (let i = 0; i < 4; ++i) near(sample().soleScale, 1);
  for (let i = 0; i < 100; ++i) {
    const s = sample();
    near(s.soleScale, row.sole.maxGain);
    assert.equal(s.handoff.ready, false);
  }
  assert.equal(c.closedCount, 0);
  support.gripState = 'stable';
  settle(c, end, time + .03);
  assert.ok(c.open(1, 'r'));
  const cmd2 = c.swing(end, 0, time + .04)!;
  const next = boundary('l', cmd2.endYaw, cmd2.target.x, cmd2.target.z);
  land(c, next.feet[0], cmd2.target.yaw, time + 1);
  next.feet[1].contact = false;
  next.feet[1].fz = 0;
  next.feet[0].gripState = 'slipping';
  next.com.z = next.feet[0].footZ + .045;
  near(tick(c, next, time + 1.01)!.soleScale, 1);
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
