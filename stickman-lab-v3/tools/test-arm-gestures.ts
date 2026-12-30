/** node tools/run.mjs test-arm-gestures [l|r|both] */
import './_boot';
import { strict as assert } from 'node:assert';
import { Quaternion, Vector3 } from 'three';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { WEB_DEFAULTS } from '../src/core/webDefaults';
import { supportClean } from '../src/core/servo/supportClean';
import { palmPoint } from '../src/core/combat/handPoses';

const mode = process.argv[3] ?? 'both';
assert.ok(mode === 'l' || mode === 'r' || mode === 'both');
for (const [key, value] of Object.entries(WEB_DEFAULTS)) process.env[key] ??= value;
process.env.SIDE = mode;
process.env.V3_AR_MODE ??= 'assist';
const flags = globalThis as { __SQC_STAND_V2_ACTIVE?: number; __PRED_OFF_RT?: boolean };
flags.__PRED_OFF_RT = true;
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
w.controller = ctl;
ctl.actions.idleEnabled = false;
w.reset();
const ctx = { sensors: ctl.sensors, bal: ctl.warner, body: w.body, world: w };
const sides = ['l', 'r'] as const;
const arm = w.body.dofs.filter(d => /^(shoulder|elbow|wrist)_/.test(d.name));
const claimed = () => arm.filter(d => ctl.manual.hasAngle(d.dofIndex));
const rb = (key: string) => w.bodies[w.body.indexByKey.get(key)!]!;
const pos = (key: string) => new Vector3().copy(rb(key).translation());
const relative = (p: Vector3, key: string) => p.sub(pos(key)).applyQuaternion(new Quaternion().copy(rb(key).rotation()).invert());
const palm = (s: 'l' | 'r') => new Vector3(...palmPoint(w, s));
let peak = 0;
function advance(t: number): void {
  for (let i = 0; i < Math.round(t / w.dt); i++) {
    if (flags.__SQC_STAND_V2_ACTIVE !== 1) {
      supportClean(ctx, 'r');
      supportClean(ctx, 'l');
    }
    w.advance(1);
    for (const d of arm) peak = Math.max(peak, Math.abs(d.vel));
  }
  assert.ok(pos('spine4').y > 1.30, '手势期间躯干失稳');
}
// 与按钮共用 playPart。到达保持段后立即换动作，覆盖中途取消和重新接管。
function play(name: string, t: number, count: number): void {
  ctl.actions.playPart(name);
  assert.equal(claimed().length, 0, '旧手势残留');
  advance(t);
  assert.equal(claimed().length, count, name + ' 接管轴数错误');
}
advance(0.9);
for (const name of ['摸头', '摸脸']) {
  play(name, name === '摸头' ? 2.7 : 2.45, mode === 'both' ? 18 : 9);
  for (const s of sides) {
    if (mode !== 'both' && s !== mode) continue;
    const p = relative(palm(s), 'head');
    const n = new Vector3(1, 0, 0).applyQuaternion(rb('palm_' + s).rotation());
    const z = s === 'l' ? 1 : -1;
    assert.ok(p.z * z > 0.045 && p.z * z < 0.14, name + ' 落到头部另一侧');
    assert.ok(p.x > -0.025 && p.x < 0.105, name + ' 掌心偏离头部');
    if (name === '摸头') assert.ok(p.y > 0.11 && p.y < 0.205 && n.y < -0.68, '掌心应朝下落在发顶');
    else assert.ok(p.y > -0.075 && p.y < 0.015 && n.z * z < -0.62, '掌心应朝向脸颊');
  }
}
if (mode === 'both') {
  play('抱胸', 1.48, 18);
  const l = relative(palm('l'), 'spine4'), r = relative(palm('r'), 'spine4');
  assert.ok(l.z < -0.08 && r.z > 0.08 && l.x > 0.1 && r.x > 0.04 && l.y - r.y > 0.07, '前臂未在胸前分层交叉');
  play('叉腰', 1.48, 18);
  for (const s of sides) {
    const p = relative(palm(s), 'spine4');
    assert.ok(p.y < -0.28 && p.y > -0.40 && Math.abs(p.z) > 0.14 && Math.abs(p.z) < 0.22, '掌心未到腰侧');
  }
} else {
  play('举手', 2.1, 9);
  assert.ok(palm(mode).y > pos('head').y + 0.17, '手掌未举过头顶');
  play('对折', 2.1, 9);
  assert.ok(w.body.dofs[w.body.dofByName('elbow_' + mode, 2)]!.angle > 2.25 && palm(mode).y > 1.26, '屈肘未到肩');
}
ctl.actions.play('stand');
assert.equal(claimed().length, 0, '回站姿未释放手势');
ctl.actions.playPart('晃臂');
advance(0.15);
assert.equal(claimed().length, 9);
// 退出不能清掉后来接管同一轴的外部命令。
const newer = claimed()[0]!;
ctl.manual.setAngle(newer.name, newer.axis, 0.1);
ctl.actions.abort();
assert.deepEqual(claimed().map(d => d.dofIndex), [newer.dofIndex]);
assert.ok(peak < 12, '异常角速度 ' + peak);
console.log(mode, 'gesture transitions PASS peak (rad/s)', peak);
