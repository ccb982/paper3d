import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { getStage0 } from '../src/core/riseServo/stage0Frame';
import { solveSupportWrenchQp } from '../src/core/riseServo/supportWrenchQp';
import { solveFloatingBaseId, type FloatingContact } from '../src/core/riseServo/floatingBaseId';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const mg = w.sk.massTotal * 9.81;
const f = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '-');
const qdd0 = new Array<number>(6 + w.body.dofs.length).fill(0);

function qpAt(): { w: number[]; fb: ReturnType<typeof solveFloatingBaseId> } {
  const st0 = getStage0(w, ctl);
  const feet = (['l', 'r'] as const).map((side) => {
    const body = w.body.indexByKey.get(`foot_${side}`)!;
    const p = w.body.bodies[body]!.translation();
    const sf = st0.feet.find((x) => x.side === side)!;
    return { side, body, p, sf };
  });
  const copX = feet.reduce((s, x) => s + x.p.x, 0) / feet.length;
  const copZ = feet.reduce((s, x) => s + x.p.z, 0) / feet.length;
  const qpFeet = feet.map(({ p, sf }) => ({
    x: p.x, y: p.y, z: p.z, fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0,
    halfX: sf.halfX > 1e-4 ? sf.halfX : 0.06, halfZ: sf.halfZ > 1e-4 ? sf.halfZ : 0.04, mu: 0.7, fzMin: 0,
  }));
  const A = Array.from({ length: 6 }, () => new Array<number>(12).fill(0));
  for (let i = 0; i < qpFeet.length; i++) {
    const ft = qpFeet[i]!; const b = i * 6;
    A[0]![b] = 1; A[1]![b + 1] = 1; A[2]![b + 2] = 1;
    A[3]![b + 1] = -ft.z; A[3]![b + 2] = ft.y; A[3]![b + 3] = 1;
    A[4]![b] = ft.z; A[4]![b + 2] = -ft.x; A[4]![b + 4] = 1;
    A[5]![b] = -ft.y; A[5]![b + 1] = ft.x; A[5]![b + 5] = 1;
  }
  const B = [0, mg, 0, -copZ * mg, 0, copX * mg];
  const qpw = solveSupportWrenchQp({ feet: qpFeet, baseA: A, baseB: B, baseWeight: 1000, ankleWeight: 0.2, pressureWeight: 2, pressureRatio: 0.5 });
  const contacts: FloatingContact[] = feet.map(({ body, p }, i) => ({
    body, x: p.x, y: p.y, z: p.z,
    fx: qpw[i * 6] ?? 0, fy: qpw[i * 6 + 1] ?? 0, fz: qpw[i * 6 + 2] ?? 0,
    tx: qpw[i * 6 + 3] ?? 0, ty: qpw[i * 6 + 4] ?? 0, tz: qpw[i * 6 + 5] ?? 0,
    halfX: 0.08, halfZ: 0.04, mu: 0.7, fzMin: 0,
  }));
  return { w: qpw, fb: solveFloatingBaseId({ w, qdd: qdd0, contacts, baseCorrect: false, fullQp: true }) };
}

const before = qpAt();
console.log(`BEFORE fz=${f(w.body.footNormalForce('l', w.dt))}/${f(w.body.footNormalForce('r', w.dt))} com=(${f(ctl.sensors.com[0]!)},${f(ctl.sensors.com[1]!)},${f(ctl.sensors.com[2]!)})`);
console.log(`BEFORE qp=${before.w.map(f).join(',')} residual=${before.fb.baseResidual.map(f).join(',')}`);

// Static hold: disable old drive/control; only QP full tau.
w.driveEnabled = false;
w.controller = {
  step(): void {
    const out = qpAt();
    for (let i = 0; i < out.fb.tau.length; i++) {
      const tau = out.fb.tau[i] ?? 0;
      if (Number.isFinite(tau) && Math.abs(tau) > 1e-9) w.executor.addTorque(i, tau);
    }
    (globalThis as { __STATIC_QP_LAST?: unknown }).__STATIC_QP_LAST = {
      t: +w.clock.toFixed(3), baseResidual: out.fb.baseResidual.map((v) => +v.toFixed(2)), feasible: out.fb.feasible ? 1 : 0,
    };
  },
};

const t0 = w.clock;
const com0 = [ctl.sensors.com[0]!, ctl.sensors.com[1]!, ctl.sensors.com[2]!];
for (let i = 0; i < Math.round(1.0 / w.dt); i++) w.advance(1);
const com1 = [ctl.sensors.com[0]!, ctl.sensors.com[1]!, ctl.sensors.com[2]!];
const dbg = (globalThis as { __STATIC_QP_LAST?: { t: number; baseResidual: number[]; feasible: number } }).__STATIC_QP_LAST;
console.log(`AFTER dt=${f(w.clock - t0)} fz=${f(w.body.footNormalForce('l', w.dt))}/${f(w.body.footNormalForce('r', w.dt))}`);
console.log(`AFTER com=(${f(com1[0]!)},${f(com1[1]!)},${f(com1[2]!)}) dCom=(${f(com1[0]! - com0[0]!)},${f(com1[1]! - com0[1]!)},${f(com1[2]! - com0[2]!)})`);
console.log(`AFTER qp=${JSON.stringify(dbg)}`);
