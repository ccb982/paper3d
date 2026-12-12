import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { buildLegJacobian6, wrenchToJointTorques } from '../src/core/riseServo/contact6d';
import { support6dTau } from '../src/core/riseServo/support6dTau';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const bi = w.body.indexByKey.get('foot_l')!;
const foot = w.body.bodies[bi]!.translation();
const fx = Number(process.env.FX ?? 0);
const fy = Number(process.env.FY ?? 300);
const fz = Number(process.env.FZ ?? 0);
const tx = Number(process.env.TX ?? 0);
const ty = Number(process.env.TY ?? 0);
const tz = Number(process.env.TZ ?? 9);
const wrench = [fx, fy, fz, tx, ty, tz] as [number, number, number, number, number, number];
const st = support6dTau({ w, side: 'l', x: foot.x, y: foot.y, z: foot.z, wrench });
const jac = buildLegJacobian6(w, 'l', foot.x, foot.y, foot.z);
const raw = wrenchToJointTorques(jac, { fx, fy, fz, tx, ty, tz });
const f = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '-');
console.log(`FOOT x=${f(foot.x)} y=${f(foot.y)} z=${f(foot.z)} WRENCH=${JSON.stringify(wrench)}`);
for (let k = 0; k < st.dofs.length; k++) {
  const d = w.body.dofs[st.dofs[k]!]!;
  console.log(`${d.name}/${d.axis}\tsupport=${f(st.tau[k]!)}\traw=${f(raw[k]!)}`);
}
console.log(`SUM support=${f(st.tau.reduce((a, b) => a + Math.abs(b), 0))} raw=${f(raw.reduce((a, b) => a + Math.abs(b), 0))}`);
