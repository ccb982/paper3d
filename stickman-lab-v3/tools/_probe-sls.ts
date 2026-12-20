import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';

const ARGS = (globalThis as { __PROBE_ARGS?: string[] }).__PROBE_ARGS ?? [];
const SIDE = (ARGS[0] ?? 'r') === 'l' ? 'l' : 'r';
const SECONDS = Number(ARGS[1] ?? 13);

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const W = w.sk.massTotal * 9.81;
const ang = (n: string, a = 0) => { const i = w.body.dofByName(n, a); return i >= 0 ? +(w.body.dofs[i]!.angle * 57.3).toFixed(1) : NaN; };
const ff = (n: string, a = 0) => { const i = w.body.dofByName(n, a); return i >= 0 ? +((w.executor.ledger[i]?.applied) ?? 0).toFixed(1) : NaN; };
const fy = (k: string) => { const i = w.body.indexByKey.get(k); return i === undefined ? NaN : +(w.body.bodies[i]!.translation().y).toFixed(3); };
const fz = (s: 'l' | 'r') => +(w.body.footNormalForce(s, w.dt) / W * 100).toFixed(0);
const posOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return { x: 0, y: 0, z: 0 }; const t = w.body.bodies[i]!.translation(); return { x: t.x, y: t.y, z: t.z }; };
const pitchOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return 0; const q = w.body.bodies[i]!.rotation(); const vx = 2 * (q.x * q.y - q.w * q.z); const vy = 1 - 2 * (q.x * q.x + q.z * q.z); return Math.atan2(vx, vy) * 57.3; };
const rollOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return 0; const q = w.body.bodies[i]!.rotation(); const vx = 2 * (q.x * q.y + q.w * q.z); const vy = 1 - 2 * (q.x * q.x + q.z * q.z); const vz = 2 * (q.y * q.z - q.w * q.x); return Math.atan2(vz, vy) * 57.3; };
let started = false;
const n = Math.round(SECONDS / w.dt);
for (let s = 0; s < n; s++) {
  if (!started && w.clock >= 0.8) { started = ctl.startSingleLeg(SIDE); console.log('START', started, 'side', SIDE); }
  w.advance(1);
  if (s % Math.round(0.25 / w.dt) === 0) {
    const c = new Float64Array(3); w.body.com(c);
    const st = (globalThis as any).__SQC_SLS_STATE ?? {};
    const f = (globalThis as any).__SQC_SLS_FF ?? {};
    const d = (globalThis as any).__SQC_SLS_DBG?.disturbance;
    const dbg = (globalThis as any).__SQC_SLS_DBG ?? {};
    console.log(`t=${w.clock.toFixed(2)} ph=${st.phase ?? '-'} sup=${st.support ?? '-'} comz=${c[2]!.toFixed(3)} tgt=${(globalThis as any).__SQC_SLS_DBG?.targetShZ ?? '-'} supz=${(globalThis as any).__SQC_SLS_DBG?.supportMinZ ?? '-'}/${(globalThis as any).__SQC_SLS_DBG?.supportMaxZ ?? '-'} fzL/R=${fz('l')}/${fz('r')} footY L/R=${fy('foot_l')}/${fy('foot_r')} hipL0/R0=${ang('hip_l',0)}/${ang('hip_r',0)} hipS2=${ang(`hip_${SIDE}`,2)} kneeS2=${ang(`knee_${SIDE}`,2)} swHip2=${ang(`hip_${SIDE === 'l' ? 'r' : 'l'}`,2)} swKnee2=${ang(`knee_${SIDE === 'l' ? 'r' : 'l'}`,2)} sp0=${ang('spine1',0)}/${ang('spine2',0)} hip0tauL/R=${ff('hip_l',0)}/${ff('hip_r',0)} sp0tau=${ff('spine1',0)}/${ff('spine2',0)} ff=${f.hipFF ?? '-'}/${f.spineFF ?? '-'} dff=${dbg.hipFF ?? '-'}/${dbg.spineFF ?? '-'} act=${dbg.hipActive ?? '-'}/${dbg.trunkActive ?? '-'} a=${dbg.comAWorld ?? '-'} pre=${dbg.preAct ?? '-'} pc=${dbg.pdCancelHip ?? '-'}/${dbg.pdCancelSpine ?? '-'} tr=${dbg.hipTrim ?? '-'} lc=${dbg.latCmd ?? '-'} ld=${dbg.latDelta ?? '-'} qL0=${dbg.qRefHipL0 ?? '-'} qR0=${dbg.qRefHipR0 ?? '-'} live=${f.mAbdLive ?? '-'}/${f.mAbdTarget ?? '-'} torsoPitch=${pitchOf('spine4').toFixed(1)} torsoRoll=${rollOf('spine4').toFixed(1)} footL=${posOf('foot_l').x.toFixed(2)},${posOf('foot_l').y.toFixed(2)},${posOf('foot_l').z.toFixed(2)} footR=${posOf('foot_r').x.toFixed(2)},${posOf('foot_r').y.toFixed(2)},${posOf('foot_r').z.toFixed(2)} fall=${(globalThis as any).__SQC_SLS_STATE?.active ? 0 : 1} dist=${d ? `${d.severity}/${d.priority}/${(d.reasons ?? []).join('+')}:comErr=${d.comErrZ.toFixed(3)}:xcom=${d.xcomMarginZ.toFixed(3)}:roll=${(d.trunkRoll * 57.3).toFixed(1)}:xcRollRate=${(d.trunkRollRate * 57.3).toFixed(1)}` : '-'} as=${dbg.activeSpineLean ?? '-'} ds=${dbg.disturbanceScale ?? '-'} unst=${dbg.stanceUnstableT ?? '-'} post=${dbg.posture ? (dbg.posture.assessment.legal ? 'OK' : dbg.posture.assessment.issues.join('+')) : '-'} tpl=${dbg.template ? `${dbg.template.dcmZ}/${dbg.template.targetComZ}/${dbg.template.copDesiredZ}/${dbg.template.copClampedZ}/${dbg.template.cpErrorZ}/${dbg.template.hipTorque}` : '-'}`);
  }
}
