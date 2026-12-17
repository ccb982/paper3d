import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';

const ARGS = (globalThis as { __PROBE_ARGS?: string[] }).__PROBE_ARGS ?? [];
const SIDE = (ARGS[0] ?? 'r') === 'l' ? 'l' : 'r';
const SECONDS = Number(ARGS[1] ?? 8);

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const ang = (n: string, a = 0) => { const i = w.body.dofByName(n, a); return i >= 0 ? +(w.body.dofs[i]!.angle * 57.3).toFixed(1) : NaN; };
const pos = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return { x: 0, y: 0, z: 0 }; const t = w.body.bodies[i]!.translation(); return { x: t.x, y: t.y, z: t.z }; };
const rollOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return 0; const q = w.body.bodies[i]!.rotation(); const vy = 1 - 2 * (q.x * q.x + q.z * q.z); const vz = 2 * (q.y * q.z + q.w * q.x); return Math.atan2(vz, vy) * 57.3; };
const pitchOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return 0; const q = w.body.bodies[i]!.rotation(); const vx = 2 * (q.x * q.y - q.w * q.z); const vy = 1 - 2 * (q.x * q.x + q.z * q.z); return Math.atan2(vx, vy) * 57.3; };
let started = false;
const n = Math.round(SECONDS / w.dt);
for (let s = 0; s < n; s++) {
  if (!started && w.clock >= 0.8) { started = ctl.startWalk(SIDE, ARGS[2] === 'cycle'); console.log('START', started, 'side', SIDE); }
  w.advance(1);
  if (s % Math.round(0.25 / w.dt) === 0) {
    const c = new Float64Array(3); w.body.com(c);
    const st = (globalThis as any).__SQC_WALK_STATE ?? {};
    const d = (globalThis as any).__SQC_WALK_DBG ?? {};
    const land = (globalThis as any).__SQC_WALK_LANDING ?? {};
    const fl = pos('foot_l'); const fr = pos('foot_r');
    const app = (n: string, a = 0) => { const i = w.body.dofByName(n, a); return i >= 0 ? +((w.executor.ledger[i]?.applied) ?? 0).toFixed(1) : NaN; };
    const tmx = (n: string, a = 0) => { const i = w.body.dofByName(n, a); return i >= 0 ? +(w.body.dofs[i]!.tauMax).toFixed(0) : NaN; };
    const s0 = (globalThis as any).__SQC_STAGE0;
    const cf = (side: 'l' | 'r') => { const f = s0?.feet?.[side === 'l' ? 0 : 1]; return f ? `${f.contact ? 'C' : '-'}${f.flat ? 'F' : '-'}${f.gripState ?? ''}` : '-'; };
    console.log(`t=${w.clock.toFixed(2)} ph=${d.phase ?? st.phase ?? '-'} sup=${st.support ?? '-'} st=${st.stanceSide ?? '-'}>${st.swingSide ?? '-'} com=(${c[0]!.toFixed(2)},${c[2]!.toFixed(2)}) fz=${(w.body.footNormalForce('l', w.dt) / (w.sk.massTotal * 9.81) * 100).toFixed(0)}/${(w.body.footNormalForce('r', w.dt) / (w.sk.massTotal * 9.81) * 100).toFixed(0)} FL=${fl.x.toFixed(2)},${fl.y.toFixed(2)},${fl.z.toFixed(2)}(${cf('l')}) FR=${fr.x.toFixed(2)},${fr.y.toFixed(2)},${fr.z.toFixed(2)}(${cf('r')}) swU=${d.swingU ?? '-'} rU=${d.reachU ?? '-'} hU=${d.heelU ?? '-'} hL0=${ang('hip_l', 0)} hR0=${ang('hip_r', 0)} qL0=${d.qHipL0 ?? '-'} qR0=${d.qHipR0 ?? '-'} hL2=${ang('hip_l', 2)} kL2=${ang('knee_l', 2)} fL2=${ang('foot_l', 2)} hR2=${ang('hip_r', 2)} kR2=${ang('knee_r', 2)} fR2=${ang('foot_r', 2)} tauH=${app('hip_l',0)}/${app('hip_r',0)} tmax=${tmx('hip_l',0)} pelvisRoll=${rollOf('torso').toFixed(1)} roll=${rollOf('spine4').toFixed(1)} pitch=${pitchOf('spine4').toFixed(1)} lat=${d.latDelta ?? '-'} hipFF=${d.hipFF ?? '-'} spFF=${d.spineFF ?? '-'} land=${land.status ?? '-'} tgt=${land.target ? `(${land.target.x.toFixed(2)},${land.target.y.toFixed(2)},${land.target.z.toFixed(2)})` : '-'} act=${land.actual ? `(${land.actual.x.toFixed(2)},${land.actual.y.toFixed(2)},${land.actual.z.toFixed(2)})` : '-'} err=${land.err ? `(${land.err.x.toFixed(2)},${land.err.y.toFixed(2)},${land.err.z.toFixed(2)})` : '-'}`);
  }
}
