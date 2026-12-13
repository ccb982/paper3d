import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { getStage0 } from '../src/core/riseServo/stage0Frame';
import { allocateContactWrench, type ContactFootDomain } from '../src/core/riseServo/contactWrenchAllocator';
import { computeWholeBodySupportID } from '../src/core/riseServo/wholeBodySupportID';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const mg = w.sk.massTotal * 9.81;
const f = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '-');
const qdd0 = new Array<number>(6 + w.body.dofs.length).fill(0);

function oldAt(): ReturnType<typeof computeWholeBodySupportID> {
  const st0 = getStage0(w, ctl);
  const domains = (['l', 'r'] as const).map((side) => {
    const body = w.body.indexByKey.get(`foot_${side}`)!;
    const p = w.body.bodies[body]!.translation();
    const sf = st0.feet.find((x) => x.side === side)!;
    const hx = sf.halfX > 1e-4 ? sf.halfX : 0.06;
    const hz = sf.halfZ > 1e-4 ? sf.halfZ : 0.04;
    const d: ContactFootDomain = { side, body, footX: p.x, footZ: p.z, footY: p.y, minX: p.x - hx, maxX: p.x + hx, minZ: p.z - hz, maxZ: p.z + hz, mu: 0.7, fzMax: mg, active: true };
    return d;
  });
  const copX = domains.reduce((s, x) => s + x.footX, 0) / domains.length;
  const copZ = domains.reduce((s, x) => s + x.footZ, 0) / domains.length;
  const alloc = allocateContactWrench(w, domains, { fx: 0, fy: mg, fz: 0, copX, copZ });
  const contacts = alloc.contacts.map((c) => ({ body: c.body, x: c.x, y: c.y, z: c.z, fx: c.fx, fy: c.fy, fz: c.fz, mx: c.tx, my: c.ty, mz: c.tz }));
  return computeWholeBodySupportID(w, contacts);
}

const before = oldAt();
console.log(`BEFORE fz=${f(w.body.footNormalForce('l', w.dt))}/${f(w.body.footNormalForce('r', w.dt))} com=(${f(ctl.sensors.com[0]!)},${f(ctl.sensors.com[1]!)},${f(ctl.sensors.com[2]!)})`);
console.log(`BEFORE old residualF=(${before.residualForce.x.toFixed(2)},${before.residualForce.y.toFixed(2)},${before.residualForce.z.toFixed(2)}) residualM=(${before.residualMoment.x.toFixed(2)},${before.residualMoment.y.toFixed(2)},${before.residualMoment.z.toFixed(2)})`);

// Static hold: disable old drive/control; only QP full tau.
w.driveEnabled = false;
w.controller = {
  step(): void {
    const out = oldAt();
    for (const j of out.joints) {
      const di = w.body.dofByName(j.name, 2);
      if (di >= 0 && Number.isFinite(j.torque) && Math.abs(j.torque) > 1e-9) w.executor.addTorque(di, j.torque);
    }
    (globalThis as { __STATIC_QP_LAST?: unknown }).__STATIC_QP_LAST = {
      t: +w.clock.toFixed(3), residualF: out.residualForce, residualM: out.residualMoment,
    };
  },
};

const t0 = w.clock;
const com0 = [ctl.sensors.com[0]!, ctl.sensors.com[1]!, ctl.sensors.com[2]!];
for (let i = 0; i < Math.round(1.0 / w.dt); i++) w.advance(1);
const com1 = [ctl.sensors.com[0]!, ctl.sensors.com[1]!, ctl.sensors.com[2]!];
const dbg = (globalThis as { __STATIC_QP_LAST?: unknown }).__STATIC_QP_LAST;
console.log(`AFTER dt=${f(w.clock - t0)} fz=${f(w.body.footNormalForce('l', w.dt))}/${f(w.body.footNormalForce('r', w.dt))}`);
console.log(`AFTER com=(${f(com1[0]!)},${f(com1[1]!)},${f(com1[2]!)}) dCom=(${f(com1[0]! - com0[0]!)},${f(com1[1]! - com0[1]!)},${f(com1[2]! - com0[2]!)})`);
console.log(`AFTER qp=${JSON.stringify(dbg)}`);
