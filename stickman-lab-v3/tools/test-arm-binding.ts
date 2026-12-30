/** node tools/run.mjs test-arm-binding [knife|bomb-l|bomb-r] */
import './_boot';
import { strict as assert } from 'node:assert';
import { Quaternion, Vector3 } from 'three';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { assertColliderMass, assertJointAnchors, restVisualQuatOf } from '../src/core/skeleton';
import { SummonRuntime } from '../src/core/summonRuntime';
import { applyHandPose, BOMB_RADIUS, palmPoint, propAnchor } from '../src/core/combat/handPoses';
import { ArmFrames, ArmSurface } from '../src/render/armSurface';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const sk = w.sk;
const index = (key: string) => w.body.indexByKey.get(key)!;
const rest = (i: number) => new Quaternion(...restVisualQuatOf(sk.bodies[i]!.restTiltRad));
const coord = (key: string, local: readonly number[]) => {
  const rb = w.bodies[index(key)]!;
  return new Vector3().fromArray(local).applyQuaternion(rb.rotation()).add(rb.translation());
};
const joints = sk.joints.filter(j => /^(shoulder|elbow|wrist)_/.test(j.name));
assertColliderMass(sk);
assert.ok(assertJointAnchors(sk) < 1e-4, '关节锚点超出刚体包围球');
assert.equal(joints.length, 6);
for (const j of joints) {
  for (const axis of [0, 1, 2]) assert.ok(w.body.dofByName(j.name, axis) >= 0, j.name);
  const gap = coord(j.parentKey, j.parentLocal).distanceTo(coord(j.childKey, j.childLocal));
  assert.ok(gap < 1e-5, `${j.name} 重置后未对齐 ${gap}m`);
}

for (const side of ['l', 'r'] as const) {
  const fore = index(`hand_${side}`), palm = index(`palm_${side}`);
  const body = sk.bodies[fore]!, hand = sk.bodies[palm]!;
  const upper = sk.bodies[index(`arm_${side}`)]!;
  const shoulder = joints.find(j => j.name === `shoulder_${side}`)!;
  const elbow = joints.find(j => j.name === `elbow_${side}`)!;
  assert.ok(Math.abs(shoulder.childLocal[1] - upper.length / 2) < 1e-8);
  assert.ok(Math.abs(elbow.parentLocal[1] + upper.length / 2) < 1e-8);
  assert.ok(Math.abs(elbow.childLocal[1] - body.length / 2) < 1e-8);
  const wrist = sk.joints.find(j => j.name === `wrist_${side}`)!;
  assert.equal(wrist.parentKey, body.key);
  assert.equal(wrist.childKey, hand.key);
  assert.ok(!body.plateUv && !hand.plateUv && hand.plateHidden);
  assert.equal(body.part.file, hand.part.file);
  assert.ok(hand.radius < hand.length / 2 && hand.radius < body.radius);
  assert.ok(Math.abs(wrist.parentLocal[1] + body.length / 2) < 1e-8);
  assert.ok(Math.abs(wrist.childLocal[1] - hand.length / 2) < 1e-8);

  const surface = new ArmSurface(sk, fore);
  assert.equal(surface.otherIndex, palm);
  const half = surface.geometry.index!.count / 2;
  assert.deepEqual(surface.geometry.groups, [
    { start: 0, count: half, materialIndex: 0 }, { start: half, count: half, materialIndex: 1 },
  ], '掌纹和手背应使用独立的材质组');
  const { w: width, h: height } = body.part;
  // 合成不透明测试面检查侧面厚度，原图的正反面应保持同一套 UV。
  surface.bindPixels(new Uint8Array(width * height * 4).fill(255), width, height);
  const pos = surface.geometry.getAttribute('position'), uv = surface.geometry.getAttribute('uv');
  const read = (i: number) => new Vector3().fromBufferAttribute(pos, i);
  const closest = (x: number, y: number) => {
    let best = 0, error = Infinity;
    for (let i = 0; i < uv.count / 2; i++) {
      const d = Math.hypot(uv.getX(i) * width - x, (1 - uv.getY(i)) * height - y);
      if (d < error) { best = i; error = d; }
    }
    return best;
  };
  const thumb = side === 'l' ? closest(24, 206) : closest(209, 187);
  const cuff = side === 'l' ? closest(178, 60) : closest(50, 48);
  const tip = side === 'l' ? closest(34, 309) : closest(191, 289);
  const front = read(thumb), back = read(thumb + uv.count / 2), sleeve = read(cuff);
  assert.ok(front.z > 0 && back.z === -front.z && front.x === back.x && front.y === back.y);
  surface.sync(rest(fore), rest(palm));
  assert.ok(front.distanceTo(read(thumb)) < 1e-6, '静姿态改变了原图');
  const fix = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  const pivot = new Vector3(...wrist.parentLocal).sub(new Vector3(...body.plateOffset))
    .applyQuaternion(rest(fore)).applyQuaternion(fix.clone().invert());
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0.1, 1, 0.3).normalize(), 1.8);
  const arm = index(upper.key);
  const sleeveMesh = new ArmSurface(sk, arm);
  assert.equal(sleeveMesh.otherIndex, index(shoulder.parentKey));
  assert.equal(sleeveMesh.cuff?.index, fore);
  const sleeveVertices = sleeveMesh.geometry.getAttribute('position');
  const bottom = sleeveVertices.count / 2 - 1;
  const topPoint = new Vector3().fromBufferAttribute(sleeveVertices, 0);
  const endPoint = new Vector3().fromBufferAttribute(sleeveVertices, bottom);
  sleeveMesh.sync(rest(arm), rest(sleeveMesh.otherIndex), 1, 0, turn.clone().multiply(rest(fore)));
  assert.ok(topPoint.distanceTo(new Vector3().fromBufferAttribute(sleeveVertices, 0)) < 1e-6);
  assert.ok(endPoint.distanceTo(new Vector3().fromBufferAttribute(sleeveVertices, bottom)) > 0.01);
  sleeveMesh.geometry.dispose();
  const expected = front.clone().sub(pivot).applyQuaternion(fix).applyQuaternion(turn)
    .applyQuaternion(fix.clone().invert()).add(pivot);
  surface.sync(rest(fore), turn.clone().multiply(rest(palm)));
  assert.ok(read(thumb).distanceTo(expected) < 1e-6, '拇指未绕腕心跟随掌骨');
  assert.ok(read(cuff).distanceTo(sleeve) < 1e-6, '腕部旋转牵动袖口');
  const open = read(tip);
  surface.sync(rest(fore), turn.clone().multiply(rest(palm)), 1, 1);
  assert.ok(open.distanceTo(read(tip)) > 0.03 && read(cuff).distanceTo(sleeve) < 1e-6);
  surface.sync(rest(fore), rest(palm));
  assert.ok(front.distanceTo(read(thumb)) < 1e-6, '松手后有累积形变');
  surface.geometry.dispose();
}

const frames = new ArmFrames(sk);
const chestIndex = index('spine4');
const chest = { b: { segBody: [chestIndex] }, segT: new Float64Array(3), qS: new Float64Array(4) };
let peak = 0, maxGap = 0, renderGap = 0, step = 0;
const render = (alpha: number) => {
  const rb = w.bodies[chestIndex]!;
  new Vector3().copy(rb.translation()).toArray(chest.segT);
  new Quaternion().copy(rb.rotation()).normalize().toArray(chest.qS);
  frames.sync(w, alpha, chest);
  const point = (key: string, local: readonly number[]) => {
    const b = frames.bones[index(key)]!;
    return new Vector3().fromArray(local).applyQuaternion(b.q).add(b.p);
  };
  for (const j of joints) {
    const gap = point(j.parentKey, j.parentLocal).distanceTo(point(j.childKey, j.childLocal));
    renderGap = Math.max(renderGap, gap);
  }
  const palm = (s: string, x = 0) => {
    const key = 'palm_' + s;
    return point(key, [x, sk.bodies[index(key)]!.length * 0.14, 0]);
  };
  for (const side of ['l', 'r'] as const) {
    const sphere = frames.propAnchor(w, 'bomb', side, new Vector3());
    assert.ok(sphere.distanceTo(palm(side, BOMB_RADIUS)) < 1e-8);
  }
  const grip = frames.propAnchor(w, 'knife', 'r', new Vector3());
  assert.ok(grip.distanceTo(palm('l').lerp(palm('r'), 0.5)) < 1e-8);
  if (alpha === 1) assert.ok(grip.distanceTo(new Vector3(...propAnchor(w, 'knife', 'r'))) < 1e-5);
};
const monitor = () => {
  // 混合帧率下，显示骨架的腕、肘仍然要准确闭合。
  if (step++ % 8 === 0) render(1 - Math.exp(-1 / ((step % 24 === 1 ? 12 : 60) * 0.03)));
  for (const j of joints) {
    const a = coord(j.parentKey, j.parentLocal), b = coord(j.childKey, j.childLocal);
    maxGap = Math.max(maxGap, a.distanceTo(b));
    for (const axis of [0, 1, 2]) {
      const d = w.body.dofs[w.body.dofByName(j.name, axis)]!;
      peak = Math.max(peak, Math.abs(d.vel));
    }
  }
};
for (let i = 0; i < 1.25 / w.dt; i++) { w.advance(1); monitor(); }
assert.ok(peak < 8, `站立手臂异常甩动 ${peak}rad/s`);
const mode = process.argv.find(arg => ['knife', 'bomb-l', 'bomb-r'].includes(arg));
if (!mode) {
  // 故意跳变目标，在屈肘状态下反向旋腕。手动通道应连续接管，不靠显示滤波压住抖动。
  for (const [bend, spin] of [[1.45, 0], [1.52, 1.42], [0.85, -1.15], [0, 0]] as const) {
    for (const side of ['l', 'r'] as const) {
      const s = side === 'l' ? 1 : -1;
      const elbow = [spin * 0.08 * s, spin * 0.2 * s, bend];
      const wrist = [spin * 0.33 * s, spin * s, spin === 0 ? bend * 0.38 : 0];
      for (let i = 0; i < 3; i++) {
        ctl.manual.setAngle(`elbow_${side}`, i, elbow[i]!, 220, 25);
        ctl.manual.setAngle(`wrist_${side}`, i, wrist[i]!, 90, 10);
      }
    }
    for (let i = 0; i < 1 / w.dt; i++) { w.advance(1); monitor(); }
    for (const side of ['l', 'r'] as const) {
      const d = w.body.dofs[w.body.dofByName(`wrist_${side}`, 1)]!;
      assert.ok(Math.abs(d.angle - (side === 'l' ? spin : -spin)) < 0.06);
      assert.ok(Math.abs(d.vel) < 0.4);
    }
  }
} else {
  const hand = mode === 'bomb-l' ? 'l' : 'r';
  const kind = mode === 'knife' ? 'knife' : 'bomb';
  const rt = new SummonRuntime(w, ctl, { kind, hand });
  rt.start();
  for (let i = 0; i < 9 / w.dt && !rt.finished; i++) { rt.step(); monitor(); }
  assert.ok(rt.finished);
  for (let i = 0; i < 2 / w.dt; i++) {
    for (const side of ['l', 'r'] as const) applyHandPose(ctl.manual, kind, hand, side, 'hold');
    const [x, y, z] = propAnchor(w, kind, hand);
    w.heldLoad = { x, y, z, mass: kind === 'knife' ? 1.2 : 6 };
    w.advance(1);
    monitor();
  }
  const center = new Vector3(...propAnchor(w, kind, hand));
  assert.ok(center.y > 1, '未能站立持物');
  if (kind === 'knife') {
    for (const side of ['l', 'r'] as const) {
      const p = new Vector3(...palmPoint(w, side)).sub(center);
      assert.ok(Math.hypot(p.x, p.z) < 0.075 && Math.abs(p.y) < 0.08, '手掌离开刀柄');
    }
  } else {
    const normal = center.sub(new Vector3(...palmPoint(w, hand)));
    assert.ok(Math.abs(normal.length() - BOMB_RADIUS) < 1e-5 && normal.y > BOMB_RADIUS * 0.85);
  }
}
render(1);
assert.ok(renderGap < 1e-8, `显示关节间隙 ${renderGap}m`);
assert.ok(maxGap < 0.001 && peak < 12, `gap ${maxGap}, peak ${peak}`);
console.log(mode ?? 'stand + wrist reversal', 'PASS', 'max joint gap (mm)', maxGap * 1000, 'peak (rad/s)', peak);
