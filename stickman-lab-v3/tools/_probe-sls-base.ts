import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const W = w.sk.massTotal * 9.81;
const ang = (n: string, a = 0) => { const i = w.body.dofByName(n, a); return i >= 0 ? +(w.body.dofs[i]!.angle * 57.3).toFixed(2) : NaN; };
const pos = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return '?'; const t = w.body.bodies[i]!.translation(); return `${t.x.toFixed(3)},${t.y.toFixed(3)},${t.z.toFixed(3)}`; };
for (let s = 0; s < 180; s++) {
  w.advance(1);
  if (s % 30 === 29) {
    const c = new Float64Array(3); w.body.com(c);
    console.log(`t=${w.clock.toFixed(2)} com=${c[0]!.toFixed(3)},${c[1]!.toFixed(3)},${c[2]!.toFixed(3)} fz=${(w.body.footNormalForce('l', w.dt)/W*100).toFixed(0)}/${(w.body.footNormalForce('r', w.dt)/W*100).toFixed(0)} footL=${pos('foot_l')} footR=${pos('foot_r')} torso=${pos('torso')} hipL0=${ang('hip_l',0)} hipR0=${ang('hip_r',0)} spine10=${ang('spine1',0)}`);
  }
}
for (const k of ['hip_l','knee_l','foot_l','hip_r','knee_r','foot_r']) {
  for (const ax of [0,2]) {
    const i = w.body.dofByName(k, ax);
    if (i >= 0) { const a = w.body.dofs[i]!.anchorWorld; console.log('anch', k, ax, a[0]!.toFixed(4), a[1]!.toFixed(4), a[2]!.toFixed(4)); }
  }
}
for (const k of ['thigh_l','shin_l','foot_l','torso']) { const i = w.body.indexByKey.get(k); if (i!==undefined) { const t=w.body.bodies[i]!.translation(); console.log('body',k,t.x.toFixed(4),t.y.toFixed(4),t.z.toFixed(4)); } }
console.log('stage1?', JSON.stringify((globalThis as any).__SQC_STAND_STAGE1 ?? null).slice(0,200));
