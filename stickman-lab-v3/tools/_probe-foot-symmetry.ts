import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { supportClean } from '../src/core/servo/supportClean';
import { sampleFootContact } from '../src/core/servo/footContact';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
const ctx = { sensors: ctl.sensors, bal: ctl.warner, body: w.body, world: w };
w.controller = ctl;
ctl.actions.idleEnabled = false;
w.switchPoseState('stand');
w.reset();
const T = Number(process.env.T_END ?? 3.0);
for (let s = 0; s < Math.round(T / w.dt); s++) {
  supportClean(ctx, 'r');
  supportClean(ctx, 'l');
  w.advance(1);
}
const f = (v: number, d = 2): string => (Number.isFinite(v) ? v.toFixed(d) : '-');
const parts = (side: 'l' | 'r') => {
  const p = sampleFootContact(w, side);
  const arch = w.body.dofByName(`arch_${side}`, 0);
  const mfoot = w.body.dofByName(`mfoot_${side}`, 0);
  const q0 = w.body.dofByName(`foot_${side}`, 0);
  const q1 = w.body.dofByName(`foot_${side}`, 1);
  const q2 = w.body.dofByName(`foot_${side}`, 2);
  const ad = arch >= 0 ? w.body.dofs[arch]! : undefined;
  const md = mfoot >= 0 ? w.body.dofs[mfoot]! : undefined;
  const q0d = q0 >= 0 ? w.body.dofs[q0]! : undefined;
  const q1d = q1 >= 0 ? w.body.dofs[q1]! : undefined;
  const q2d = q2 >= 0 ? w.body.dofs[q2]! : undefined;
  const cp = p.contactPoints;
  const bin = { heel: 0, lat: 0, meta: 0, toe: 0 };
  for (const c of cp) {
    if (c.lx < -0.061) bin.heel++;
    else if (c.lx < 0.020) bin.lat++;
    else if (c.lx < 0.110) bin.meta++;
    else bin.toe++;
  }
  const foot = w.body.bodies[w.body.indexByKey.get(`foot_${side}`) ?? -1]?.translation();
  return `${side} fz=${f(p.fz, 0)} foot=${f(p.parts.foot, 0)} arch=${f(p.parts.arch, 0)} mfoot=${f(p.parts.mfoot, 0)} n=${cp.length} bins=${bin.heel}/${bin.lat}/${bin.meta}/${bin.toe} q0=${f(q0d ? q0d.angle * 57.3 : NaN, 1)} q1=${f(q1d ? q1d.angle * 57.3 : NaN, 1)} q2=${f(q2d ? q2d.angle * 57.3 : NaN, 1)} archA=${f(ad ? ad.angle * 57.3 : NaN, 1)} archT=${f(arch >= 0 ? (w.executor.ledger[arch]?.applied ?? 0) : NaN, 1)} mfootA=${f(md ? md.angle * 57.3 : NaN, 1)} mfootT=${f(mfoot >= 0 ? (w.executor.ledger[mfoot]?.applied ?? 0) : NaN, 1)} cop=(${f((p.copX - (foot?.x ?? 0)) * 100, 1)},${f((p.copZ - (foot?.z ?? 0)) * 100, 1)})mm supX=[${f((p.supportMinX - (foot?.x ?? 0)) * 100, 1)},${f((p.supportMaxX - (foot?.x ?? 0)) * 100, 1)}] supZ=[${f((p.supportMinZ - (foot?.z ?? 0)) * 100, 1)},${f((p.supportMaxZ - (foot?.z ?? 0)) * 100, 1)}]`;
};
const fzL = w.body.footNormalForce('l', w.dt);
const fzR = w.body.footNormalForce('r', w.dt);
const com = ctl.sensors.com;
console.log(`FOOT_SYM t=${w.clock.toFixed(2)} com=(${f(com[0]! * 100, 1)},${f(com[1]! * 100, 1)},${f(com[2]! * 100, 1)})cm fz=${f(fzL, 0)}/${f(fzR, 0)} diff=${f((fzL - fzR) / (w.sk.massTotal * 9.81), 3)}`);
console.log(`  ${parts('l')}`);
console.log(`  ${parts('r')}`);
