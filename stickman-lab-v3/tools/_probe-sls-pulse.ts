import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';

const ARGS = (globalThis as { __PROBE_ARGS?: string[] }).__PROBE_ARGS ?? [];
const SIDE = (ARGS[0] ?? 'l') === 'l' ? 'l' : 'r';
const SECONDS = Number(ARGS[1] ?? 20);
const IMPULSE = Number(ARGS[2] ?? 12);
const AT = Number(ARGS[3] ?? 8);
const AXIS = (ARGS[4] ?? 'z') === 'x' ? 'x' : 'z';
const START = Number(ARGS[5] ?? 0.8);

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const W = w.sk.massTotal * 9.81;
const ang = (n: string, a = 0) => { const i = w.body.dofByName(n, a); return i >= 0 ? +(w.body.dofs[i]!.angle * 57.3).toFixed(1) : NaN; };
const fz = (s: 'l' | 'r') => +(w.body.footNormalForce(s, w.dt) / W * 100).toFixed(0);
const posOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return { x: 0, y: 0, z: 0 }; const t = w.body.bodies[i]!.translation(); return { x: t.x, y: t.y, z: t.z }; };
const rollOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return 0; const q = w.body.bodies[i]!.rotation(); const vx = 2 * (q.x * q.y + q.w * q.z); const vy = 1 - 2 * (q.x * q.x + q.z * q.z); const vz = 2 * (q.y * q.z - q.w * q.x); return Math.atan2(vz, vy) * 57.3; };
let started = false;
let pushed = false;
const n = Math.round(SECONDS / w.dt);
for (let s = 0; s < n; s++) {
  if (!started && w.clock >= START) { started = ctl.startSingleLeg(SIDE); console.log('START', started, 'side', SIDE, 'impulse', IMPULSE, AXIS, 'at', AT); }
  if (!pushed && w.clock >= AT) {
    const idx = w.body.indexByKey.get('torso');
    if (idx !== undefined) {
      const imp = AXIS === 'z' ? { x: 0, y: 0, z: IMPULSE } : { x: IMPULSE, y: 0, z: 0 };
      w.body.bodies[idx]!.applyImpulse(imp, true);
      pushed = true;
      console.log('PUSH', AXIS, IMPULSE, 't', w.clock.toFixed(2));
    }
  }
  w.advance(1);
  if (s % Math.round(0.25 / w.dt) === 0) {
    const c = new Float64Array(3); w.body.com(c);
    const st = (globalThis as any).__SQC_SLS_STATE ?? {};
    const dbg = (globalThis as any).__SQC_SLS_DBG ?? {};
    const post = dbg.posture ? (dbg.posture.assessment.legal ? 'OK' : dbg.posture.assessment.issues.join('+')) : '-';
    const f = posOf('foot_' + SIDE);
    const fl = posOf('foot_l'), fr = posOf('foot_r');
    const sm = (ctl.sensors as any).com ?? [0, 0, 0];
    console.log(`t=${w.clock.toFixed(2)} ph=${st.phase ?? '-'} sup=${st.support ?? '-'} res=${st.result ?? '-'} com=${c[0]!.toFixed(3)},${c[2]!.toFixed(3)} comV=${Number(sm[3] ?? 0).toFixed(2)},${Number(sm[5] ?? 0).toFixed(2)} fzL/R=${fz('l')}/${fz('r')} hipL0/R0=${ang('hip_l', 0)}/${ang('hip_r', 0)} torsoRoll=${rollOf('spine4').toFixed(1)} footL=${fl.x.toFixed(2)},${fl.y.toFixed(2)},${fl.z.toFixed(2)} footR=${fr.x.toFixed(2)},${fr.y.toFixed(2)},${fr.z.toFixed(2)} share=${st.swingSupportShare ?? '-'} swLoad=${st.swingLoad ?? '-'} landErr=${st.landingError ?? '-'} swC=${st.swingContact ? 1 : 0} ub=${st.upperBody ? `${Number(st.upperBody.relative[0]).toFixed(3)}/${Number(st.upperBody.target.x).toFixed(3)}` : '-'} post=${post}`);
  }
}
