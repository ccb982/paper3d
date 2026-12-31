// node tools/run.mjs test-walk-cycle
import assert from 'node:assert/strict';
import type { Stage0FootState } from '../src/core/servo/pipelineTypes';
import { cycleWalk, lookupArcSegment, lookupWalkCycle, WALK_CYCLE_TABLE } from '../src/core/walkServo/arcSegmentTable';
import { WalkCycle } from '../src/core/walkServo/walkCycle';
import { makeTurnCycleBoundary } from '../src/core/walkServo/turnCycleBoundary';
import { TurnCycleCoordinator } from '../src/core/walkServo/turnCycleCommand';
import { initTurnGeometry, rotYaw, turnPlanSteps, turnYawAtStep, turnYawHold } from '../src/core/walkServo/turnPlanner';
import { randomWalkCheck, randomWalkStream, singleArcCheck, walkCheck } from '../src/walkCheck';
import { seededRandom } from '../src/seededRandom';
import { loadReference } from '../src/core/walkServo/turnCycleTimeline';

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
assert.equal(new WalkCycle({ count: 1, readYaw: () => 0.3 }, row.forwardSpeed, row.radius).open(0, 'l'), false);

type Side = 'l' | 'r';
function foot(side: Side, x: number, z: number) {
  const supportPolygon = [{ x: x - 0.08, z: z - 0.05 }, { x: x + 0.08, z: z - 0.05 },
    { x: x + 0.08, z: z + 0.05 }, { x: x - 0.08, z: z + 0.05 }];
  return { side, footX: x, footZ: z, contact: true, state: 'loaded', fz: 600, supportPolygon,
    supportMinX: x - .08, supportMaxX: x + .08, supportMinZ: z - .05, supportMaxZ: z + .05 } as Stage0FootState;
}
const boundary = (stance: Side, yaw: number, x: number, z: number) => makeTurnCycleBoundary({
  stance, swing: stance === 'l' ? 'r' : 'l', bodyYaw: yaw, com: { x, z }, comY: .94,
  feet: [foot('l', x, z + (stance === 'l' ? 0 : .25)), foot('r', x, z - (stance === 'r' ? 0 : .25))],
});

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
  assert.ok(c.load(boundary(r.stance, 0, 0, 0), false));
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
  assert.equal(c.close(end, 0, 1.5, false), null);
  c.touchdown(foot(r.stance, 4, 4), 1.5);
  c.touchdown({ ...foot(other, 4, 4), contact: false }, 1.6);
  assert.equal(c.close(end, 0, 1.7, false), null);
  c.touchdown(foot(other, cmd.target.x + .003, cmd.target.z + .004), 1.8);
  c.touchdown(foot(other, 99, 99), 1.9);
  assert.ok(!c.open(1, other));
  assert.deepEqual(read, [0]);
  assert.equal(c.closedCount, 0);
  const load = c.load(end, true);
  assert.ok(load);
  assert.ok(load.loadTime >= row.loadTime && load.loadTime <= row.maxLoadTime);
  near(load.sample(0).xcomRef.x, end.xcom.x);
  near(load.sample(0).xcomRef.z, end.xcom.z);
  near(load.sample(5).xcomRef.z, end.center.z);
  const result = c.close(end, 0, 3, false)!;
  assert.ok(Object.isFrozen(result));
  assert.equal(c.closedCount, 1);
  near(result.swingTime, .8);
  near(result.loadTime, 1.2);
  near(result.landingError, .005);
  near(result.yawError, .01);
  assert.equal(c.close(end, 0, 4, false), null);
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
    m.touchdown(foot(other, ref.target.x, ref.target.z), 1);
    m.close(e, yaw, 2, false);
    m.open(1, other);
    near(wrap(m.swing(e, yaw, 2)!.endYaw), 0);
  }
  const stop = make();
  assert.ok(stop.open(0, r.stance));
  assert.ok(stop.swing(boundary(r.stance, 0, 0, 0), 0, 1));
  stop.touchdown(foot(other, cmd.target.x, cmd.target.z), 1.7);
  const centered = { ...end, xcom: end.center };
  assert.ok(stop.close(centered, 0, 2, true)!.xcomMargin > 0);
  assert.equal(stop.open(1, other), false);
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
    c.touchdown(foot(start.swing, ref.target.x, ref.target.z), i * 2 + 1);
    assert.equal(c.open(i + 1, start.swing), false);
    start = boundary(start.swing, wrap(ref.endYaw), ref.target.x, ref.target.z);
    assert.ok(c.close(start, 0, i * 2 + 2, stop && i === first.input.count - 1));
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
const measured = boundary('r', 0, 0, 0);
for (let i = 0; i < 50; i++) {
  const out = ctl.update({ ...measured, stance: 'l', swing: 'r', engineMode: 'double',
    closedSteps: 1, dt: 1 / 480, direction: -1, nextStepYaw: 0.25, stopRequested: false });
  assert.equal(out.state.cyclesCompleted, 1);
  assert.equal(out.changed, i === 0);
}
console.log('PASS walk-cycle', WALK_CYCLE_TABLE.length, 'rows, mirrored geometry, contact, handoff and yaw wrap');
