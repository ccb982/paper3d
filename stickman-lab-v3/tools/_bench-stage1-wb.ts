import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { getStage0 } from '../src/core/riseServo/stage0Frame';
import { allocateContactWrench, type ContactFootDomain } from '../src/core/riseServo/contactWrenchAllocator';
import { solveFloatingBaseId, type FloatingContact } from '../src/core/riseServo/floatingBaseId';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const mg = w.sk.massTotal * 9.81;
const st0 = getStage0(w, ctl);
const cop = new Float64Array(3);
const domains: ContactFootDomain[] = (['l', 'r'] as const).map((side) => {
  const body = w.body.indexByKey.get(`foot_${side}`)!;
  const p = w.body.bodies[body]!.translation();
  const f = st0.feet.find((x) => x.side === side)!;
  const hx = f.halfX > 1e-4 ? f.halfX : 0.06;
  const hz = f.halfZ > 1e-4 ? f.halfZ : 0.04;
  return { side, body, footX: p.x, footZ: p.z, footY: p.y, minX: p.x - hx, maxX: p.x + hx, minZ: p.z - hz, maxZ: p.z + hz, mu: 0.7, fzMax: mg, active: true };
});

const alloc = allocateContactWrench(w, domains, { fx: 0, fy: mg, fz: 0, copX: ctl.sensors.com[0]!, copZ: ctl.sensors.com[2]! });
const contacts: FloatingContact[] = alloc.contacts.map((c) => ({ body: c.body, x: c.x, y: c.y, z: c.z, fx: c.fx, fy: c.fy, fz: c.fz, tx: 0, ty: 0, tz: 0, halfX: 0.08, halfZ: 0.04, mu: c.mu }));
const qdd = new Array<number>(6 + w.body.dofs.length).fill(0);
const setQdd = (name: string, axis: number, v: number): void => {
  const i = w.body.dofByName(name, axis);
  if (i >= 0) qdd[6 + i] = v;
};
// 一条简单的起立期望加速度：髋伸、膝伸、躯干回正。
setQdd('hip_l', 2, -2.0);
setQdd('hip_r', 2, -2.0);
setQdd('knee_l', 2, 2.5);
setQdd('knee_r', 2, 2.5);
setQdd('foot_l', 2, -0.5);
setQdd('foot_r', 2, -0.5);
setQdd('spine1', 2, -1.0);
setQdd('spine2', 2, -0.6);
setQdd('spine3', 2, -0.4);

const fb = solveFloatingBaseId({ w, qdd, contacts, baseCorrect: false });
const f = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '-');
const tau = (name: string): number => {
  const i = w.body.dofByName(name, 2);
  return i >= 0 ? (fb.tau[i] ?? 0) : 0;
};
console.log(`ALLOC feasible=${alloc.feasible} reason=${alloc.reason} contacts=${alloc.contacts.length} fz=${f(alloc.fzTotal)}`);
console.log(`FB feasible=${fb.feasible} baseResidual=(${fb.baseResidual.map((v) => f(v)).join(',')})`);
for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r', 'spine1', 'spine2', 'spine3']) {
  console.log(`${n.padEnd(8)} tau=${f(tau(n)).padStart(9)} Nm`);
}
