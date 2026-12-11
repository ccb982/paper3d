import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';

// 踝 CoP 静态台架：站立支撑，只给左踝 foot2 加力矩阶跃，读实际 CoP。
// 用途：标定 ankle torque -> CoP 方向/比例、CoP 到边缘后的 roll/slip。
const HOLD = Number(process.env.HOLD ?? 0.22);
const TORQUES = (process.env.TORQUES ?? '0,5,-5,10,-10,20,-20,40,-40,60,-60,80')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((s) => Number.isFinite(s));

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();

// 先站定
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const cop = new Float64Array(3);
const fi = w.body.indexByKey.get('foot_l')!;
const di = w.body.dofByName('foot_l', 2);
const footBody = w.body.bodies[fi]!;
const sideText = (q: { x: number; y: number; z: number; w: number }): { roll: number; pitch: number } => {
  const ux = 2 * (q.x * q.y - q.w * q.z);
  const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
  const uz = 2 * (q.w * q.x + q.y * q.z);
  return { roll: Math.atan2(uz, Math.hypot(ux, uy)) * 57.29578, pitch: Math.atan2(ux, uy) * 57.29578 };
};

const f = (v: number, n = 2): string => (Number.isFinite(v) ? v.toFixed(n) : '-');
const read = (): { copX: number; copZ: number; fz: number; applied: number; roll: number; pitch: number; footX: number; footZ: number } => {
  const ok = w.body.footCoP('l', w.dt, cop);
  const p = footBody.translation();
  const t = sideText(footBody.rotation());
  return {
    copX: ok ? cop[0]! : NaN,
    copZ: ok ? cop[1]! : NaN,
    fz: ok ? cop[2]! : 0,
    applied: di >= 0 ? (w.executor.ledger[di]?.applied ?? 0) : 0,
    roll: t.roll,
    pitch: t.pitch,
    footX: p.x,
    footZ: p.z,
  };
};

const step = (tau: number): void => {
  if (di >= 0) ctl.manual.setTorque('foot_l', 2, tau);
  const n = Math.round(HOLD / w.dt);
  for (let i = 0; i < n; i++) w.advance(1);
};

const base = read();
console.log(`BASE copX=${f(base.copX * 100)}cm copZ=${f(base.copZ * 100)}cm fz=${f(base.fz, 0)}N applied=${f(base.applied, 1)}Nm footX=${f(base.footX * 100)}cm roll=${f(base.roll)} pitch=${f(base.pitch)}`);
console.log('Tset   TauApplied  copXcm  dCopXcm  copZcm  dCopZcm  fzN    roll°   pitch°');

for (const tau of TORQUES) {
  step(tau);
  const r = read();
  console.log(
    `${String(tau).padStart(5)}  ${f(r.applied, 1).padStart(10)}  ${f(r.copX * 100).padStart(6)}  ${f((r.copX - base.copX) * 100).padStart(7)}  ${f(r.copZ * 100).padStart(6)}  ${f((r.copZ - base.copZ) * 100).padStart(7)}  ${f(r.fz, 0).padStart(5)}  ${f(r.roll).padStart(7)}  ${f(r.pitch).padStart(7)}`,
  );
}

if (di >= 0) ctl.manual.setTorque('foot_l', 2, 0);
console.log(`END invariants=${w.executor.checkInvariants().length}`);
